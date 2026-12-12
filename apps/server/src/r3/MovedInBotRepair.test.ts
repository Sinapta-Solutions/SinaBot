// oxlint-disable effecttsgo/node-builtin-import -- the R3 source is a plain SQLite file the repair reads raw.
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  type BotRecord,
  EventId,
  OrchestrationV2AppThread,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotDatabase from "../bots/BotDatabase.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementTestkit from "../orchestration-v2/ThreadManagementService.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { repairMovedInBotThreads } from "./MovedInBotRepair.ts";

const decodeThread = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2AppThread));
const SOURCE_ENV = "11111111-1111-4111-8111-111111111111";
const at = "2026-12-03T07:38:44.622Z";

const appThread = (
  id: string,
  runtimeMode: RuntimeMode,
  parent: { readonly id: string; readonly root: string } | null = null,
) =>
  decodeThread({
    createdBy: "agent",
    creationSource: "mcp",
    id,
    projectId: "project-1",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-test" },
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage:
      parent === null
        ? { parentThreadId: null, relationshipToParent: null, rootThreadId: id }
        : {
            parentThreadId: parent.id,
            relationshipToParent: "subagent",
            rootThreadId: parent.root,
          },
    forkedFrom: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: at,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    deletedAt: null,
  });

const bot = (id: string, mainThreadId: string, mode: RuntimeMode): BotRecord => ({
  id: BotId.make(id),
  name: id,
  handle: id,
  rolePrompt: `You are ${id}.`,
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "B", color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: mode,
  assignedProjectIds: [],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: ThreadId.make(mainThreadId),
  memoryRoot: `/tmp/${id}`,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

/** The R3 install the threads came from, with only what the repair reads. */
const writeSource = (file: string) => {
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
      CREATE TABLE orchestration_events (stream_id TEXT, aggregate_kind TEXT, event_type TEXT);
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('main-hatch', '{"managedByBotId":"bot-hatch"}'),
        ('run-friction', '{"managedByBotId":"bot-hatch"}'),
        ('run-own-parent', '{"managedByBotId":"bot-hatch"}'),
        ('user-thread', '{}');
      INSERT INTO orchestration_events VALUES
        ('main-picky', 'thread', 'thread.runtime-mode-updated');
    `);
  } finally {
    db.close();
  }
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("repairMovedInBotThreads", (it) => {
  it.effect(
    "nests R3's bot-tagged threads under main chats and gives main chats the bot's mode",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "r3-moved-in-repair-" });
        const sourceDir = path.join(root, "r3-userdata");
        yield* fs.makeDirectory(sourceDir, { recursive: true });
        writeSource(path.join(sourceDir, "statev2.sqlite"));

        const configLayer = ServerConfig.ServerConfig.layerTest(
          process.cwd(),
          path.join(root, "t3"),
        );
        const stateLayer = EventSink.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer),
          ),
          Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(root, "statev2.sqlite"))),
        );
        const threadManagement = ThreadManagementTestkit.make();

        // Another writer renames run-friction while holding its lock, right before the repair's turn.
        const renameFirst = Layer.effect(
          ThreadCommandExecutor.ThreadCommandExecutor,
          Effect.gen(function* () {
            const executor = yield* ThreadCommandExecutor.make;
            const sink = yield* EventSink.EventSinkV2;
            const projections = yield* ProjectionStore.ProjectionStoreV2;
            let renamed = false;
            const rename = Effect.gen(function* () {
              const thread = yield* projections.findThread(ThreadId.make("run-friction"));
              if (renamed || thread === null) return;
              renamed = true;
              yield* sink.write({
                events: [
                  {
                    id: EventId.make("run-friction:renamed"),
                    type: "thread.metadata-updated",
                    threadId: thread.id,
                    occurredAt: thread.createdAt,
                    payload: { ...thread, title: "Renamed meanwhile" },
                  },
                ],
              });
            }).pipe(Effect.orDie);
            return ThreadCommandExecutor.ThreadCommandExecutor.of({
              ...executor,
              withLock: (key, effect) =>
                executor.withLock(
                  key,
                  key === "run-friction" ? Effect.andThen(rename, effect) : effect,
                ),
            });
          }),
        );

        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          yield* fs.makeDirectory(config.stateDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(config.stateDir, "r3-move-in.json"),
            JSON.stringify({
              version: 1,
              status: "done",
              mode: "merge",
              sourceDir,
              sourceEnvironmentId: SOURCE_ENV,
              startedAt: at,
              finishedAt: at,
              attempts: 1,
              summary: null,
              skipped: [],
              error: null,
              acknowledgedAt: null,
              t3AutostartDisabled: [],
            }),
          );

          const sink = yield* EventSink.EventSinkV2;
          const threads = [
            appThread("main-hatch", "auto"),
            appThread("run-friction", "auto"),
            appThread("run-friction-helper", "auto", { id: "run-friction", root: "run-friction" }),
            appThread("user-thread", "auto"),
            appThread("run-own-parent", "auto", { id: "user-thread", root: "user-thread" }),
            appThread("main-picky", "auto"),
            appThread("main-local", "auto"),
          ];
          for (const thread of threads) {
            threadManagement.setShell({
              id: ThreadId.make(thread.id),
              runtimeMode: thread.runtimeMode,
              deletedAt: null,
            });
            yield* sink.write({
              events: [
                {
                  id: EventId.make(`${thread.id}:created`),
                  type: "thread.created",
                  threadId: thread.id,
                  providerInstanceId: thread.providerInstanceId,
                  occurredAt: thread.createdAt,
                  payload: thread,
                },
              ],
            });
          }
          // The user switched this main chat's mode after it moved in.
          const local = threads.at(-1)!;
          yield* sink.write({
            events: [
              {
                id: EventId.make("main-local:mode"),
                type: "thread.runtime-mode-updated",
                threadId: local.id,
                occurredAt: local.createdAt,
                payload: local,
              },
            ],
          });

          const store = yield* BotStore.BotStore;
          yield* store.createBot(bot("bot-hatch", "main-hatch", "full-access"));
          yield* store.createBot(bot("bot-picky", "main-picky", "full-access"));
          yield* store.createBot(bot("bot-local", "main-local", "full-access"));
          const botSql = yield* BotDatabase.BotDatabase;
          for (const [kind, key] of [
            ...threads.map((thread) => ["thread", thread.id] as const),
            ["bot", "bot-hatch"],
            ["bot", "bot-picky"],
            ["bot", "bot-local"],
          ] as const) {
            yield* botSql`
            INSERT INTO r3_move_in_items (source_env_id, kind, source_key, target_key, imported_at)
            VALUES (${SOURCE_ENV}, ${kind}, ${key}, ${key}, ${at})
          `;
          }

          yield* repairMovedInBotThreads();

          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const lineage = (id: string) =>
            projections.findThread(ThreadId.make(id)).pipe(Effect.map((thread) => thread?.lineage));
          assert.deepStrictEqual(yield* lineage("run-friction"), {
            parentThreadId: ThreadId.make("main-hatch"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("main-hatch"),
          });
          assert.deepStrictEqual(yield* lineage("run-friction-helper"), {
            parentThreadId: ThreadId.make("run-friction"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("main-hatch"),
          });
          // A thread with its own parent is owned through that parent; a main chat stays a root.
          assert.strictEqual((yield* lineage("run-own-parent"))?.parentThreadId, "user-thread");
          assert.isNull((yield* lineage("main-hatch"))?.parentThreadId);
          assert.isNull((yield* lineage("user-thread"))?.parentThreadId);
          // Picky's mode was the user's choice in R3, and Local's here; Hatch's was the move-in's.
          assert.deepStrictEqual(
            threadManagement.commands
              .filter((command) => command.type === "thread.runtime-mode.set")
              .map(({ threadId, runtimeMode }) => [threadId, runtimeMode]),
            [["main-hatch", "full-access"]],
          );

          // A rename that took the thread's lock just before the repair is kept.
          assert.strictEqual(
            (yield* projections.findThread(ThreadId.make("run-friction")))?.title,
            "Renamed meanwhile",
          );

          // A rerun, and one after the step record is lost, change nothing.
          const sql = yield* SqlClient.SqlClient;
          const events = () =>
            sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM orchestration_events`;
          const before = yield* events();
          yield* repairMovedInBotThreads();
          yield* botSql`DELETE FROM bot_router_cursor WHERE key LIKE 'step:r3:moved-in-bot-repair:%'`;
          yield* repairMovedInBotThreads();
          assert.deepStrictEqual(yield* events(), before);
          assert.lengthOf(
            threadManagement.commands.filter(
              (command) => command.type === "thread.runtime-mode.set",
            ),
            1,
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              stateLayer,
              BotStore.layerTest(path.join(root, "bots.sqlite")),
              renameFirst.pipe(Layer.provide(stateLayer)),
              threadManagement.layer,
              configLayer,
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );
});
