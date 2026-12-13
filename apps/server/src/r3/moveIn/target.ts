import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as DateTime from "effect/DateTime";

import { recordedMigrations } from "../../persistence/databaseMigrationHead.ts";
import { BotDatabase } from "../../bots/BotDatabase.ts";
import { moveInError, readRows } from "./source.ts";

export type LedgerKind = "project" | "thread" | "bot" | "schedule";

export interface LedgerEntry {
  readonly kind: LedgerKind;
  readonly sourceKey: string;
  readonly targetKey: string;
}

export interface TargetProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly deleted: boolean;
}

/** What the target data dir holds now, read without writing to it. */
export interface TargetState {
  readonly stateDir: string;
  readonly environmentId: string;
  readonly migrationHead: number | null;
  readonly scratchRoot: string;
  readonly projects: ReadonlyArray<TargetProject>;
  readonly threadIds: ReadonlySet<string>;
  readonly scheduleIds: ReadonlySet<string>;
  readonly bots: ReadonlyArray<{
    readonly id: string;
    readonly handle: string;
    readonly archived: boolean;
  }>;
  /** What earlier move-ins from this source recorded. */
  readonly ledger: ReadonlyArray<LedgerEntry>;
}

export const readTargetState = Effect.fn("R3MoveIn.readTarget")(function* (input: {
  readonly baseDir: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly environmentIdPath: string;
  readonly sourceEnvironmentId: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const environmentId = (yield* fs
    .readFileString(input.environmentIdPath)
    .pipe(
      Effect.mapError(
        moveInError(
          `The target has no environment id at ${input.environmentIdPath}. Start its server once, stop it, then move in.`,
        ),
      ),
    )).trim();
  const read = (file: string, sql: string) =>
    Effect.try({ try: () => readRows(file, sql), catch: moveInError(`Could not read ${file}.`) });

  const hasDb = yield* exists(input.dbPath);
  const recorded = hasDb ? recordedMigrations(input.dbPath) : [];
  if (recorded !== null && "message" in recorded) {
    return yield* Effect.fail(
      moveInError(`Could not read ${input.dbPath} migration history.`)(recorded),
    );
  }
  const projects = hasDb
    ? (yield* read(
        input.dbPath,
        "SELECT project_id, title, workspace_root, deleted_at FROM projection_projects",
      )).map((row): TargetProject => ({
        id: String(row.project_id),
        title: String(row.title),
        workspaceRoot: String(row.workspace_root),
        deleted: row.deleted_at !== null,
      }))
    : [];
  const ids = (file: string, sql: string, column: string) =>
    read(file, sql).pipe(Effect.map((rows) => new Set(rows.map((row) => String(row[column])))));
  const threadIds = hasDb
    ? yield* ids(
        input.dbPath,
        "SELECT thread_id FROM orchestration_v2_projection_threads",
        "thread_id",
      )
    : new Set<string>();
  const scheduleIds = hasDb
    ? yield* ids(input.dbPath, "SELECT task_id FROM scheduled_tasks", "task_id")
    : new Set<string>();

  const botsDbPath = path.join(input.stateDir, "bots.sqlite");
  const hasBots = yield* exists(botsDbPath);
  const bots = hasBots
    ? (yield* read(botsDbPath, "SELECT id, handle, archived_at FROM bots")).map((row) => ({
        id: String(row.id),
        handle: String(row.handle),
        archived: row.archived_at !== null,
      }))
    : [];
  const ledger = hasBots
    ? (yield* read(
        botsDbPath,
        `SELECT kind, source_key, target_key FROM r3_move_in_items WHERE source_env_id = '${input.sourceEnvironmentId.replaceAll("'", "''")}'`,
      )).map((row): LedgerEntry => ({
        kind: String(row.kind) as LedgerKind,
        sourceKey: String(row.source_key),
        targetKey: String(row.target_key),
      }))
    : [];

  return {
    stateDir: input.stateDir,
    environmentId,
    migrationHead:
      recorded === null || recorded.length === 0 ? null : Math.max(...recorded.map(({ id }) => id)),
    scratchRoot: path.resolve(input.baseDir, "scratch"),
    projects,
    threadIds,
    scheduleIds,
    bots,
    ledger,
  } satisfies TargetState;
});

/**
 * Claims an item for this source before it is written, so a rerun after a crash knows the
 * half-written item is its own. The first claim stands.
 */
export const recordLedger = Effect.fn("R3MoveIn.recordLedger")(function* (
  sourceEnvironmentId: string,
  entry: LedgerEntry,
) {
  const sql = yield* BotDatabase;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO r3_move_in_items (source_env_id, kind, source_key, target_key, imported_at)
    VALUES (${sourceEnvironmentId}, ${entry.kind}, ${entry.sourceKey}, ${entry.targetKey}, ${now})
    ON CONFLICT (source_env_id, kind, source_key) DO NOTHING
  `.pipe(Effect.mapError(moveInError("Could not write the move-in record.")));
});
