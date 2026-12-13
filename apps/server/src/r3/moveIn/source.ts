import * as NodeSqlite from "node:sqlite";

import { BotRecord, type OrchestrationV2ThreadProjection, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import { vaultBotRoot } from "../../bots/BotStore.ts";
import { migrationManifest } from "../../persistence/Migrations.ts";
import {
  BUILD_MIGRATION_HEAD,
  recordedMigrations,
} from "../../persistence/databaseMigrationHead.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { busyReason } from "../ThreadTransfer.ts";

export class MoveInError extends Schema.TaggedError<MoveInError>()("R3MoveInError", {
  message: Schema.String,
}) {}

export const moveInError = (message: string) => (cause?: unknown) =>
  new MoveInError({
    message:
      cause instanceof Error && cause.message.length > 0 ? `${message} ${cause.message}` : message,
  });

export type SourceThreadRecords = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "nodes" | "messages" | "turnItems" | "subagents" | "providerThreads"
>;

export interface SourceProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface SourceThread {
  readonly records: SourceThreadRecords;
  /** A turn was running or queued when R3 last wrote it. */
  readonly busy: boolean;
  /** R3 tagged it with a bot; the tag is gone from this build's schema, so it is read raw. */
  readonly botTagged: boolean;
  /** Its mode changed after it was made. R3 never did that to a main chat, so the user did. */
  readonly modeChanged: boolean;
}

export type SqlRow = Readonly<Record<string, unknown>>;

export interface SourceBot {
  readonly id: string;
  readonly handle: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly row: SqlRow;
}

/** Everything a move-in reads from an R3 install, read once and held as data. */
export interface R3Source {
  readonly userdataDir: string;
  readonly baseDir: string;
  readonly environmentId: string;
  readonly migrationHead: number;
  readonly scratchRoot: string;
  readonly worktreesDir: string;
  readonly attachmentsDir: string;
  readonly botsDir: string;
  /** Not deleted, oldest first. */
  readonly projects: ReadonlyArray<SourceProject>;
  /** Not deleted, oldest first. */
  readonly threads: ReadonlyArray<SourceThread>;
  readonly schedules: ReadonlyArray<SqlRow>;
  readonly bots: ReadonlyArray<SourceBot>;
  /** Other bots.sqlite tables a move-in carries, by table name. */
  readonly botTables: Readonly<Record<BotTable, ReadonlyArray<SqlRow>>>;
  /** Files under each bot's memory folder, relative to `botsDir`; text is read for Markdown. */
  readonly memoryFiles: ReadonlyArray<MemoryFile>;
}

export interface MemoryFile {
  readonly relativePath: string;
  readonly text: string | null;
}

/** Retired by delegate-only bots: read to plan the move-in, never copied. */
const LEGACY_BOT_TABLES = ["bot_schedule_links", "bot_inbox_items", "bot_handoffs"] as const;
/** Carried as they are. */
export const CARRIED_BOT_TABLES = [
  "bot_factory_creations",
  "bot_settings",
  "r3_thread_moves",
] as const;
const BOT_TABLES = [...LEGACY_BOT_TABLES, ...CARRIED_BOT_TABLES];
type BotTable = (typeof BOT_TABLES)[number];

/** Rows of `table` read through a read-only handle; a missing table reads as none. */
export function readRows(dbPath: string, sql: string): ReadonlyArray<SqlRow> {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all() as ReadonlyArray<SqlRow>;
  } catch (cause) {
    if (cause instanceof Error && /no such table/.test(cause.message)) return [];
    throw cause;
  } finally {
    db.close();
  }
}

/** Copies a live database with SQLite's online backup through a read-only handle. */
const snapshot = Effect.fn("R3MoveIn.snapshot")(function* (from: string, to: string) {
  yield* Effect.acquireUseRelease(
    Effect.try({
      try: () => new NodeSqlite.DatabaseSync(from, { readOnly: true }),
      catch: moveInError(`Could not open ${from}.`),
    }),
    (db) =>
      Effect.tryPromise({
        try: () => NodeSqlite.backup(db, to),
        catch: moveInError(`Could not copy ${from}.`),
      }),
    (db) => Effect.sync(() => db.close()),
  );
});

/** The copy's schema, refused when it is newer than this build or has migrations it doesn't know. */
const checkSchema = Effect.fn("R3MoveIn.checkSchema")(function* (dbPath: string) {
  const recorded = recordedMigrations(dbPath);
  if (recorded !== null && "message" in recorded) {
    return yield* Effect.fail(moveInError(`Could not read ${dbPath} migration history.`)(recorded));
  }
  if (recorded === null || recorded.length === 0) {
    return yield* new MoveInError({
      message: `${dbPath} has no migration history this build can read.`,
    });
  }
  const head = Math.max(...recorded.map(({ id }) => id));
  if (head > BUILD_MIGRATION_HEAD) {
    return yield* new MoveInError({
      message: `${dbPath} is at schema ${head}, newer than this build (${BUILD_MIGRATION_HEAD}). Update first, then move in.`,
    });
  }
  const known = new Map<number, string>(migrationManifest.map(([id, name]) => [id, name]));
  const foreign = recorded.filter(({ id, name }) => known.get(id) !== name);
  if (foreign.length > 0) {
    return yield* new MoveInError({
      message: `${dbPath} has migrations this build does not know (${foreign
        .map(({ id, name }) => `${id}_${name}`)
        .join(", ")}).`,
    });
  }
  return head;
});

const decodePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeBot = Schema.decodeUnknownEffect(BotRecord);

const readThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects: Array<SourceProject> = (yield* projectStore.list()).map((row) => ({
    id: row.projectId,
    title: row.title,
    workspaceRoot: row.workspaceRoot,
  }));
  const ids = yield* sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL
    ORDER BY created_at, thread_id
  `;
  const tagged = new Set(
    (yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.managedByBotId') IS NOT NULL
        OR json_extract(payload_json, '$.managedByLinkedBot') IS NOT NULL
    `).map((row) => row.thread_id),
  );
  const modeChanged = new Set(
    (yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT stream_id AS thread_id FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND event_type = 'thread.runtime-mode-updated'
    `).map((row) => row.thread_id),
  );
  const threads: Array<SourceThread> = [];
  for (const { thread_id } of ids) {
    const records = yield* projections.getThreadRecords(ThreadId.make(thread_id), [
      "runs",
      "nodes",
      "messages",
      "turnItems",
      "subagents",
      "providerThreads",
    ]);
    threads.push({
      records,
      busy: busyReason(records.runs) !== null,
      botTagged: tagged.has(thread_id),
      modeChanged: modeChanged.has(thread_id),
    });
  }
  return { projects, threads };
});

/**
 * Reads an R3 install at `userdataDir`. Its databases are only ever opened read-only: statev2 is
 * copied into `workDir` and read there, brought up to this build's schema.
 */
export const readR3Source = Effect.fn("R3MoveIn.readSource")(function* (input: {
  readonly userdataDir: string;
  /** The home the data was written under, when `userdataDir` is a copy; its parent by default. */
  readonly home?: string | undefined;
  readonly workDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const userdataDir = path.resolve(input.userdataDir);
  const dbPath = path.join(userdataDir, "statev2.sqlite");
  if (!(yield* fs.exists(dbPath).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* new MoveInError({ message: `No R3 database at ${dbPath}.` });
  }
  const environmentId = (yield* fs
    .readFileString(path.join(userdataDir, "environment-id"))
    .pipe(Effect.mapError(moveInError(`No environment-id in ${userdataDir}.`)))).trim();
  if (environmentId.length === 0) {
    return yield* new MoveInError({ message: `The environment-id in ${userdataDir} is empty.` });
  }

  const copy = path.join(input.workDir, "r3-statev2.sqlite");
  yield* snapshot(dbPath, copy);
  const head = yield* checkSchema(copy);
  const { projects, threads } = yield* readThreads.pipe(
    Effect.provide(
      Layer.mergeAll(ProjectionStore.layer, ProjectStore.layer).pipe(
        Layer.provideMerge(SqlitePersistence.layerFromPath(copy)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
      ),
      { local: true },
    ),
    Effect.mapError(moveInError("Could not read R3's threads.")),
  );
  const schedules = yield* Effect.try({
    try: () => readRows(copy, "SELECT * FROM scheduled_tasks ORDER BY created_at, task_id"),
    catch: moveInError("Could not read R3's scheduled tasks."),
  });

  const botsDbPath = path.join(userdataDir, "bots.sqlite");
  const hasBots = yield* fs.exists(botsDbPath).pipe(Effect.orElseSucceed(() => false));
  const read = (sql: string) =>
    hasBots
      ? Effect.try({
          try: () => readRows(botsDbPath, sql),
          catch: moveInError("Could not read R3's bots."),
        })
      : Effect.succeed([] as ReadonlyArray<SqlRow>);
  const botRows = yield* read("SELECT * FROM bots ORDER BY created_at, id");
  const bots: Array<SourceBot> = [];
  for (const row of botRows) {
    const payload = yield* decodePayload(row.payload_json).pipe(
      Effect.mapError(moveInError(`Bot ${String(row.id)} has an unreadable payload.`)),
    );
    bots.push({ id: String(row.id), handle: String(row.handle), payload, row });
  }
  const botTables = {} as Record<BotTable, ReadonlyArray<SqlRow>>;
  for (const table of BOT_TABLES) botTables[table] = yield* read(`SELECT * FROM ${table}`);

  const botsDir = path.join(userdataDir, "bots");
  const memoryFiles: Array<MemoryFile> = [];
  const vaultedBots = bots.filter(({ payload }) => payload.vaultPath != null);
  const vaultedIds = new Set(vaultedBots.map(({ id }) => id));
  if (vaultedBots.length > 0) {
    yield* Effect.gen(function* () {
      const memory = yield* BotMemoryService.BotMemoryService;
      for (const { id, payload } of vaultedBots) {
        const failure = moveInError(`Could not read the active vault for bot ${id}.`);
        const bot = yield* decodeBot(payload).pipe(Effect.mapError(failure));
        if (
          bot.vaultPath == null ||
          !path.isAbsolute(bot.vaultPath) ||
          bot.id !== id ||
          id !== path.basename(id) ||
          id === "." ||
          id === ".."
        )
          return yield* failure();
        const files = yield* memory
          .listFiles({ ...bot, memoryRoot: vaultBotRoot(path, bot.vaultPath, bot.id) })
          .pipe(Effect.mapError(failure));
        for (const file of files) {
          memoryFiles.push({ relativePath: path.join(id, file.relativePath), text: file.content });
        }
      }
    }).pipe(Effect.provide(BotMemoryService.layer));
  }
  if (yield* fs.exists(botsDir).pipe(Effect.orElseSucceed(() => false))) {
    const entries = yield* fs
      .readDirectory(botsDir, { recursive: true })
      .pipe(Effect.mapError(moveInError(`Could not list ${botsDir}.`)));
    for (const relativePath of entries.toSorted()) {
      const [botId] = relativePath.split(path.sep);
      if (botId?.startsWith(".sinabot-") || (botId !== undefined && vaultedIds.has(botId)))
        continue;
      const info = yield* fs.stat(path.join(botsDir, relativePath)).pipe(Effect.option);
      if (info._tag === "None" || info.value.type !== "File") continue;
      const text = /\.(md|txt)$/i.test(relativePath)
        ? yield* fs
            .readFileString(path.join(botsDir, relativePath))
            .pipe(Effect.mapError(moveInError(`Could not read ${relativePath}.`)))
        : null;
      memoryFiles.push({ relativePath, text });
    }
  }

  const baseDir = input.home === undefined ? path.dirname(userdataDir) : path.resolve(input.home);
  return {
    userdataDir,
    baseDir,
    environmentId,
    migrationHead: head,
    scratchRoot: path.join(baseDir, "scratch"),
    worktreesDir: path.join(baseDir, "worktrees"),
    attachmentsDir: path.join(userdataDir, "attachments"),
    botsDir,
    projects,
    threads,
    schedules,
    bots,
    botTables,
    memoryFiles,
  } satisfies R3Source;
});
