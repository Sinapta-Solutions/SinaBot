// oxlint-disable effecttsgo/node-builtin-import -- the decision reads the target database read-only.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { R3MoveInRecord, R3MoveInSkip } from "@t3tools/contracts";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { R3_HOME_NAME, R3_NEWER_SOURCE_MESSAGE } from "@t3tools/shared/r3StateHome";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import { RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "../../cloud/config.ts";
import type * as ServerConfig from "../../config.ts";
import { migrationManifest } from "../../persistence/Migrations.ts";
import { recordedMigrations } from "../../persistence/databaseMigrationHead.ts";
import { readLiveServerRuntimeState } from "../../serverRuntimeState.ts";
import { newerDatabaseRefusal } from "../LegacyMigrationLedger.ts";
import { applyStepCount } from "../moveIn/apply.ts";
import { moveInToTarget } from "../moveIn/pipeline.ts";
import { moveInError, readR3Source } from "../moveIn/source.ts";
import { adoptR3Data, adoptStepCount, planAdopt } from "./adopt.ts";
import { mergeIdentityFiles, tidyMergedKeybindings } from "./mergeFiles.ts";
import {
  decideMoveIn,
  type MoveInTarget,
  readMoveInRecord,
  servesT3Home,
  writeMoveInRecord,
} from "./record.ts";

type MoveInConfig = ServerConfig.ServerConfig["Service"];

/** Merge retries a move-in whose items failed this many times, then keeps what landed. */
const MERGE_ATTEMPTS = 3;

export class R3SourceRunningError extends Schema.TaggedError<R3SourceRunningError>()(
  "R3SourceRunningError",
  { sourceDir: Schema.String, pid: Schema.Number },
) {
  override get message(): string {
    return `R3 Code is still running from ${this.sourceDir} (pid ${this.pid}), so its data can't move into this home yet. Quit R3 Code and start again.`;
  }
}

export class R3AdoptError extends Schema.TaggedError<R3AdoptError>()("R3AdoptError", {
  sourceDir: Schema.String,
  stateDir: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `R3 Code could not move its data from ${this.sourceDir} into ${this.stateDir}, so it did not start: starting now would give this machine a new identity and lose its pairings. Start R3 Code again to retry.`;
  }
}

/** Refused before anything is written: the guard's own words for data a newer build wrote. */
export class R3MoveInNewerDataError extends Schema.TaggedError<R3MoveInNewerDataError>()(
  "R3MoveInNewerDataError",
  { sourceDir: Schema.String, refusal: Schema.String },
) {
  override get message(): string {
    return `${R3_NEWER_SOURCE_MESSAGE} (${this.sourceDir}). ${this.refusal}`;
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error && error.message.length > 0 ? error.message : String(error);

/** How many rows `sql` counts in a database, read-only. Null when it can't be read. */
const countIn = (dbPath: string, sql: string): number | null => {
  try {
    const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      return Number((db.prepare(sql).get() as { readonly n: number } | undefined)?.n ?? 0);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
};

type MovedInCounts = Pick<
  NonNullable<R3MoveInRecord["summary"]>,
  "projects" | "threads" | "bots" | "routines"
>;

/**
 * What every move-in from this source brought over and the home still has, read-only from the
 * move-in ledger: a merge's own writes and those of `t3 r3-move-in` or an earlier attempt. A
 * project that joined one T3 Code already had counts: R3's work is in it. Null when unreadable.
 */
const countMovedIn = (
  stateDir: string,
  dbPath: string,
  sourceEnvironmentId: string,
): MovedInCounts | null => {
  try {
    const db = new NodeSqlite.DatabaseSync(NodePath.join(stateDir, "bots.sqlite"), {
      readOnly: true,
    });
    try {
      db.prepare("ATTACH DATABASE ? AS state").run(dbPath);
      const rows = db
        .prepare(
          `SELECT kind, COUNT(*) AS n FROM r3_move_in_items i
           WHERE source_env_id = ? AND CASE kind
             WHEN 'project' THEN EXISTS (SELECT 1 FROM state.projection_projects p
               WHERE p.project_id = i.target_key AND p.deleted_at IS NULL)
             WHEN 'thread' THEN EXISTS (SELECT 1 FROM state.orchestration_v2_projection_threads t
               WHERE t.thread_id = i.target_key AND t.deleted_at IS NULL)
             WHEN 'bot' THEN EXISTS (SELECT 1 FROM bots b WHERE b.id = i.target_key)
             WHEN 'schedule' THEN EXISTS (SELECT 1 FROM state.scheduled_tasks s
               WHERE s.task_id = i.target_key)
             ELSE 0 END
           GROUP BY kind`,
        )
        .all(sourceEnvironmentId);
      const of = (kind: string) => Number(rows.find((row) => row.kind === kind)?.n ?? 0);
      return {
        projects: of("project"),
        threads: of("thread"),
        bots: of("bot"),
        routines: of("schedule"),
      };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
};

/**
 * Merges recorded before the summary read the ledger counted only their own writes, so one that
 * followed `t3 r3-move-in` said nothing moved. Raises those counts; never lowers one.
 */
const recountMergeRecord = Effect.fn("R3AutoMoveIn.recountMergeRecord")(function* (
  config: MoveInConfig,
  record: R3MoveInRecord,
) {
  if (record.summary === null) return;
  const counted = countMovedIn(config.stateDir, config.dbPath, record.sourceEnvironmentId);
  if (counted === null) return;
  const { summary } = record;
  const next = {
    ...summary,
    projects: Math.max(summary.projects, counted.projects),
    threads: Math.max(summary.threads, counted.threads),
    bots: Math.max(summary.bots, counted.bots),
    routines: Math.max(summary.routines, counted.routines),
  };
  if (
    next.projects === summary.projects &&
    next.threads === summary.threads &&
    next.bots === summary.bots &&
    next.routines === summary.routines
  ) {
    return;
  }
  yield* writeMoveInRecord(config.stateDir, { ...record, summary: next });
});

const CONTENT_QUERIES = [
  "SELECT count(*) AS n FROM projection_projects",
  "SELECT count(*) AS n FROM orchestration_v2_projection_threads",
  "SELECT count(*) AS n FROM auth_sessions",
  "SELECT count(*) AS n FROM peer_environment_links",
];

/** What T3's home holds. A database that can't be read counts as used, so it is never replaced. */
const readMoveInTarget = Effect.fn("R3AutoMoveIn.readTarget")(function* (config: MoveInConfig) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const environmentId = (yield* fs
    .readFileString(config.environmentIdPath)
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  const hasContent =
    (yield* exists(config.dbPath)) &&
    CONTENT_QUERIES.some((sql) => (countIn(config.dbPath, sql) ?? 1) > 0);
  const hasRelayPairing = yield* exists(
    path.join(config.secretsDir, `${RELAY_ENVIRONMENT_CREDENTIAL_SECRET}.bin`),
  );
  return {
    environmentId: environmentId.length > 0 ? environmentId : null,
    hasContent,
    hasRelayPairing,
  } satisfies MoveInTarget;
});

/**
 * R3's saved workflows sit beside its data dir, not in it, so neither adopt nor merge carries
 * them. Copies each file T3 Code's home lacks; a different file under the same name stays T3's.
 */
const moveWorkflows = Effect.fn("R3AutoMoveIn.moveWorkflows")(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skipped: Array<R3MoveInSkip> = [];
  if (!(yield* fs.exists(from).pipe(Effect.orElseSucceed(() => false)))) return skipped;
  const names = yield* fs
    .readDirectory(from, { recursive: true })
    .pipe(Effect.orElseSucceed(() => []));
  for (const name of names.toSorted()) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    const outcome = yield* Effect.gen(function* () {
      if ((yield* fs.stat(source)).type !== "File") return null;
      if (yield* fs.exists(target)) {
        const same = Buffer.compare(yield* fs.readFile(source), yield* fs.readFile(target)) === 0;
        return same
          ? null
          : "T3 Code has a different workflow file with this name; kept T3 Code's.";
      }
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.copyFile(source, target);
      return null;
    }).pipe(Effect.catch((error) => Effect.succeed(`Could not copy it: ${error.message}`)));
    if (outcome !== null)
      skipped.push({ kind: "other", name: `workflows/${name}`, reason: outcome });
  }
  return skipped;
});

const migrationRefusal = (dbPath: string) => {
  const recorded = recordedMigrations(dbPath);
  if (recorded === null) {
    return { kind: "unreadable" as const, message: `Could not read ${dbPath} migration history.` };
  }
  if ("message" in recorded) return { kind: "unreadable" as const, message: recorded.message };
  const refusal = newerDatabaseRefusal(recorded, migrationManifest);
  return refusal === null ? null : { kind: "newer" as const, message: refusal };
};

/** Logs the desktop's migration markers, so it waits for the move-in instead of timing out. */
const makeProgress = (total: number) => {
  let current = 0;
  return (label: string) => {
    current = Math.min(current + 1, total);
    const progress = `${current} of ${total}`;
    return Effect.log(`${DATABASE_MIGRATION_PROGRESS_MESSAGE} (${progress})`).pipe(
      Effect.annotateLogs({ migration: `r3-move-in:${label}`, progress }),
    );
  };
};

/**
 * Moves R3 Code's old data dir into T3 Code's home the first time R3 runs on it. Runs before
 * anything opens or creates the target's identity, secrets or database, while this process holds
 * the home's ownership lock. `onStep` is a test seam that runs before each step.
 */
export const runAutoMoveIn = Effect.fn("R3AutoMoveIn.run")(function* (
  config: MoveInConfig,
  options: { readonly onStep?: (label: string) => Effect.Effect<void> } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  if (!(yield* servesT3Home(config.stateDir))) return;
  const stateDir = path.resolve(config.stateDir);
  const sourceDir = path.join(home, R3_HOME_NAME, "userdata");
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  if (!(yield* exists(path.join(sourceDir, "statev2.sqlite")))) return;

  const record = Option.getOrNull(yield* readMoveInRecord(stateDir));
  const decision = decideMoveIn({ record, target: yield* readMoveInTarget(config) });
  if (decision.kind === "done") {
    if (record?.mode === "merge") {
      yield* recountMergeRecord(config, record);
      yield* tidyMergedKeybindings(stateDir);
    }
    return yield* Effect.logDebug("R3 move-in: already done", { stateDir });
  }
  const { mode } = decision;

  // Do not mutate a home until its existing migration history has been verified.
  if (mode === "merge") {
    const refusal = migrationRefusal(config.dbPath);
    if (refusal !== null) {
      return yield* Effect.logWarning(
        refusal.kind === "newer"
          ? "R3 move-in: this home's data is newer; left as it is"
          : "R3 move-in: could not read this home's migration history; left as it is",
        { stateDir, reason: refusal.message },
      );
    }
  }
  if (mode === "adopt") {
    const refusal = migrationRefusal(path.join(sourceDir, "statev2.sqlite"));
    if (refusal?.kind === "newer") {
      return yield* new R3MoveInNewerDataError({ sourceDir, refusal: refusal.message });
    }
    if (refusal?.kind === "unreadable") return yield* moveInError(refusal.message)();
  }

  const live = yield* readLiveServerRuntimeState(path.join(sourceDir, "server-runtime.json"));
  if (Option.isSome(live)) {
    if (mode === "adopt") {
      return yield* new R3SourceRunningError({ sourceDir, pid: live.value.pid });
    }
    return yield* Effect.logWarning(
      `R3 move-in: R3 Code is still running from ${sourceDir} (pid ${live.value.pid}); serving this home's data and trying again on the next start`,
    );
  }

  const now = () => DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const sourceEnvironmentId = (yield* fs
    .readFileString(path.join(sourceDir, "environment-id"))
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  const running: R3MoveInRecord = {
    version: 1,
    status: "running",
    mode,
    sourceDir,
    sourceEnvironmentId,
    startedAt: yield* now(),
    finishedAt: null,
    attempts: (decision.previous?.attempts ?? 0) + 1,
    summary: null,
    skipped: [],
    error: null,
    acknowledgedAt: decision.previous?.acknowledgedAt ?? null,
    t3AutostartDisabled: decision.previous?.t3AutostartDisabled ?? [],
  };
  yield* writeMoveInRecord(stateDir, running);
  yield* Effect.log(`R3 move-in: importing from ${sourceDir} (${mode})`);
  const workflowSkips = yield* moveWorkflows(
    path.join(home, R3_HOME_NAME, "workflows"),
    config.workflowsDir,
  );
  yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const step = (progress: (label: string) => Effect.Effect<void>) => (label: string) =>
    progress(label).pipe(Effect.andThen(options.onStep?.(label) ?? Effect.void));

  if (mode === "adopt") {
    // Adopt replaces it anyway. Gone first, an id that appears later is T3 Code's own, which
    // makes the next attempt merge instead of copying over T3 Code's data.
    yield* fs.remove(config.environmentIdPath, { force: true });
    const entries = yield* fs.readDirectory(sourceDir).pipe(Effect.orElseSucceed(() => []));
    const progress = step(makeProgress(adoptStepCount(planAdopt(entries))));
    const adopted = yield* adoptR3Data({ sourceDir, targetDir: stateDir, onStep: progress }).pipe(
      Effect.catch((cause) =>
        writeMoveInRecord(stateDir, {
          ...running,
          status: "failed",
          error: cause.message,
        }).pipe(
          Effect.ignore({ log: true }),
          Effect.andThen(Effect.fail(new R3AdoptError({ sourceDir, stateDir, cause }))),
        ),
      ),
    );
    yield* writeMoveInRecord(stateDir, {
      ...running,
      status: "done",
      finishedAt: yield* now(),
      summary: adopted.summary,
      skipped: workflowSkips,
    });
    yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
      Effect.annotateLogs({ r3MoveIn: "adopt", pathsRewritten: adopted.rewritten }),
    );
    return;
  }

  // Merge never stops the server: T3's data is whole without it, and the next starts retry. After
  // the last attempt it finishes with what landed, so the notice says what didn't.
  yield* mergeR3Data({ config, sourceDir, running, step, workflowSkips }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      Effect.fnUntraced(function* (cause) {
        const error = messageOf(Cause.squash(cause));
        const giveUp = running.attempts >= MERGE_ATTEMPTS;
        yield* writeMoveInRecord(stateDir, {
          ...running,
          status: giveUp ? "done" : "failed",
          finishedAt: giveUp ? yield* now() : null,
          error,
          skipped: giveUp
            ? [...workflowSkips, { kind: "other", name: "R3 Code's remaining data", reason: error }]
            : [],
        }).pipe(Effect.ignore({ log: true }));
        yield* Effect.logWarning(
          giveUp
            ? `R3 move-in: merging R3's data failed ${running.attempts} times; serving this home's data without the rest`
            : "R3 move-in: merging R3's data failed; serving this home's data and trying again on the next start",
          { cause },
        );
      }),
    ),
  );
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
    Effect.annotateLogs({ r3MoveIn: "merge" }),
  );
});

const mergeR3Data = Effect.fn("R3AutoMoveIn.merge")(function* (input: {
  readonly config: MoveInConfig;
  readonly sourceDir: string;
  readonly running: R3MoveInRecord;
  readonly workflowSkips: ReadonlyArray<R3MoveInSkip>;
  readonly step: (
    progress: (label: string) => Effect.Effect<void>,
  ) => (label: string) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const { config, sourceDir, running } = input;
  const workDir = yield* fs.makeTempDirectoryScoped({
    directory: config.stateDir,
    prefix: ".r3-move-in-",
  });
  const source = yield* readR3Source({ userdataDir: sourceDir, workDir });
  let progress: (label: string) => Effect.Effect<void> = () => Effect.void;
  const { plan, result } = yield* moveInToTarget({
    config,
    source,
    envMap: new Map(),
    fullAccess: new Set(),
    onPlan: (moveIn) =>
      Effect.sync(() => {
        progress = input.step(makeProgress(applyStepCount(moveIn) + 1));
      }),
    onStep: (label) => progress(label),
  });
  yield* progress("settings, keybindings, themes and secrets");
  const files = yield* mergeIdentityFiles({ sourceDir, targetDir: config.stateDir });

  const skipped: Array<R3MoveInSkip> = [...input.workflowSkips, ...files.skipped];
  const planned = (
    kind: R3MoveInSkip["kind"],
    steps: ReadonlyArray<{ readonly action: string; readonly reason: string | null }>,
    name: (index: number) => string,
  ) =>
    steps.forEach((planStep, index) => {
      if (planStep.action === "conflict" || planStep.action === "skip") {
        skipped.push({ kind, name: name(index), reason: planStep.reason ?? "Not moved." });
      }
    });
  planned("thread", plan.threads, (index) => plan.threads[index]!.thread.records.thread.title);
  planned("bot", plan.bots, (index) => plan.bots[index]!.label);
  planned("routine", plan.schedules, (index) => plan.schedules[index]!.label);
  for (const failure of result.failed) {
    skipped.push({ kind: kindOf(failure.item), name: failure.item, reason: failure.reason });
  }
  const retry = result.failed.length > 0 && running.attempts < MERGE_ATTEMPTS;
  yield* writeMoveInRecord(config.stateDir, {
    ...running,
    status: retry ? "failed" : "done",
    finishedAt: retry ? null : DateTime.formatIso(yield* DateTime.now),
    error: retry ? `${result.failed.length} items could not move in; trying again.` : null,
    skipped,
    summary: {
      ...(countMovedIn(config.stateDir, config.dbPath, running.sourceEnvironmentId) ?? {
        projects: result.written.project,
        threads: result.written.thread,
        bots: result.written.bot,
        routines: result.written.schedule,
      }),
      settings: files.settings,
      secrets: files.secrets,
      keybindings: files.keybindings,
      themes: files.themes,
    },
  });
}, Effect.scoped);

const kindOf = (item: string): R3MoveInSkip["kind"] => {
  if (item.startsWith("project")) return "project";
  if (item.startsWith("thread")) return "thread";
  if (item.startsWith("bot") || item.startsWith("memory")) return "bot";
  if (item.startsWith("scheduled")) return "routine";
  return "setting";
};
