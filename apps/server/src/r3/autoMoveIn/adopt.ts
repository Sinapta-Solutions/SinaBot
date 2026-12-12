// oxlint-disable effecttsgo/node-builtin-import -- VACUUM INTO and the path rewrites need node:sqlite handles.
import * as NodeSqlite from "node:sqlite";

import type { R3MoveInSummary } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { moveInError } from "../moveIn/source.ts";
import { MOVE_IN_RECORD_FILE } from "./record.ts";

/** Left behind on adopt: each belongs to the R3 process that wrote it, not to its data. */
const EXCLUDED = new Set([
  "server-runtime.json", // the old process's pid, port and owner id
  "server-owner.sqlite", // the ownership lock, which this process already holds
  "logs",
  "provider-processes", // pids of the old process's agents, to kill after a crash
  "update-drain.json", // an installer's one-shot hold for the build it relaunched
  "antigravity-tmp",
  MOVE_IN_RECORD_FILE,
]);

/** One launch's scripts and downloads; the profiles beside them, with their sign-ins, are copied. */
const EXCLUDED_INSIDE = [
  ["server-browser", "launchers"],
  ["server-browser", "downloads"],
] as const;

const isDatabaseSidecar = (name: string) => /\.sqlite-(?:wal|shm|journal)$/.test(name);
const isDatabase = (name: string) => name.endsWith(".sqlite");

/**
 * Stored absolute paths that point into the R3 data dir. Paths into R3's worktrees and scratch
 * folders stay: those folders stay where they are.
 */
const PATH_COLUMNS: ReadonlyArray<{
  readonly database: string;
  readonly table: string;
  readonly column: string;
}> = [{ database: "bots.sqlite", table: "bots", column: "payload_json" }];

export interface AdoptPlan {
  /** Files and folders copied as they are, before any database. */
  readonly files: ReadonlyArray<string>;
  /** Databases other than statev2, copied before the identity. */
  readonly databases: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<string>;
}

/** What to copy from the R3 data dir's top-level `entries`, in order. */
export function planAdopt(entries: ReadonlyArray<string>): AdoptPlan {
  const files: Array<string> = [];
  const databases: Array<string> = [];
  const skipped: Array<string> = [];
  for (const name of entries.toSorted()) {
    if (EXCLUDED.has(name) || isDatabaseSidecar(name)) skipped.push(name);
    else if (name === "statev2.sqlite" || name === "environment-id") continue;
    else if (isDatabase(name)) databases.push(name);
    else files.push(name);
  }
  return { files, databases, skipped };
}

/** The number of steps `adoptR3Data` reports. */
export const adoptStepCount = (plan: AdoptPlan) => plan.files.length + plan.databases.length + 3;

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * A consistent snapshot through a read-only handle, so the source is never written. It lands under
 * a temporary name and is renamed into place, so a crash never leaves a cut-off database behind.
 */
const snapshotDatabase = Effect.fn("R3AutoMoveIn.snapshotDatabase")(function* (
  from: string,
  to: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const partial = `${to}.r3-move-in-partial`;
  for (const file of [
    partial,
    `${partial}-journal`,
    ...["", "-wal", "-shm", "-journal"].map((suffix) => `${to}${suffix}`),
  ]) {
    yield* fs
      .remove(file, { force: true })
      .pipe(Effect.mapError(moveInError(`Could not clear ${file}.`)));
  }
  yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(from, { readOnly: true });
      try {
        db.exec(`VACUUM INTO ${sqlString(partial)}`);
      } finally {
        db.close();
      }
    },
    catch: moveInError(`Could not copy ${from}.`),
  });
  yield* fs
    .rename(partial, to)
    .pipe(Effect.mapError(moveInError(`Could not move ${to} into place.`)));
});

const rewritePaths = Effect.fn("R3AutoMoveIn.rewritePaths")(function* (input: {
  readonly targetDir: string;
  readonly from: string;
  readonly to: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let rewritten = 0;
  for (const { database, table, column } of PATH_COLUMNS) {
    const file = path.join(input.targetDir, database);
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) continue;
    rewritten += yield* Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(file);
        try {
          // Only whole path segments: `<from>/…` or exactly `<from>`.
          const result = db
            .prepare(
              `UPDATE ${table} SET ${column} = replace(${column}, ?, ?) WHERE instr(${column}, ?) > 0`,
            )
            .run(`${input.from}/`, `${input.to}/`, `${input.from}/`);
          return Number(result.changes);
        } finally {
          db.close();
        }
      },
      catch: moveInError(`Could not update the paths in ${file}.`),
    });
  }
  return rewritten;
});

const countRows = (file: string, sql: string) => {
  try {
    const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
    try {
      return Number((db.prepare(sql).get() as { readonly n: number } | undefined)?.n ?? 0);
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
};

/** What the adopted data holds, read back from the copies. */
const summarize = Effect.fn("R3AutoMoveIn.summarizeAdopt")(function* (targetDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = path.join(targetDir, "statev2.sqlite");
  const bots = path.join(targetDir, "bots.sqlite");
  const list = (dir: string) =>
    fs.readDirectory(path.join(targetDir, dir)).pipe(Effect.orElseSucceed(() => []));
  const json = (file: string) =>
    fs.readFileString(path.join(targetDir, file)).pipe(
      Effect.flatMap(decodeJson),
      Effect.orElseSucceed((): unknown => null),
    );
  const keybindings = yield* json("keybindings.json");
  return {
    projects: countRows(
      state,
      "SELECT count(*) AS n FROM projection_projects WHERE deleted_at IS NULL",
    ),
    threads: countRows(
      state,
      "SELECT count(*) AS n FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL",
    ),
    bots: countRows(bots, "SELECT count(*) AS n FROM bots"),
    routines: countRows(state, "SELECT count(*) AS n FROM scheduled_tasks"),
    settings: countLeaves(yield* json("settings.json")),
    secrets: (yield* list("secrets")).length,
    keybindings: Array.isArray(keybindings) ? keybindings.length : 0,
    themes: (yield* list("themes")).length,
  } satisfies R3MoveInSummary;
});

/** Leaf values in a settings object; arrays count as one value, as the merge treats them. */
export function countLeaves(value: unknown): number {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return 1;
  return Object.values(value).reduce<number>((sum, child) => sum + countLeaves(child), 0);
}

/**
 * Copies R3's data dir whole into an empty target, so its identity carries over unchanged.
 * environment-id and statev2 land last: until both are there, the next start still sees a home
 * with no data and its record still says this move-in is running, so it copies everything again.
 */
export const adoptR3Data = Effect.fn("R3AutoMoveIn.adopt")(function* (input: {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly onStep: (label: string) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs
    .readDirectory(input.sourceDir)
    .pipe(Effect.mapError(moveInError(`Could not list ${input.sourceDir}.`)));
  const plan = planAdopt(entries);
  const from = (name: string) => path.join(input.sourceDir, name);
  const to = (name: string) => path.join(input.targetDir, name);
  const copy = Effect.fn("R3AutoMoveIn.copyEntry")(function* (name: string) {
    yield* fs.remove(to(name), { recursive: true, force: true });
    yield* fs.copy(from(name), to(name), { preserveTimestamps: true });
    for (const [top, inside] of EXCLUDED_INSIDE) {
      if (top === name)
        yield* fs.remove(path.join(to(name), inside), { recursive: true, force: true });
    }
  });

  for (const name of plan.files) {
    yield* input.onStep(name);
    yield* copy(name).pipe(Effect.mapError(moveInError(`Could not copy ${from(name)}.`)));
  }
  for (const name of plan.databases) {
    yield* input.onStep(name);
    yield* snapshotDatabase(from(name), to(name));
  }
  yield* input.onStep("environment-id");
  yield* copy("environment-id").pipe(
    Effect.mapError(moveInError(`Could not copy ${from("environment-id")}.`)),
  );
  yield* input.onStep("statev2.sqlite");
  yield* snapshotDatabase(from("statev2.sqlite"), to("statev2.sqlite"));
  yield* input.onStep("paths");
  const rewritten = yield* rewritePaths({
    targetDir: input.targetDir,
    from: input.sourceDir,
    to: input.targetDir,
  });
  return { plan, rewritten, summary: yield* summarize(input.targetDir) };
});
