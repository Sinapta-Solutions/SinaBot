import { type BotRecord, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { botDesignGuide } from "../../../bots/BotDesignGuide.ts";
import { createdOverLink } from "../../../bots/BotLinkAccess.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotOpenViking from "../../../bots/BotOpenViking.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import { assertNotLinked, fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { BotsToolkit } from "./tools.ts";
import * as BotApps from "./apps.ts";
import * as BotFactory from "./factory.ts";

const botMemoryReadPath = (relativePath: string) =>
  relativePath === "IDENTITY.md" ||
  relativePath === "MEMORY.md" ||
  /^(?:topics|playbooks)\/[a-z0-9][a-z0-9-_]{0,63}\.md$/.test(relativePath);

const botMemoryWritePath = (relativePath: string) =>
  relativePath === "MEMORY.md" || /^topics\/[a-z0-9][a-z0-9-_]{0,63}\.md$/.test(relativePath);

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const botServiceFailure = (_error: BotService.BotServiceError) => unavailable();

const ownedBotTurn = Effect.fn("mcp.bots.ownedMemoryTurn")(function* () {
  const context = yield* loadCaller();
  yield* assertNotLinked(context, "access this environment's long-term bot memory");
  const thread = context.caller;
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  if (
    thread === undefined ||
    thread.activeRunId === null ||
    invocation.thread === undefined ||
    thread.providerInstanceId !== invocation.thread.providerInstanceId
  ) {
    return yield* invalid("Long-term bot memory needs an active turn on this bot's thread.");
  }
  const owner = yield* BotFactory.callingBot();
  if (owner?.bot == null || owner.bot.archivedAt !== null)
    return yield* invalid("This thread has no active bot.");
  return {
    botId: owner.bot.id,
    threadId: thread.id,
    runId: thread.activeRunId,
    provider: invocation.thread.providerInstanceId,
  };
});

const memoryFailure = (
  error:
    | BotMemoryService.BotMemoryPathError
    | BotMemoryService.BotMemoryConflictError
    | BotMemoryService.BotMemoryIoError,
) =>
  error._tag === "BotMemoryIoError"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const requireBot = Effect.fn("mcp.bots.requireBot")(function* (botId: BotRecord["id"]) {
  const bots = yield* BotService.BotService;
  const bot = yield* bots.get({ id: botId }).pipe(Effect.mapError(botServiceFailure));
  if (bot === null) return yield* invalid("The bot was not found.");
  return bot;
});

const requireActiveBot = Effect.fn("mcp.bots.requireActiveBot")(function* (botId: BotRecord["id"]) {
  const bot = yield* requireBot(botId);
  if (bot.archivedAt !== null) return yield* invalid("An archived bot cannot start new work.");
  return bot;
});

/**
 * Work a link paired below full access started may act only for bots that link created: the
 * rest are this environment's, with grants such as connected apps the link must not borrow.
 */
const requireLinkMayActFor = Effect.fn("mcp.bots.requireLinkMayActFor")(function* (
  bot: BotRecord,
  what: string,
) {
  const context = yield* loadCaller();
  const origin = fencingLinkOrigin(context);
  if (origin !== undefined && !createdOverLink(bot, origin)) {
    yield* assertNotLinked(context, `${what}, a bot that link did not create`);
  }
  return bot;
});

/**
 * A bot's thread acts only as that bot: it can't write another bot's memory or playbooks, start
 * its threads, or hand off in its name. A user's thread or outside client acts for the user.
 */
const requireActingAs = Effect.fn("mcp.bots.requireActingAs")(function* (
  botId: BotRecord["id"],
  action: string,
) {
  const caller = yield* BotFactory.callingBot();
  if (caller !== undefined && caller.botId !== botId) {
    const handle = caller.bot === null ? "this bot" : `@${caller.bot.handle}`;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `A bot's thread can only ${action} for itself; ${handle} can send the work to the other bot's main chat with t3_thread_send instead.`,
    });
  }
  const bot = yield* requireActiveBot(botId);
  return yield* requireLinkMayActFor(bot, `${action} for @${bot.handle}`);
});

export const layer = McpToolAccess.toLayer(BotsToolkit, {
  bot_design_guide: McpToolAccess.reads(() => Effect.succeed({ guide: botDesignGuide })),
  bot_create: McpToolAccess.actsAsCallerAcrossLinks(
    BotFactory.create,
    BotFactory.checkFactoryCallerHere,
  ),
  bot_update: McpToolAccess.actsAsCallerAcrossLinks(
    BotFactory.update,
    BotFactory.checkFactoryCallerHere,
  ),
  bot_hatch_setup: McpToolAccess.writesWithCapability(BotFactory.setupHatch),
  bot_app_tools: McpToolAccess.reads(BotApps.listAppTools),
  bot_app_call: McpToolAccess.writesWithCapability(BotApps.callAppTool),

  bot_list: McpToolAccess.reads((_input) =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const records = yield* bots.list().pipe(Effect.mapError(botServiceFailure));
      return {
        bots: records.map((bot) => ({
          id: bot.id,
          name: bot.name,
          handle: bot.handle,
          ...(bot.title === undefined ? {} : { title: bot.title }),
          assignedProjectIds: bot.assignedProjectIds,
          browserProfileId: bot.browserProfileId,
          preferredModelSelection: bot.preferredModelSelection,
          connectedAppIds: bot.connectedAppIds,
          skillNames: bot.skillNames,
          canCreateBots: bot.canCreateBots === true,
          mainThreadId: bot.mainThreadId,
        })),
      };
    }),
  ),

  bot_memory_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      if (!botMemoryReadPath(input.relativePath)) {
        return yield* invalid(
          "Read IDENTITY.md, MEMORY.md, topics/<slug>.md, or playbooks/<slug>.md.",
        );
      }
      const bot = yield* requireBot(input.botId);
      const memory = yield* BotMemoryService.BotMemoryService;
      const file = yield* memory
        .readFile(bot, input.relativePath)
        .pipe(Effect.mapError(memoryFailure));
      return { file };
    }),
  ),

  bot_memory_write: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        if (!botMemoryWritePath(input.relativePath)) {
          return yield* invalid("Write MEMORY.md or topics/<slug>.md.");
        }
        const bot = yield* requireActingAs(input.botId, "write memory");
        const memory = yield* BotMemoryService.BotMemoryService;
        const file = yield* memory
          .writeFile(bot, {
            relativePath: input.relativePath,
            content: input.content,
            ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
          })
          .pipe(Effect.mapError(memoryFailure));
        return { file };
      }),
    // A link's own bots only, which requireActingAs holds it to.
    { linkedCallers: "allowed" },
  ),

  bot_memory_search: McpToolAccess.readsAsCaller(({ subject }) =>
    Effect.gen(function* () {
      yield* ownedBotTurn();
      const viking = yield* Effect.serviceOption(BotOpenViking.BotOpenViking);
      if (Option.isNone(viking)) return { notes: [] };
      const notes = yield* viking.value
        .recall(subject, true)
        .pipe(Effect.mapError(() => unavailable()));
      return { notes };
    }),
  ),

  bot_memory_remember: McpToolAccess.actsAsCaller(({ facts }) =>
    Effect.gen(function* () {
      const turn = yield* ownedBotTurn();
      const viking = yield* Effect.serviceOption(BotOpenViking.BotOpenViking);
      if (Option.isNone(viking)) return { queued: false };
      const queued = yield* viking.value
        .stage({ ...turn, facts })
        .pipe(Effect.mapError(() => unavailable()));
      if (queued) {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const { runs } = yield* projections
          .getThreadRecords(turn.threadId, ["runs"], { runIds: [turn.runId] })
          .pipe(Effect.mapError(() => unavailable()));
        const status = runs[0]?.status;
        if (status === "completed" || status === "failed" || status === "interrupted") {
          yield* viking.value
            .finish(turn.threadId, turn.runId, status === "completed")
            .pipe(Effect.mapError(() => unavailable()));
        }
      }
      return { queued };
    }),
  ),

  bot_playbook_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const bot = yield* requireBot(input.botId);
      const memory = yield* BotMemoryService.BotMemoryService;
      const playbooks = yield* memory.listPlaybooks(bot).pipe(Effect.mapError(memoryFailure));
      return { playbooks };
    }),
  ),

  bot_playbook_save: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const bot = yield* requireActingAs(input.botId, "save playbooks");
        const memory = yield* BotMemoryService.BotMemoryService;
        const playbook = yield* memory
          .savePlaybook(bot, {
            slug: input.slug,
            title: input.title,
            ...(input.description === undefined ? {} : { description: input.description }),
            content: input.content,
            ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
          })
          .pipe(Effect.mapError(memoryFailure));
        return { playbook };
      }),
    { linkedCallers: "allowed" },
  ),
});
