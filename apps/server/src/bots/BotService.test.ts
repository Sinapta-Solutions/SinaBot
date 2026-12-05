import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  type ThreadId as ThreadIdType,
  ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  ScheduledTaskId,
  ScheduledTaskError,
  type ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as BotDatabase from "./BotDatabase.ts";
import type { BotFactoryCaller } from "./BotFactoryPolicy.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import { hatchRetiredPromptHashes, hatchTemplate } from "./BotHatch.ts";

it.effect("stores animated avatars separately and preserves them until explicitly removed", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const animatedWebp =
        "UklGRrwAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAD/////AABBTk1GRAAAAAAAAAAAAAcAAAcAAJYAAAJWUDggLAAAAJABAJ0BKggACAACADQloAJ0ugADmAD++ZNv/5Af/5Af/5Af/yA/4hd7IDAAQU5NRkQAAAAAAAAAAAAHAAAHAACWAAAAVlA4ICwAAADUAQCdASoIAAgAAAA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/5sCua5+agAAA==";
      const bot = yield* service.create({ name: "Avatar test", avatarImage: animatedWebp });
      const hash = bot.avatar.imageHash;
      assert.isDefined(hash);
      assert.notInclude(JSON.stringify(yield* service.listSummaries()), animatedWebp);
      assert.equal(yield* service.getAvatarImage(bot.id, hash!), animatedWebp);

      const failure = yield* Effect.flip(
        service.update({ id: bot.id, avatarImage: "bm90IGFuIGltYWdl" }),
      );
      assert.equal(failure._tag, "BotOperationError");
      const edited = yield* service.update({ id: bot.id, title: "Existing avatar kept" });
      assert.equal(edited.avatar.imageHash, hash);
      assert.equal(yield* service.getAvatarImage(bot.id, hash!), animatedWebp);

      const cleared = yield* service.update({ id: bot.id, avatarImage: null });
      assert.isUndefined(cleared.avatar.imageHash);
      assert.isNull(yield* service.getAvatarImage(bot.id, hash!));
    }),
  ),
);

it.effect("sets a vault for future bots without moving existing bots", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vault = yield* fs.makeTempDirectoryScoped({ prefix: "sinabot-default-vault-" });
      const local = yield* service.create({ name: "Local bot" });
      const invalid = yield* Effect.flip(
        service.updateSettings({ defaultModelSelection: null, defaultVaultPath: vault }),
      );
      assert.equal(invalid._tag, "BotOperationError");

      yield* fs.makeDirectory(path.join(vault, ".obsidian"));
      const realVault = yield* fs.realPath(vault);
      yield* service.updateSettings({ defaultModelSelection: null, defaultVaultPath: vault });
      yield* service.updateSettings({ defaultModelSelection: null });
      assert.equal((yield* service.getSettings).defaultVaultPath, realVault);
      const botFolder = path.join(vault, "SinaBot");
      assert.isFalse(yield* fs.exists(botFolder));

      yield* fs.writeFileString(botFolder, "Existing file");
      const blocked = yield* Effect.flip(service.create({ name: "Blocked bot" }));
      assert.equal(blocked._tag, "BotOperationError");
      assert.equal(yield* fs.readFileString(botFolder), "Existing file");
      assert.lengthOf(yield* service.list(), 1);
      yield* fs.remove(botFolder);

      const bot = yield* service.create({ name: "Vault bot", rolePrompt: "Vault identity" });
      assert.equal(bot.memoryRoot, path.join(realVault, "SinaBot", bot.id));
      assert.equal((yield* service.get({ id: bot.id }))?.vaultPath, realVault);
      assert.equal(
        yield* fs.readFileString(path.join(bot.memoryRoot, "IDENTITY.md")),
        "Vault identity",
      );
      assert.equal(yield* fs.readFileString(path.join(bot.memoryRoot, "MEMORY.md")), "");
      assert.equal((yield* service.get({ id: local.id }))?.memoryRoot, local.memoryRoot);

      yield* fs.remove(path.join(vault, ".obsidian"));
      const unavailable = yield* Effect.flip(service.create({ name: "Unavailable vault bot" }));
      assert.equal(unavailable._tag, "BotOperationError");
      assert.lengthOf(yield* service.list(), 2);

      yield* service.updateSettings({ defaultVaultPath: null });
      const next = yield* service.create({ name: "Next local bot" });
      assert.isUndefined(next.vaultPath);
      assert.equal((yield* service.get({ id: bot.id }))?.memoryRoot, bot.memoryRoot);
    }),
  ),
);

it.effect(
  "moves bot files to a vault and back without replacing an independently edited copy",
  () =>
    withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vault = yield* fs.makeTempDirectoryScoped({ prefix: "sinabot-vault-" });
        yield* fs.makeDirectory(path.join(vault, ".obsidian"));
        const bot = yield* service.create({ name: "Fixture bot", rolePrompt: "Fixture identity" });
        const other = yield* service.create({ name: "Other fixture" });
        yield* memory.writeFile(bot, { relativePath: "MEMORY.md", content: "Fixture memory" });
        yield* memory.writeFile(bot, { relativePath: "topics/test.md", content: "Fixture topic" });
        yield* memory.savePlaybook(bot, {
          slug: "test",
          title: "Fixture",
          content: "Fixture plan",
        });
        const initial = (yield* memory.listFiles(bot)).map(({ relativePath, content }) => ({
          relativePath,
          content,
        }));

        const invalid = yield* Effect.flip(
          service.update({ id: bot.id, vaultPath: path.join(vault, "missing") }),
        );
        assert.equal(invalid._tag, "BotOperationError");
        assert.isFalse(yield* fs.exists(path.join(vault, "SinaBot")));

        const moved = yield* service.update({
          id: bot.id,
          vaultPath: vault,
          name: "Renamed fixture",
        });
        const active = path.join(yield* fs.realPath(vault), "SinaBot", bot.id);
        assert.equal(moved.memoryRoot, active);
        assert.equal((yield* service.get({ id: bot.id }))?.memoryRoot, active);
        assert.equal((yield* service.get({ id: other.id }))?.memoryRoot, other.memoryRoot);
        assert.deepEqual(
          (yield* memory.listFiles(moved)).map(({ relativePath, content }) => ({
            relativePath,
            content,
          })),
          initial,
        );

        yield* fs.writeFileString(path.join(active, "IDENTITY.md"), "Edited in Obsidian");
        assert.include(yield* memory.buildBotPromptContext(moved), "Edited in Obsidian");
        const staleWrite = yield* Effect.flip(
          memory.writeFile(bot, { relativePath: "MEMORY.md", content: "stale write" }),
        );
        assert.equal(staleWrite._tag, "BotMemoryPathError");
        const localMemory = path.join(bot.memoryRoot, "MEMORY.md");
        yield* fs.writeFileString(localMemory, "Independent local edit");
        const conflict = yield* Effect.flip(service.update({ id: bot.id, vaultPath: null }));
        assert.equal(conflict._tag, "BotOperationError");
        assert.equal(yield* fs.readFileString(localMemory), "Independent local edit");
        assert.equal((yield* service.get({ id: bot.id }))?.memoryRoot, active);

        yield* fs.writeFileString(localMemory, "Fixture memory");
        const hiddenVault = `${vault}-offline`;
        yield* Effect.acquireUseRelease(
          fs.rename(vault, hiddenVault),
          () =>
            Effect.gen(function* () {
              const unavailable = yield* Effect.flip(
                service.update({ id: bot.id, vaultPath: null }),
              );
              assert.equal(unavailable._tag, "BotOperationError");
              assert.equal((yield* service.get({ id: bot.id }))?.memoryRoot, active);
              assert.isTrue((yield* service.getSummary({ id: bot.id }))?.vaultUnavailable);
            }),
          () => fs.rename(hiddenVault, vault).pipe(Effect.orDie),
        );

        const local = yield* service.update({ id: bot.id, vaultPath: null });
        assert.equal(local.memoryRoot, bot.memoryRoot);
        assert.isUndefined((yield* service.getSummary({ id: bot.id }))?.vaultUnavailable);
        assert.equal(
          yield* fs.readFileString(path.join(local.memoryRoot, "IDENTITY.md")),
          "Edited in Obsidian",
        );
        assert.equal(
          yield* fs.readFileString(path.join(active, "IDENTITY.md")),
          "Edited in Obsidian",
        );
        assert.equal((yield* memory.listPlaybooks(local))[0]?.content, "Fixture plan");
      }),
    ),
);

const at = "2026-01-01T00:00:00.000Z";
const threadId = (value: string) => ThreadId.make(`thread:${value}`);
const projectId = ProjectId.make("project:one");
const factoryCaller: BotFactoryCaller = {
  threadId: threadId("designer"),
  threadTitle: "Design a bot",
  existingProjectIds: new Set([projectId]),
  runtimeMode: "approval-required",
};

const withService = <A, E, R>(
  use: Effect.Effect<
    A,
    E,
    | BotService.BotService
    | BotStore.BotStore
    | BotMemoryService.BotMemoryService
    | ServerConfig.ServerConfig
    | R
  >,
  threads: Layer.Layer<never> = Layer.empty,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-service-" });
    const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platformLayer));
    const storeLayer = BotStore.layer.pipe(
      Layer.provide(BotDatabase.layerConfig),
      Layer.provide(configLayer),
    );
    const serviceLayer = BotService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(storeLayer, memoryLayer, configLayer)),
      Layer.provide(threads),
    );
    return yield* Effect.provide(use, serviceLayer);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

it.effect("creates bots with normalized unique handles and synced identity memory", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const config = yield* ServerConfig.ServerConfig;
      const created = yield* service.create({
        name: "Research Bot",
        title: "Lead researcher",
        description: "Finds things out",
        rolePrompt: "Be careful.",
      });
      assert.equal(created.handle, "research-bot");
      assert.equal(created.avatar.kind, "monogram");
      assert.isTrue(created.memoryRoot.startsWith(config.stateDir));
      assert.equal((yield* memory.readFile(created, "IDENTITY.md"))?.content, "Be careful.");
      assert.equal((yield* memory.readFile(created, "MEMORY.md"))?.content, "");
      assert.isFalse(yield* memory.identityDrift(created));

      const second = yield* service.create({ name: "Research Bot" });
      assert.equal(second.handle, "research-bot-2");

      const updated = yield* service.update({
        id: created.id,
        title: null,
        description: null,
        rolePrompt: "Be very careful.",
      });
      assert.isUndefined(updated.title);
      assert.isUndefined(updated.description);
      assert.notEqual(updated.identityHash, created.identityHash);
      assert.equal((yield* memory.readFile(created, "IDENTITY.md"))?.content, "Be very careful.");
      assert.isFalse(yield* memory.identityDrift(updated));

      const withThread = yield* service.setMainThreadId({
        id: created.id,
        threadId: threadId("main"),
      });
      assert.equal(withThread.mainThreadId, threadId("main"));
    }),
  ),
);

/** Thread management over a map of shells, recording the commands bots dispatch. */
const fakeThreads = (titles: Record<string, string>) => {
  const shells = new Map(
    Object.entries(titles).map(([id, title]) => [
      threadId(id),
      {
        id: threadId(id),
        title,
        pinnedAt: null as string | null,
        runtimeMode: "auto" as RuntimeMode,
        deletedAt: null,
        archivedAt: null,
        activeRunId: null as string | null,
      },
    ]),
  );
  type Command = {
    readonly type: string;
    readonly threadId: ThreadId;
    title?: string;
    runtimeMode?: RuntimeMode;
  };
  const commands: Array<Command> = [];
  const layer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (id) => Effect.succeed((shells.get(id) ?? null) as never),
    dispatch: ((command: Command) => {
      commands.push(command);
      const shell = shells.get(command.threadId);
      if (shell !== undefined && command.runtimeMode !== undefined) {
        shell.runtimeMode = command.runtimeMode;
      }
      if (shell !== undefined && command.type === "thread.pin") shell.pinnedAt = at;
      if (shell !== undefined && command.type === "thread.unpin") shell.pinnedAt = null;
      if (shell !== undefined && command.title !== undefined) shell.title = command.title;
      return Effect.succeed({ sequence: commands.length } as never);
    }) as never,
  });
  return { shells, commands, layer };
};

/** Routines as the bot service sees them: each posts into a thread, on or paused. */
const fakeTasks = (
  tasks: ReadonlyArray<{
    readonly id: string;
    readonly threadId: string;
    readonly schedule?: { readonly type: "once"; readonly runAt: string };
  }>,
) => {
  const enabled = new Map(tasks.map(({ id }) => [id, true]));
  // Routines the scheduler refuses to turn on, as it does a policy-blocked webhook.
  const refused = new Set<string>();
  const modes = new Map<string, RuntimeMode>(tasks.map(({ id }) => [id, "auto"]));
  const upserts: Array<ScheduledTaskUpsertInput> = [];
  const layer = Layer.mock(ScheduledTaskService.ScheduledTaskService)({
    list: () =>
      Effect.sync(() => ({
        tasks: tasks.map((task) => ({
          schedule: { type: "daily", time: "09:00" },
          ...task,
          enabled: enabled.get(task.id)!,
          runtimeMode: modes.get(task.id)!,
          createdBy: "agent",
          creationSource: "mcp",
        })),
      })) as never,
    setEnabled: (input) =>
      input.enabled && refused.has(input.id)
        ? Effect.fail(new ScheduledTaskError({ message: "Blocked by policy." }))
        : Effect.sync(() => {
            enabled.set(input.id, input.enabled);
            return {} as never;
          }),
    upsert: (input) =>
      Effect.sync(() => {
        upserts.push(input);
        enabled.set(input.id!, input.enabled);
        modes.set(input.id!, input.runtimeMode);
        return {} as never;
      }),
  });
  return { enabled, modes, upserts, refused, layer };
};

it.effect("pins a bot's main chat when it is set, and never re-pins one the user unpinned", () => {
  const threads = fakeThreads({ main: "Pinner" });
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const bot = yield* service.create({ name: "Pinner" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
      assert.deepEqual(
        threads.commands.map(({ type }) => type),
        ["thread.pin"],
      );
      threads.shells.get(threadId("main"))!.pinnedAt = null;
      yield* service.update({ id: bot.id, title: "Still a bot" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
      assert.equal(threads.commands.length, 1);
    }),
    threads.layer,
  );
});

it.effect("pins and retitles existing bots' main chats once", () => {
  const threads = fakeThreads({});
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const bot = yield* service.create({ name: "Scout" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("legacy") });
      assert.deepEqual(threads.commands, []);
      threads.shells.set(threadId("legacy"), {
        id: threadId("legacy"),
        title: "Scout main",
        pinnedAt: null,
        runtimeMode: "auto",
        deletedAt: null,
        archivedAt: null,
        activeRunId: null,
      });

      yield* service.pinMainThreadsOnce;
      assert.deepEqual(
        threads.commands.map(({ type }) => type),
        ["thread.pin", "thread.metadata.update"],
      );
      assert.equal(threads.shells.get(threadId("legacy"))?.title, "Scout");

      threads.shells.get(threadId("legacy"))!.pinnedAt = null;
      yield* service.pinMainThreadsOnce;
      assert.equal(threads.commands.length, 2);
    }),
    threads.layer,
  );
});

it.effect("moves R3's bot-tagged work, routines and main chat modes over once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-delegate-only-" });
    const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platformLayer));
    const databaseLayer = BotDatabase.layerConfig.pipe(Layer.provideMerge(configLayer));
    const storeLayer = BotStore.layer.pipe(Layer.provideMerge(databaseLayer));

    const shell = (id: string, fields: Record<string, unknown> = {}) => ({
      id: threadId(id),
      projectId,
      title: id,
      deletedAt: null,
      archivedAt: null,
      settledOverride: null,
      activeRunId: null,
      status: "idle",
      activityRunStatus: null,
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
      ...fields,
    });
    const shells = new Map(
      [
        shell("main", { runtimeMode: "full-access" }),
        shell("picky-main", { runtimeMode: "approval-required" }),
        shell("finished"),
        shell("running", { activeRunId: "run:live", status: "running" }),
        shell("already-settled", { settledOverride: "settled" }),
      ].map((entry) => [entry.id as string, entry]),
    );
    const settled: Array<string> = [];
    const modes: Array<readonly [string, string]> = [];
    const threadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed((shells.get(id) ?? null) as never),
      dispatch: ((command: { type: string; threadId: string; runtimeMode?: string }) => {
        if (command.type === "thread.runtime-mode.set") {
          modes.push([command.threadId, command.runtimeMode!]);
        }
        return Effect.succeed({ sequence: 0 });
      }) as never,
      settleThread: (input) =>
        Effect.sync(() => {
          settled.push(input.threadId);
          return { sequence: settled.length };
        }),
    });
    const routine = {
      id: ScheduledTaskId.make("task:linked"),
      title: "Daily check",
      prompt: "Check the build.",
      enabled: true,
      schedule: { type: "interval", everyMinutes: 60 },
      projectId,
      threadId: null,
      threadMode: "new_thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
    };
    const orphan = { ...routine, id: ScheduledTaskId.make("task:orphan"), title: "Lost check" };
    const upserts: Array<Record<string, unknown>> = [];
    const disabled: Array<string> = [];
    const tasksLayer = Layer.mock(ScheduledTaskService.ScheduledTaskService)({
      list: () => Effect.succeed({ tasks: [routine, orphan] } as never),
      setEnabled: (input) =>
        Effect.sync(() => {
          disabled.push(input.id);
          return {} as never;
        }),
      upsert: (input) =>
        Effect.sync(() => {
          upserts.push(input as never);
          return {} as never;
        }),
    });
    const stateLayer = NodeSqliteClient.layer({ filename: ":memory:" });

    yield* Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const botsSql = yield* BotDatabase.BotDatabase;
      const stateSql = yield* SqlClient.SqlClient;
      const bot = yield* service.create({ name: "Scout", defaultRuntimeMode: "auto" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
      const picky = yield* service.create({ name: "Picky", defaultRuntimeMode: "auto" });
      yield* service.setMainThreadId({ id: picky.id, threadId: threadId("picky-main") });
      const chatless = yield* service.create({ name: "Chatless" });

      yield* botsSql`CREATE TABLE bot_schedule_links (scheduled_task_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, updated_at TEXT NOT NULL)`;
      yield* botsSql`CREATE TABLE bot_inbox_items (id TEXT PRIMARY KEY)`;
      yield* botsSql`INSERT INTO bot_schedule_links VALUES (${routine.id}, ${bot.id}, ${at})`;
      yield* botsSql`INSERT INTO bot_schedule_links VALUES (${orphan.id}, ${chatless.id}, ${at})`;
      // The user moved Picky's main chat to approval-required themselves.
      yield* stateSql`CREATE TABLE orchestration_events (aggregate_kind TEXT NOT NULL, stream_id TEXT NOT NULL, event_type TEXT NOT NULL)`;
      yield* stateSql`INSERT INTO orchestration_events VALUES ('thread', ${threadId("picky-main")}, 'thread.runtime-mode-updated')`;
      yield* stateSql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT, archived_at TEXT, payload_json TEXT NOT NULL)`;
      for (const [id, payload] of [
        ["main", { managedByBotId: bot.id }],
        ["finished", { managedByBotId: bot.id }],
        ["running", { managedByLinkedBot: { botId: "remote" } }],
        ["already-settled", { managedByBotId: bot.id }],
        ["untagged", {}],
      ] as const) {
        yield* stateSql`INSERT INTO orchestration_v2_projection_threads VALUES (${threadId(id)}, NULL, NULL, ${JSON.stringify(payload)})`;
      }

      yield* service.moveToDelegateOnlyOnce;
      // The routine now posts a fresh session into the bot's main chat.
      assert.deepInclude(upserts[0], {
        id: routine.id,
        requireExisting: true,
        threadId: threadId("main"),
        threadMode: "fresh_session",
        runtimeMode: "approval-required",
      });
      assert.equal(upserts.length, 1);
      // A routine whose bot has no main chat is turned off rather than left unowned.
      assert.deepEqual(disabled, [orphan.id]);
      // Finished work is settled; the main chat and live work stay as they are.
      assert.deepEqual(settled, [threadId("finished")]);
      // The main chat R3 left in full-access takes its bot's mode; the user's own choice stays.
      assert.deepEqual(modes, [[threadId("main"), "auto"]]);
      const left = yield* botsSql<{ readonly name: string }>`
        SELECT name FROM sqlite_schema WHERE name IN ('bot_schedule_links', 'bot_inbox_items')
      `;
      assert.deepEqual(left, []);

      yield* service.moveToDelegateOnlyOnce;
      assert.equal(upserts.length, 1);
      assert.equal(disabled.length, 1);
      assert.equal(settled.length, 1);
      assert.equal(modes.length, 1);
    }).pipe(
      Effect.provide(
        BotService.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              storeLayer,
              BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer)),
              configLayer,
              stateLayer,
            ),
          ),
          Layer.provide(Layer.mergeAll(threadsLayer, tasksLayer)),
        ),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.effect(
  "retitles an archived bot's main chat without pinning it, and a rename follows either title",
  () => {
    const threads = fakeThreads({});
    return withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const shelved = yield* service.create({ name: "Shelved" });
        yield* service.setMainThreadId({ id: shelved.id, threadId: threadId("shelved") });
        yield* service.archive(shelved.id);
        const renamed = yield* service.create({ name: "Old Name" });
        yield* service.setMainThreadId({ id: renamed.id, threadId: threadId("renamed") });
        for (const [id, title] of [
          ["shelved", "Shelved main"],
          ["renamed", "Old Name main"],
        ] as const) {
          threads.shells.set(threadId(id), {
            id: threadId(id),
            title,
            pinnedAt: null,
            runtimeMode: "auto",
            deletedAt: null,
            archivedAt: null,
            activeRunId: null,
          });
        }

        // A rename before the one-time step still finds the main chat by its old " main" title.
        yield* service.update({ id: renamed.id, name: "New Name" });
        assert.equal(threads.shells.get(threadId("renamed"))?.title, "New Name");

        yield* service.pinMainThreadsOnce;
        assert.equal(threads.shells.get(threadId("shelved"))?.title, "Shelved");
        // The sidebar's bot tree leaves archived bots out, so a pin would show it on its own.
        assert.isNull(threads.shells.get(threadId("shelved"))?.pinnedAt);
        assert.isNotNull(threads.shells.get(threadId("renamed"))?.pinnedAt);

        yield* service.archive(shelved.id, false);
        assert.isNotNull(threads.shells.get(threadId("shelved"))?.pinnedAt);
      }),
      threads.layer,
    );
  },
);

it.effect(
  "archiving unpins the main chat and pauses its routines; restoring resumes only those",
  () => {
    const threads = fakeThreads({ main: "Keeper", other: "Someone else" });
    const tasks = fakeTasks([
      { id: "task:daily", threadId: threadId("main") },
      { id: "task:weekly", threadId: threadId("main") },
      { id: "task:paused-by-user", threadId: threadId("main") },
      { id: "task:elsewhere", threadId: threadId("other") },
    ]);
    return withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const bot = yield* service.create({ name: "Keeper" });
        yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
        tasks.enabled.set("task:paused-by-user", false);

        for (const [archive, restore] of [
          [() => service.archive(bot.id), () => service.archive(bot.id, false)],
          [
            () => service.update({ id: bot.id, archived: true }),
            () => service.update({ id: bot.id, archived: false }),
          ],
        ] as const) {
          yield* archive();
          assert.isNull(threads.shells.get(threadId("main"))?.pinnedAt);
          assert.deepEqual(Object.fromEntries(tasks.enabled), {
            "task:daily": false,
            "task:weekly": false,
            "task:paused-by-user": false,
            "task:elsewhere": true,
          });

          yield* restore();
          assert.isNotNull(threads.shells.get(threadId("main"))?.pinnedAt);
          assert.deepEqual(Object.fromEntries(tasks.enabled), {
            "task:daily": true,
            "task:weekly": true,
            "task:paused-by-user": false,
            "task:elsewhere": true,
          });
        }

        // An update that leaves the archive alone touches neither.
        yield* service.update({ id: bot.id, title: "Still here" });
        assert.equal(threads.commands.filter(({ type }) => type === "thread.unpin").length, 2);
      }),
      Layer.merge(threads.layer, tasks.layer),
    );
  },
);

it.effect("a bot's main chat and routines follow its mode, paused routines staying paused", () => {
  const threads = fakeThreads({ main: "Runner", other: "Someone else" });
  const tasks = fakeTasks([
    { id: "task:daily", threadId: threadId("main") },
    { id: "task:paused", threadId: threadId("main") },
    { id: "task:elsewhere", threadId: threadId("other") },
  ]);
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const bot = yield* service.create({ name: "Runner", defaultRuntimeMode: "auto" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
      tasks.enabled.set("task:paused", false);

      yield* service.update({ id: bot.id, defaultRuntimeMode: "full-access" });
      assert.equal(threads.shells.get(threadId("main"))?.runtimeMode, "full-access");
      assert.equal(threads.shells.get(threadId("other"))?.runtimeMode, "auto");
      assert.deepEqual(Object.fromEntries(tasks.modes), {
        "task:daily": "full-access",
        "task:paused": "full-access",
        "task:elsewhere": "auto",
      });
      assert.deepEqual(Object.fromEntries(tasks.enabled), {
        "task:daily": true,
        "task:paused": false,
        "task:elsewhere": true,
      });
      for (const upsert of tasks.upserts) {
        assert.isTrue(upsert.requireExisting);
        assert.equal(upsert.creationSource, "mcp");
      }

      // An update that leaves the mode alone moves nothing.
      tasks.modes.set("task:daily", "auto");
      yield* service.update({ id: bot.id, title: "Same mode" });
      assert.equal(tasks.modes.get("task:daily"), "auto");
      assert.lengthOf(tasks.upserts, 2);
    }),
    Layer.merge(threads.layer, tasks.layer),
  );
});

it.effect(
  "moves existing bots' routines to their bots' modes once, archived ones staying off",
  () => {
    const threads = fakeThreads({ main: "Sleeper" });
    const tasks = fakeTasks([{ id: "task:nightly", threadId: threadId("main") }]);
    return withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const bot = yield* service.create({ name: "Sleeper", defaultRuntimeMode: "full-access" });
        yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
        yield* service.archive(bot.id);
        assert.isFalse(tasks.enabled.get("task:nightly"));

        yield* service.matchRoutineModesOnce;
        assert.equal(tasks.modes.get("task:nightly"), "full-access");
        assert.isFalse(tasks.enabled.get("task:nightly"));

        // A mode the user picks for a routine later is theirs; the step doesn't run again.
        tasks.modes.set("task:nightly", "auto");
        yield* service.matchRoutineModesOnce;
        assert.equal(tasks.modes.get("task:nightly"), "auto");
      }),
      Layer.merge(threads.layer, tasks.layer),
    );
  },
);

it.effect("moves unarchived bots' main chats to their bots' modes once", () => {
  const threads = fakeThreads({ main: "Hunter", parked: "Parked", plain: "Plain" });
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const hunter = yield* service.create({ name: "Hunter", defaultRuntimeMode: "full-access" });
      yield* service.setMainThreadId({ id: hunter.id, threadId: threadId("main") });
      const parked = yield* service.create({ name: "Parked", defaultRuntimeMode: "full-access" });
      yield* service.setMainThreadId({ id: parked.id, threadId: threadId("parked") });
      yield* service.archive(parked.id);
      const plain = yield* service.create({ name: "Plain" });
      yield* service.setMainThreadId({ id: plain.id, threadId: threadId("plain") });
      assert.equal(threads.shells.get(threadId("main"))?.runtimeMode, "auto");

      yield* service.matchMainChatModesOnce;
      assert.equal(threads.shells.get(threadId("main"))?.runtimeMode, "full-access");
      assert.equal(threads.shells.get(threadId("parked"))?.runtimeMode, "auto");
      assert.equal(threads.shells.get(threadId("plain"))?.runtimeMode, "auto");

      // A mode the user picks for the main chat later is theirs; the step doesn't run again.
      threads.shells.get(threadId("main"))!.runtimeMode = "auto";
      yield* service.matchMainChatModesOnce;
      assert.equal(threads.shells.get(threadId("main"))?.runtimeMode, "auto");
    }),
    threads.layer,
  );
});

it.effect("unpins and pauses bots archived before archiving did, once", () => {
  const threads = fakeThreads({ main: "Old" });
  const tasks = fakeTasks([{ id: "task:nightly", threadId: threadId("main") }]);
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Old" });
      yield* service.setMainThreadId({ id: created.id, threadId: threadId("main") });
      // What an earlier build left: archived, its main chat pinned and its routine on.
      const bot = (yield* store.getBot(created.id))!;
      yield* store.updateBot({ ...bot, archivedAt: at });
      assert.isNotNull(threads.shells.get(threadId("main"))?.pinnedAt);

      yield* service.quietArchivedBotsOnce;
      assert.isNull(threads.shells.get(threadId("main"))?.pinnedAt);
      assert.isFalse(tasks.enabled.get("task:nightly"));

      // The user turns it back on while the bot stays archived; the step doesn't run again.
      tasks.enabled.set("task:nightly", true);
      yield* service.quietArchivedBotsOnce;
      assert.isTrue(tasks.enabled.get("task:nightly"));

      tasks.enabled.set("task:nightly", false);
      yield* service.archive(created.id, false);
      assert.isTrue(tasks.enabled.get("task:nightly"));
      assert.isNotNull(threads.shells.get(threadId("main"))?.pinnedAt);
    }),
    Layer.merge(threads.layer, tasks.layer),
  );
});

it.effect(
  "restores each routine archiving paused on its own, keeping what can't resume yet",
  () => {
    const threads = fakeThreads({ main: "Restorer" });
    const tasks = fakeTasks([
      { id: "task:a-blocked", threadId: threadId("main") },
      { id: "task:b-past", threadId: threadId("main"), schedule: { type: "once", runAt: at } },
      { id: "task:c-daily", threadId: threadId("main") },
    ]);
    return withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const store = yield* BotStore.BotStore;
        const bot = yield* service.create({ name: "Restorer" });
        yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
        yield* service.archive(bot.id);
        assert.deepEqual([...tasks.enabled.values()], [false, false, false]);

        tasks.refused.add("task:a-blocked");
        yield* TestClock.setTime(Date.parse(at) + 1);
        const restored = yield* service.archive(bot.id, false);
        assert.isNull(restored.archivedAt);
        assert.deepEqual(Object.fromEntries(tasks.enabled), {
          "task:a-blocked": false,
          "task:b-past": false,
          "task:c-daily": true,
        });
        // The refused routine keeps its record; the past one-time routine can never run again.
        assert.deepEqual(yield* store.listArchivePausedRoutines(bot.id), [
          ScheduledTaskId.make("task:a-blocked"),
        ]);

        tasks.refused.clear();
        yield* service.archive(bot.id);
        yield* service.archive(bot.id, false);
        assert.isTrue(tasks.enabled.get("task:a-blocked"));
        assert.isFalse(tasks.enabled.get("task:b-past"));
        assert.deepEqual(yield* store.listArchivePausedRoutines(bot.id), []);
      }),
      Layer.merge(threads.layer, tasks.layer),
    );
  },
);

it.effect("leaves a main chat's mode alone while a run is going, until a later start", () => {
  const threads = fakeThreads({ main: "Busy", idle: "Idle" });
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const busy = yield* service.create({ name: "Busy", defaultRuntimeMode: "auto" });
      yield* service.setMainThreadId({ id: busy.id, threadId: threadId("main") });
      const idle = yield* service.create({ name: "Idle", defaultRuntimeMode: "full-access" });
      yield* service.setMainThreadId({ id: idle.id, threadId: threadId("idle") });
      const main = threads.shells.get(threadId("main"))!;
      main.activeRunId = "run:live";

      // A mode change ends a turn the provider can't switch in place, so it waits.
      yield* service.update({ id: busy.id, defaultRuntimeMode: "full-access" });
      assert.equal(main.runtimeMode, "auto");

      // Each start retries until the run is over; other bots' chats move meanwhile.
      yield* service.matchMainChatModesOnce;
      assert.equal(main.runtimeMode, "auto");
      assert.equal(threads.shells.get(threadId("idle"))?.runtimeMode, "full-access");
      main.activeRunId = null;
      yield* service.matchMainChatModesOnce;
      assert.equal(main.runtimeMode, "full-access");

      // Done once every chat matched: a mode the user picks later is theirs.
      main.runtimeMode = "auto";
      yield* service.matchMainChatModesOnce;
      assert.equal(main.runtimeMode, "auto");
    }),
    threads.layer,
  );
});

it.effect(
  "preserves externally edited or deleted IDENTITY.md on unrelated updates while still syncing when rolePrompt is provided",
  () =>
    withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const created = yield* service.create({
          name: "Drift Bot",
          rolePrompt: "Original role.",
        });
        const identityPath = path.join(created.memoryRoot, "IDENTITY.md");

        // External edit with an aged mtime so BotMemoryService's identityHashCache caches the drift.
        yield* fs.writeFileString(identityPath, "Externally edited role.");
        yield* fs.utimes(identityPath, 1, 1);
        yield* TestClock.setTime(10_000);
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // Unrelated updates must leave IDENTITY.md untouched and identityDrift true.
        const withSkills = yield* service.update({
          id: created.id,
          skillNames: ["triage"],
          browserProfileId: "profile:1",
        });
        assert.equal(withSkills.rolePrompt, "Original role.");
        assert.equal(withSkills.identityHash, created.identityHash);
        assert.equal(
          (yield* memory.readFile(withSkills, "IDENTITY.md"))?.content,
          "Externally edited role.",
        );
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // Explicit Restore sends existing rolePrompt; it must overwrite IDENTITY.md and clear drift.
        const restored = yield* service.update({
          id: created.id,
          rolePrompt: withSkills.rolePrompt,
        });
        assert.equal((yield* memory.readFile(restored, "IDENTITY.md"))?.content, "Original role.");
        assert.isFalse((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // External delete: unrelated updates must not recreate IDENTITY.md or clear drift.
        yield* fs.remove(identityPath);
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);
        const renamed = yield* service.update({ id: created.id, name: "Drift Bot Renamed" });
        assert.isNull(yield* memory.readFile(renamed, "IDENTITY.md"));
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // Explicit Use file / rolePrompt change writes IDENTITY.md, updates hash, and clears cached drift.
        yield* fs.writeFileString(identityPath, "Adopted from disk.");
        yield* fs.utimes(identityPath, 1, 1);
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);
        const adopted = yield* service.update({
          id: created.id,
          rolePrompt: "Adopted from disk.",
        });
        assert.equal(adopted.rolePrompt, "Adopted from disk.");
        assert.notEqual(adopted.identityHash, created.identityHash);
        assert.equal(
          (yield* memory.readFile(adopted, "IDENTITY.md"))?.content,
          "Adopted from disk.",
        );
        assert.isFalse((yield* service.getSummary({ id: created.id }))?.identityDrift);
      }),
    ),
);

it.effect(
  "keeps provenance immutable and requires an explicit grant for a bot to use the factory",
  () =>
    withService(
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const parent = yield* bots.create({ name: "Designer" }, { caller: factoryCaller });
        assert.deepStrictEqual(parent.provenance, {
          kind: "thread",
          threadId: factoryCaller.threadId,
          threadTitle: factoryCaller.threadTitle,
          createdAt: parent.createdAt,
        });
        const botCaller = {
          ...factoryCaller,
          botId: parent.id,
          threadId: threadId("bot-designer"),
        };
        const createChild = bots.create({ name: "Scout" }, { caller: botCaller });
        assert.include((yield* Effect.flip(createChild)).message, "Can create bots grant");
        yield* bots.update({ id: parent.id, canCreateBots: true });
        const child = yield* createChild;
        assert.deepStrictEqual(child.provenance, {
          kind: "bot",
          botId: parent.id,
          handle: parent.handle,
          threadId: botCaller.threadId,
          threadTitle: botCaller.threadTitle,
          createdAt: child.createdAt,
        });
        assert.isFalse(child.canCreateBots);
        assert.include(
          (yield* Effect.flip(
            bots.create({ name: "Grandchild" }, { caller: { ...botCaller, botId: child.id } }),
          )).message,
          "Can create bots grant",
        );
        assert.include(
          (yield* Effect.flip(bots.update({ id: child.id, canCreateBots: true }, botCaller)))
            .message,
          "Only the Bots UI",
        );
        const childCaller = { ...botCaller, botId: child.id };
        const edited = yield* bots.update(
          {
            id: child.id,
            name: "Research Scout",
            handle: "research-scout",
            title: "Researcher",
            description: "Finds references",
            rolePrompt: "Check primary sources.",
            avatar: { kind: "monogram", value: "RS", color: "blue" },
            preferredModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5",
            },
          },
          childCaller,
        );
        assert.equal(edited.handle, "research-scout");
        assert.equal(edited.name, "Research Scout");
        assert.equal(edited.title, "Researcher");
        assert.equal(edited.description, "Finds references");
        assert.equal(edited.avatar.value, "RS");
        assert.equal(edited.preferredModelSelection?.model, "gpt-5");
        const memory = yield* BotMemoryService.BotMemoryService;
        assert.equal(
          (yield* memory.readFile(edited, "IDENTITY.md"))?.content,
          "Check primary sources.",
        );
        for (const patch of [
          { canCreateBots: true },
          { connectedAppIds: ["new-app"] },
          { assignedProjectIds: [projectId] },
          { browserProfileId: "new-profile" },
          { defaultRuntimeMode: "full-access" },
          { skillNames: ["new-skill"] },
          { mainThreadId: threadId("new-main") },
          { archived: true },
        ] as const) {
          const failure = yield* bots
            .update({ id: child.id, ...patch }, childCaller)
            .pipe(Effect.flip);
          assert.include(failure.message, "own");
        }
        assert.include(
          (yield* Effect.flip(
            bots.update({ id: parent.id, rolePrompt: "Take over the parent" }, childCaller),
          )).message,
          "Can create bots grant",
        );
        yield* bots.update({ id: parent.id, handle: "new-designer" });
        const archived = yield* bots.update({ id: child.id, archived: true }, botCaller);
        assert.isNotNull(archived.archivedAt);
        assert.deepStrictEqual((yield* bots.get({ id: child.id }))?.provenance, child.provenance);
        assert.include(
          (yield* bots
            .update({ id: child.id, name: "Archived edit" }, childCaller)
            .pipe(Effect.flip)).message,
          "archived",
        );
      }),
    ),
);

it.effect("renaming a bot updates its identity heading while preserving the body", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const body = "\r\n\r\nKeep the Old Name in this paragraph.\r\n# Old Name (@old-name)\r\n";
      const bot = yield* bots.create({
        name: "Old Name",
        rolePrompt: `# Old Name (@old-name)${body}`,
      });
      const renamed = yield* bots.update({ id: bot.id, name: "New Name", handle: "new-name" });
      assert.equal(renamed.rolePrompt, `# New Name (@new-name)${body}`);
      assert.equal((yield* memory.readFile(renamed, "IDENTITY.md"))?.content, renamed.rolePrompt);
      assert.isFalse((yield* bots.getSummary({ id: bot.id }))?.identityDrift);

      const custom = "# My own heading\n\nKeep all of this.";
      const updated = yield* bots.update({ id: bot.id, name: "Other Name", rolePrompt: custom });
      assert.equal(updated.rolePrompt, custom);
      assert.equal((yield* memory.readFile(updated, "IDENTITY.md"))?.content, custom);
    }),
  ),
);

it.effect(
  "records the link a bot was created through, and a limited link updates only its own",
  () =>
    withService(
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const laptop = {
          sessionId: "session:laptop",
          label: "T3 Code · Laptop",
          access: "auto" as const,
        };
        const linkCaller: BotFactoryCaller = {
          ...factoryCaller,
          threadId: threadId("laptop-designer"),
          threadTitle: "Design a bot on the laptop",
          linkOrigin: laptop,
        };
        const linked = yield* bots.create({ name: "Remote scout" }, { caller: linkCaller });
        assert.deepStrictEqual(linked.provenance, {
          kind: "thread",
          threadId: linkCaller.threadId,
          threadTitle: linkCaller.threadTitle,
          linkOrigin: laptop,
          createdAt: linked.createdAt,
        });
        const local = yield* bots.create({ name: "Local scout" }, { caller: factoryCaller });

        const renamed = yield* bots.update({ id: linked.id, title: "Renamed" }, linkCaller);
        assert.equal(renamed.title, "Renamed");
        assert.include(
          (yield* Effect.flip(bots.update({ id: local.id, title: "Taken" }, linkCaller))).message,
          "only bots it created",
        );
        const otherLink = { ...linkCaller, linkOrigin: { ...laptop, sessionId: "session:desk" } };
        assert.include(
          (yield* Effect.flip(bots.update({ id: linked.id, title: "Taken" }, otherLink))).message,
          "only bots it created",
        );
        // A full-access link acts for the user, as a thread here does.
        const trusted = {
          ...linkCaller,
          linkOrigin: { ...laptop, access: "full-access" as const },
        };
        assert.equal((yield* bots.update({ id: local.id, title: "Mine" }, trusted)).title, "Mine");
      }),
    ),
);

it.effect("checks projects, apps, profiles, and runtime modes on create and update", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const creator = yield* bots.create({
        name: "Designer",
        connectedAppIds: ["read-app"],
        browserProfileId: "profile:one",
      });
      yield* bots.update({ id: creator.id, canCreateBots: true });
      const caller = { ...factoryCaller, botId: creator.id };
      const child = yield* bots.create(
        {
          name: "Scout",
          assignedProjectIds: [projectId],
          connectedAppIds: ["read-app"],
          browserProfileId: "profile:one",
        },
        { caller },
      );
      assert.deepStrictEqual(child.connectedAppIds, ["read-app"]);
      assert.equal(child.browserProfileId, "profile:one");
      const forbidden = [
        [{ assignedProjectIds: [ProjectId.make("missing")] }, "does not exist"],
        [{ connectedAppIds: ["other-app"] }, "outside the caller's bot grants"],
        [{ browserProfileId: "profile:two" }, "outside the caller's bot grants"],
        [{ defaultRuntimeMode: "full-access" }, "cannot exceed"],
      ] as const;
      for (const [grants, message] of forbidden) {
        assert.include(
          (yield* Effect.flip(bots.create({ name: "Rejected", ...grants }, { caller }))).message,
          message,
        );
        assert.include(
          (yield* Effect.flip(bots.update({ id: child.id, ...grants }, caller))).message,
          message,
        );
      }
      assert.include(
        (yield* Effect.flip(
          bots.create(
            { name: "Escalated", connectedAppIds: ["read-app"] },
            { caller: factoryCaller },
          ),
        )).message,
        "outside the caller's bot grants",
      );
      assert.deepStrictEqual(yield* bots.get({ id: child.id }), child);
    }),
  ),
);

const HOUR_MS = 60 * 60 * 1000;

it.effect(
  "holds a thread to its burst limit across concurrent requests, archive, and deletion",
  () =>
    withService(
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const attempts = yield* Effect.all(
          Array.from({ length: BotStore.FACTORY_BURST_LIMIT + 1 }, (_, index) =>
            bots.create({ name: `Scout ${index}` }, { caller: factoryCaller }).pipe(Effect.result),
          ),
          { concurrency: "unbounded" },
        );
        const failures = attempts.flatMap((outcome) =>
          outcome._tag === "Failure" ? [outcome.failure] : [],
        );
        assert.lengthOf(failures, 1);
        assert.include(failures[0]?.message, "created 3 bots in the last hour");
        const [first] = yield* bots.list();
        assert.isDefined(first);
        yield* bots.archive(first.id);
        yield* bots.delete({ id: first.id });
        assert.include(
          (yield* Effect.flip(bots.create({ name: "Retry" }, { caller: factoryCaller }))).message,
          "created 3 bots in the last hour",
        );
        yield* TestClock.adjust(HOUR_MS);
        yield* bots.create({ name: "Next hour" }, { caller: factoryCaller });
      }),
    ),
);

it.effect("an approved creation passes the burst limit of a thread with archived bots", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      for (let index = 0; index < BotStore.FACTORY_BURST_LIMIT; index += 1) {
        yield* bots.create({ name: `Earlier ${index}` }, { caller: factoryCaller });
      }
      const [earlier] = yield* bots.list();
      assert.isDefined(earlier);
      yield* bots.archive(earlier.id);
      assert.include(
        (yield* Effect.flip(bots.create({ name: "Bounty Hunter" }, { caller: factoryCaller })))
          .message,
        "created 3 bots in the last hour",
      );
      const approved = yield* bots.create(
        { name: "Bounty Hunter" },
        { caller: factoryCaller, pastBurst: true },
      );
      assert.equal(approved.handle, "bounty-hunter");
      const linked = {
        ...factoryCaller,
        threadId: threadId("linked"),
        linkOrigin: { sessionId: "session:mac", label: "Mac", access: "full-access" as const },
      };
      assert.include(
        (yield* Effect.flip(
          bots.create({ name: "Over the link" }, { caller: linked, pastBurst: true }),
        )).message,
        "created 3 bots in the last hour",
      );
    }),
  ),
);

it.effect("holds a thread to its daily limit even with approval", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      for (let index = 0; index < BotStore.FACTORY_DAILY_LIMIT; index += 1) {
        yield* bots.create({ name: `Daily ${index}` }, { caller: factoryCaller, pastBurst: true });
        yield* TestClock.adjust(HOUR_MS);
      }
      const refused = yield* Effect.flip(
        bots.create({ name: "Eleventh" }, { caller: factoryCaller, pastBurst: true }),
      );
      assert.include(refused.message, "created 10 bots in the last 24 hours");
      yield* TestClock.adjust(15 * HOUR_MS);
      yield* bots.create({ name: "Next day" }, { caller: factoryCaller, pastBurst: true });
    }),
  ),
);

it.effect("holds the environment to its fleet limit even with approval", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      yield* Effect.forEach(
        Array.from({ length: BotStore.BOT_FLEET_LIMIT }, (_, index) => index),
        (index) => bots.create({ name: `Bot ${index}` }),
        { discard: true },
      );
      const [archiving] = yield* bots.list();
      assert.isDefined(archiving);
      yield* bots.archive(archiving.id);
      assert.include(
        (yield* Effect.flip(bots.create({ name: "One too many" }))).message,
        "limit of 50 bots, including archived bots",
      );
      assert.include(
        (yield* Effect.flip(
          bots.create({ name: "Approved" }, { caller: factoryCaller, pastBurst: true }),
        )).message,
        "limit of 50 bots, including archived bots",
      );
    }),
  ),
);

it.effect("rolls back failed playbook seeding and reserves no quota", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const configuration = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const input = { name: "Scout", handle: "scout", rolePrompt: "Read only." };
      yield* Effect.flip(
        bots.create(input, {
          caller: factoryCaller,
          playbooks: [{ slug: "../bad", title: "Invalid", content: "No directory traversal." }],
        }),
      );
      assert.deepStrictEqual(yield* bots.list(), []);
      assert.deepStrictEqual(
        yield* fs.readDirectory(path.join(configuration.stateDir, "bots")),
        [],
      );
      const created = yield* bots.create(input, {
        caller: factoryCaller,
        playbooks: [{ slug: "triage", title: "Triage", content: "Read mentions." }],
      });
      assert.equal((yield* memory.listPlaybooks(created))[0]?.content, "Read mentions.");
      for (let index = 1; index < BotStore.FACTORY_BURST_LIMIT; index += 1) {
        yield* bots.create({ name: `Next ${index}` }, { caller: factoryCaller });
      }
    }),
  ),
);

it.effect("installs Hatch only by template and seeds its first-run persona and healthchecks", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const store = yield* BotStore.BotStore;
      assert.deepStrictEqual(yield* bots.list(), []);
      const model = {
        instanceId: ProviderInstanceId.make("configured-provider"),
        model: "configured-model",
      };
      const hatch = yield* bots.create({
        name: "Hatch",
        template: "hatch",
        preferredModelSelection: model,
      });
      assert.equal(hatch.handle, "hatch");
      assert.equal(hatch.template, "hatch");
      assert.isTrue(hatch.canCreateBots);
      assert.deepStrictEqual(hatch.preferredModelSelection, model);
      assert.deepStrictEqual(hatch.connectedAppIds, []);
      assert.equal(hatch.browserProfileId, null);
      assert.include((yield* memory.readFile(hatch, "IDENTITY.md"))?.content, "bot_hatch_setup");
      assert.include(hatch.rolePrompt, "at most three");
      assert.deepStrictEqual(
        (yield* memory.listPlaybooks(hatch)).map(({ slug }) => slug),
        ["friction-scan", "waste-audit"],
      );
      assert.isTrue(yield* store.claimHatchCheckupOffer(hatch.id));
      assert.isFalse(yield* store.claimHatchCheckupOffer(hatch.id));
      assert.include(
        (yield* Effect.flip(
          bots.create({ name: "Impostor", template: "hatch" }, { caller: factoryCaller }),
        )).message,
        "Only the Bots UI",
      );
      yield* bots.archive(hatch.id);
      const ordinary = yield* bots.create({ name: "Hatch" });
      assert.isFalse(ordinary.canCreateBots);
      assert.isUndefined(ordinary.template);
    }),
  ),
);

it.effect("pins the Hatch prompt so an edit records the retired version", () =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    const hash = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(hatchTemplate.rolePrompt)),
    );
    // Changed the prompt? Add the old pin to hatchRetiredPromptHashes, then update this one.
    assert.equal(hash, "9c63b089e1cbe5452195c84d0bd7166da106f7aa899dfd27bebfa3c39fd930cf");
    assert.isFalse(hatchRetiredPromptHashes.has(hash));
  }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect("moves an unedited Hatch to the current template and leaves an edited one", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const memory = yield* BotMemoryService.BotMemoryService;
      const hatch = yield* bots.create({ name: "Hatch", template: "hatch" });
      const [retired] = hatchRetiredPromptHashes;
      yield* store.updateBot({ ...hatch, rolePrompt: "old hatch", identityHash: retired! });
      yield* BotService.BotService.pipe(Effect.provide(Layer.fresh(BotService.layer)));
      const upgraded = yield* bots.get({ id: hatch.id });
      assert.equal(upgraded?.rolePrompt, hatchTemplate.rolePrompt);
      assert.include((yield* memory.readFile(upgraded!, "IDENTITY.md"))?.content, "bot_create");

      yield* store.updateBot({
        ...upgraded!,
        rolePrompt: "my hatch",
        identityHash: "e".repeat(64),
      });
      yield* BotService.BotService.pipe(Effect.provide(Layer.fresh(BotService.layer)));
      assert.equal((yield* bots.get({ id: hatch.id }))?.rolePrompt, "my hatch");
    }),
  ),
);

it.effect("uses the active memory directory for bots copied from legacy state", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const memory = yield* BotMemoryService.BotMemoryService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-home-" });
      const created = yield* service.create({ name: "Atlas", rolePrompt: "Triage daily." });
      const activeRoot = path.join(config.stateDir, "bots", created.id);
      const legacyRoot = path.join(home, ".t3-bots", "userdata", "bots", created.id);
      yield* memory.writeFile(created, { relativePath: "MEMORY.md", content: "active memory" });
      const legacy = { ...created, memoryRoot: legacyRoot };
      yield* memory.writeFile(legacy, { relativePath: "MEMORY.md", content: "legacy memory" });
      yield* store.updateBot(legacy);

      const bot = yield* service.get({ id: created.id });
      assert.isNotNull(bot);
      assert.equal(bot.memoryRoot, activeRoot);
      assert.equal((yield* service.list())[0]?.memoryRoot, activeRoot);
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.memoryRoot, activeRoot);
      assert.isFalse(summary?.identityDrift);
      assert.equal((yield* memory.readFile(bot, "MEMORY.md"))?.content, "active memory");

      yield* service.update({ id: created.id, rolePrompt: "Updated triage instructions." });
      assert.equal(
        (yield* memory.readFile(bot, "IDENTITY.md"))?.content,
        "Updated triage instructions.",
      );
      assert.isNull(yield* memory.readFile(legacy, "IDENTITY.md"));
    }),
  ),
);

it.effect("rejects explicit handle conflicts and releases handles while archived", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const first = yield* service.create({ name: "First", handle: "Shared Handle" });
      assert.equal(first.handle, "shared-handle");
      const conflict = yield* Effect.flip(
        service.create({ name: "Second", handle: "shared-handle" }),
      );
      assert.equal(conflict._tag, "BotHandleTakenError");
      yield* service.archive(first.id);
      const second = yield* service.create({ name: "Second", handle: "shared-handle" });
      assert.equal(second.handle, "shared-handle");
      assert.deepStrictEqual(
        (yield* service.list()).map((bot) => bot.id),
        [second.id],
      );
      assert.equal((yield* service.list({ includeArchived: true })).length, 2);
    }),
  ),
);

it.effect("streams the current summaries before live bot writes", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const initial = yield* Deferred.make<void>();
      const updated = yield* Deferred.make<void>();
      let sawInitial = false;
      const fiber = yield* Effect.forkChild(
        service.streamBotUpdates().pipe(
          Stream.tap((summaries) => {
            if (!sawInitial && summaries.length === 0) {
              sawInitial = true;
              return Deferred.succeed(initial, undefined);
            }
            return summaries.some((bot) => bot.name === "Renamed")
              ? Deferred.succeed(updated, undefined)
              : Effect.void;
          }),
          Stream.runDrain,
        ),
      );
      yield* Deferred.await(initial);
      const created = yield* service.create({ name: "Original" });
      yield* service.update({ id: created.id, name: "Renamed" });
      yield* Deferred.await(updated);
      yield* Fiber.interrupt(fiber);
    }),
  ),
);

it.effect("persists the global bot settings in the bots database", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      assert.deepStrictEqual(yield* service.getSettings, {
        defaultModelSelection: null,
        defaultVaultPath: null,
      });
      const selection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      const saved = yield* service.updateSettings({ defaultModelSelection: selection });
      assert.deepStrictEqual(saved.defaultModelSelection, selection);
      assert.deepStrictEqual((yield* service.getSettings).defaultModelSelection, selection);
      yield* service.updateSettings({ defaultModelSelection: null });
      assert.deepStrictEqual(yield* service.getSettings, {
        defaultModelSelection: null,
        defaultVaultPath: null,
      });
    }),
  ),
);

it.effect(
  "deletes linked scheduled tasks in the production runtime layer when deleting a bot",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-prod-delete-" });
      const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const configLayer = ServerConfig.ServerConfig.layerTest(
        process.cwd(),
        path.join(directory, "home"),
      ).pipe(Layer.provideMerge(platformLayer));
      const productionLayer = RuntimeLayer.layerProduction.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProjectStore.layer,
            ServerSettings.layerTest(),
            ManagedPolicy.layerTest(),
            ModelManifest.layerTest,
            McpSessionRegistryTestkit.layer,
            McpProviderSessions.layer,
            ServerSecretStore.layer,
            FetchHttpClient.layer,
            // Unused by bot deletion; only satisfy layerProduction's type requirements.
            Layer.mock(AnalyticsService.AnalyticsService)({}),
            Layer.mock(CheckpointStore.CheckpointStore)({}),
            Layer.mock(CloudManagedEndpointRuntime.CloudManagedEndpointRuntime)({}),
            Layer.mock(DeviceService.DeviceService)({}),
            Layer.mock(DocumentText.DocumentText)({}),
            Layer.mock(GitVcsDriver.GitVcsDriver)({}),
            Layer.mock(GitWorkflowService.GitWorkflowService)({}),
            Layer.mock(PreviewManager.PreviewManager)({}),
            Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
            Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({}),
            Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
            Layer.mock(ProviderRegistry.ProviderRegistry)({}),
            Layer.mock(SecretResolver.SecretResolver)({}),
            Layer.mock(ServerEnvironment.ServerEnvironment)({}),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            Layer.mock(TaskFolders.TaskFolders)({}),
            Layer.mock(TerminalManager.TerminalManager)({}),
            Layer.mock(TextGeneration.TextGeneration)({}),
            Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
              streamBranchChanges: Stream.empty,
            }),
            Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
            Layer.mock(WorkspacePaths.WorkspacePaths)({}),
            Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
          ),
        ),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(configLayer),
      );
      yield* Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        for (const id of ["alpha-main", "beta-main"]) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${id}`),
            threadId: threadId(id),
            projectId,
            title: id,
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
        }
        const alpha = yield* bots.create({ name: "Alpha" });
        const beta = yield* bots.create({ name: "Beta" });
        // A bot's routines are the tasks that post into its main chat.
        yield* bots.setMainThreadId({ id: alpha.id, threadId: threadId("alpha-main") });
        yield* bots.setMainThreadId({ id: beta.id, threadId: threadId("beta-main") });
        const routine = (id: string, title: string, mainThreadId: ThreadIdType) => ({
          id: ScheduledTaskId.make(id),
          title,
          prompt: `Run ${title}`,
          enabled: true,
          schedule: { type: "interval" as const, everyMs: 60_000 },
          projectId,
          threadId: mainThreadId,
          threadMode: "fresh_session" as const,
          workspaceStrategy: { type: "root" as const },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
        });
        const { task: alphaTask } = yield* scheduledTasks.upsert(
          routine("task:prod-alpha", "Alpha routine", threadId("alpha-main")),
        );
        const { task: betaTask } = yield* scheduledTasks.upsert(
          routine("task:prod-beta", "Beta routine", threadId("beta-main")),
        );

        assert.deepStrictEqual(
          (yield* scheduledTasks.list()).tasks.map((task) => task.id),
          [alphaTask.id, betaTask.id],
        );
        assert.isTrue(yield* bots.delete({ id: alpha.id }));
        assert.deepStrictEqual(
          (yield* scheduledTasks.list()).tasks.map((task) => task.id),
          [betaTask.id],
        );
      }).pipe(Effect.provide(productionLayer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);
