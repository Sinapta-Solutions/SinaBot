import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import { type BotRecord, BotId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotStore from "./BotStore.ts";

const at = "2026-01-01T00:00:00.000Z";
const botId = (value: string) => BotId.make(`bot:${value}`);
const threadId = (value: string) => ThreadId.make(`thread:${value}`);

const bot = (value: string, handle = value): BotRecord => ({
  id: botId(value),
  name: value,
  handle,
  rolePrompt: `You are ${value}.`,
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: value.slice(0, 2).toUpperCase(), color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: `/tmp/${value}`,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

const withStore = <A, E>(use: Effect.Effect<A, E, BotStore.BotStore | BotDatabase.BotDatabase>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-store-" });
    return yield* Effect.provide(use, BotStore.layerTest(path.join(directory, "bots.sqlite")));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("migration creates the bot tables and indexes and bot CRUD round-trips", () =>
  withStore(
    Effect.gen(function* () {
      const sql = yield* BotDatabase.BotDatabase;
      const rows = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name LIKE 'bot%'
        ORDER BY name
      `;
      assert.deepEqual(
        rows.map((row) => row.name),
        [
          "bot_archive_paused_routines",
          "bot_avatars",
          "bot_desktop_update_handoffs",
          "bot_desktop_update_operations",
          "bot_factory_creations",
          "bot_factory_creations_thread",
          "bot_memory_snapshots",
          "bot_router_cursor",
          "bot_settings",
          "bot_viking_capture",
          "bots",
          "bots_handle_active",
        ],
      );

      const store = yield* BotStore.BotStore;
      const original = bot("a");
      yield* store.createBot(original);
      assert.deepStrictEqual(yield* store.getBot(original.id), original);
      assert.deepStrictEqual(yield* store.getBotByHandle("a"), original);
      const renamed = { ...original, name: "renamed", updatedAt: "2026-01-02T00:00:00.000Z" };
      assert.isTrue(yield* store.updateBot(renamed));
      assert.equal((yield* store.getBot(original.id))?.name, "renamed");
      assert.deepStrictEqual(yield* store.listBots(), [renamed]);
      assert.isTrue(yield* store.deleteBot(original.id));
      assert.isNull(yield* store.getBot(original.id));
    }),
  ),
);

it.effect("active bot handles are unique while archived bots release theirs", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const first = bot("first", "shared");
      yield* store.createBot(first);
      const duplicate = yield* Effect.exit(store.createBot(bot("second", "shared")));
      assert.isTrue(Exit.isFailure(duplicate));
      yield* store.updateBot({ ...first, archivedAt: at });
      yield* store.createBot(bot("second", "shared"));
      assert.equal((yield* store.getBotByHandle("shared"))?.id, botId("second"));
    }),
  ),
);

it.effect("router cursor and one-time steps round-trip", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      assert.equal(yield* store.getRouterCursor("router"), 0);
      assert.equal(yield* store.advanceRouterCursor("router", 41), 41);
      assert.equal(yield* store.advanceRouterCursor("router", 39), 41);
      assert.equal(yield* store.getRouterCursor("router"), 41);

      assert.isFalse(yield* store.isStepDone("r3:test-step"));
      yield* store.markStepDone("r3:test-step");
      yield* store.markStepDone("r3:test-step");
      assert.isTrue(yield* store.isStepDone("r3:test-step"));
      assert.equal(yield* store.getRouterCursor("router"), 41);
    }),
  ),
);

it.effect("lists the legacy routine links once and retires the old bot tables", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const sql = yield* BotDatabase.BotDatabase;
      assert.deepEqual(yield* store.listLegacyScheduleBotLinks(), []);

      yield* sql`CREATE TABLE bot_schedule_links (scheduled_task_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE bot_inbox_items (id TEXT PRIMARY KEY)`;
      yield* sql`CREATE TABLE bot_handoffs (id TEXT PRIMARY KEY)`;
      const taskId = ScheduledTaskId.make("task:linked");
      yield* sql`INSERT INTO bot_schedule_links VALUES (${taskId}, ${botId("a")}, ${at})`;
      assert.deepEqual(yield* store.listLegacyScheduleBotLinks(), [
        { scheduledTaskId: taskId, botId: botId("a") },
      ]);

      yield* store.retireLegacyTables;
      yield* store.retireLegacyTables;
      const left = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_schema
        WHERE name IN ('bot_schedule_links', 'bot_inbox_items', 'bot_handoffs')
      `;
      assert.deepEqual(left, []);
      assert.deepEqual(yield* store.listLegacyScheduleBotLinks(), []);
    }),
  ),
);

it.effect("copies legacy statev2 bot rows and schedule links once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-copy-" });
    const legacyDbPath = path.join(directory, "statev2.sqlite");
    const legacyBot = bot("legacy", "atlas");
    const linkedTaskId = ScheduledTaskId.make("task:legacy-linked");

    const seedLegacy = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE bots (id TEXT PRIMARY KEY, handle TEXT NOT NULL, payload_json TEXT NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE bot_inbox_items (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, thread_id TEXT NOT NULL, runtime_request_id TEXT, run_id TEXT, handoff_id TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT)`;
      yield* sql`CREATE TABLE bot_handoffs (id TEXT PRIMARY KEY, from_bot_id TEXT NOT NULL, to_bot_id TEXT NOT NULL, source_thread_id TEXT NOT NULL, target_thread_id TEXT, status TEXT NOT NULL, depth INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT)`;
      yield* sql`CREATE TABLE bot_router_cursor (key TEXT PRIMARY KEY, last_sequence INTEGER NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE scheduled_tasks (task_id TEXT PRIMARY KEY, managed_by_bot_id TEXT)`;
      yield* sql`INSERT INTO bots VALUES (${legacyBot.id}, ${legacyBot.handle}, ${JSON.stringify(legacyBot)}, null, ${legacyBot.createdAt}, ${legacyBot.updatedAt})`;
      yield* sql`INSERT INTO bot_router_cursor VALUES ('router', 42, ${at})`;
      yield* sql`INSERT INTO scheduled_tasks VALUES (${linkedTaskId}, ${legacyBot.id})`;
    });
    yield* seedLegacy.pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })));

    const botsDbPath = path.join(directory, "bots.sqlite");
    yield* Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const config = yield* ServerConfig.ServerConfig;
      assert.deepEqual(yield* store.getBot(legacyBot.id), {
        ...legacyBot,
        memoryRoot: path.join(config.stateDir, "bots", legacyBot.id),
      });
      assert.equal(yield* store.getRouterCursor("router"), 42);
      assert.deepEqual(yield* store.listLegacyScheduleBotLinks(), [
        { scheduledTaskId: linkedTaskId, botId: legacyBot.id },
      ]);
    }).pipe(
      Effect.provide(
        BotStore.layer.pipe(
          Layer.provideMerge(
            BotDatabase.layer({ filename: botsDbPath, legacyStateDbPath: legacyDbPath }),
          ),
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), directory)),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name
      `;
      assert.deepEqual(
        tables.map((row) => row.name),
        ["scheduled_tasks"],
      );
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(scheduled_tasks)`;
      assert.deepEqual(
        columns.map((column) => column.name),
        ["task_id"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps legacy statev2 bot tables whose rows bots.sqlite does not hold", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-keep-" });
    const legacyDbPath = path.join(directory, "statev2.sqlite");
    const botsDbPath = path.join(directory, "bots.sqlite");
    const legacyBot = bot("legacy", "atlas");
    const withStore = <A, E>(
      effect: Effect.Effect<A, E, BotStore.BotStore>,
      legacyStateDbPath?: string,
    ) =>
      effect.pipe(
        Effect.provide(
          BotStore.layer.pipe(
            Layer.provideMerge(BotDatabase.layer({ filename: botsDbPath, legacyStateDbPath })),
            Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), directory)),
          ),
        ),
      );
    // bots.sqlite already holds a bot of its own, so the legacy rows are never copied in.
    yield* withStore(
      Effect.flatMap(BotStore.BotStore, (store) => store.createBot(bot("current", "scout"))),
    );
    yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql`PRAGMA user_version = 0`),
      Effect.provide(NodeSqliteClient.layer({ filename: botsDbPath })),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE bots (id TEXT PRIMARY KEY, handle TEXT NOT NULL, payload_json TEXT NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`INSERT INTO bots VALUES (${legacyBot.id}, ${legacyBot.handle}, ${JSON.stringify(legacyBot)}, null, ${legacyBot.createdAt}, ${legacyBot.updatedAt})`;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })));
    yield* withStore(Effect.void, legacyDbPath);
    const legacyIds = yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql<{ readonly id: string }>`SELECT id FROM bots`),
      Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })),
    );
    assert.deepEqual(
      legacyIds.map((row) => row.id),
      [legacyBot.id],
    );
    const version = yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql<{ readonly user_version: number }>`PRAGMA user_version`),
      Effect.provide(NodeSqliteClient.layer({ filename: botsDbPath })),
    );
    assert.equal(Number(version[0]?.user_version), 1);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("dates earlier bot creations from their bots, so only recent ones count", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-creations-" });
    const filename = path.join(directory, "bots.sqlite");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE bots (
          id TEXT PRIMARY KEY, handle TEXT NOT NULL, payload_json TEXT NOT NULL,
          archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )
      `;
      yield* sql`CREATE TABLE bot_factory_creations (bot_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL)`;
      yield* sql`
        INSERT INTO bots VALUES
          ('bot:recent', 'recent', '{}', NULL, '2026-01-01T11:30:00.000Z', '2026-01-01T11:30:00.000Z'),
          ('bot:archived', 'archived', '{}', '2026-01-01T11:45:00.000Z', '2026-01-01T11:40:00.000Z', '2026-01-01T11:45:00.000Z'),
          ('bot:old', 'old', '{}', NULL, '2025-12-30T00:00:00.000Z', '2025-12-30T00:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO bot_factory_creations VALUES
          ('bot:recent', 'thread:hatch'), ('bot:archived', 'thread:hatch'),
          ('bot:old', 'thread:hatch'), ('bot:deleted', 'thread:hatch')
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

    const counts = yield* Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      return yield* store.countFactoryCreations(threadId("hatch"), "2026-01-01T12:00:00.000Z");
    }).pipe(
      Effect.provide(
        BotStore.layer.pipe(
          Layer.provideMerge(BotDatabase.layer({ filename })),
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), directory)),
        ),
      ),
    );
    assert.deepEqual(counts, { fleet: 3, burst: 2, daily: 2 });
  }).pipe(Effect.provide(NodeServices.layer)),
);
