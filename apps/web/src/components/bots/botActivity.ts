import type { BotWithLiveState, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";

export type BotActivityStatus = "idle" | "working" | "needs_approval" | "needs_input" | "error";

/** What places a thread under a bot: the thread that delegated it, here or on a linked server. */
export type BotOwnedThread = Pick<EnvironmentThreadShell, "id" | "environmentId" | "lineage"> & {
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | null;
};

/** A bot, named by its server, as the bot lists from every connected server give it. */
export type BotOwner = Pick<BotWithLiveState, "id" | "mainThreadId"> & {
  readonly environmentId: EnvironmentId;
};

/** What a bot shows, read from its threads: no server tracks it. */
export type BotActivity = {
  readonly activity: BotActivityStatus;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
};

type BotActivityThread = BotOwnedThread &
  Parameters<typeof resolveThreadListRowStatus>[0] &
  Pick<EnvironmentThreadShell, "archivedAt">;

const MAX_DEPTH = 32;

const keyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
  scopedThreadKey(scopeThreadRef(environmentId, threadId));

// Forks and side chats of a bot's thread are the user's own, so only delegation counts.
function parentKey(thread: BotOwnedThread): string | null {
  if (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null
  ) {
    return keyOf(thread.environmentId, thread.lineage.parentThreadId);
  }
  const from = thread.delegatedFrom;
  return from == null ? null : keyOf(from.environmentId, from.threadId);
}

/**
 * Which bot owns each thread: a bot's main chat and everything delegated from it, down
 * any number of hops and across linked servers. Threads no bot owns are left out.
 */
export function botThreadOwners<B extends BotOwner, T extends BotOwnedThread>(
  bots: readonly B[],
  threads: readonly T[],
): ReadonlyMap<string, B> {
  const owners = new Map<string, B | null>();
  for (const bot of bots) {
    if (bot.mainThreadId !== null) owners.set(keyOf(bot.environmentId, bot.mainThreadId), bot);
  }
  const byKey = new Map(threads.map((thread) => [keyOf(thread.environmentId, thread.id), thread]));
  const resolve = (key: string, depth: number): B | null => {
    const known = owners.get(key);
    if (known !== undefined) return known;
    const thread = byKey.get(key);
    const parent = thread === undefined || depth >= MAX_DEPTH ? null : parentKey(thread);
    const owner = parent === null ? null : resolve(parent, depth + 1);
    owners.set(key, owner);
    return owner;
  };
  const result = new Map<string, B>();
  for (const key of byKey.keys()) {
    const owner = resolve(key, 0);
    if (owner !== null) result.set(key, owner);
  }
  return result;
}

export function threadOwnerKey(thread: Pick<BotOwnedThread, "environmentId" | "id">): string {
  return keyOf(thread.environmentId, thread.id);
}

/** The bot's main chat and every thread delegated from it, on its own server or a linked one. */
export function threadsOwnedByBot<T extends BotOwnedThread>(
  bot: BotOwner,
  threads: readonly T[],
): T[] {
  const owners = botThreadOwners([bot], threads);
  return threads.filter((thread) => owners.has(threadOwnerKey(thread)));
}

/**
 * The status a bot shows: a request waiting on the user first, then a turn running in any
 * of its threads, then a failure the user has not opened yet. The thread rows' own rule
 * decides each one, so opening a failed thread or a later success clears "error".
 */
export function resolveBotActivity(threads: readonly BotActivityThread[]): BotActivity {
  let approvals = 0;
  let questions = 0;
  let working = false;
  let failed = false;
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    // A guest waiting doesn't hide that the agent is still working.
    const status = resolveThreadListRowStatus({ ...thread, pendingGuestMessageCount: 0 });
    if (status === "approval") approvals += 1;
    else if (status === "input") questions += 1;
    else if (status === "preparing" || status === "working") working = true;
    else if (status === "waiting" && thread.runtime?.status === "running") working = true;
    else if (status === "failed") failed = true;
  }
  const activity: BotActivityStatus =
    approvals > 0
      ? "needs_approval"
      : questions > 0
        ? "needs_input"
        : working
          ? "working"
          : failed
            ? "error"
            : "idle";
  return { activity, pendingApprovalsCount: approvals, pendingQuestionsCount: questions };
}

/** Bots with the status and requests their threads show now. */
export function withEffectiveBotActivity<B extends BotOwner, T extends BotActivityThread>(
  bots: readonly B[],
  threads: readonly T[],
): (B & BotActivity)[] {
  const owners = botThreadOwners(bots, threads);
  const byBot = new Map<B, T[]>();
  for (const thread of threads) {
    const owner = owners.get(threadOwnerKey(thread));
    if (owner === undefined) continue;
    const owned = byBot.get(owner);
    if (owned === undefined) byBot.set(owner, [thread]);
    else owned.push(thread);
  }
  return bots.map((bot) => ({ ...bot, ...resolveBotActivity(byBot.get(bot) ?? []) }));
}
