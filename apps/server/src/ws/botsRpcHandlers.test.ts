import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { afterEach, vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BotConnectedAppsService from "../bots/BotConnectedAppsService.ts";
import * as BotMemoryService from "../bots/BotMemoryService.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementServiceTestkit from "../orchestration-v2/ThreadManagementService.testkit.ts";
import { makeBotsRpcHandlers } from "./botsRpcHandlers.ts";

const at = "2026-01-01T00:00:00.000Z";
const occurredAt = DateTime.makeUnsafe(at);
const projectId = ProjectId.make("project:one");
const modelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus",
} as const;

afterEach(() => vi.unstubAllEnvs());

it.effect("bot WS handlers integrate CRUD, main chats, memory, playbooks, apps and workflows", () =>
  Effect.gen(function* () {
    vi.stubEnv("COMPOSIO_MCP_URL", "");
    vi.stubEnv("COMPOSIO_API_KEY", "");
    vi.stubEnv("COMPOSIO_CONSUMER_API_KEY", "");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bots-ws-" });
    const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const storeLayer = BotStore.layerTest(path.join(directory, "bots.sqlite")).pipe(
      Layer.provide(platform),
    );
    const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platform));
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platform));
    const serverSettingsLayer =
      ServerSettingsService.ServerSettingsService.layerTest(DEFAULT_SERVER_SETTINGS);
    const secretStoreLayer = ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
    const connectedAppsLayer = BotConnectedAppsService.layer.pipe(
      Layer.provideMerge(secretStoreLayer),
      Layer.provide(serverSettingsLayer),
      Layer.provideMerge(configLayer),
    );

    const threads = new Map<string, unknown>();
    const projections = {
      findThread: (id: ThreadId) => Effect.succeed(threads.get(id) ?? null),
      listActiveThreads: () => Effect.succeed([]),
      getThreadShell: (id: ThreadId) => Effect.succeed(threads.get(`${id}:shell`) ?? null),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"];
    const serviceLayer = BotService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(storeLayer, memoryLayer, configLayer)),
      Layer.provide(
        ThreadManagementServiceTestkit.make({
          overrides: {
            getThreadShell: (id) =>
              Effect.succeed((threads.get(`${id}:shell`) as OrchestrationV2ThreadShell) ?? null),
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "thread.metadata.update") {
                  const key = `${command.threadId}:shell`;
                  const current = threads.get(key) as Record<string, unknown>;
                  threads.set(key, { ...current, title: command.title });
                }
                return { sequence: 0, storedEvents: [] };
              }),
          },
        }).layer,
      ),
    );
    const use = Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const botMemory = yield* BotMemoryService.BotMemoryService;
      const botStore = yield* BotStore.BotStore;
      const botConnectedApps = yield* BotConnectedAppsService.BotConnectedAppsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const launched: Array<{
        readonly threadId?: ThreadId;
        readonly title?: string;
        readonly modelSelection?: unknown;
      }> = [];
      const threadCommands: Array<OrchestrationV2ServerCommand> = [];
      const workflowCalls: Array<{ readonly operation: string; readonly tabId?: string }> = [];
      let nextCommand = 0;
      const handlers = makeBotsRpcHandlers({
        bots,
        botMemory,
        botConnectedApps,
        botStore,
        projections,
        threadLaunch: {
          launch: (input: { threadId?: ThreadId; title?: string; modelSelection?: unknown }) =>
            Effect.sync(() => {
              launched.push(input);
              const threadId =
                input.threadId ?? ThreadId.make(`thread:launched:${launched.length}`);
              threads.set(`${threadId}:shell`, {
                id: threadId,
                projectId,
                title: input.title ?? "Bot thread",
                modelSelection,
                runtimeMode: "approval-required",
                interactionMode: "default",
                status: "idle",
                activeRunId: null,
                deletedAt: null,
                archivedAt: null,
                updatedAt: occurredAt,
              });
              return { threadId, projection: { thread: { projectId } } };
            }),
        } as never,
        threadManagement: {
          dispatch: (command: OrchestrationV2ServerCommand) => {
            threadCommands.push(command);
            return Effect.succeed({ commandId: command.commandId, storedEvents: [] });
          },
          getThreadShell: (id: ThreadId) => Effect.succeed(threads.get(`${id}:shell`) ?? null),
        } as never,
        managedFolders: {
          ensureScratchProject: Effect.succeed({ projectId }),
        } as never,
        projectService: {
          getById: () =>
            Effect.succeed({
              _tag: "Some",
              value: { id: projectId, defaultModelSelection: null },
            }),
        } as never,
        providerRegistry: {
          getProviders: Effect.succeed([
            {
              instanceId: modelSelection.instanceId,
              enabled: true,
              status: "ready",
              models: [{ slug: modelSelection.model, isDefault: true, isCustom: false }],
            },
          ]),
        } as never,
        serverSettings: {
          getSettings: Effect.succeed({
            defaultModelSelection: null,
            projectSettingsOverrides: {},
            projectSettingsFolded: true,
            providerInstances: {},
            providerModelPreferences: {},
          }),
        } as never,
        serverEnvironment: {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env:test")),
        } as never,
        previewAutomation: {
          invoke: (input: { operation: string; tabId?: string }) => {
            workflowCalls.push(input);
            return input.operation === "workflowStart"
              ? Effect.succeed({
                  tabId: "tab-1",
                  recording: true,
                  startedAt: at,
                  startUrl: "https://example.com",
                })
              : Effect.succeed({
                  steps: [{ type: "navigate", url: "https://example.com", at }],
                  startedAt: at,
                  stoppedAt: "2026-01-01T00:00:01.000Z",
                  startUrl: "https://example.com",
                  markdown: "# Browser workflow\n",
                });
          },
        } as never,
        mcpProviderSessions: { read: () => Effect.succeed(null) } as never,
        threadMove: {} as never,
        newCommandId: Effect.sync(() => CommandId.make(`bot-command:${++nextCommand}`)),
      });

      const created = yield* handlers[WS_METHODS.botsCreate]({
        name: "Research Bot",
        rolePrompt: "Be careful.",
        assignedProjectIds: [projectId],
        preferredModelSelection: modelSelection,
      } as never);
      const bot = created.bot;
      assert.equal(bot.handle, "research-bot");
      const fetched = yield* handlers[WS_METHODS.botsGet]({ id: bot.id });
      assert.equal(fetched.bot.id, bot.id);
      const updated = yield* handlers[WS_METHODS.botsUpdate]({ id: bot.id, title: "Researcher" });
      assert.equal(updated.bot.title, "Researcher");
      assert.equal((yield* handlers[WS_METHODS.botsList]({})).bots.length, 1);

      const ensured = yield* handlers[WS_METHODS.botsEnsureMainThread]({ botId: bot.id });
      assert.equal(ensured.threadId, ThreadId.make("thread:launched:1"));
      const defaultBotCreated = yield* handlers[WS_METHODS.botsCreate]({
        name: "Workspace Default Bot",
        rolePrompt: "Use the workspace model.",
        assignedProjectIds: [projectId],
        preferredModelSelection: null,
      } as never);
      const defaultBotEnsured = yield* handlers[WS_METHODS.botsEnsureMainThread]({
        botId: defaultBotCreated.bot.id,
      });
      assert.equal(defaultBotEnsured.threadId, ThreadId.make("thread:launched:2"));
      assert.deepEqual(launched[1]?.modelSelection, modelSelection);

      // The bot editor resends the inherited preference on unrelated edits. The chat
      // can be on another provider, selected by the user after starting it.
      const defaultBotShellKey = `${defaultBotEnsured.threadId}:shell`;
      const defaultBotShell = threads.get(defaultBotShellKey) as Record<string, unknown>;
      const pickedModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-picked" };
      threads.set(defaultBotShellKey, { ...defaultBotShell, modelSelection: pickedModel });
      threadCommands.length = 0;
      const renamed = yield* handlers[WS_METHODS.botsUpdate]({
        id: defaultBotCreated.bot.id,
        name: "Renamed Default Bot",
        preferredModelSelection: null,
      });
      assert.equal(renamed.bot.name, "Renamed Default Bot");
      assert.deepInclude(threads.get(defaultBotShellKey) as object, {
        title: "Renamed Default Bot",
        modelSelection: pickedModel,
      });
      assert.isFalse(
        threadCommands.some((command) => command.type === "thread.model-selection.set"),
      );

      // The default for all bots outranks workspace defaults and reaches idle main threads.
      const botsDefault = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-bots",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      assert.deepEqual((yield* handlers[WS_METHODS.botsSettingsGet]({})).settings, {
        defaultModelSelection: null,
        defaultVaultPath: null,
      });
      const savedSettings = yield* handlers[WS_METHODS.botsSettingsUpdate]({
        defaultModelSelection: botsDefault,
      });
      assert.deepEqual(savedSettings.settings.defaultModelSelection, botsDefault);
      assert.deepEqual(
        (yield* handlers[WS_METHODS.botsSettingsGet]({})).settings.defaultModelSelection,
        botsDefault,
      );
      assert.deepEqual(
        threadCommands.map((command) =>
          command.type === "thread.model-selection.set"
            ? [command.threadId, command.modelSelection]
            : null,
        ),
        [[ThreadId.make("thread:launched:2"), botsDefault]],
      );
      const laterBot = yield* handlers[WS_METHODS.botsCreate]({
        name: "Later Bot",
        rolePrompt: "Use the bots default.",
        assignedProjectIds: [projectId],
        preferredModelSelection: null,
      } as never);
      yield* handlers[WS_METHODS.botsEnsureMainThread]({ botId: laterBot.bot.id });
      assert.deepEqual(launched[2]?.modelSelection, botsDefault);

      // Changing a bot's own model points its idle main thread at it, options included.
      threadCommands.length = 0;
      const preferred = {
        instanceId: modelSelection.instanceId,
        model: "claude-sonnet",
        options: [{ id: "effort", value: "max" }],
      };
      const repointed = yield* handlers[WS_METHODS.botsUpdate]({
        id: bot.id,
        preferredModelSelection: preferred,
      });
      assert.deepEqual(repointed.bot.preferredModelSelection, preferred);
      assert.equal(threadCommands.length, 1);
      const modelSet = threadCommands[0];
      assert.equal(modelSet?.type, "thread.model-selection.set");
      if (modelSet?.type === "thread.model-selection.set") {
        assert.equal(modelSet.threadId, ThreadId.make("thread:launched:1"));
        assert.deepEqual(modelSet.modelSelection, preferred);
      }

      const written = yield* handlers[WS_METHODS.botsMemoryWrite]({
        botId: bot.id,
        relativePath: "MEMORY.md",
        content: "Remember the project facts.",
      });
      const read = yield* handlers[WS_METHODS.botsMemoryRead]({
        botId: bot.id,
        relativePath: "MEMORY.md",
      });
      assert.equal(read.file?.sha256, written.file.sha256);
      assert.equal(read.file?.content, "Remember the project facts.");
      const playbook = yield* handlers[WS_METHODS.botsPlaybooksSave]({
        botId: bot.id,
        slug: "weekly-review",
        title: "Weekly review",
        content: "1. Inspect\n2. Report",
      });
      assert.equal(
        (yield* handlers[WS_METHODS.botsPlaybooksList]({ botId: bot.id })).playbooks[0]?.id,
        playbook.playbook.id,
      );
      const connectedAppsCatalog = yield* handlers[WS_METHODS.botsConnectedAppsCatalog]({});
      assert.equal(connectedAppsCatalog.apps.find((entry) => entry.id === "github")?.id, "github");
      const configuredApp = yield* handlers[WS_METHODS.botsConnectedAppsConfigure]({
        appId: "composio",
        mcpUrl: "https://connect.composio.dev/mcp",
        apiKey: "secret-token",
      });
      assert.equal(configuredApp.entry.id, "composio");
      assert.equal(configuredApp.entry.status, "connected");
      const connectedAppsPath = path.join(serverConfig.stateDir, "bots", "connected-apps.json");
      const connectedAppsJson = yield* fs.readFileString(connectedAppsPath);
      assert.include(connectedAppsJson, "https://connect.composio.dev/mcp");
      assert.notInclude(connectedAppsJson, "secret-token");
      const storedApiKey = yield* secretStore.get("bot-connected-app:composio:api-key");
      assert.isTrue(Option.isSome(storedApiKey));
      if (Option.isSome(storedApiKey)) {
        assert.equal(new TextDecoder().decode(storedApiKey.value), "secret-token");
      }
      const clearedApp = yield* handlers[WS_METHODS.botsConnectedAppsConfigure]({
        appId: "composio",
        clear: true,
      });
      assert.equal(clearedApp.entry.status, "needs_config");
      assert.isTrue(Option.isNone(yield* secretStore.get("bot-connected-app:composio:api-key")));

      const started = yield* handlers[WS_METHODS.botsWorkflowStart]({
        botId: bot.id,
        threadId: ensured.threadId,
      });
      assert.equal(started.tabId, "tab-1");
      const stopped = yield* handlers[WS_METHODS.botsWorkflowStop]({
        botId: bot.id,
        threadId: ensured.threadId,
        tabId: "tab-1",
      });
      assert.equal(stopped.markdown, "# Browser workflow\n");
      assert.equal(stopped.steps.length, 1);
      assert.deepEqual(
        workflowCalls.map((call) => call.operation),
        ["workflowStart", "workflowStop"],
      );

      // bots.subscribe pushes the list again when a bot is created.
      const sawHelper = yield* Deferred.make<void>();
      const subscribeFiber = yield* Effect.forkChild(
        handlers[WS_METHODS.botsSubscribe]({}).pipe(
          Stream.tap(({ bots: summaries }) =>
            summaries.some((entry) => entry.handle === "helper-bot")
              ? Deferred.succeed(sawHelper, undefined)
              : Effect.void,
          ),
          Stream.runDrain,
        ),
      );
      yield* Effect.yieldNow;
      const helperBot = (yield* handlers[WS_METHODS.botsCreate]({
        name: "Helper Bot",
        handle: "helper-bot",
        rolePrompt: "Help out.",
        assignedProjectIds: [projectId],
        preferredModelSelection: modelSelection,
      } as never)).bot;
      yield* Deferred.await(sawHelper);
      yield* Fiber.interrupt(subscribeFiber);

      const deleted = yield* handlers[WS_METHODS.botsDelete]({ id: bot.id });
      assert.equal(deleted.id, bot.id);
      yield* handlers[WS_METHODS.botsDelete]({ id: helperBot.id });
      yield* handlers[WS_METHODS.botsDelete]({ id: defaultBotCreated.bot.id });
      yield* handlers[WS_METHODS.botsDelete]({ id: laterBot.bot.id });
      assert.equal((yield* handlers[WS_METHODS.botsList]({})).bots.length, 0);
    });

    return yield* use.pipe(
      Effect.provide(Layer.mergeAll(serviceLayer, memoryLayer, storeLayer, connectedAppsLayer)),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);
