import { CommandId, ProjectId, type RuntimeMode } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { BotDatabase } from "../../bots/BotDatabase.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { remapText } from "./envIds.ts";
import { isWithin, MOVE_IN_RUNTIME_MODE, type MoveInPlan } from "./plan.ts";
import { CARRIED_BOT_TABLES, moveInError, type R3Source, type SqlRow } from "./source.ts";
import { type LedgerKind, recordLedger } from "./target.ts";
import { moveInThreadEvents } from "./threadEvents.ts";

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export interface MoveInResult {
  readonly written: Readonly<
    Record<LedgerKind | "botRows" | "memoryFiles" | "attachments", number>
  >;
  readonly failed: ReadonlyArray<{ readonly item: string; readonly reason: string }>;
}

/** Inserts `rows` into `table`, columns both sides have; rows already there stay as they are. */
const insertRows = Effect.fn("R3MoveIn.insertRows")(function* (
  sql: SqlClient.SqlClient,
  table: string,
  rows: ReadonlyArray<SqlRow>,
) {
  if (rows.length === 0) return 0;
  const columns = new Set(
    (yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${table})`)).map(
      (column) => column.name,
    ),
  );
  let written = 0;
  for (const row of rows) {
    const names = Object.keys(row).filter((name) => columns.has(name));
    const result = yield* sql.unsafe<{ readonly changes: number }>(
      `INSERT OR IGNORE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")}) RETURNING 1 AS changes`,
      names.map((name) => row[name] as never),
    );
    written += result.length;
  }
  return written;
});

/** The steps `applyMoveIn` reports through `onStep`: four phases and one per imported thread. */
export const applyStepCount = (plan: MoveInPlan) =>
  4 + plan.threads.filter((step) => step.action === "import").length;

/**
 * Writes `plan` into the target through its own services: projects through ProjectService and
 * threads as events through the event sink. Each item is claimed in the ledger before it is
 * written, so a rerun finishes what a crash left half done and imports nothing twice.
 */
export const applyMoveIn = Effect.fn("R3MoveIn.apply")(function* (input: {
  readonly source: R3Source;
  readonly plan: MoveInPlan;
  readonly target: { readonly stateDir: string; readonly attachmentsDir: string };
  readonly onStep?: ((label: string) => Effect.Effect<void>) | undefined;
}) {
  const { source, plan } = input;
  const report = (label: string) => input.onStep?.(label) ?? Effect.void;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const botSql = yield* BotDatabase;
  const projects = yield* ProjectService.ProjectService;
  const sink = yield* EventSink.EventSinkV2;
  const envMap = plan.envMap;
  const sourceEnv = plan.sourceEnvironmentId;
  const claim = (kind: LedgerKind, sourceKey: string, targetKey = sourceKey) =>
    recordLedger(sourceEnv, { kind, sourceKey, targetKey }).pipe(
      Effect.provideService(BotDatabase, botSql),
    );
  const written = {
    project: 0,
    thread: 0,
    bot: 0,
    schedule: 0,
    botRows: 0,
    memoryFiles: 0,
    attachments: 0,
  };
  const failed: Array<{ readonly item: string; readonly reason: string }> = [];
  const attempt = <A, R>(item: string, effect: Effect.Effect<A, { readonly message: string }, R>) =>
    effect.pipe(
      Effect.asSome,
      Effect.catch((error) =>
        Effect.sync(() => {
          failed.push({ item, reason: error.message });
          return Option.none<A>();
        }),
      ),
    );

  const projectIds = new Map<string, ProjectId>();
  yield* report("projects");
  for (const step of plan.projects) {
    if (step.action !== "create") {
      projectIds.set(step.source.id, ProjectId.make(step.targetId));
      if (step.action === "join") yield* claim("project", step.source.id, step.targetId);
      continue;
    }
    const landed = yield* attempt(
      `project ${step.workspaceRoot}`,
      Effect.gen(function* () {
        if (step.isScratch) {
          yield* fs
            .makeDirectory(step.workspaceRoot, { recursive: true })
            .pipe(Effect.mapError(moveInError(`Could not make ${step.workspaceRoot}.`)));
        }
        yield* claim("project", step.source.id, step.targetId);
        const { project } = yield* projects
          .bootstrap({
            commandId: CommandId.make(`r3-move-in:project:${step.targetId}`),
            projectId: ProjectId.make(step.targetId),
            title: step.title,
            workspaceRoot: step.workspaceRoot,
          })
          .pipe(Effect.mapError(moveInError(`Could not add the project ${step.workspaceRoot}.`)));
        written.project += 1;
        return project.id;
      }),
    );
    if (Option.isSome(landed)) projectIds.set(step.source.id, landed.value);
  }

  const memoryRoot = (botId: string) => path.join(input.target.stateDir, "bots", botId);
  const landing = (step: { readonly action: string }) =>
    step.action === "import" || step.action === "done";
  const importedBots = new Set(
    plan.bots.filter((step) => step.action === "import").map((step) => step.id),
  );
  const landedBots = new Set(plan.bots.filter(landing).map((step) => step.id));
  const fullAccessBots = new Set(
    plan.modeChanges.filter((change) => change.kind === "bot").map((change) => change.id),
  );
  yield* report("bots");
  for (const bot of source.bots) {
    if (!importedBots.has(bot.id)) continue;
    yield* attempt(
      `bot @${bot.handle}`,
      Effect.gen(function* () {
        const assigned = Array.isArray(bot.payload.assignedProjectIds)
          ? bot.payload.assignedProjectIds.flatMap((id) => {
              const mapped = projectIds.get(String(id));
              return mapped === undefined ? [] : [mapped];
            })
          : [];
        const { vaultPath: _sourceVault, ...sourceBot } = bot.payload;
        const payload = {
          ...sourceBot,
          memoryRoot: memoryRoot(bot.id),
          assignedProjectIds: assigned,
          ...(fullAccessBots.has(bot.id) ? { defaultRuntimeMode: MOVE_IN_RUNTIME_MODE } : {}),
        };
        const json = yield* encodeJson(payload).pipe(
          Effect.mapError(moveInError("Could not encode it.")),
        );
        yield* claim("bot", bot.id);
        written.bot += yield* insertRows(botSql, "bots", [
          { ...bot.row, payload_json: remapText(json, envMap) },
        ]).pipe(Effect.mapError(moveInError("Could not write it.")));
      }),
    );
  }
  for (const file of source.memoryFiles) {
    const [botId] = file.relativePath.split(/[\\/]/);
    if (botId === undefined || !landedBots.has(botId)) continue;
    const to = path.join(input.target.stateDir, "bots", file.relativePath);
    if (yield* fs.exists(to).pipe(Effect.orElseSucceed(() => false))) continue;
    yield* attempt(
      `memory file ${file.relativePath}`,
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(to), { recursive: true });
        if (file.text === null)
          yield* fs.copyFile(path.join(source.botsDir, file.relativePath), to);
        else yield* fs.writeFileString(to, remapText(file.text, envMap));
        written.memoryFiles += 1;
      }).pipe(Effect.mapError(moveInError("Could not copy it."))),
    );
  }

  const landedThreadIds = new Set(
    plan.threads
      .filter((step) => step.action === "import" || step.action === "done")
      .map((step) => step.thread.records.thread.id as string),
  );
  const now = yield* DateTime.now;
  const mainChatModes = new Map<string, RuntimeMode>(
    plan.mainChatModes.map((change) => [change.threadId, change.to]),
  );
  const failedThreads = new Set<string>();
  for (const step of plan.threads) {
    if (step.action !== "import") continue;
    const record = step.thread.records.thread;
    yield* report(`thread ${record.id}`);
    const landed = yield* attempt(
      `thread "${record.title}" (${record.id})`,
      Effect.gen(function* () {
        const projectId = projectIds.get(record.projectId);
        if (projectId === undefined) {
          return yield* moveInError("Its project could not be added.")();
        }
        if (step.keepParent && failedThreads.has(record.lineage.parentThreadId!)) {
          return yield* moveInError("Its parent thread could not be moved in.")();
        }
        let worktreePath = record.worktreePath;
        if (worktreePath !== null && isWithin(source.scratchRoot, worktreePath)) {
          const scratch = plan.projects.find((candidate) => candidate.isScratch);
          const to = path.join(
            scratch?.workspaceRoot ?? path.dirname(worktreePath),
            path.relative(source.scratchRoot, worktreePath),
          );
          if (
            !(yield* fs.exists(to).pipe(Effect.orElseSucceed(() => false))) &&
            (yield* fs.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)))
          ) {
            yield* fs
              .copy(worktreePath, to)
              .pipe(Effect.mapError(moveInError(`Could not copy ${worktreePath}.`)));
          }
          worktreePath = to;
        }
        const attachments: Array<{ readonly id: string; readonly bytes: Uint8Array }> = [];
        for (const attachment of step.thread.records.messages.flatMap(
          (message) => message.attachments,
        )) {
          const file = resolveAttachmentPath({ attachmentsDir: source.attachmentsDir, attachment });
          if (file === null) continue;
          const bytes = yield* fs.readFile(file).pipe(Effect.option);
          if (Option.isSome(bytes)) attachments.push({ id: attachment.id, bytes: bytes.value });
        }
        const moved = moveInThreadEvents({
          records: step.thread.records,
          sourceEnvironmentId: sourceEnv,
          targetEnvironmentId: plan.targetEnvironmentId,
          envMap,
          projectId,
          worktreePath,
          keepParent: step.keepParent,
          settle: step.settle,
          runtimeMode: mainChatModes.get(record.id) ?? record.runtimeMode,
          landedThreadIds,
          attachments,
          now,
        });
        for (const { attachment, bytes } of moved.attachments) {
          const file = resolveAttachmentPath({
            attachmentsDir: input.target.attachmentsDir,
            attachment,
          });
          if (file === null) continue;
          yield* fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(
              Effect.andThen(fs.writeFile(file, bytes)),
              Effect.mapError(moveInError("Could not store an attachment.")),
            );
          written.attachments += 1;
        }
        yield* claim("thread", record.id);
        yield* sink
          .write({ events: moved.events })
          .pipe(Effect.mapError(moveInError("Could not write it.")));
        written.thread += 1;
      }),
    );
    if (Option.isNone(landed)) failedThreads.add(record.id);
  }

  const orphanedRoutines = new Set(plan.orphanedRoutines.map((step) => step.id));
  const scheduleModes = new Map(
    plan.modeChanges
      .filter((change) => change.kind === "schedule")
      .map((change) => [change.id, change]),
  );
  const importedSchedules = new Set(
    plan.schedules.filter((step) => step.action === "import").map((step) => step.id),
  );
  // A routine R3 linked to a bot posts into that bot's main chat, as delegate-only bots expect.
  const landedThreads = new Map(
    plan.threads
      .filter((step) => landing(step) && !failedThreads.has(step.thread.records.thread.id))
      .map(({ thread }) => [thread.records.thread.id as string, thread.records.thread] as const),
  );
  const mainChats = new Map(
    source.bots.flatMap((bot) => {
      const main = landedThreads.get(String(bot.payload.mainThreadId));
      return landedBots.has(bot.id) && main !== undefined ? [[bot.id, main] as const] : [];
    }),
  );
  const scheduleMainChat = new Map(
    source.botTables.bot_schedule_links.flatMap((link) => {
      const main = mainChats.get(String(link.bot_id));
      return main === undefined ? [] : [[String(link.scheduled_task_id), main] as const];
    }),
  );
  yield* report("scheduled tasks");
  for (const row of source.schedules) {
    const id = String(row.task_id);
    if (!importedSchedules.has(id)) continue;
    yield* attempt(
      `scheduled task ${id}`,
      Effect.gen(function* () {
        const main = row.thread_id === null ? scheduleMainChat.get(id) : undefined;
        const projectId = projectIds.get(String(main?.projectId ?? row.project_id));
        if (projectId === undefined) return yield* moveInError("Its project could not be added.")();
        yield* claim("schedule", id);
        written.schedule += yield* insertRows(sql, "scheduled_tasks", [
          {
            ...row,
            ...(main === undefined
              ? {}
              : {
                  thread_id: main.id,
                  thread_mode: "fresh_session",
                  workspace_strategy_json: '{"type":"root"}',
                }),
            ...(orphanedRoutines.has(id) ? { enabled: 0 } : {}),
            project_id: projectId,
            prompt: remapText(String(row.prompt), envMap),
            runtime_mode: scheduleModes.has(id) ? MOVE_IN_RUNTIME_MODE : row.runtime_mode,
          },
        ]).pipe(Effect.mapError(moveInError("Could not write it.")));
      }),
    );
  }

  // The rest of bots.sqlite. The router cursor stays: it counts R3's own event log. The inbox,
  // handoffs and routine links are retired, so they are not copied.
  const rowsOf = (table: (typeof CARRIED_BOT_TABLES)[number]) =>
    table === "bot_factory_creations"
      ? source.botTables[table].filter((row) => landedBots.has(String(row.bot_id)))
      : source.botTables[table];
  yield* report("bot settings");
  for (const table of CARRIED_BOT_TABLES) {
    const rows = rowsOf(table).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === "string" ? remapText(value, envMap) : value,
        ]),
      ),
    );
    yield* attempt(
      table,
      insertRows(botSql, table, rows).pipe(
        Effect.tap((count) => Effect.sync(() => (written.botRows += count))),
        Effect.mapError(moveInError("Could not copy its rows.")),
      ),
    );
  }

  // Everything the delegate-only step does on a running R3 is done above, from R3's own event
  // log; the threads land without that log, so the step must not judge them again here.
  yield* attempt(
    "bot step",
    botSql`
      INSERT OR IGNORE INTO bot_router_cursor (key, last_sequence, updated_at)
      VALUES ('step:r3:delegate-only-bots', 1, ${DateTime.formatIso(now)})
    `.pipe(Effect.mapError(moveInError("Could not record it."))),
  );

  return { written, failed } satisfies MoveInResult;
});
