import {
  isRuntimeModeAbove,
  RuntimeMode,
  type BotRecord,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotStore from "./BotStore.ts";

const isRuntimeMode = Schema.is(RuntimeMode);

/**
 * The archived bot whose main chat a task posts into, if any. Archiving pauses a bot's routines;
 * this holds one turned back on while the bot stays archived. A failed read lets the routine run.
 */
export const archivedRoutineBot = Effect.fn("BotRoutineHold.archivedRoutineBot")(function* (
  store: Option.Option<BotStore.BotStore["Service"]>,
  threadId: string | null,
) {
  if (threadId === null || Option.isNone(store)) return null;
  const bots = yield* store.value
    .listBots({ includeArchived: true })
    .pipe(Effect.orElseSucceed((): ReadonlyArray<BotRecord> => []));
  return bots.find((bot) => bot.mainThreadId === threadId && bot.archivedAt !== null) ?? null;
});

export const archivedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is archived, so its routines are on hold. Unarchive the bot to run them again.`;

export const makeBotRoutineStartCheck = Effect.gen(function* () {
  const store = Option.getOrUndefined(yield* Effect.serviceOption(BotStore.BotStore));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));

  return Effect.fn("BotRoutineHold.checkStart")(function* (
    thread: Pick<
      OrchestrationV2ThreadShell,
      "id" | "projectId" | "runtimeMode" | "interactionMode"
    >,
    message: Pick<OrchestrationV2ConversationMessage, "id" | "scheduledTaskId">,
  ) {
    if (message.scheduledTaskId === undefined || store === undefined) return null;
    const bots = yield* store.listBots({ includeArchived: true });
    const owner = bots.find((bot) => bot.mainThreadId === thread.id);
    if (owner === undefined) return null;
    if (owner.archivedAt !== null) return archivedRoutineMessage(owner);
    if (sql === undefined) return "Could not verify this bot routine's authorization.";
    const [task] = yield* sql<{
      readonly enabled: number;
      readonly thread_id: string | null;
      readonly project_id: string;
      readonly runtime_mode: unknown;
      readonly interaction_mode: unknown;
    }>`
      SELECT enabled, thread_id, project_id, runtime_mode, interaction_mode FROM scheduled_tasks
      WHERE task_id = ${message.scheduledTaskId}
    `;
    if (
      task === undefined ||
      task.thread_id !== thread.id ||
      task.project_id !== thread.projectId
    ) {
      return "This bot routine was cancelled or moved before it could start.";
    }
    if (!task.enabled && !message.id.endsWith(":manual")) return "This bot routine is paused.";
    if (
      !isRuntimeMode(task.runtime_mode) ||
      isRuntimeModeAbove(thread.runtimeMode, task.runtime_mode) ||
      (task.interaction_mode !== thread.interactionMode && task.interaction_mode !== "default")
    ) {
      return "This bot routine's execution mode exceeds the authorized mode.";
    }
    return null;
  });
});
