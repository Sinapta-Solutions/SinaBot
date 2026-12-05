import {
  BotOperationError,
  CommandId,
  WS_METHODS,
  type BotId,
  type BotRecord,
  type BotConnectedAppConfigureInput,
  type BotSettingsUpdateInput,
  type BotUpdateInput,
  type BotWorkflowStartInput,
  type BotWorkflowStopInput,
  type PreviewAutomationWorkflowStartResult,
  type PreviewAutomationWorkflowResult,
  ThreadId,
} from "@t3tools/contracts";

import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type * as BotService from "../bots/BotService.ts";
import type * as BotMemoryService from "../bots/BotMemoryService.ts";
import type * as BotConnectedAppsService from "../bots/BotConnectedAppsService.ts";
import * as BotStore from "../bots/BotStore.ts";
import type * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import type * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { makeBotThreadLauncher } from "../bots/BotThreadLauncher.ts";
import * as Option from "effect/Option";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as ServerSettings from "../serverSettings.ts";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as ThreadMove from "../r3/ThreadMove.ts";

const isBotOperationError = Schema.is(BotOperationError);

const operationError = (message: string, botId?: BotId) => (cause: unknown) =>
  isBotOperationError(cause)
    ? cause
    : new BotOperationError({
        message,
        ...(botId === undefined ? {} : { botId }),
        cause,
      });

const notFound = (botId: BotId) => new BotOperationError({ message: "Bot not found.", botId });

export function makeBotsRpcHandlers(deps: {
  readonly bots: BotService.BotService["Service"];
  readonly botMemory: BotMemoryService.BotMemoryService["Service"];
  readonly botConnectedApps: BotConnectedAppsService.BotConnectedAppsService["Service"];
  readonly botStore: BotStore.BotStore["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"];
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly serverEnvironment: ServerEnvironment.ServerEnvironment["Service"];
  readonly previewAutomation: PreviewAutomationBroker.PreviewAutomationBroker["Service"];
  readonly mcpProviderSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly threadMove: ThreadMove.ThreadMove["Service"];
  readonly newCommandId: Effect.Effect<CommandId>;
}) {
  const {
    bots,
    botMemory,
    botConnectedApps,
    botStore,
    projections,
    threadManagement,
    projectService,
    serverEnvironment,
    previewAutomation,
    mcpProviderSessions,
    threadMove,
    newCommandId,
  } = deps;
  const { modelForBot, createMainThread } = makeBotThreadLauncher(deps);

  const requireBot = Effect.fn("BotsRpcHandlers.requireBot")(function* (botId: BotId) {
    const bot = yield* botStore
      .getBot(botId)
      .pipe(Effect.mapError(operationError("Failed to load bot.", botId)));
    if (bot === null) return yield* notFound(botId);
    return bot;
  });

  const requireActiveBot = Effect.fn("BotsRpcHandlers.requireActiveBot")(function* (botId: BotId) {
    const bot = yield* requireBot(botId);
    if (bot.archivedAt !== null) {
      return yield* new BotOperationError({ message: "Archived bots cannot start work.", botId });
    }
    return bot;
  });

  const liveThread = Effect.fn("BotsRpcHandlers.liveThread")(function* (threadId: ThreadId | null) {
    if (threadId === null) return null;
    const shell = yield* projections.getThreadShell(threadId).pipe(
      Effect.mapError(operationError("Failed to inspect the bot thread.")),
      Effect.orElseSucceed(() => null),
    );
    return shell === null || shell.deletedAt !== null || shell.archivedAt !== null ? null : shell;
  });

  /**
   * Points an idle main thread at the bot's current model, so the next turn after a
   * model change runs on it. A running turn keeps its model; failures never block the edit.
   */
  const syncMainThreadModel = Effect.fn("BotsRpcHandlers.syncMainThreadModel")(function* (
    bot: BotRecord,
  ) {
    const shell = yield* liveThread(bot.mainThreadId);
    if (shell === null || shell.activeRunId !== null) return;
    const project = yield* projectService.getById(shell.projectId).pipe(
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
    const modelSelection = yield* modelForBot(bot, project);
    if (modelSelectionsEqual(shell.modelSelection, modelSelection)) return;
    yield* threadManagement.dispatch({
      type: "thread.model-selection.set",
      commandId: yield* newCommandId,
      threadId: shell.id,
      modelSelection,
    });
  });

  const syncMainThreadModelQuietly = (bot: BotRecord) =>
    syncMainThreadModel(bot).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not apply the bot model to its main thread", {
          botId: bot.id,
          cause,
        }),
      ),
    );

  const botListResult = (input: { readonly includeArchived?: boolean | undefined }) =>
    bots.listSummaries(input).pipe(
      Effect.map((botSummaries) => ({ bots: botSummaries })),
      Effect.mapError(operationError("Failed to list bots.")),
    );

  const ensureMainThread = Effect.fn("BotsRpcHandlers.requireBot")(function* (botId: BotId) {
    const bot = yield* requireActiveBot(botId);
    const existing = yield* liveThread(bot.mainThreadId);
    if (existing !== null) {
      const summary = yield* bots
        .getSummary({ id: botId })
        .pipe(Effect.mapError(operationError("Failed to load bot.", botId)));
      if (summary === null) return yield* notFound(botId);
      return { bot: summary, threadId: existing.id };
    }
    const { threadId } = yield* createMainThread(bot);
    const summary = yield* bots
      .getSummary({ id: botId })
      .pipe(Effect.mapError(operationError("Failed to load bot.", botId)));
    if (summary === null) return yield* notFound(botId);
    return { bot: summary, threadId };
  });

  const workflowScope = Effect.fn("BotsRpcHandlers.workflowScope")(function* (
    input: BotWorkflowStartInput | BotWorkflowStopInput,
  ): Effect.fn.Return<McpInvocationContext.McpThreadInvocationScope, BotOperationError> {
    yield* requireBot(input.botId);
    const shell = yield* projections
      .getThreadShell(input.threadId)
      .pipe(Effect.mapError(operationError("Failed to inspect the bot thread.", input.botId)));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new BotOperationError({
        message: "The bot thread no longer exists.",
        botId: input.botId,
      });
    }
    const owner = yield* bots
      .threadOwner(shell.id)
      .pipe(Effect.mapError(operationError("Failed to inspect the bot thread.", input.botId)));
    if (owner?.id !== input.botId) {
      return yield* new BotOperationError({
        message: "That thread is not managed by this bot.",
        botId: input.botId,
      });
    }
    const environmentId = yield* serverEnvironment.getEnvironmentId.pipe(
      Effect.mapError(operationError("Failed to resolve this environment.", input.botId)),
    );
    const session = yield* mcpProviderSessions.read(input.threadId);
    const providerSessionId = session?.providerSessionId ?? `bot-workflow:${input.botId}`;
    return {
      environmentId,
      capabilities: new Set(["preview" as const]),
      issuedAt: yield* Clock.currentTimeMillis,
      requestNamespace: providerSessionId,
      thread: {
        threadId: input.threadId,
        providerSessionId,
        providerInstanceId: session?.providerInstanceId ?? shell.providerInstanceId,
      },
      client: undefined,
    };
  });

  const invokeWorkflow = Effect.fn("BotsRpcHandlers.invokeWorkflow")(function* <A>(input: {
    readonly request: BotWorkflowStartInput | BotWorkflowStopInput;
    readonly operation: "workflowStart" | "workflowStop";
  }): Effect.fn.Return<A, BotOperationError> {
    const scope = yield* workflowScope(input.request);
    return yield* previewAutomation
      .invoke<A>({
        scope,
        operation: input.operation,
        input: {},
        ...(input.request.tabId === undefined ? {} : { tabId: input.request.tabId }),
      })
      .pipe(
        Effect.mapError(
          operationError("Failed to record the browser workflow.", input.request.botId),
        ),
      );
  });

  return {
    [WS_METHODS.r3ThreadsMove]: (input: Parameters<typeof threadMove.move>[0]) =>
      threadMove.move(input),
    [WS_METHODS.r3ThreadsCopy]: (input: Parameters<typeof threadMove.copy>[0]) =>
      threadMove.copy(input),
    [WS_METHODS.botsSubscribe]: (input: { readonly includeArchived?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const botSub = yield* bots.subscribeBotChanges;
          const signals = Stream.fromSubscription(botSub);
          return Stream.concat(
            Stream.fromEffect(botListResult(input)),
            signals.pipe(
              Stream.buffer({ capacity: 1, strategy: "sliding" }),
              Stream.mapEffect(() => botListResult(input)),
            ),
          );
        }),
      ).pipe(Stream.mapError(operationError("Failed to subscribe to bots."))),
    [WS_METHODS.botsList]: botListResult,
    [WS_METHODS.botsGetAvatar]: (input: { readonly botId: BotId; readonly hash: string }) =>
      bots.getAvatarImage(input.botId, input.hash).pipe(
        Effect.map((base64) => ({ base64 })),
        Effect.mapError(operationError("Failed to load the bot avatar.", input.botId)),
      ),
    [WS_METHODS.botsGet]: (input: { readonly id: BotId }) =>
      bots.getSummary({ id: input.id }).pipe(
        Effect.mapError(operationError("Failed to load bot.", input.id)),
        Effect.flatMap((bot) =>
          bot === null ? Effect.fail(notFound(input.id)) : Effect.succeed({ bot }),
        ),
      ),
    [WS_METHODS.botsNotesMdCheck]: (input: { readonly vaultPath: string }) =>
      bots.notesMdStatus(input.vaultPath),
    [WS_METHODS.botsCreate]: (input: Parameters<typeof bots.create>[0]) =>
      bots.create(input).pipe(
        Effect.map((bot) => ({ bot })),
        Effect.mapError(operationError("Failed to create bot.")),
      ),
    [WS_METHODS.botsUpdate]: Effect.fn("BotsRpcHandlers.update")(function* (input: BotUpdateInput) {
      const preference = input.preferredModelSelection;
      const previous =
        preference === undefined
          ? undefined
          : (yield* requireBot(input.id)).preferredModelSelection;
      const bot = yield* bots
        .update(input)
        .pipe(Effect.mapError(operationError("Failed to update bot.", input.id)));
      const preferenceChanged =
        preference !== undefined &&
        (preference === null || previous == null
          ? preference !== previous
          : !modelSelectionsEqual(preference, previous));
      if (preferenceChanged && bot.archivedAt === null) yield* syncMainThreadModelQuietly(bot);
      return { bot };
    }),
    [WS_METHODS.botsDelete]: (input: { readonly id: BotId }) =>
      bots.delete({ id: input.id }).pipe(
        Effect.mapError(operationError("Failed to delete bot.", input.id)),
        Effect.flatMap((deleted) =>
          deleted ? Effect.succeed({ id: input.id }) : Effect.fail(notFound(input.id)),
        ),
      ),
    [WS_METHODS.botsEnsureMainThread]: (input: { readonly botId: BotId }) =>
      ensureMainThread(input.botId),
    [WS_METHODS.botsMemoryList]: Effect.fn("BotsRpcHandlers.memoryList")(
      function* (input: { readonly botId: BotId }) {
        const bot = yield* requireBot(input.botId);
        const files = yield* botMemory.listFiles(bot);
        const identityDrift = yield* botMemory.identityDrift(bot);
        return { files, identityDrift };
      },
      Effect.mapError(operationError("Failed to list bot memory.")),
    ),
    [WS_METHODS.botsMemoryRead]: Effect.fn("BotsRpcHandlers.memoryRead")(
      function* (input: { readonly botId: BotId; readonly relativePath: string }) {
        const bot = yield* requireBot(input.botId);
        const file = yield* botMemory.readFile(bot, input.relativePath);
        return { file };
      },
      Effect.mapError(operationError("Failed to read bot memory.")),
    ),
    [WS_METHODS.botsMemoryWrite]: Effect.fn("BotsRpcHandlers.memoryWrite")(
      function* (input: {
        readonly botId: BotId;
        readonly relativePath: string;
        readonly content: string;
        readonly expectedSha256?: string | null | undefined;
      }) {
        const bot = yield* requireActiveBot(input.botId);
        const file = yield* botMemory.writeFile(bot, input);
        return { file };
      },
      Effect.mapError(operationError("Failed to write bot memory.")),
    ),
    [WS_METHODS.botsPlaybooksList]: Effect.fn("BotsRpcHandlers.playbooksList")(
      function* (input: { readonly botId: BotId }) {
        const bot = yield* requireBot(input.botId);
        const playbooks = yield* botMemory.listPlaybooks(bot);
        return { playbooks };
      },
      Effect.mapError(operationError("Failed to list bot playbooks.")),
    ),
    [WS_METHODS.botsPlaybooksSave]: Effect.fn("BotsRpcHandlers.playbooksSave")(
      function* (input: {
        readonly botId: BotId;
        readonly slug: string;
        readonly title: string;
        readonly description?: string | null | undefined;
        readonly content: string;
        readonly expectedSha256?: string | null | undefined;
      }) {
        const bot = yield* requireActiveBot(input.botId);
        const playbook = yield* botMemory.savePlaybook(bot, input);
        return { playbook };
      },
      Effect.mapError(operationError("Failed to save bot playbook.")),
    ),
    [WS_METHODS.botsWorkflowStart]: (input: BotWorkflowStartInput) =>
      invokeWorkflow<PreviewAutomationWorkflowStartResult>({
        request: input,
        operation: "workflowStart",
      }).pipe(Effect.map((result) => ({ tabId: result.tabId, startedAt: result.startedAt }))),
    [WS_METHODS.botsWorkflowStop]: (input: BotWorkflowStopInput) =>
      invokeWorkflow<PreviewAutomationWorkflowResult & { readonly tabId?: string }>({
        request: input,
        operation: "workflowStop",
      }).pipe(
        Effect.map((result) => ({
          tabId: result.tabId ?? input.tabId ?? "",
          startedAt: result.startedAt,
          stoppedAt: result.stoppedAt,
          startUrl: result.startUrl,
          steps: result.steps,
          markdown: result.markdown,
        })),
      ),
    [WS_METHODS.botsSettingsGet]: (_input: Record<string, never>) =>
      bots.getSettings.pipe(
        Effect.map((settings) => ({ settings })),
        Effect.mapError(operationError("Failed to load bot settings.")),
      ),
    [WS_METHODS.botsSettingsUpdate]: (input: BotSettingsUpdateInput) =>
      bots.updateSettings(input).pipe(
        // Bots without their own model follow the new default from their next turn.
        Effect.tap(() =>
          input.defaultModelSelection === undefined
            ? Effect.void
            : bots.list().pipe(
                Effect.flatMap((records) =>
                  Effect.forEach(
                    records.filter((bot) => bot.preferredModelSelection === null),
                    syncMainThreadModelQuietly,
                    { discard: true },
                  ),
                ),
                Effect.ignore,
              ),
        ),
        Effect.map((settings) => ({ settings })),
        Effect.mapError(operationError("Failed to save bot settings.")),
      ),
    [WS_METHODS.botsConnectedAppsConfigure]: (input: BotConnectedAppConfigureInput) =>
      botConnectedApps.configureApp(input).pipe(
        Effect.map((entry) => ({ entry })),
        Effect.mapError(operationError("Failed to configure the connected app.")),
      ),
    [WS_METHODS.botsConnectedAppsCatalog]: (_input: Record<string, never>) =>
      botConnectedApps.listCatalog().pipe(
        Effect.map((apps) => ({ apps })),
        Effect.mapError(operationError("Failed to list connected apps.")),
      ),
    [WS_METHODS.botsConnectedAppsSetupRecipe]: (input: { readonly appId: string }) =>
      botConnectedApps.getSetupRecipe(input.appId).pipe(
        Effect.map((recipe) => ({ recipe })),
        Effect.mapError(operationError("Failed to load the connected app setup recipe.")),
      ),
  };
}
