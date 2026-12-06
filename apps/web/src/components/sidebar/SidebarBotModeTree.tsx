import type { BotId, BotWithLiveState, EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useLocation, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { BotAvatarBadge } from "../bots/BotAvatarBadge";
import {
  type BotActivity,
  type BotOwnedThread,
  type BotOwner,
  botThreadOwners,
  threadOwnerKey,
} from "../bots/botActivity";
import { BotStatusDot, botActivityLabel } from "../bots/BotStatusDot";
import { Badge } from "../ui/badge";
import { useSidebar } from "../ui/sidebar";
import type { SidebarBotsState } from "./SidebarBotsSection";

const CollapsedGroupIdsSchema = Schema.Array(Schema.String);
// The boring sidebar's project folders preview this many threads too.
const GROUP_PREVIEW_COUNT = 6;
const OTHER_GROUP_ID = "other";

type SidebarBotTreeBot = BotOwner & Pick<BotWithLiveState, "archivedAt">;

type SidebarBotTreeThread = BotOwnedThread &
  Pick<EnvironmentThreadShell, "archivedAt" | "latestUserMessageAt" | "latestRun" | "updatedAt">;

const botKey = (environmentId: EnvironmentId, botId: BotId) => `${environmentId}\u0000${botId}`;

export function useOpenBotWorkspace() {
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  return useStableCallback((botId: BotId) => {
    setOpenMobile(false);
    void router.navigate({ to: "/bots/$botId", params: { botId } });
  });
}

export function useSelectedSidebarBotId(): BotId | null {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (/^\/bots\/([^/]+)\/?$/.exec(pathname)?.[1] as BotId | undefined) ?? null;
}

function botTreeThreadActivityMs(
  thread: Pick<EnvironmentThreadShell, "latestUserMessageAt" | "latestRun" | "updatedAt">,
): number {
  const timestamp = resolveThreadActivityTimestamp(thread);
  return timestamp === null ? 0 : Date.parse(timestamp);
}

export function groupSidebarBotThreads<B extends SidebarBotTreeBot, T extends SidebarBotTreeThread>(
  bots: readonly B[],
  threads: readonly T[],
): ReadonlyArray<{ readonly bot: B; readonly threads: readonly T[] }> {
  const owners = botThreadOwners(bots, threads);
  const threadsByBot = new Map<string, T[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const owner = owners.get(threadOwnerKey(thread));
    if (owner === undefined) continue;
    const key = botKey(owner.environmentId, owner.id);
    const botThreads = threadsByBot.get(key);
    if (botThreads === undefined) threadsByBot.set(key, [thread]);
    else botThreads.push(thread);
  }
  // The group's header stands for the main chat; the work it delegated follows, newest first.
  const isMain = (bot: B, thread: T) =>
    thread.id === bot.mainThreadId && thread.environmentId === bot.environmentId;
  return bots
    .filter((bot) => bot.archivedAt === null)
    .map((bot) => ({
      bot,
      threads: (threadsByBot.get(botKey(bot.environmentId, bot.id)) ?? [])
        .filter((thread) => !isMain(bot, thread))
        .toSorted((left, right) => botTreeThreadActivityMs(right) - botTreeThreadActivityMs(left)),
    }));
}

/**
 * What bot mode groups: the list's active threads and the work bots delegated, which the
 * regular list keeps inside its parent. Delegated work that is pinned, snoozed or settled
 * stays out, as it would in the list. Each bot's header row stands for its main chat.
 */
function sidebarBotTreeThreads(input: {
  readonly bots: readonly BotOwner[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
}): EnvironmentThreadShell[] {
  const { bots, threads, activeThreads, scopedProjectKeys } = input;
  const now = new Date().toISOString();
  const owners = botThreadOwners(bots, threads);
  const listed = new Set(activeThreads.map(threadOwnerKey));
  const work = threads.filter((thread) => {
    const key = threadOwnerKey(thread);
    if (listed.has(key) || !owners.has(key) || thread.archivedAt !== null) return false;
    if (
      scopedProjectKeys !== null &&
      !scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)
    ) {
      return false;
    }
    return (
      thread.pinnedAt == null &&
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread, { now })
    );
  });
  return work.length === 0 ? [...activeThreads] : [...activeThreads, ...work];
}

/** Bot mode's last group: non-archived threads that no bot owns, newest first. */
export function sidebarBotModeOtherThreads<T extends SidebarBotTreeThread>(
  bots: readonly BotOwner[],
  threads: readonly T[],
): T[] {
  const owners = botThreadOwners(bots, threads);
  return threads
    .filter((thread) => thread.archivedAt === null && !owners.has(threadOwnerKey(thread)))
    .toSorted((left, right) => botTreeThreadActivityMs(right) - botTreeThreadActivityMs(left));
}

/**
 * The project folders' rule: an open group previews its newest threads, a closed one
 * nothing, and the open thread stays listed either way. An open group also keeps the
 * threads that are live (running or needing the user), so "show more" never hides them.
 */
export function previewSidebarBotGroup<T>(input: {
  readonly threads: readonly T[];
  readonly collapsed: boolean;
  readonly showAll: boolean;
  readonly isOpen: (thread: T) => boolean;
  readonly isLive: (thread: T) => boolean;
}): {
  readonly threads: readonly T[];
  readonly hiddenThreads: readonly T[];
  readonly canShowLess: boolean;
} {
  const { threads, collapsed, isOpen, isLive } = input;
  const hidden = collapsed
    ? threads.filter((thread) => !isOpen(thread))
    : threads.slice(GROUP_PREVIEW_COUNT).filter((thread) => !isOpen(thread) && !isLive(thread));
  const showAll = !collapsed && input.showAll;
  if (showAll || hidden.length === 0) {
    return { threads, hiddenThreads: [], canShowLess: showAll && hidden.length > 0 };
  }
  const hiddenSet = new Set(hidden);
  return {
    threads: threads.filter((thread) => !hiddenSet.has(thread)),
    hiddenThreads: hidden,
    canShowLess: false,
  };
}

/** The group's sidebar tree row; its thread rows name it as their parent. */
function botGroupRowId(groupId: string) {
  return `bot-group:${groupId}`;
}

type SidebarActivityBot = BotWithLiveState & BotActivity & Pick<BotOwner, "environmentId">;

interface SidebarBotTreeGroup {
  readonly id: string;
  readonly bot: SidebarActivityBot | null;
  readonly collapsed: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly hiddenThreads: readonly EnvironmentThreadShell[];
  readonly canShowLess: boolean;
}

/**
 * Bot mode groups the sidebar's active threads and each bot's work by bot, as boring mode
 * groups them by project. Pinned, snoozed and settled threads stay in the list's own sections.
 */
export function useSidebarBotTree(input: {
  readonly sidebarBots: SidebarBotsState;
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly routeRowThreadKey: string | null;
}) {
  const { sidebarBots, activeThreads, scopedProjectKeys, routeRowThreadKey } = input;
  const [collapsedGroupIds, setCollapsedGroupIds] = useLocalStorage(
    "r3code:sidebar-bot-mode-collapsed-groups",
    [] as readonly string[],
    CollapsedGroupIdsSchema,
  );
  const [showAllGroupIds, setShowAllGroupIds] = useState<ReadonlySet<string>>(() => new Set());
  if (!sidebarBots.treeShown) return null;

  const isOpen = (thread: EnvironmentThreadShell) => threadOwnerKey(thread) === routeRowThreadKey;
  const isLive = (thread: EnvironmentThreadShell) => resolveThreadListRowStatus(thread) !== "ready";
  const group = (
    id: string,
    bot: SidebarActivityBot | null,
    threads: readonly EnvironmentThreadShell[],
  ): SidebarBotTreeGroup => {
    const collapsed = collapsedGroupIds.includes(id);
    return {
      id,
      bot,
      collapsed,
      ...previewSidebarBotGroup({
        threads,
        collapsed,
        showAll: showAllGroupIds.has(id),
        isOpen,
        isLive,
      }),
    };
  };
  const treeThreads = sidebarBotTreeThreads({
    bots: sidebarBots.bots,
    threads: sidebarBots.threads,
    activeThreads,
    scopedProjectKeys,
  });
  const botGroups = groupSidebarBotThreads(sidebarBots.bots, treeThreads).map(({ bot, threads }) =>
    group(bot.id, bot, threads),
  );
  const otherThreads = sidebarBotModeOtherThreads(sidebarBots.bots, activeThreads);
  const groups =
    otherThreads.length === 0
      ? botGroups
      : [...botGroups, group(OTHER_GROUP_ID, null, otherThreads)];
  const groupIds = groups.map((entry) => entry.id);
  const treeRowKeys = groups.flatMap((entry) => entry.threads.map(threadOwnerKey));
  return {
    groups,
    hasBots: botGroups.length > 0,
    allCollapsed: groups.length > 0 && groups.every((entry) => entry.collapsed),
    /** The list's threads plus the delegated work only the tree draws, for its rows' actions. */
    withTreeThreads: (byKey: Map<string, EnvironmentThreadShell>) => {
      const extra = treeThreads.filter((thread) => !byKey.has(threadOwnerKey(thread)));
      return extra.length === 0
        ? byKey
        : new Map([...byKey, ...extra.map((thread) => [threadOwnerKey(thread), thread] as const)]);
    },
    /** Keyboard order: the tree's rows come first, under the Bots header, then Pinned. */
    rowKeys: (orderedThreadKeys: readonly string[]) => {
      const activeKeys = new Set(activeThreads.map(threadOwnerKey));
      return [...treeRowKeys, ...orderedThreadKeys.filter((key) => !activeKeys.has(key))];
    },
    /** The tree draws these rows itself; the list's sortable items leave them out. */
    drawsRow: (key: string) => treeRowKeys.includes(key),
    toggleGroup: (id: string) =>
      setCollapsedGroupIds((current) =>
        current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
      ),
    toggleShowAll: (id: string) =>
      setShowAllGroupIds((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    setAllCollapsed: (collapsed: boolean) => setCollapsedGroupIds(collapsed ? groupIds : []),
  };
}

export type SidebarBotTree = NonNullable<ReturnType<typeof useSidebarBotTree>>;

function SidebarBotGroupHeader({
  group,
  selected,
  onToggle,
  onOpenBot,
}: {
  readonly group: SidebarBotTreeGroup;
  readonly selected: boolean;
  readonly onToggle: () => void;
  readonly onOpenBot: (botId: BotId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const rowId = botGroupRowId(group.id);
  const hiddenCount = group.collapsed ? group.hiddenThreads.length : 0;
  const count =
    hiddenCount > 0 ? (
      <span className="shrink-0 text-3xs text-sidebar-muted-foreground tabular-nums">
        {hiddenCount}
      </span>
    ) : null;
  const chevron = (
    <ChevronDownIcon
      aria-hidden
      className={cn("size-3.5 transition-transform", group.collapsed && "-rotate-90")}
    />
  );
  const { bot } = group;
  if (bot === null) {
    return (
      <li className="mt-1 list-none" data-testid="sidebar-bot-mode-other-group">
        <button
          type="button"
          data-sidebar-row={rowId}
          aria-expanded={!group.collapsed}
          onClick={onToggle}
          className="flex h-8 w-full cursor-pointer items-center gap-0.5 rounded-md pr-2 text-left text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex size-6 shrink-0 items-center justify-center">{chevron}</span>
          <span className="min-w-0 flex-1 truncate text-xs font-medium">
            <T>Other threads</T>
          </span>
          {count}
        </button>
      </li>
    );
  }
  const pendingCount = bot.pendingApprovalsCount + bot.pendingQuestionsCount;
  const detail = bot.activity === "idle" ? `@${bot.handle}` : m(botActivityLabel(bot.activity));
  return (
    <li className="mt-1 list-none first:mt-0" data-testid="sidebar-bot-mode-bot-group">
      <div
        className={cn(
          "flex items-center gap-0.5 rounded-md pr-2",
          selected ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          aria-expanded={!group.collapsed}
          aria-label={
            group.collapsed ? gt`Expand ${{ bot: bot.name }}` : gt`Collapse ${{ bot: bot.name }}`
          }
          data-sidebar-action-for={rowId}
          onClick={onToggle}
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {chevron}
        </button>
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          data-sidebar-row={rowId}
          data-testid="sidebar-bot-mode-bot-row"
          onClick={() => onOpenBot(bot.id)}
          className="flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="relative inline-flex shrink-0">
            <BotAvatarBadge
              avatar={bot.avatar}
              imageOwner={{ botId: bot.id, environmentId: bot.environmentId }}
              size="sm"
            />
            <BotStatusDot
              status={bot.activity}
              decorative
              className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-sidebar"
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground">
                {bot.name}
              </span>
              {pendingCount > 0 ? (
                <Badge size="sm" variant={bot.pendingApprovalsCount > 0 ? "warning" : "info"}>
                  {pendingCount}
                </Badge>
              ) : null}
            </span>
            <span className="mt-0.5 block truncate text-xs text-sidebar-muted-foreground">
              {detail}
            </span>
          </span>
        </button>
        {count}
      </div>
    </li>
  );
}

/**
 * The tree's rows, drawn at the top of the list, right under the Bots header. Thread rows come
 * from the list itself, so they carry its settle and un-settle actions and its context menu.
 */
export function SidebarBotModeGroups({
  tree,
  revealRowClassName,
  renderThreadRow,
}: {
  readonly tree: SidebarBotTree;
  readonly revealRowClassName: string;
  readonly renderThreadRow: (thread: EnvironmentThreadShell, parentRowId: string) => ReactNode;
}) {
  const gt = useGT();
  const onOpenBot = useOpenBotWorkspace();
  const selectedBotId = useSelectedSidebarBotId();
  return tree.groups.flatMap((group) => {
    const rowId = botGroupRowId(group.id);
    const showMore = !group.collapsed && group.hiddenThreads.length > 0;
    return [
      <SidebarBotGroupHeader
        key={`bot-group:${group.id}`}
        group={group}
        selected={group.bot !== null && selectedBotId === group.bot.id}
        onToggle={() => tree.toggleGroup(group.id)}
        onOpenBot={onOpenBot}
      />,
      ...group.threads.map((thread) => renderThreadRow(thread, rowId)),
      showMore || group.canShowLess ? (
        <li key={`bot-group-more:${group.id}`} className="list-none">
          <button
            type="button"
            data-sidebar-row={`${rowId}:more`}
            data-sidebar-parent={rowId}
            data-testid="sidebar-bot-mode-group-more"
            onClick={() => tree.toggleShowAll(group.id)}
            className={revealRowClassName}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-4 shrink-0", !showMore && "rotate-180")}
            />
            {showMore
              ? gt`${plural(
                  { count: group.hiddenThreads.length },
                  {
                    one: part`Show ${{ count: group.hiddenThreads.length }} more`,
                    other: part`Show ${{ count: group.hiddenThreads.length }} more`,
                  },
                )}`
              : gt`Show less`}
          </button>
        </li>
      ) : null,
    ];
  });
}
