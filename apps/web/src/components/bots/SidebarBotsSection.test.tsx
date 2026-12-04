import type {
  BotId,
  BotWithLiveState,
  EnvironmentId,
  OrchestrationV2LinkedBot,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell, ThreadRunSummary } from "@t3tools/client-runtime/state/shell";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  resolveEffectiveBotActivity,
  threadsOwnedByBot,
  withEffectiveBotActivity,
} from "./botActivity";

import { filterSidebarV2VisibleThreads } from "../Sidebar.logic";
import {
  botMainChatChildKeys,
  filterOutBotMainThreads,
  filterOutBotOwnedSidebarThreads,
  groupSidebarBotThreads,
  previewSidebarBotGroup,
  sidebarBotModeOtherThreads,
  sidebarThreadOwningBot,
} from "../sidebar/SidebarBotModeTree";
import {
  pendingBotRequestCount,
  sidebarBotDetailKind,
  visibleSidebarBots,
} from "../sidebar/SidebarBotsSection";

vi.mock(import("gt-react"), async (importOriginal) => {
  const actual = await importOriginal();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return {
    ...actual,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: () => sourceGT,
    useMessages: () => actual.mFallback,
  };
});

// Two linked servers, as the ROG and a MacBook: bots and threads live on one of them.
const rog = "environment-rog" as EnvironmentId;
const mac = "environment-mac" as EnvironmentId;

type TestBot = BotWithLiveState & { readonly environmentId: EnvironmentId };

function bot(overrides: Partial<TestBot>): TestBot {
  return {
    environmentId: rog,
    id: "bot-1" as BotId,
    name: "Repo Engineer",
    handle: "repo-engineer",
    rolePrompt: "Own repository work.",
    title: "Repository engineer",
    avatar: { kind: "monogram", value: "RE", color: "info" },
    identityHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: null,
    memoryRoot: "/tmp/bot-1",
    createdAt: "2026-04-25T00:00:00.000Z",
    updatedAt: "2026-04-25T00:00:00.000Z",
    archivedAt: null,
    activity: "idle",
    pendingApprovalsCount: 0,
    pendingQuestionsCount: 0,
    activeThreadsCount: 0,
    unreadCount: 0,
    identityDrift: false,
    ...overrides,
  };
}

type SidebarThreadFixture = {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly managedByBotId?: BotId | null | undefined;
  readonly source?: {
    readonly managedByBotId?: BotId;
    readonly managedByLinkedBot?: OrchestrationV2LinkedBot;
  };
  readonly archivedAt: string | null;
  readonly latestUserMessageAt: string | null;
  readonly latestRun: ThreadRunSummary | null;
  readonly updatedAt: string;
};

function runSummary(overrides: Partial<ThreadRunSummary> = {}): ThreadRunSummary {
  return {
    runId: "run-1" as RunId,
    status: "completed",
    requestedAt: null,
    startedAt: null,
    completedAt: "2026-04-25T12:00:00.000Z",
    assistantMessageId: null,
    ...overrides,
  };
}

function thread(overrides: Partial<SidebarThreadFixture> = {}): SidebarThreadFixture {
  return {
    id: "thread-1" as ThreadId,
    environmentId: rog,
    managedByBotId: null,
    archivedAt: null,
    latestUserMessageAt: null,
    latestRun: null,
    updatedAt: "2026-04-25T12:00:00.000Z",
    ...overrides,
  };
}

describe("visibleSidebarBots", () => {
  it("removes archived bots", () => {
    const active = bot({ id: "bot-active" as BotId });
    const archived = bot({
      id: "bot-archived" as BotId,
      archivedAt: "2026-04-25T01:00:00.000Z",
    });
    expect(visibleSidebarBots([active, archived]).map((entry) => entry.id)).toEqual(["bot-active"]);
  });
});

describe("pendingBotRequestCount", () => {
  it("adds the approvals and questions waiting on the user", () => {
    expect(
      pendingBotRequestCount(bot({ pendingApprovalsCount: 2, pendingQuestionsCount: 1 })),
    ).toBe(3);
    expect(pendingBotRequestCount(bot({}))).toBe(0);
  });
});

describe("sidebarBotDetailKind", () => {
  it("uses activity status for non-idle bots", () => {
    expect(sidebarBotDetailKind(bot({ activity: "needs_approval" }))).toBe("needs_approval");
    expect(sidebarBotDetailKind(bot({ activity: "working" }))).toBe("working");
  });

  it("uses title for idle bots when present", () => {
    expect(sidebarBotDetailKind(bot({ activity: "idle" }))).toBe("title");
  });

  it("falls back to handle for idle bots without a title", () => {
    expect(sidebarBotDetailKind(bot({ activity: "idle", title: undefined }))).toBe("handle");
  });
});

describe("sidebarThreadOwningBot", () => {
  it("prefers the presented owner and falls back to the source shell", () => {
    const owner = bot({ id: "bot-owner" as BotId });
    expect(sidebarThreadOwningBot(thread({ managedByBotId: owner.id }), [owner])).toBe(owner);
    expect(
      sidebarThreadOwningBot(
        thread({ managedByBotId: undefined, source: { managedByBotId: owner.id } }),
        [owner],
      ),
    ).toBe(owner);
  });

  it("matches a bot by its server too, not by its id alone", () => {
    const onRog = bot({ id: "bot-same-id" as BotId, environmentId: rog });
    const macThread = thread({ environmentId: mac, managedByBotId: onRog.id });
    // A thread on the Mac managed by a Mac bot is not the ROG bot's, whatever the ids say.
    expect(sidebarThreadOwningBot(macThread, [onRog])).toBeNull();
  });
});

describe("a bot's thread on another machine", () => {
  // The ROG's R3 Code Manager launched a sync on the MacBook: the thread runs there.
  const manager = bot({
    id: "bot-r3-manager" as BotId,
    environmentId: rog,
    mainThreadId: "thread-manager-main" as ThreadId,
  });
  const hatch = bot({ id: "bot-hatch" as BotId, environmentId: mac });
  const sync = thread({
    id: "thread-sync" as ThreadId,
    environmentId: mac,
    source: { managedByLinkedBot: { botId: manager.id, environmentId: rog } },
  });
  const macUserThread = thread({ id: "thread-mac-user" as ThreadId, environmentId: mac });

  it("nests under that bot, not under Other threads", () => {
    const groups = groupSidebarBotThreads([manager, hatch], [sync, macUserThread]);
    expect(groups.map((group) => [group.bot.id, group.threads.map((entry) => entry.id)])).toEqual([
      ["bot-r3-manager", ["thread-sync"]],
      ["bot-hatch", []],
    ]);
    expect(sidebarBotModeOtherThreads([manager, hatch], [sync, macUserThread])).toEqual([
      macUserThread,
    ]);
    expect(threadsOwnedByBot(manager, [sync, macUserThread])).toEqual([sync]);
  });

  it("stays a plain thread while its bot's machine is not connected", () => {
    expect(sidebarBotModeOtherThreads([hatch], [sync])).toEqual([sync]);
    expect(filterOutBotOwnedSidebarThreads([sync], [hatch])).toEqual([sync]);
    expect(filterOutBotOwnedSidebarThreads([sync], [manager, hatch])).toEqual([]);
  });

  it("brings its approvals and questions to the bot", () => {
    const waiting = (id: string, request: "approval" | "input") =>
      ({
        ...activityThread(id),
        environmentId: mac,
        hasPendingApprovals: request === "approval",
        hasPendingUserInput: request === "input",
        source: { managedByLinkedBot: { botId: manager.id, environmentId: rog } },
      }) as ActivityThreadFixture;
    const [withApproval] = withEffectiveBotActivity(
      [manager],
      [waiting("thread-sync", "approval"), waiting("thread-sync-2", "input")],
    );
    expect(withApproval?.activity).toBe("needs_approval");
    expect(withApproval?.pendingApprovalsCount).toBe(1);
    expect(withApproval?.pendingQuestionsCount).toBe(1);
    const [withQuestion] = withEffectiveBotActivity([manager], [waiting("thread-sync-2", "input")]);
    expect(withQuestion?.activity).toBe("needs_input");
    // Requests in its threads on its own server reach it through that server's inbox instead.
    const [local] = withEffectiveBotActivity(
      [manager],
      [{ ...waiting("thread-local", "approval"), environmentId: rog }],
    );
    expect(local).toBe(manager);
  });
});

describe("filterOutBotOwnedSidebarThreads", () => {
  it("keeps user threads while removing bot-managed and bot-main threads", () => {
    const owner = bot({
      id: "bot-owner" as BotId,
      mainThreadId: "thread-bot-main" as ThreadId,
    });
    const userThread = thread({ id: "thread-user" as ThreadId });
    const managedThread = thread({
      id: "thread-managed" as ThreadId,
      managedByBotId: owner.id,
    });
    const sourceManagedThread = thread({
      id: "thread-source-managed" as ThreadId,
      managedByBotId: undefined,
      source: { managedByBotId: owner.id },
    });
    const botMainThread = thread({
      id: "thread-bot-main" as ThreadId,
      managedByBotId: null,
    });

    expect(
      filterOutBotOwnedSidebarThreads(
        [userThread, managedThread, sourceManagedThread, botMainThread],
        [owner],
      ).map((entry) => entry.id),
    ).toEqual(["thread-user"]);
  });
});

describe("filterOutBotMainThreads", () => {
  it("keeps bot-managed threads and drops only the bots' main chats", () => {
    const threads = [
      { id: "main" as ThreadId, environmentId: rog, managedByBotId: null },
      { id: "managed" as ThreadId, environmentId: rog, managedByBotId: "bot-1" as BotId },
      { id: "user" as ThreadId, environmentId: rog, managedByBotId: null },
    ];
    expect(
      filterOutBotMainThreads(threads, [bot({ mainThreadId: "main" as ThreadId })]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["managed", "user"]);
  });
});

describe("children of a bot's main chat in bot mode", () => {
  // The list hides subagents and delegated tasks under their parent's row; in bot mode the
  // bot row stands for its main chat, so without this they had no row anywhere.
  const lead = bot({ environmentId: mac, mainThreadId: "lead-main" as ThreadId });
  const listedLineage = (id: string) => ({
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: id as ThreadId,
  });
  const childOf = (parent: string, id: string) => ({
    id: id as ThreadId,
    environmentId: mac,
    projectId: "project",
    archivedAt: null,
    delegatedFrom: null as EnvironmentThreadShell["delegatedFrom"],
    lineage: {
      parentThreadId: parent as ThreadId,
      relationshipToParent: "subagent" as const,
      rootThreadId: parent as ThreadId,
    },
  });
  const threads = [
    { ...childOf("lead-main", "lead-main"), lineage: listedLineage("lead-main") },
    childOf("lead-main", "delegated-task"),
    { ...childOf("user-thread", "user-thread"), lineage: listedLineage("user-thread") },
    childOf("user-thread", "user-subagent"),
    {
      ...childOf("lead-main", "rog-task"),
      environmentId: rog,
      lineage: listedLineage("rog-task"),
      delegatedFrom: { environmentId: mac, threadId: "lead-main" as ThreadId, title: "Lead" },
    },
  ];
  const delegatedUnderParent = new Set(["environment-rog\u0000rog-task"]);

  it("lists them, and still nests a regular thread's subagent under its row", () => {
    const listed = filterSidebarV2VisibleThreads(
      threads,
      null,
      delegatedUnderParent,
      botMainChatChildKeys(threads, [lead]),
    );
    expect(listed.map((thread) => thread.id)).toEqual([
      "lead-main",
      "delegated-task",
      "user-thread",
      "rog-task",
    ]);
  });

  it("leaves them under their parent outside bot mode", () => {
    expect(
      filterSidebarV2VisibleThreads(threads, null, delegatedUnderParent).map((thread) => thread.id),
    ).toEqual(["lead-main", "user-thread"]);
  });
});

describe("previewSidebarBotGroup", () => {
  const threads = Array.from({ length: 9 }, (_, index) => `t${index}`);
  const never = () => false;
  const base = { isOpen: never, isLive: never };

  it("previews six threads and hides the rest until shown", () => {
    const preview = previewSidebarBotGroup({ ...base, threads, collapsed: false, showAll: false });
    expect(preview.threads).toEqual(threads.slice(0, 6));
    expect(preview.hiddenThreads).toEqual(["t6", "t7", "t8"]);
    expect(previewSidebarBotGroup({ ...base, threads, collapsed: false, showAll: true })).toEqual({
      threads,
      hiddenThreads: [],
      canShowLess: true,
    });
  });

  it("keeps live and open threads past the preview; a closed group keeps only the open one", () => {
    const isOpen = (thread: string) => thread === "t8";
    const isLive = (thread: string) => thread === "t7";
    expect(
      previewSidebarBotGroup({ threads, collapsed: false, showAll: false, isOpen, isLive }).threads,
    ).toEqual([...threads.slice(0, 6), "t7", "t8"]);
    const collapsed = previewSidebarBotGroup({
      threads,
      collapsed: true,
      showAll: true,
      isOpen,
      isLive,
    });
    expect(collapsed.threads).toEqual(["t8"]);
    expect(collapsed.hiddenThreads).toHaveLength(8);
    expect(collapsed.canShowLess).toBe(false);
  });
});

describe("groupSidebarBotThreads", () => {
  it("groups non-archived managed threads under their owning bot, newest first", () => {
    const atlas = bot({
      id: "bot-atlas" as BotId,
      mainThreadId: "thread-atlas-main" as ThreadId,
    });
    const sentinel = bot({ id: "bot-sentinel" as BotId });
    const empty = bot({ id: "bot-empty" as BotId });
    const archivedBot = bot({
      id: "bot-archived" as BotId,
      archivedAt: "2026-04-25T01:00:00.000Z",
    });
    const atlasOlder = thread({
      id: "thread-atlas-older" as ThreadId,
      managedByBotId: atlas.id,
      latestRun: runSummary({
        runId: "run-older" as RunId,
        completedAt: "2026-04-25T10:00:00.000Z",
      }),
      updatedAt: "2026-04-25T10:00:00.000Z",
    });
    const atlasNewer = thread({
      id: "thread-atlas-newer" as ThreadId,
      managedByBotId: atlas.id,
      latestRun: runSummary({
        runId: "run-newer" as RunId,
        completedAt: "2026-04-25T11:00:00.000Z",
      }),
      updatedAt: "2026-04-25T09:00:00.000Z",
    });
    const sentinelChild = thread({
      id: "thread-sentinel-child" as ThreadId,
      managedByBotId: sentinel.id,
    });
    const atlasMain = thread({
      id: "thread-atlas-main" as ThreadId,
      managedByBotId: atlas.id,
    });
    const atlasArchivedChild = thread({
      id: "thread-atlas-archived" as ThreadId,
      managedByBotId: atlas.id,
      archivedAt: "2026-04-25T12:30:00.000Z",
    });
    const unowned = thread({ id: "thread-user" as ThreadId });

    const groups = groupSidebarBotThreads(
      [atlas, sentinel, empty, archivedBot],
      [atlasOlder, sentinelChild, atlasNewer, atlasMain, atlasArchivedChild, unowned],
    );

    expect(groups.map((group) => group.bot.id)).toEqual(["bot-atlas", "bot-sentinel", "bot-empty"]);
    expect(groups[0]?.threads.map((entry) => entry.id)).toEqual([
      "thread-atlas-newer",
      "thread-atlas-older",
    ]);
    expect(groups[1]?.threads.map((entry) => entry.id)).toEqual(["thread-sentinel-child"]);
    expect(groups[2]?.threads).toEqual([]);
  });

  it("uses source ownership when the presented shell has no direct owner field", () => {
    const owner = bot({ id: "bot-owner" as BotId });
    const child = thread({
      id: "thread-child" as ThreadId,
      managedByBotId: undefined,
      source: { managedByBotId: owner.id },
    });

    expect(groupSidebarBotThreads([owner], [child])[0]?.threads.map((entry) => entry.id)).toEqual([
      "thread-child",
    ]);
  });
});

describe("sidebarBotModeOtherThreads", () => {
  it("lists every non-archived thread no bot owns once, newest first", () => {
    const owner = bot({
      id: "bot-owner" as BotId,
      mainThreadId: "thread-bot-main" as ThreadId,
    });
    const archivedOwner = bot({
      id: "bot-archived" as BotId,
      mainThreadId: "thread-archived-bot-main" as ThreadId,
      archivedAt: "2026-04-25T01:00:00.000Z",
    });
    const userOlder = thread({
      id: "thread-user-older" as ThreadId,
      updatedAt: "2026-04-25T08:00:00.000Z",
    });
    const userNewer = thread({
      id: "thread-user-newer" as ThreadId,
      latestUserMessageAt: "2026-04-25T11:00:00.000Z",
      updatedAt: "2026-04-25T07:00:00.000Z",
    });
    const managed = thread({ id: "thread-managed" as ThreadId, managedByBotId: owner.id });
    const sourceManaged = thread({
      id: "thread-source-managed" as ThreadId,
      managedByBotId: undefined,
      source: { managedByBotId: owner.id },
    });
    const botMain = thread({ id: "thread-bot-main" as ThreadId });
    const archivedBotMain = thread({ id: "thread-archived-bot-main" as ThreadId });
    const archivedUser = thread({
      id: "thread-user-archived" as ThreadId,
      archivedAt: "2026-04-25T12:30:00.000Z",
    });
    const bots = [owner, archivedOwner];
    const threads = [
      userOlder,
      managed,
      sourceManaged,
      botMain,
      archivedBotMain,
      archivedUser,
      userNewer,
    ];

    const other = sidebarBotModeOtherThreads(bots, threads).map((entry) => entry.id);
    expect(other).toEqual(["thread-user-newer", "thread-user-older"]);
    const grouped = groupSidebarBotThreads(bots, threads).flatMap((group) =>
      group.threads.map((entry) => entry.id),
    );
    expect(grouped.filter((id) => other.includes(id))).toEqual([]);
  });
});

type ActivityThreadFixture = Parameters<typeof resolveEffectiveBotActivity>[1][number];

function activityThread(
  id: string,
  options: { readonly runtime?: string | null; readonly managedByBotId?: BotId | null } = {},
): ActivityThreadFixture {
  return {
    id: id as ThreadId,
    environmentId: rog,
    managedByBotId: options.managedByBotId ?? null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: false,
    runtime:
      options.runtime === null || options.runtime === undefined
        ? null
        : ({ status: options.runtime } as never),
  } as unknown as ActivityThreadFixture;
}

describe("resolveEffectiveBotActivity", () => {
  const sentinel = bot({ id: "bot-sentinel" as BotId, mainThreadId: "thread-main" as ThreadId });

  it("shows idle bots whose runs have finished, whatever is unread", () => {
    expect(
      resolveEffectiveBotActivity(sentinel, [
        activityThread("thread-main", { runtime: "completed" }),
        activityThread("thread-child", { managedByBotId: sentinel.id, runtime: null }),
      ]),
    ).toBe("idle");
  });

  it("shows working while any bot thread is running a turn", () => {
    expect(
      resolveEffectiveBotActivity(sentinel, [
        activityThread("thread-main", { runtime: "completed" }),
        activityThread("thread-child", { managedByBotId: sentinel.id, runtime: "running" }),
      ]),
    ).toBe("working");
    expect(
      resolveEffectiveBotActivity({ ...sentinel, activity: "error" }, [
        activityThread("thread-main", { runtime: "starting" }),
      ]),
    ).toBe("working");
  });

  it("keeps requests waiting on the user ahead of running work", () => {
    const running = [activityThread("thread-main", { runtime: "running" })];
    expect(resolveEffectiveBotActivity({ ...sentinel, activity: "needs_approval" }, running)).toBe(
      "needs_approval",
    );
    expect(resolveEffectiveBotActivity({ ...sentinel, activity: "needs_input" }, running)).toBe(
      "needs_input",
    );
  });

  it("falls back to the server's working handoff and unrecovered errors", () => {
    expect(resolveEffectiveBotActivity({ ...sentinel, activity: "working" }, [])).toBe("working");
    expect(resolveEffectiveBotActivity({ ...sentinel, activity: "error" }, [])).toBe("error");
  });

  it("only counts threads the bot owns", () => {
    const owned = threadsOwnedByBot(sentinel, [
      activityThread("thread-main"),
      activityThread("thread-child", { managedByBotId: sentinel.id }),
      activityThread("thread-other", { managedByBotId: "bot-other" as BotId, runtime: "running" }),
      activityThread("thread-user", { runtime: "running" }),
    ]);
    expect(owned.map((entry) => entry.id)).toEqual(["thread-main", "thread-child"]);
    const [updated, untouched] = withEffectiveBotActivity(
      [sentinel, bot({ id: "bot-other" as BotId })],
      [activityThread("thread-child", { managedByBotId: sentinel.id, runtime: "running" })],
    );
    expect(updated?.activity).toBe("working");
    expect(untouched?.activity).toBe("idle");
  });
});
