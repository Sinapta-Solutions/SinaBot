// oxlint-disable effecttsgo/node-builtin-import -- Native SQLite owns advisory locks and online backups.
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { R3_HOME_NAME } from "@t3tools/shared/r3StateHome";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type * as PlatformError from "effect/PlatformError";

export class UpdateError extends Schema.TaggedError<
  UpdateError,
  { readonly brand: unique symbol }
>()("R3UpdateError", {
  operation: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `${this.operation}: ${this.detail}`;
  }
}

export const failure = (operation: string, cause: unknown) =>
  new UpdateError({ operation, detail: cause instanceof Error ? cause.message : String(cause) });

interface ProcessOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly isolated?: boolean;
  readonly inherit?: boolean;
}
const bytes = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runCollect(stream).pipe(Effect.map((chunks) => Buffer.concat(chunks).toString()));

export const start = (command: string, args: ReadonlyArray<string>, options: ProcessOptions = {}) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
    spawner.spawn(
      ChildProcess.make(command, args, {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.env === undefined ? {} : { env: options.env }),
        // A supplied env replaces the inherited one unless extended, which drops PATH.
        extendEnv: !options.isolated,
        stdin: "ignore",
        ...(options.inherit ? { stdout: "inherit", stderr: "inherit" } : {}),
      }),
    ),
  ).pipe(Effect.mapError((cause) => failure(command, cause)));

export const run = (command: string, args: ReadonlyArray<string>, options?: ProcessOptions) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* start(command, args, options);
      const [stdout, stderr, code] = yield* Effect.all(
        [bytes(child.stdout), bytes(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, code: Number(code) };
    }),
  ).pipe(Effect.mapError((cause) => failure(command, cause)));

export const command = (name: string, args: ReadonlyArray<string>, options?: ProcessOptions) =>
  run(name, args, options).pipe(
    Effect.flatMap(({ stdout, stderr, code }) =>
      code === 0
        ? Effect.succeed(stdout.trim())
        : Effect.fail(
            failure(
              `${name} ${args.join(" ")}`,
              stderr.trim().slice(-4000) || stdout.trim().slice(-4000) || `exit ${code}`,
            ),
          ),
    ),
  );

export const git = (cwd: string, ...args: ReadonlyArray<string>) => command("git", args, { cwd });

export const formatJson = (value: unknown) => JSON.stringify(value, null, 2);

export const writeJson = (filePath: string, value: unknown) =>
  writeFileStringAtomically({ filePath, contents: `${formatJson(value)}\n` });

export const readText = (filePath: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readFileString(filePath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    ),
  );

export const readJson = <S extends Schema.Constraint>(schema: S, filePath: string) =>
  Effect.flatMap(readText(filePath), (raw) =>
    raw === undefined ? Effect.undefined : Schema.decodeEffect(Schema.fromJsonString(schema))(raw),
  );

export const updatePaths = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const base = path.join(home, R3_HOME_NAME);
  // R3 runs on T3 Code's home; R3's own folder keeps only the updater's files.
  const t3Home = path.join(home, ".t3");
  const state = path.join(t3Home, "userdata");
  return {
    home,
    base,
    t3Home,
    state,
    status: path.join(state, "update-status.json"),
    release: path.join(state, "update-available.json"),
    config: path.join(base, "update-config.json"),
    backups: path.join(base, "backups"),
    worktrees: path.join(base, "update-worktrees"),
    lock: path.join(base, "update-lock.sqlite"),
    journal: path.join(base, "update-transaction.json"),
  };
});
export type UpdatePaths = Effect.Success<typeof updatePaths>;

export const holdLock = (lock: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(lock);
        try {
          db.exec("BEGIN EXCLUSIVE");
          return db;
        } catch (cause) {
          db.close();
          throw cause;
        }
      },
      catch: (cause) => failure("acquire R3 updater lock", cause),
    }),
    (db) => Effect.sync(() => db.close()),
  );

export const withDatabase = <A>(file: string, read: (db: NodeSqlite.DatabaseSync) => A) =>
  Effect.try({
    try: () => {
      using db = new NodeSqlite.DatabaseSync(file, { readOnly: true, timeout: 2500 });
      return read(db);
    },
    catch: (cause) => failure(`read ${file}`, cause),
  });

export const backupDatabase = (source: string, destination: string) =>
  Effect.tryPromise({
    try: async () => {
      using db = new NodeSqlite.DatabaseSync(source, { readOnly: true, timeout: 2500 });
      await NodeSqlite.backup(db, destination);
    },
    catch: (cause) => failure(`backup ${source}`, cause),
  });

export const fetchJson = Effect.fn("r3Update.fetchJson")(function* (url: string) {
  const response = yield* HttpClient.get(url).pipe(Effect.timeout("10 seconds"));
  if (response.status !== 200) return yield* failure(url, `HTTP ${response.status}`);
  return yield* response.json.pipe(Effect.timeout("10 seconds"));
});

export const requestDrain = Effect.fn("r3Update.requestDrain")(function* (
  url: string,
  token: string,
  method: "POST" | "DELETE" = "POST",
) {
  const request = HttpClientRequest.make(method)(url, { headers: { "x-r3-update-token": token } });
  const response = yield* HttpClient.execute(request).pipe(Effect.timeout("5 seconds"));
  const body =
    response.status === 200 ? yield* response.json.pipe(Effect.timeout("5 seconds")) : undefined;
  return { status: response.status, body };
});

export const waitFor = <A, E, R>(
  probe: Effect.Effect<A | undefined, E, R>,
  timeout: `${number} seconds`,
  description: string,
) =>
  waitForValue(probe).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail(failure(description, `timed out after ${timeout}`)),
    }),
  );

const waitForValue = Effect.fn("r3Update.waitForValue")(function* <A, E, R>(
  probe: Effect.Effect<A | undefined, E, R>,
) {
  for (;;) {
    const value = yield* probe;
    if (value !== undefined) return value;
    yield* Effect.sleep("1 second");
  }
});

export const guardPath = Effect.fn("r3Update.guardPath")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const link = yield* fs.readLink(file).pipe(Effect.option);
  if (link._tag === "Some" || ((yield* fs.exists(file)) && (yield* fs.realPath(file)) !== file)) {
    return yield* failure("refuse redirected R3 path", file);
  }
});
