// oxlint-disable effecttsgo/node-builtin-import -- tests read the copied databases and file modes directly.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  OrchestrationV2AppThread,
  ProjectId,
  type R3MoveInRecord,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotDatabase from "../../bots/BotDatabase.ts";
import * as ServerConfig from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { planAdopt } from "./adopt.ts";
import { runAutoMoveIn } from "./AutoMoveIn.ts";
import {
  dropDuplicateKeybindings,
  isIdentitySecret,
  mergeKeybindings,
  mergeSettings,
} from "./mergeFiles.ts";
import { decideMoveIn, type MoveInTarget } from "./record.ts";

const SOURCE_ENV = "11111111-1111-4111-8111-111111111111";
const TARGET_ENV = "22222222-2222-4222-8222-222222222222";
const BOT = "bot-1";
const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, "0")}:00.000Z`;
const decodeThread = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2AppThread));

const storeLayer = (dbPath: string) =>
  EventSink.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(EventStore.layer, ProjectStore.layer, ProjectionStore.layer)),
    Layer.provideMerge(SqlitePersistence.layerFromPath(dbPath)),
  );

const thread = (id: string, projectId: string, minute: number) =>
  decodeThread({
    createdBy: "user",
    creationSource: "web",
    id,
    projectId,
    title: `Thread ${id}`,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: at(minute),
    updatedAt: at(minute),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    deletedAt: null,
  });

/** A statev2 with one project and `threads`, written through the store. */
const writeState = Effect.fn("test.writeState")(function* (
  dbPath: string,
  project: { readonly id: string; readonly root: string },
  threads: ReadonlyArray<string>,
) {
  yield* Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    yield* projects.apply({
      sequence: 1,
      eventId: EventId.make(`${project.id}:created`),
      aggregateKind: "project",
      aggregateId: ProjectId.make(project.id),
      occurredAt: at(0),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: ProjectId.make(project.id),
        title: "app",
        workspaceRoot: project.root,
        defaultModelSelection: null,
        scripts: [],
        createdAt: at(0),
        updatedAt: at(0),
      },
    });
    for (const [index, id] of threads.entries()) {
      const appThread = thread(id, project.id, index + 1);
      yield* sink.write({
        events: [
          {
            id: EventId.make(`${id}:created`),
            type: "thread.created",
            threadId: appThread.id,
            providerInstanceId: appThread.providerInstanceId,
            occurredAt: appThread.createdAt,
            payload: appThread,
          },
        ],
      });
    }
  }).pipe(Effect.provide(storeLayer(dbPath), { local: true }));
});

const writeFiles = Effect.fn("test.writeFiles")(function* (
  root: string,
  files: Readonly<Record<string, string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [name, contents] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true });
    yield* fs.writeFileString(path.join(root, name), contents);
  }
});

const R3_SETTINGS = {
  theme: "r3",
  nested: { x: "r3", y: true },
  list: [1, 2],
  mcpServers: { shared: { command: "r3" }, r3only: { command: "x" } },
};
const R3_KEYS = [
  { key: "mod+b", command: "sidebar.toggle" },
  { key: "mod+k", command: "r3.palette" },
];

/** An R3-only data dir with everything the move-in must carry or leave behind. */
const makeR3Source = Effect.fn("test.makeR3Source")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const userdata = path.join(home, ".r3-code", "userdata");
  yield* fs.makeDirectory(userdata, { recursive: true });
  yield* writeState(path.join(userdata, "statev2.sqlite"), { id: "r3-repo", root: "/work/app" }, [
    "thread-a",
    "thread-b",
  ]);
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, next_run_at, last_run_at,
        last_run_status, last_run_error, run_count
      ) VALUES (
        'routine-1', 'Digest', 'Summarize', 1, '{"type":"fixed_time","timeOfDay":"09:00"}',
        'r3-repo', NULL, '{"type":"root"}', '{"instanceId":"codex","model":"gpt-test"}',
        'full-access', 'default', 'user', 'web', ${at(1)}, ${at(1)}, NULL, NULL, 'never', NULL, 0
      )
    `;
  }).pipe(
    Effect.provide(SqlitePersistence.layerFromPath(path.join(userdata, "statev2.sqlite")), {
      local: true,
    }),
  );
  yield* Effect.gen(function* () {
    const sql = yield* BotDatabase.BotDatabase;
    const payload = { id: BOT, handle: "helper", memoryRoot: path.join(userdata, "bots", BOT) };
    yield* sql`
      INSERT INTO bots (id, handle, payload_json, archived_at, created_at, updated_at)
      VALUES (${BOT}, 'helper', ${JSON.stringify(payload)}, NULL, ${at(0)}, ${at(0)})
    `;
  }).pipe(
    Effect.provide(BotDatabase.layer({ filename: path.join(userdata, "bots.sqlite") }), {
      local: true,
    }),
  );
  yield* writeFiles(userdata, {
    "environment-id": `${SOURCE_ENV}\n`,
    [`bots/${BOT}/MEMORY.md`]: "remember",
    "secrets/server-signing-key.bin": "r3-signing",
    "secrets/cloud-relay-url.bin": "r3-relay",
    "secrets/peer-link-abc.bin": "r3-peer",
    "secrets/mcp-server-foo.bin": "r3-mcp-token",
    "settings.json": JSON.stringify(R3_SETTINGS),
    "keybindings.json": JSON.stringify(R3_KEYS),
    "themes/r3.json": "{}",
    "relay-clients/phone.json": "{}",
    "attachments/a.bin": "attachment",
    "server-runtime.json": JSON.stringify({
      version: 1,
      pid: 2_147_483_000,
      port: 3774,
      origin: "http://127.0.0.1:3774",
      startedAt: at(0),
    }),
    "server-owner.sqlite": "",
    "logs/server.trace.ndjson": "{}",
    "provider-processes/p.json": "{}",
    "update-drain.json": "{}",
    "server-browser/profiles/default/Preferences": "{}",
    "server-browser/launchers/l1": "#!/bin/sh",
  });
  NodeFS.chmodSync(path.join(userdata, "secrets", "server-signing-key.bin"), 0o600);
  return userdata;
});

/** A T3 home whose server has run: its own identity, a project, settings and a secret. */
const makeT3Target = Effect.fn("test.makeT3Target")(function* (stateDir: string) {
  yield* writeState(`${stateDir}/statev2.sqlite`, { id: "t3-repo", root: "/work/app" }, []);
  yield* writeFiles(stateDir, {
    "environment-id": TARGET_ENV,
    "secrets/server-signing-key.bin": "t3-signing",
    "settings.json": JSON.stringify({ theme: "t3", mcpServers: { shared: { command: "t3" } } }),
    "keybindings.json": JSON.stringify([{ key: "mod+b", command: "t3.other" }]),
  });
});

/**
 * Every file under `dir` with its bytes, to prove a tree was not written. A read-only handle on a
 * WAL database leaves empty `-wal` and `-shm` files beside it; the database itself is unchanged.
 */
const snapshotTree = Effect.fn("test.snapshotTree")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const out: Record<string, string> = {};
  for (const name of (yield* fs.readDirectory(dir, { recursive: true })).toSorted()) {
    const file = path.join(dir, name);
    if ((yield* fs.stat(file)).type !== "File" || /\.sqlite-(?:wal|shm)$/.test(name)) continue;
    out[name] = Buffer.from(yield* fs.readFile(file)).toString("base64");
  }
  return out;
});

const readRecord = Effect.fn("test.readRecord")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  return JSON.parse(yield* fs.readFileString(`${stateDir}/r3-move-in.json`)) as R3MoveInRecord;
});

const count = (db: string, sql: string) => {
  const handle = new NodeSqlite.DatabaseSync(db, { readOnly: true });
  try {
    return Number((handle.prepare(sql).get() as { n: number }).n);
  } finally {
    handle.close();
  }
};

/** A fresh HOME with T3's home laid out as the server would before the move-in. */
const setup = Effect.fn("test.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "r3-auto-" }));
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(home, path.join(home, ".t3"))),
  );
  const run = (options?: Parameters<typeof runAutoMoveIn>[1]) =>
    runAutoMoveIn(config, options).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
  return { home, config, stateDir: config.stateDir, run };
});

describe("move-in decisions", () => {
  it("adopts an unused home, merges into a used one, and re-adopts only its own half-copy", () => {
    const unused: MoveInTarget = { environmentId: null, hasContent: false, hasRelayPairing: false };
    const decide = (record: R3MoveInRecord | null, target: Partial<MoveInTarget>) =>
      decideMoveIn({ record, target: { ...unused, ...target } });
    const mode = (decision: ReturnType<typeof decideMoveIn>) =>
      decision.kind === "run" ? decision.mode : decision.kind;

    assert.strictEqual(mode(decide(null, {})), "adopt");
    // R3's own CLI writes an id and an empty database before R3 first starts here.
    assert.strictEqual(mode(decide(null, { environmentId: TARGET_ENV })), "adopt");
    assert.strictEqual(mode(decide(null, { hasContent: true })), "merge");
    assert.strictEqual(mode(decide(null, { hasRelayPairing: true })), "merge");

    const adopt = { mode: "adopt", attempts: 1, sourceEnvironmentId: SOURCE_ENV } as R3MoveInRecord;
    for (const status of ["running", "failed"] as const) {
      const record = { ...adopt, status };
      assert.strictEqual(mode(decide(record, {})), "adopt");
      assert.strictEqual(mode(decide(record, { environmentId: SOURCE_ENV })), "adopt");
      // A half-copy brings R3's own T3 Connect pairing along.
      assert.strictEqual(mode(decide(record, { hasRelayPairing: true })), "adopt");
      // T3 Code ran here since: its own id, or anything in the database.
      assert.strictEqual(mode(decide(record, { environmentId: TARGET_ENV })), "merge");
      assert.strictEqual(mode(decide(record, { hasContent: true })), "merge");
      assert.strictEqual(mode(decide({ ...record, mode: "merge" }, {})), "merge");
    }
    assert.deepStrictEqual(decide({ ...adopt, status: "done" }, { hasContent: true }), {
      kind: "done",
    });
  });

  it("leaves per-process files and database sidecars behind on adopt", () => {
    assert.deepStrictEqual(
      planAdopt([
        "statev2.sqlite",
        "statev2.sqlite-wal",
        "bots.sqlite",
        "bots.sqlite-shm",
        "environment-id",
        "secrets",
        "server-runtime.json",
        "server-owner.sqlite",
        "server-owner.sqlite-journal",
        "logs",
        "provider-processes",
        "update-drain.json",
        "server-browser",
      ]),
      {
        files: ["secrets", "server-browser"],
        databases: ["bots.sqlite"],
        skipped: [
          "bots.sqlite-shm",
          "logs",
          "provider-processes",
          "server-owner.sqlite",
          "server-owner.sqlite-journal",
          "server-runtime.json",
          "statev2.sqlite-wal",
          "update-drain.json",
        ],
      },
    );
  });
});

describe("merge rules", () => {
  it("keeps T3's settings at every leaf, adds what it lacks, and keeps MCP servers whole", () => {
    const outcome = mergeSettings(
      { theme: "t3", list: [9], nested: { x: "t3" }, mcpServers: { shared: { command: "t3" } } },
      R3_SETTINGS,
    );
    assert.deepStrictEqual(outcome.merged, {
      theme: "t3",
      list: [9],
      nested: { x: "t3", y: true },
      mcpServers: { shared: { command: "t3" }, r3only: { command: "x" } },
    });
    assert.strictEqual(outcome.added, 2);
    assert.deepStrictEqual(
      outcome.skipped.map((skip) => skip.name),
      ["theme", "nested.x", "list", "mcpServers.shared"],
    );
  });

  it("adds an R3 keybinding only where T3 binds nothing for that key and context", () => {
    const outcome = mergeKeybindings(
      [{ key: "mod+b", command: "t3.other" }],
      [...R3_KEYS, { key: "mod+b", command: "r3.x", when: "terminalFocus" }],
    );
    assert.deepStrictEqual(outcome.merged, [
      { key: "mod+b", command: "t3.other" },
      { key: "mod+k", command: "r3.palette" },
      { key: "mod+b", command: "r3.x", when: "terminalFocus" },
    ]);
    assert.deepStrictEqual(
      outcome.skipped.map((skip) => skip.name),
      ["mod+b"],
    );
  });

  it("adds a shortcut T3 binds in another context only as the current default", () => {
    const oldJump = { key: "mod+1", command: "thread.jump.1" };
    const oldPick = { key: "mod+1", command: "modelPicker.jump.1", when: "modelPickerOpen" };
    const jump = { key: "mod+1", command: "thread.jump.1", when: "!modelPickerOpen && isDesktop" };
    const pick = {
      key: "mod+1",
      command: "modelPicker.jump.1",
      when: "modelPickerOpen && isDesktop",
    };
    const mine = { key: "mod+k", command: "r3.palette", when: "!terminalFocus" };
    const outcome = mergeKeybindings(
      [oldJump, oldPick, mine, mine],
      [jump, pick, { key: "mod+k", command: "r3.palette" }],
    );
    // The old defaults give way to their current form; the user's binding stays once.
    assert.deepStrictEqual(outcome.merged, [mine, jump, pick]);
    assert.strictEqual(outcome.added, 2);
  });

  it("tidies only repeats and old default forms the current default replaces", () => {
    const jump = { key: "mod+1", command: "thread.jump.1", when: "!modelPickerOpen && isDesktop" };
    const kept = [
      // The user's own context for a default command.
      { key: "mod+1", command: "thread.jump.1", when: "terminalFocus" },
      // An old form whose current default isn't in the file.
      { key: "mod+2", command: "thread.jump.2" },
      // The old form on another key is the user's.
      { key: "mod+alt+1", command: "thread.jump.1" },
    ];
    assert.deepStrictEqual(
      dropDuplicateKeybindings([
        { key: "mod+1", command: "thread.jump.1" },
        { key: "mod+1", command: "thread.jump.1", when: "isDesktop" },
        ...kept,
        jump,
        jump,
      ]),
      [...kept, jump],
    );
  });

  it("treats link, sign-in and signing secrets as R3's identity", () => {
    for (const name of [
      "cloud-link-ed25519-key-pair.bin",
      "cloud-relay-environment-credential.bin",
      "dpop-proof-abc.bin",
      "server-signing-key.bin",
      "asset-access-signing-key.bin",
      "peer-link-0f.bin",
    ]) {
      assert.isTrue(isIdentitySecret(name), name);
    }
    assert.isFalse(isIdentitySecret("mcp-server-foo.bin"));
  });
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("automatic move-in", (it) => {
  it.effect("adopts an R3-only home whole, identity and all, then does nothing again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      const source = yield* makeR3Source(home);
      const before = yield* snapshotTree(source);

      yield* run();

      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.status, "done");
      assert.strictEqual(record.mode, "adopt");
      assert.strictEqual(record.attempts, 1);
      assert.strictEqual(record.sourceEnvironmentId, SOURCE_ENV);
      assert.deepStrictEqual(record.summary, {
        projects: 1,
        threads: 2,
        bots: 1,
        routines: 1,
        settings: 6,
        secrets: 4,
        keybindings: 2,
        themes: 1,
      });
      const target = yield* snapshotTree(stateDir);
      for (const name of [
        "environment-id",
        "secrets/server-signing-key.bin",
        "secrets/cloud-relay-url.bin",
        "settings.json",
        "keybindings.json",
        "themes/r3.json",
        "relay-clients/phone.json",
        "attachments/a.bin",
        `bots/${BOT}/MEMORY.md`,
        "server-browser/profiles/default/Preferences",
      ]) {
        assert.strictEqual(target[name], before[name], name);
      }
      for (const name of [
        "server-runtime.json",
        "logs/server.trace.ndjson",
        "provider-processes/p.json",
        "update-drain.json",
        "server-browser/launchers/l1",
      ]) {
        assert.notProperty(target, name);
      }
      assert.strictEqual(
        NodeFS.statSync(path.join(stateDir, "secrets", "server-signing-key.bin")).mode & 0o777,
        0o600,
      );
      const memoryRoot = count(
        path.join(stateDir, "bots.sqlite"),
        `SELECT count(*) AS n FROM bots WHERE json_extract(payload_json, '$.memoryRoot') = '${path.join(stateDir, "bots", BOT)}'`,
      );
      assert.strictEqual(memoryRoot, 1);
      assert.deepStrictEqual(yield* snapshotTree(source), before);

      // Second start: the record says done, so nothing is copied again.
      yield* fs.remove(path.join(stateDir, "themes", "r3.json"));
      yield* run();
      assert.isFalse(yield* fs.exists(path.join(stateDir, "themes", "r3.json")));
      assert.deepStrictEqual(yield* readRecord(stateDir), record);
    }),
  );

  it.effect("finishes an adopt a crash cut short, copying everything again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      const reached = yield* Deferred.make<void>();
      const fiber = yield* run({
        onStep: (label) =>
          label === "secrets"
            ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
      }).pipe(Effect.forkChild);
      yield* Deferred.await(reached);
      yield* Fiber.interrupt(fiber);

      const crashed = yield* readRecord(stateDir);
      assert.strictEqual(crashed.status, "running");
      assert.isTrue(yield* fs.exists(path.join(stateDir, "keybindings.json")));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "environment-id")));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "statev2.sqlite")));
      // A database copy the crash cut off mid-write, as a kill during VACUUM INTO leaves it.
      const cutOff = path.join(stateDir, "statev2.sqlite.r3-move-in-partial");
      yield* fs.writeFileString(cutOff, "SQLite format 3\0cut off");

      yield* run();
      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.status, "done");
      assert.strictEqual(record.mode, "adopt");
      assert.strictEqual(record.attempts, 2);
      assert.isFalse(yield* fs.exists(cutOff));
      assert.strictEqual(
        (yield* fs.readFileString(path.join(stateDir, "environment-id"))).trim(),
        SOURCE_ENV,
      );
    }),
  );

  it.effect("merges into a home T3 Code used after an adopt was cut short", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      const reached = yield* Deferred.make<void>();
      const fiber = yield* run({
        onStep: (label) =>
          label === "secrets"
            ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
      }).pipe(Effect.forkChild);
      yield* Deferred.await(reached);
      yield* Fiber.interrupt(fiber);
      assert.strictEqual((yield* readRecord(stateDir)).mode, "adopt");

      // Stock T3 Code opens the half-copied home, makes its own identity and is used for days.
      yield* makeT3Target(stateDir);
      yield* run();

      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.status, "done");
      assert.strictEqual(record.mode, "merge");
      assert.strictEqual(
        (yield* fs.readFileString(path.join(stateDir, "environment-id"))).trim(),
        TARGET_ENV,
      );
      assert.strictEqual(
        (yield* fs.readFileString(path.join(stateDir, "secrets/server-signing-key.bin"))).trim(),
        "t3-signing",
      );
      const db = path.join(stateDir, "statev2.sqlite");
      assert.strictEqual(
        count(db, "SELECT count(*) AS n FROM projection_projects WHERE project_id = 't3-repo'"),
        1,
      );
    }),
  );

  it.effect("adopts over the empty identity R3's CLI made before R3 first started", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      yield* ProjectStore.ProjectStoreV2.pipe(
        Effect.provide(storeLayer(path.join(stateDir, "statev2.sqlite")), { local: true }),
      );
      yield* writeFiles(stateDir, { "environment-id": TARGET_ENV });

      yield* run();

      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.mode, "adopt");
      assert.strictEqual(record.status, "done");
      assert.strictEqual(
        (yield* fs.readFileString(path.join(stateDir, "environment-id"))).trim(),
        SOURCE_ENV,
      );
    }),
  );

  it.effect("refuses before adopt when the source migration history is unreadable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      const source = yield* makeR3Source(home);
      const sourceDb = path.join(source, "statev2.sqlite");
      yield* fs.writeFileString(sourceDb, "not a database");
      yield* fs.remove(path.join(source, "statev2.sqlite-wal"), { force: true });

      const exit = yield* run().pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "R3MoveInError");
      assert.notInclude(String(exit), "R3AdoptError");
      assert.isFalse(yield* fs.exists(path.join(stateDir, "r3-move-in.json")));
      assert.strictEqual(yield* fs.readFileString(sourceDb), "not a database");
      assert.isFalse(yield* fs.exists(path.join(stateDir, "statev2.sqlite")));
    }),
  );

  it.effect("refuses to start when adopt fails, rather than make a new identity", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      const source = yield* makeR3Source(home);

      const exit = yield* run({
        onStep: (label) =>
          label === "environment-id"
            ? fs.remove(path.join(source, "environment-id"), { force: true }).pipe(Effect.orDie)
            : Effect.void,
      }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "R3AdoptError");
      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.status, "failed");
      assert.isNotNull(record.error);
      assert.isFalse(yield* fs.exists(path.join(stateDir, "statev2.sqlite")));
    }),
  );

  it.effect("merges into T3's home and keeps T3's identity", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      yield* makeT3Target(stateDir);

      yield* run();

      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.status, "done");
      assert.strictEqual(record.mode, "merge");
      assert.deepStrictEqual(record.summary, {
        projects: 1,
        threads: 2,
        bots: 1,
        routines: 1,
        settings: 4,
        secrets: 1,
        keybindings: 1,
        themes: 1,
      });
      const read = (name: string) => fs.readFileString(path.join(stateDir, name));
      assert.strictEqual(yield* read("environment-id"), TARGET_ENV);
      assert.strictEqual(yield* read("secrets/server-signing-key.bin"), "t3-signing");
      assert.strictEqual(yield* read("secrets/mcp-server-foo.bin"), "r3-mcp-token");
      assert.isFalse(yield* fs.exists(path.join(stateDir, "secrets", "cloud-relay-url.bin")));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "secrets", "peer-link-abc.bin")));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "relay-clients", "phone.json")));
      assert.deepStrictEqual(JSON.parse(yield* read("settings.json")), {
        theme: "t3",
        mcpServers: { shared: { command: "t3" }, r3only: { command: "x" } },
        nested: { x: "r3", y: true },
        list: [1, 2],
      });
      assert.strictEqual(
        count(
          path.join(stateDir, "statev2.sqlite"),
          "SELECT count(*) AS n FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL",
        ),
        2,
      );
      const skipped = record.skipped.map((skip) => `${skip.kind}:${skip.name}`);
      for (const expected of [
        "identity:secrets",
        "identity:relay-clients",
        "setting:theme",
        "setting:mcpServers.shared",
        "keybinding:mod+b",
      ]) {
        assert.include(skipped, expected);
      }

      const settled = yield* snapshotTree(stateDir);
      yield* run();
      assert.deepStrictEqual(yield* snapshotTree(stateDir), settled);
    }),
  );

  it.effect("counts what an earlier move-in already brought over", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      yield* makeT3Target(stateDir);
      yield* run();

      // As after `t3 r3-move-in --apply`: the items are in, with no record of the start.
      yield* fs.remove(path.join(stateDir, "r3-move-in.json"));
      yield* run();

      const record = yield* readRecord(stateDir);
      assert.strictEqual(record.status, "done");
      const moved = { projects: 1, threads: 2, bots: 1, routines: 1 };
      assert.deepInclude(record.summary, moved);

      // A record an earlier build wrote with only its own writes is recounted on the next start.
      const zero = { projects: 0, threads: 0, bots: 0, routines: 0 };
      const stale = { ...record, summary: { ...record.summary!, ...zero } };
      yield* fs.writeFileString(path.join(stateDir, "r3-move-in.json"), JSON.stringify(stale));
      yield* run();
      assert.deepStrictEqual(yield* readRecord(stateDir), {
        ...stale,
        summary: { ...stale.summary, ...moved },
      });

      // A moved thread deleted since is no longer in the home, so it doesn't count.
      const db = new NodeSqlite.DatabaseSync(path.join(stateDir, "statev2.sqlite"));
      db.exec(
        `UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-12-04T00:00:00.000Z'
         WHERE rowid = (SELECT min(rowid) FROM orchestration_v2_projection_threads)`,
      );
      db.close();
      yield* fs.writeFileString(path.join(stateDir, "r3-move-in.json"), JSON.stringify(stale));
      yield* run();
      assert.strictEqual((yield* readRecord(stateDir)).summary?.threads, 1);
    }),
  );

  it.effect("takes repeated keybindings out of a home R3 merged into", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      yield* makeT3Target(stateDir);
      yield* run();
      const file = path.join(stateDir, "keybindings.json");
      const merged = JSON.parse(yield* fs.readFileString(file)) as ReadonlyArray<unknown>;
      // What an earlier build's merge wrote: the old default beside the current one.
      const jump = {
        key: "mod+1",
        command: "thread.jump.1",
        when: "!modelPickerOpen && isDesktop",
      };
      const old = { key: "mod+1", command: "thread.jump.1" };
      yield* fs.writeFileString(file, JSON.stringify([old, ...merged, jump, jump]));

      yield* run();
      assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(file)), [...merged, jump]);
      const tidied = yield* fs.readFileString(file);
      yield* run();
      assert.strictEqual(yield* fs.readFileString(file), tidied);
    }),
  );

  it.effect("carries R3's workflows over without replacing T3's", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, config, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      yield* makeT3Target(stateDir);
      yield* writeFiles(path.join(home, ".r3-code", "workflows"), {
        "shared.js": "r3",
        "same.js": "same",
        "nested/only-r3.js": "r3 only",
      });
      yield* writeFiles(config.workflowsDir, { "shared.js": "t3", "same.js": "same" });

      yield* run();

      const read = (name: string) => fs.readFileString(path.join(config.workflowsDir, name));
      assert.strictEqual(yield* read("shared.js"), "t3");
      assert.strictEqual(yield* read("nested/only-r3.js"), "r3 only");
      const skipped = (yield* readRecord(stateDir)).skipped.map(
        (skip) => `${skip.kind}:${skip.name}`,
      );
      assert.include(skipped, "other:workflows/shared.js");
      assert.notInclude(skipped, "other:workflows/same.js");
    }),
  );

  it.effect(
    "finishes a merge that keeps failing after its last attempt, listing what didn't move",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { home, stateDir, run } = yield* setup();
        const source = yield* makeR3Source(home);
        yield* makeT3Target(stateDir);
        yield* fs.writeFileString(path.join(source, "settings.json"), "{ not json");

        yield* run();
        yield* run();
        const retrying = yield* readRecord(stateDir);
        assert.strictEqual(retrying.status, "failed");
        assert.strictEqual(retrying.attempts, 2);

        yield* run();
        const record = yield* readRecord(stateDir);
        assert.strictEqual(record.status, "done");
        assert.strictEqual(record.attempts, 3);
        assert.include(record.error ?? "", "is not valid JSON");
        assert.deepInclude(record.skipped, {
          kind: "other",
          name: "R3 Code's remaining data",
          reason: record.error ?? "",
        });
        // The threads moved in on the first attempt and stay.
        assert.strictEqual(
          count(
            path.join(stateDir, "statev2.sqlite"),
            "SELECT count(*) AS n FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL",
          ),
          2,
        );

        const settled = yield* snapshotTree(stateDir);
        yield* run();
        assert.deepStrictEqual(yield* snapshotTree(stateDir), settled);
      }),
  );

  it.effect("writes nothing into data a newer build wrote", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* makeR3Source(home);
      yield* makeT3Target(stateDir);
      const db = new NodeSqlite.DatabaseSync(path.join(stateDir, "statev2.sqlite"));
      db.exec(
        "INSERT INTO effect_sql_migrations (migration_id, name, created_at) VALUES (999999, 'FromTheFuture', '2027-01-01')",
      );
      db.close();
      const before = yield* snapshotTree(stateDir);

      yield* run();
      assert.deepStrictEqual(yield* snapshotTree(stateDir), before);
    }),
  );

  it.effect("refuses an R3 source a newer build wrote, before writing anything", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      const source = yield* makeR3Source(home);
      const db = new NodeSqlite.DatabaseSync(path.join(source, "statev2.sqlite"));
      db.exec(
        "INSERT INTO effect_sql_migrations (migration_id, name, created_at) VALUES (999999, 'FromTheFuture', '2027-01-01')",
      );
      db.close();

      const exit = yield* run().pipe(Effect.exit);
      assert.include(String(exit), "This data was written by a newer T3 Code or R3 Code");
      assert.isFalse(yield* fs.exists(path.join(stateDir, "r3-move-in.json")));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "environment-id")));
    }),
  );

  it.effect("waits while R3 still runs from its old home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      const source = yield* makeR3Source(home);
      yield* fs.writeFileString(
        path.join(source, "server-runtime.json"),
        JSON.stringify({
          version: 1,
          pid: process.pid,
          port: 3774,
          origin: "http://127.0.0.1:3774",
          startedAt: at(0),
        }),
      );

      const exit = yield* run().pipe(Effect.exit);
      assert.include(String(exit), "R3SourceRunningError");
      assert.isFalse(yield* fs.exists(path.join(stateDir, "r3-move-in.json")));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "environment-id")));

      // With T3's data here, it serves that and tries again next start.
      yield* makeT3Target(stateDir);
      yield* run();
      assert.isFalse(yield* fs.exists(path.join(stateDir, "r3-move-in.json")));
    }),
  );

  it.effect("does nothing without R3 data or outside the default home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, stateDir, run } = yield* setup();
      yield* run();
      assert.isFalse(yield* fs.exists(path.join(stateDir, "r3-move-in.json")));

      yield* makeR3Source(home);
      const other = yield* ServerConfig.ServerConfig.pipe(
        Effect.provide(ServerConfig.layerTest(home, path.join(home, "elsewhere"))),
      );
      yield* runAutoMoveIn(other).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      assert.isFalse(yield* fs.exists(path.join(other.stateDir, "r3-move-in.json")));
    }),
  );
});
