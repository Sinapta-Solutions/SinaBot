import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { cli } from "../../binCli.ts";
import * as BotDatabase from "../../bots/BotDatabase.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { MOVED_IN_NOTICE } from "./threadEvents.ts";

const decodeThread = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2AppThread));
const decodeMessage = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ConversationMessage),
);
const decodeItem = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2TurnItem));
const decodeSubagent = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2Subagent));

const SOURCE_ENV = "11111111-1111-4111-8111-111111111111";
const TARGET_ENV = "22222222-2222-4222-8222-222222222222";
const MAC_OLD = "33333333-3333-4333-8333-333333333333";
const MAC_NEW = "44444444-4444-4444-8444-444444444444";
const STRANGER = "55555555-5555-4555-8555-555555555555";
const BOT = "bot-1";
const REPO_ROOT = "/work/app";
const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, "0")}:00.000Z`;

const storeLayer = (dbPath: string) =>
  EventSink.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer)),
    Layer.provideMerge(SqlitePersistence.layerFromPath(dbPath)),
  );

const thread = (id: string, fields: Record<string, unknown> & { readonly minute: number }) => {
  const { minute, ...rest } = fields;
  return decodeThread({
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: "r3-repo",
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
    ...rest,
  });
};

/** A thread with one exchange as run-less rows; the answer names `text`. */
const threadEvents = (
  appThread: OrchestrationV2AppThread,
  text: string,
): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const id = appThread.id;
  const occurredAt = appThread.createdAt;
  return [
    {
      id: EventId.make(`${id}:created`),
      type: "thread.created",
      threadId: id,
      providerInstanceId: appThread.providerInstanceId,
      occurredAt,
      payload: appThread,
    },
    {
      id: EventId.make(`${id}:message`),
      type: "message.updated",
      threadId: id,
      occurredAt,
      payload: decodeMessage({
        createdBy: "agent",
        creationSource: "web",
        id: `${id}:answer`,
        threadId: id,
        runId: null,
        nodeId: null,
        role: "assistant",
        text,
        attachments: [],
        streaming: false,
        createdAt: at(2),
        updatedAt: at(2),
      }),
    },
    {
      id: EventId.make(`${id}:item`),
      type: "turn-item.updated",
      threadId: id,
      occurredAt,
      payload: decodeItem({
        id: `${id}:item`,
        threadId: id,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: at(2),
        completedAt: at(2),
        updatedAt: at(2),
        type: "assistant_message",
        messageId: `${id}:answer`,
        text,
        streaming: false,
      }),
    },
  ];
};

const addProject = (sequence: number, projectId: string, title: string, workspaceRoot: string) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence,
      eventId: EventId.make(`${projectId}:created`),
      aggregateKind: "project",
      aggregateId: ProjectId.make(projectId),
      occurredAt: at(0),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: ProjectId.make(projectId),
        title,
        workspaceRoot,
        defaultModelSelection: null,
        scripts: [],
        createdAt: at(0),
        updatedAt: at(0),
      },
    }),
  );

/**
 * An R3 home from before delegate-only bots: a bot whose main chat delegated a child, routine,
 * scratch and archived threads, the inbox and routine links; two main chats, one the user switched
 * to another mode; a bot with no main chat but a routine.
 */
const makeR3Home = Effect.fn("test.makeR3Home")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = path.join(root, "r3-home");
  const userdata = path.join(home, "userdata");
  const scratchFolder = path.join(home, "scratch", "2026-11-30-notes");
  const requestedVault = path.join(root, "fixture-vault");
  yield* fs.makeDirectory(path.join(requestedVault, ".obsidian"), { recursive: true });
  const vaultPath = yield* fs.realPath(requestedVault);
  const vaultBot = path.join(vaultPath, "SinaBot", BOT);
  yield* fs.makeDirectory(path.join(vaultBot, "topics"), { recursive: true });
  yield* fs.makeDirectory(path.join(userdata, "bots", BOT), { recursive: true });
  yield* fs.makeDirectory(scratchFolder, { recursive: true });
  yield* fs.writeFileString(path.join(scratchFolder, "notes.md"), "scratch notes");
  yield* fs.writeFileString(path.join(userdata, "environment-id"), `${SOURCE_ENV}\n`);
  yield* fs.writeFileString(
    path.join(vaultBot, "MEMORY.md"),
    `Main chat: t3-thread://v2/${SOURCE_ENV}/thread-main/ on this machine; Mac env ${MAC_OLD}.`,
  );
  yield* fs.writeFileString(path.join(userdata, "bots", BOT, "MEMORY.md"), "inactive local copy");
  yield* fs.writeFileString(path.join(vaultBot, "topics", "notes.md"), "notes");

  yield* Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    yield* addProject(1, "r3-repo", "app", REPO_ROOT);
    yield* addProject(2, "r3-scratch", "No project", path.join(home, "scratch"));
    const main = thread("thread-main", {
      minute: 1,
      delegatedFrom: { environmentId: MAC_OLD, threadId: "mac-thread", title: "Mac main" },
    });
    yield* sink.write({
      events: threadEvents(
        main,
        `See t3-thread://v2/${SOURCE_ENV}/thread-child/ and t3-thread://v2/${STRANGER}/far/`,
      ),
    });
    yield* sink.write({
      events: [
        {
          id: EventId.make("thread-main:subagent"),
          type: "subagent.updated",
          threadId: main.id,
          occurredAt: main.createdAt,
          payload: decodeSubagent({
            id: "node:subagent-1",
            threadId: main.id,
            runId: null,
            parentNodeId: "node:root",
            origin: "app_owned",
            createdBy: "agent",
            driver: "codex",
            providerInstanceId: "codex",
            providerThreadId: null,
            childThreadId: "thread-child",
            nativeTaskRef: null,
            prompt: "Check the tests",
            title: "Check tests",
            model: null,
            status: "completed",
            result: "All green",
            startedAt: at(3),
            completedAt: at(4),
            updatedAt: at(4),
          }),
        },
      ],
    });
    const others = [
      thread("thread-child", {
        minute: 3,
        lineage: {
          parentThreadId: "thread-main",
          relationshipToParent: "subagent",
          rootThreadId: "thread-main",
        },
        forkedFrom: { type: "node", nodeId: "node:subagent-1" },
      }),
      thread("thread-routine", { minute: 5 }),
      thread("thread-archived", { minute: 6, archivedAt: at(7) }),
      thread("thread-scratch", { minute: 8, projectId: "r3-scratch", worktreePath: scratchFolder }),
      thread("thread-quiet-main", { minute: 9 }),
      thread("thread-picky-main", { minute: 10 }),
    ];
    for (const other of others) yield* sink.write({ events: threadEvents(other, other.title) });
    const picky = others.at(-1)!;
    yield* sink.write({
      events: [
        {
          id: EventId.make("thread-picky-main:mode"),
          type: "thread.runtime-mode-updated",
          threadId: picky.id,
          occurredAt: picky.createdAt,
          payload: { ...picky, runtimeMode: "approval-required" },
        },
      ],
    });
    // Early R3 tagged a bot's threads; this build's schema no longer has the field.
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.managedByBotId', ${BOT})
      WHERE thread_id IN ('thread-main', 'thread-child', 'thread-routine')
    `;
    for (const [taskId, mode] of [
      [`hatch:${BOT}:health`, "auto"],
      [`bot:${BOT}:digest`, "auto"],
      ["bot:chatless:sweep", "full-access"],
    ] as const) {
      yield* sql`
        INSERT INTO scheduled_tasks (
          task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
          workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
          created_by, creation_source, created_at, updated_at, next_run_at, last_run_at,
          last_run_status, last_run_error, run_count
        ) VALUES (
          ${taskId}, ${taskId}, ${`Report to t3-thread://v2/${SOURCE_ENV}/thread-main/`}, 1,
          '{"type":"fixed_time","timeOfDay":"09:00"}', 'r3-repo', NULL, '{"type":"root"}',
          '{"instanceId":"codex","model":"gpt-test"}', ${mode}, 'default', 'agent', 'mcp',
          ${at(1)}, ${at(1)}, NULL, NULL, 'never', NULL, 0
        )
      `;
    }
  }).pipe(Effect.provide(storeLayer(path.join(userdata, "statev2.sqlite")), { local: true }));

  yield* Effect.gen(function* () {
    const sql = yield* BotDatabase.BotDatabase;
    const payload = {
      id: BOT,
      handle: "helper",
      name: "Helper",
      memoryRoot: vaultBot,
      vaultPath,
      rolePrompt: "Helper persona",
      identityHash: "0".repeat(64),
      avatar: { kind: "monogram", value: "H", color: "blue" },
      preferredModelSelection: null,
      skillNames: [],
      connectedAppIds: [],
      browserProfileId: null,
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: null,
      assignedProjectIds: ["r3-repo"],
      defaultRuntimeMode: "auto",
      mainThreadId: "thread-main",
    };
    yield* sql`
      CREATE TABLE bot_inbox_items (
        id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
        thread_id TEXT NOT NULL, runtime_request_id TEXT, run_id TEXT, handoff_id TEXT,
        payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        resolved_at TEXT
      )
    `;
    yield* sql`
      CREATE TABLE bot_schedule_links (
        scheduled_task_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, updated_at TEXT NOT NULL
      )
    `;
    for (const [id, handle, extra] of [
      [BOT, "helper", payload],
      ["bot-quiet", "quiet", { defaultRuntimeMode: "auto", mainThreadId: "thread-quiet-main" }],
      ["bot-picky", "picky", { defaultRuntimeMode: "auto", mainThreadId: "thread-picky-main" }],
      ["bot-chatless", "chatless", { defaultRuntimeMode: null, mainThreadId: null }],
    ] as const) {
      const row = { id, handle, memoryRoot: path.join(userdata, "bots", id), ...extra };
      yield* sql`
        INSERT INTO bots (id, handle, payload_json, archived_at, created_at, updated_at)
        VALUES (${id}, ${handle}, ${JSON.stringify(row)}, NULL, ${at(0)}, ${at(0)})
      `;
    }
    for (const [id, status, request] of [
      ["inbox-done", "pending", null],
      ["inbox-approval", "pending", "request-1"],
    ] as const) {
      yield* sql`
        INSERT INTO bot_inbox_items (
          id, bot_id, kind, status, thread_id, runtime_request_id, run_id, handoff_id,
          payload_json, created_at, updated_at, resolved_at
        ) VALUES (
          ${id}, ${BOT}, 'run_completed', ${status}, 'thread-routine', ${request}, NULL, NULL,
          ${JSON.stringify({ link: `t3-thread://v2/${SOURCE_ENV}/thread-routine/` })},
          ${at(5)}, ${at(5)}, NULL
        )
      `;
    }
    for (const [taskId, botId] of [
      [`hatch:${BOT}:health`, BOT],
      [`bot:${BOT}:digest`, BOT],
      ["bot:chatless:sweep", "bot-chatless"],
    ]) {
      yield* sql`
        INSERT INTO bot_schedule_links (scheduled_task_id, bot_id, updated_at)
        VALUES (${taskId}, ${botId}, ${at(1)})
      `;
    }
    yield* sql`
      INSERT INTO bot_router_cursor (key, last_sequence, updated_at)
      VALUES ('orchestration-events', 999, ${at(1)})
    `;
  }).pipe(
    Effect.provide(BotDatabase.layer({ filename: path.join(userdata, "bots.sqlite") }), {
      local: true,
    }),
  );
  return { home, userdata, scratchFolder };
});

/** A T3 home with the same repo under another project id. */
const makeTargetHome = Effect.fn("test.makeTargetHome")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = path.join(root, "t3-home");
  const userdata = path.join(home, "userdata");
  yield* fs.makeDirectory(userdata, { recursive: true });
  yield* fs.writeFileString(path.join(userdata, "environment-id"), TARGET_ENV);
  yield* addProject(1, "t3-repo", "App", REPO_ROOT).pipe(
    Effect.provide(storeLayer(path.join(userdata, "statev2.sqlite")), { local: true }),
  );
  return { home, userdata };
});

const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* Command.runWith(cli, { version: "0.0.0" })(args);
    const printed = (yield* TestConsole.logLines).map(String);
    return JSON.parse(printed.join("\n")) as {
      readonly counts: Record<string, unknown>;
      readonly environment: { readonly unmapped: ReadonlyArray<{ readonly id: string }> };
      readonly modeChanges: ReadonlyArray<{ readonly id: string }>;
      readonly needsOwnerDecision: ReadonlyArray<{ readonly id: string }>;
      readonly mainChatModes: ReadonlyArray<{ readonly threadId: string; readonly to: string }>;
      readonly routinesTurnedOff: ReadonlyArray<string>;
      readonly result?: {
        readonly written: Record<string, number>;
        readonly failed: ReadonlyArray<unknown>;
      };
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        Layer.fresh(TestConsole.layer),
      ),
    ),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer))(
  "r3-move-in",
  (it) => {
    it.effect("previews, moves an R3 home in once, and a rerun writes nothing", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "r3-move-in-test-" });
        const source = yield* makeR3Home(root);
        const target = yield* makeTargetHome(root);
        const args = [
          "r3-move-in",
          "--base-dir",
          target.home,
          "--from",
          source.userdata,
          "--env-map",
          `${MAC_OLD}=${MAC_NEW}`,
          "--json",
        ];

        const preview = yield* runCli(args);
        assert.deepStrictEqual(preview.counts.threads, "7 import");
        assert.deepStrictEqual(preview.counts.projects, "1 join, 1 create");
        assert.deepStrictEqual(preview.counts.settledOnArrival, 2);
        assert.deepStrictEqual(preview.counts.retiredInboxItems, 2);
        assert.deepStrictEqual(preview.counts.retiredHandoffs, 0);
        assert.deepStrictEqual(preview.counts.scratchFolders, 1);
        assert.deepStrictEqual(
          preview.environment.unmapped.map(({ id }) => id),
          [STRANGER],
        );
        assert.deepStrictEqual(
          preview.modeChanges.map(({ id }) => id),
          [`hatch:${BOT}:health`],
        );
        assert.deepStrictEqual(
          preview.needsOwnerDecision.map(({ id }) => id).toSorted(),
          [BOT, `bot:${BOT}:digest`, "bot-picky", "bot-quiet"].toSorted(),
        );
        // Main chats R3 left in full-access take their bot's auto; the user changed Picky's.
        assert.deepStrictEqual(
          preview.mainChatModes.map(({ threadId, to }) => [threadId, to]),
          [
            ["thread-main", "auto"],
            ["thread-quiet-main", "auto"],
          ],
        );
        assert.deepStrictEqual(preview.routinesTurnedOff, [
          "bot:chatless:sweep (bot:chatless:sweep)",
        ]);
        // A dry run leaves the target as it was.
        assert.isFalse(yield* fs.exists(path.join(target.userdata, "bots.sqlite")));

        const applied = yield* runCli([...args, "--apply", "--full-access", "@helper"]);
        assert.deepStrictEqual(applied.result?.failed, []);
        assert.deepStrictEqual(applied.result?.written, {
          project: 1,
          thread: 7,
          bot: 4,
          schedule: 3,
          botRows: 0,
          memoryFiles: 2,
          attachments: 0,
        });

        yield* Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const records = (id: string) =>
            projections.getThreadRecords(ThreadId.make(id), ["messages", "subagents", "turnItems"]);
          const main = yield* records("thread-main");
          assert.strictEqual(main.thread.projectId, "t3-repo");
          assert.deepStrictEqual(main.thread.delegatedFrom, {
            environmentId: MAC_NEW,
            threadId: "mac-thread",
            title: "Mac main",
          });
          const stateSql = yield* SqlClient.SqlClient;
          assert.lengthOf(
            yield* stateSql`
            SELECT 1 FROM orchestration_v2_projection_threads
            WHERE json_extract(payload_json, '$.managedByBotId') IS NOT NULL
          `,
            0,
          );
          assert.isNull(main.thread.settledAt);
          assert.deepStrictEqual(
            main.messages.map((message) => message.text),
            [`See t3-thread://v2/${TARGET_ENV}/thread-child/ and t3-thread://v2/${STRANGER}/far/`],
          );
          // The notice is not a reply, so the moved history keeps its last answer.
          const last = main.turnItems.at(-1);
          assert.deepStrictEqual(
            last?.type === "system_notice" ? [last.message, last.level, last.runId] : last?.type,
            [MOVED_IN_NOTICE, "info", null],
          );
          assert.deepStrictEqual(
            main.subagents.map((subagent): ReadonlyArray<string | null> => [
              subagent.id,
              subagent.childThreadId,
            ]),
            [["node:subagent-1", "thread-child"]],
          );
          const child = yield* records("thread-child");
          assert.deepStrictEqual(child.thread.lineage.parentThreadId, "thread-main");
          assert.deepStrictEqual(child.thread.forkedFrom, {
            type: "node",
            nodeId: NodeId.make("node:subagent-1"),
          });
          assert.isNotNull(child.thread.settledAt);
          assert.isNotNull((yield* records("thread-routine")).thread.settledAt);
          const archived = yield* records("thread-archived");
          assert.isNotNull(archived.thread.archivedAt);
          assert.isNull(archived.thread.settledAt);
          const scratch = yield* records("thread-scratch");
          assert.strictEqual(
            scratch.thread.worktreePath,
            path.join(target.home, "scratch", "2026-11-30-notes"),
          );
          const sql = yield* SqlClient.SqlClient;
          const tasks = yield* sql<{
            readonly task_id: string;
            readonly project_id: string;
            readonly thread_id: string | null;
            readonly thread_mode: string;
            readonly runtime_mode: string;
            readonly prompt: string;
          }>`
          SELECT task_id, project_id, thread_id, thread_mode, runtime_mode, prompt
          FROM scheduled_tasks ORDER BY task_id
        `;
          // The bot's routines post into its main chat.
          assert.deepStrictEqual(
            tasks
              .filter((task) => task.task_id !== "bot:chatless:sweep")
              .map((task) => [
                task.task_id,
                task.project_id,
                task.thread_id,
                task.thread_mode,
                task.runtime_mode,
              ]),
            [
              [`bot:${BOT}:digest`, "t3-repo", "thread-main", "fresh_session", "auto"],
              [`hatch:${BOT}:health`, "t3-repo", "thread-main", "fresh_session", "full-access"],
            ],
          );
          assert.include(tasks[0]!.prompt, TARGET_ENV);
          // With no main chat to post into, the chatless bot's routine arrives turned off.
          assert.deepStrictEqual(
            yield* sql`SELECT task_id, enabled, thread_id FROM scheduled_tasks WHERE task_id = 'bot:chatless:sweep'`,
            [{ task_id: "bot:chatless:sweep", enabled: 0, thread_id: null }],
          );
          assert.strictEqual(main.thread.runtimeMode, "full-access");
          assert.strictEqual((yield* records("thread-quiet-main")).thread.runtimeMode, "auto");
          assert.strictEqual(
            (yield* records("thread-picky-main")).thread.runtimeMode,
            "approval-required",
          );
        }).pipe(
          Effect.provide(storeLayer(path.join(target.userdata, "statev2.sqlite")), { local: true }),
        );
        assert.strictEqual(
          yield* fs.readFileString(
            path.join(target.home, "scratch", "2026-11-30-notes", "notes.md"),
          ),
          "scratch notes",
        );
        assert.strictEqual(
          yield* fs.readFileString(path.join(target.userdata, "bots", BOT, "MEMORY.md")),
          `Main chat: t3-thread://v2/${TARGET_ENV}/thread-main/ on this machine; Mac env ${MAC_NEW}.`,
        );
        yield* Effect.gen(function* () {
          const sql = yield* BotDatabase.BotDatabase;
          const [bot] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM bots WHERE id = ${BOT}
        `;
          const payload = JSON.parse(bot!.payload_json) as Record<string, unknown>;
          assert.strictEqual(payload.memoryRoot, path.join(target.userdata, "bots", BOT));
          assert.isUndefined(payload.vaultPath);
          assert.deepStrictEqual(payload.assignedProjectIds, ["t3-repo"]);
          assert.strictEqual(payload.defaultRuntimeMode, "full-access");
          // R3's cursor stays behind; the delegate-only step is done, by the move-in itself.
          assert.deepStrictEqual(yield* sql`SELECT key FROM bot_router_cursor`, [
            { key: "step:r3:delegate-only-bots" },
          ]);
          // The inbox and routine links are retired: nothing recreates them in the target.
          assert.lengthOf(
            yield* sql`
            SELECT 1 FROM sqlite_schema
            WHERE name IN ('bot_inbox_items', 'bot_handoffs', 'bot_schedule_links')
          `,
            0,
          );
        }).pipe(
          Effect.provide(
            BotDatabase.layer({ filename: path.join(target.userdata, "bots.sqlite") }),
            {
              local: true,
            },
          ),
        );

        const rerun = yield* runCli([...args, "--apply", "--full-access", "@helper"]);
        assert.deepStrictEqual(rerun.counts.threads, "7 done");
        assert.deepStrictEqual(rerun.counts.bots, "4 done");
        assert.deepStrictEqual(rerun.counts.schedules, "3 done");
        assert.deepStrictEqual(rerun.result?.written, {
          project: 0,
          thread: 0,
          bot: 0,
          schedule: 0,
          botRows: 0,
          memoryFiles: 0,
          attachments: 0,
        });
        assert.deepStrictEqual(
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
          `;
          }).pipe(
            Effect.provide(storeLayer(path.join(target.userdata, "statev2.sqlite")), {
              local: true,
            }),
          ),
          [{ count: 7 }],
        );
      }).pipe(Effect.scoped),
    );

    it.effect("moves in an R3 home whose delegate-only step already ran", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "r3-move-in-after-b-" });
        const source = yield* makeR3Home(root);
        const target = yield* makeTargetHome(root);
        // What the bot step does on a running R3: routines bound, links and inbox retired.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
          UPDATE scheduled_tasks SET thread_id = 'thread-main', thread_mode = 'fresh_session'
          WHERE task_id IN (${`hatch:${BOT}:health`}, ${`bot:${BOT}:digest`})
        `;
          yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = 'bot:chatless:sweep'`;
        }).pipe(
          Effect.provide(storeLayer(path.join(source.userdata, "statev2.sqlite")), { local: true }),
        );
        yield* Effect.gen(function* () {
          const sql = yield* BotDatabase.BotDatabase;
          yield* sql`DROP TABLE bot_inbox_items`;
          yield* sql`DROP TABLE bot_schedule_links`;
          yield* sql`DROP TABLE IF EXISTS bot_handoffs`;
        }).pipe(
          Effect.provide(
            BotDatabase.layer({ filename: path.join(source.userdata, "bots.sqlite") }),
            {
              local: true,
            },
          ),
        );

        const applied = yield* runCli([
          "r3-move-in",
          "--base-dir",
          target.home,
          "--from",
          source.userdata,
          "--env-map",
          `${MAC_OLD}=${MAC_NEW}`,
          "--apply",
          "--json",
        ]);
        assert.deepStrictEqual(applied.result?.failed, []);
        assert.deepStrictEqual(applied.counts.retiredInboxItems, 0);
        assert.deepStrictEqual(applied.routinesTurnedOff, []);
        const tasks = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{
            readonly task_id: string;
            readonly thread_id: string | null;
            readonly enabled: number;
          }>`
          SELECT task_id, thread_id, enabled FROM scheduled_tasks ORDER BY task_id
        `;
        }).pipe(
          Effect.provide(storeLayer(path.join(target.userdata, "statev2.sqlite")), { local: true }),
        );
        assert.deepStrictEqual(tasks, [
          { task_id: `bot:${BOT}:digest`, thread_id: "thread-main", enabled: 1 },
          { task_id: "bot:chatless:sweep", thread_id: null, enabled: 0 },
          { task_id: `hatch:${BOT}:health`, thread_id: "thread-main", enabled: 1 },
        ]);
      }).pipe(Effect.scoped),
    );
  },
);
