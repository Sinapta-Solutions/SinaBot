import {
  BotOperationError,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type BotId,
  type BotRecord,
  type CommandId,
  type ModelSelection,
  type Project,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as BotService from "./BotService.ts";
import { botMainThreadTitle } from "./BotIdentity.ts";
import { resolveBotDefaultModelSelection } from "./BotModelSelection.ts";
import type * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import type * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import type * as ServerSettings from "../serverSettings.ts";

const isBotOperationError = Schema.is(BotOperationError);

const operationError = (message: string, botId?: BotId) => (cause: unknown) =>
  isBotOperationError(cause)
    ? cause
    : new BotOperationError({
        message,
        ...(botId === undefined ? {} : { botId }),
        cause,
      });

const missingModelSelection = (botId: BotId) =>
  new BotOperationError({
    message: "Choose a model for this bot before launching a thread.",
    botId,
  });

export function makeBotThreadLauncher({
  bots,
  managedFolders,
  projectService,
  providerRegistry,
  serverSettings,
  threadLaunch,
  newCommandId,
}: {
  readonly bots: BotService.BotService["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"];
  readonly newCommandId: Effect.Effect<CommandId>;
}) {
  const projectForBot = Effect.fn("BotThreadLauncher.projectForBot")(function* (
    bot: BotRecord,
    projectId?: ProjectId,
  ): Effect.fn.Return<
    { readonly projectId: ProjectId; readonly project: Project | null },
    BotOperationError
  > {
    let resolvedProjectId: ProjectId;
    if (projectId !== undefined) {
      if (bot.assignedProjectIds.length > 0 && !bot.assignedProjectIds.includes(projectId)) {
        return yield* new BotOperationError({
          message: "That project is not assigned to this bot.",
          botId: bot.id,
        });
      }
      resolvedProjectId = projectId;
    } else {
      const assigned = bot.assignedProjectIds[0];
      resolvedProjectId =
        assigned ??
        (yield* managedFolders.ensureScratchProject.pipe(
          Effect.mapError(operationError("Failed to prepare a project for this bot.", bot.id)),
        )).projectId;
    }
    const project = yield* projectService
      .getById(resolvedProjectId)
      .pipe(
        Effect.mapError(operationError("Failed to load the bot project.", bot.id)),
        Effect.map(Option.getOrNull),
      );
    return { projectId: resolvedProjectId, project };
  });

  const modelForBot = Effect.fn("BotThreadLauncher.modelForBot")(function* (
    bot: BotRecord,
    project: Project | null,
    fallback?: ModelSelection,
  ) {
    const [settings, providers, botSettings] = yield* Effect.all(
      [serverSettings.getSettings, providerRegistry.getProviders, bots.getSettings],
      { concurrency: 1 },
    ).pipe(Effect.mapError(operationError("Failed to resolve a model for this bot.", bot.id)));
    const resolved = resolveBotDefaultModelSelection({
      bot,
      botSettings,
      project,
      settings,
      providers,
    });
    return resolved ?? fallback ?? (yield* missingModelSelection(bot.id));
  });

  /** The bot's own mode when the user chose one, otherwise the project's default, as any thread. */
  const runtimeModeForBot = Effect.fn("BotThreadLauncher.runtimeModeForBot")(function* (
    bot: BotRecord,
    projectId: ProjectId,
    project: Project | null,
  ) {
    if (bot.defaultRuntimeMode != null) return bot.defaultRuntimeMode;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(operationError("Failed to resolve a mode for this bot.", bot.id)),
    );
    return resolveProjectSettings(settings, projectId, project).settings.defaultRuntimeMode;
  });

  const createMainThread = Effect.fn("BotThreadLauncher.createMainThread")(function* (
    bot: BotRecord,
    fallbackModel?: ModelSelection,
    firstMessage?: { readonly text: string; readonly senderThreadId?: ThreadId },
  ) {
    const { projectId, project } = yield* projectForBot(bot);
    const runtimeMode = yield* runtimeModeForBot(bot, projectId, project);
    const result = yield* threadLaunch
      .launch({
        commandId: yield* newCommandId,
        projectId,
        title: botMainThreadTitle(bot.name),
        titleRenamed: true,
        modelSelection: yield* modelForBot(bot, project, fallbackModel),
        runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        ...(firstMessage === undefined
          ? {}
          : {
              initialMessage: {
                ...(firstMessage.senderThreadId === undefined
                  ? {}
                  : { senderThreadId: firstMessage.senderThreadId }),
                text: firstMessage.text,
                attachments: [],
              },
            }),
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(Effect.mapError(operationError("Failed to launch the bot thread.", bot.id)));
    yield* bots
      .setMainThreadId({ id: bot.id, threadId: result.threadId })
      .pipe(Effect.mapError(operationError("Failed to save the bot main thread.", bot.id)));
    return { threadId: result.threadId, projectId, runtimeMode };
  });

  return { modelForBot, runtimeModeForBot, createMainThread };
}
