import type {
  BotId,
  BotWithLiveState,
  EnvironmentId,
  OrchestrationV2AppThreadLineage,
  OrchestrationV2DelegatedFrom,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  type BotActivity,
  botThreadOwners,
  resolveBotActivity,
  threadOwnerKey,
  threadsOwnedByBot,
  withEffectiveBotActivity,
} from "./botActivity";

import {
  groupSidebarBotThreads,
  previewSidebarBotGroup,
  sidebarBotModeOtherThreads,
} from "../sidebar/SidebarBotModeTree";
import {
  pendingBotRequestCount,
  sidebarBotDetailKind,
  visibleSidebarBots,
} from "../sidebar/SidebarBotsSection";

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
    identityDrift: false,
    ...overrides,
  };
}

const activity = (overrides: Partial<BotActivity> = {}): BotActivity => ({
  activity: "idle",
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  ...overrides,
});

type ThreadFixture = {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly lineage: OrchestrationV2AppThreadLineage;
  readonly delegatedFrom?: OrchestrationV2DelegatedFrom | null;
  readonly archivedAt: string | null;
  readonly latestUserMessageAt: string | null;
  readonly latestRun: ThreadRunSummary | null;
  readonly updatedAt: string;
};

function lineage(
  parent: string | null = null,
  relationship: "subagent" | "fork" = "subagent",
): OrchestrationV2AppThreadLineage {
  return {
    parentThreadId: parent as ThreadId | null,
    relationshipToParent: parent === null ? null : relationship,
    rootThreadId: (parent ?? "root") as ThreadId,
  };
}

function thread(
  id: string,
  overrides: Partial<ThreadFixture> & { readonly parent?: string; readonly forkOf?: string } = {},
): ThreadFixture {
  const { parent, forkOf, ...rest } = overrides;
  return {
    id: id as ThreadId,
    environmentId: rog,
    lineage: forkOf === undefined ? lineage(parent ?? null) : lineage(forkOf, "fork"),
    archivedAt: null,
    latestUserMessageAt: null,
    latestRun: null,
    updatedAt: "2026-04-25T12:00:00.000Z",
    ...rest,
  };
}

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
      pendingBotRequestCount(activity({ pendingApprovalsCount: 2, pendingQuestionsCount: 1 })),
    ).toBe(3);
    expect(pendingBotRequestCount(activity())).toBe(0);
  });
});

describe("sidebarBotDetailKind", () => {
  it("uses activity status for non-idle bots", () => {
    expect(sidebarBotDetailKind({ ...bot({}), activity: "needs_approval" })).toBe("needs_approval");
    expect(sidebarBotDetailKind({ ...bot({}), activity: "working" })).toBe("working");
  });

  it("uses title for idle bots when present, else the handle", () => {
    expect(sidebarBotDetailKind({ ...bot({}), activity: "idle" })).toBe("title");
    expect(sidebarBotDetailKind({ ...bot({ title: undefined }), activity: "idle" })).toBe("handle");
  });
});

describe("botThreadOwners", () => {
  const lead = bot({ id: "bot-lead" as BotId, mainThreadId: "lead-main" as ThreadId });
  const other = bot({ id: "bot-other" as BotId, mainThreadId: "other-main" as ThreadId });

  it("owns the main chat and everything delegated from it, at any depth, but not forks", () => {
    const threads = [
      thread("lead-main"),
      thread("task", { parent: "lead-main" }),
      thread("subtask", { parent: "task" }),
      thread("other-main"),
      thread("other-task", { parent: "other-main" }),
      thread("user-thread"),
      thread("user-child", { parent: "user-thread" }),
      thread("fork-of-main", { forkOf: "lead-main" }),
      thread("delegated-by-fork", { parent: "fork-of-main" }),
    ];
    const owners = botThreadOwners([lead, other], threads);
    const ownerOf = (id: string) =>
      owners.get(threadOwnerKey({ environmentId: rog, id: id as ThreadId }))?.id ?? null;
    expect(threads.map((entry) => [entry.id, ownerOf(entry.id)])).toEqual([
      ["lead-main", "bot-lead"],
      ["task", "bot-lead"],
      ["subtask", "bot-lead"],
      ["other-main", "bot-other"],
      ["other-task", "bot-other"],
      ["user-thread", null],
      ["user-child", null],
      ["fork-of-main", null],
      ["delegated-by-fork", null],
    ]);
  });

  it("follows work delegated to a linked server back to the bot's main chat", () => {
    const onMac = thread("mac-task", {
      environmentId: mac,
      delegatedFrom: { environmentId: rog, threadId: "lead-main" as ThreadId, title: "Lead" },
    });
    const macChild = thread("mac-child", { environmentId: mac, parent: "mac-task" });
    // The same thread id on the other server is a different thread.
    const sameIdElsewhere = thread("lead-main", { environmentId: mac });
    expect(threadsOwnedByBot(lead, [onMac, macChild, sameIdElsewhere])).toEqual([onMac, macChild]);
  });

  it("stops at a lineage loop instead of hanging", () => {
    const threads = [thread("a", { parent: "b" }), thread("b", { parent: "a" })];
    expect(botThreadOwners([lead], threads).size).toBe(0);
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
  it("groups each bot's non-archived threads under it, newest first, leaving the main chat to the bot's own row", () => {
    const atlas = bot({ id: "bot-atlas" as BotId, mainThreadId: "atlas-main" as ThreadId });
    const sentinel = bot({
      id: "bot-sentinel" as BotId,
      mainThreadId: "sentinel-main" as ThreadId,
    });
    const empty = bot({ id: "bot-empty" as BotId });
    const archivedBot = bot({
      id: "bot-archived" as BotId,
      archivedAt: "2026-04-25T01:00:00.000Z",
    });
    const atlasMain = thread("atlas-main", { updatedAt: "2026-04-25T08:00:00.000Z" });
    const atlasOlder = thread("atlas-older", {
      parent: "atlas-main",
      latestRun: runSummary({ completedAt: "2026-04-25T10:00:00.000Z" }),
      updatedAt: "2026-04-25T10:00:00.000Z",
    });
    const atlasNewer = thread("atlas-newer", {
      parent: "atlas-main",
      latestRun: runSummary({ completedAt: "2026-04-25T11:00:00.000Z" }),
      updatedAt: "2026-04-25T09:00:00.000Z",
    });
    const atlasArchived = thread("atlas-archived", {
      parent: "atlas-main",
      archivedAt: "2026-04-25T12:30:00.000Z",
    });
    const sentinelChild = thread("sentinel-child", {
      environmentId: mac,
      delegatedFrom: { environmentId: rog, threadId: "sentinel-main" as ThreadId, title: "S" },
    });
    const unowned = thread("user-thread");

    const groups = groupSidebarBotThreads(
      [atlas, sentinel, empty, archivedBot],
      [atlasOlder, sentinelChild, atlasNewer, atlasMain, atlasArchived, unowned],
    );

    expect(groups.map((group) => group.bot.id)).toEqual(["bot-atlas", "bot-sentinel", "bot-empty"]);
    expect(groups[0]?.threads.map((entry) => entry.id)).toEqual(["atlas-newer", "atlas-older"]);
    expect(groups[1]?.threads.map((entry) => entry.id)).toEqual(["sentinel-child"]);
    expect(groups[2]?.threads).toEqual([]);
  });
});

describe("sidebarBotModeOtherThreads", () => {
  it("lists every non-archived thread no bot owns once, newest first", () => {
    const owner = bot({ id: "bot-owner" as BotId, mainThreadId: "bot-main" as ThreadId });
    const userOlder = thread("user-older", { updatedAt: "2026-04-25T08:00:00.000Z" });
    const userNewer = thread("user-newer", {
      latestUserMessageAt: "2026-04-25T11:00:00.000Z",
      updatedAt: "2026-04-25T07:00:00.000Z",
    });
    const botMain = thread("bot-main");
    const delegated = thread("delegated", { parent: "bot-main" });
    const archivedUser = thread("user-archived", { archivedAt: "2026-04-25T12:30:00.000Z" });
    const threads = [userOlder, delegated, botMain, archivedUser, userNewer];

    const other = sidebarBotModeOtherThreads([owner], threads).map((entry) => entry.id);
    expect(other).toEqual(["user-newer", "user-older"]);
    const grouped = groupSidebarBotThreads([owner], threads).flatMap((group) =>
      group.threads.map((entry) => entry.id),
    );
    expect(grouped).toEqual(["delegated"]);
  });
});

type ActivityThread = Parameters<typeof resolveBotActivity>[0][number];

function activityThread(
  id: string,
  options: {
    readonly parent?: string;
    readonly runtime?: string | null;
    readonly approval?: boolean;
    readonly question?: boolean;
    readonly latestRun?: ThreadRunSummary | null;
    readonly lastVisitedAt?: string | null;
    readonly archivedAt?: string | null;
  } = {},
): ActivityThread {
  return {
    ...thread(id, options.parent === undefined ? {} : { parent: options.parent }),
    archivedAt: options.archivedAt ?? null,
    hasPendingApprovals: options.approval === true,
    hasPendingUserInput: options.question === true,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: false,
    latestRun: options.latestRun ?? null,
    lastVisitedAt: options.lastVisitedAt ?? null,
    runtime:
      options.runtime === null || options.runtime === undefined
        ? null
        : ({ status: options.runtime } as never),
  } as unknown as ActivityThread;
}

describe("resolveBotActivity", () => {
  const failedRun = runSummary({ status: "failed", completedAt: "2026-04-25T12:00:00.000Z" });

  it("is idle once every run has finished", () => {
    expect(
      resolveBotActivity([
        activityThread("main", { runtime: "completed" }),
        activityThread("child", { runtime: null }),
      ]),
    ).toEqual(activity());
  });

  it("puts requests first, then running work, then an unseen failure", () => {
    const running = activityThread("main", { runtime: "running" });
    const failed = activityThread("child", { runtime: "failed", latestRun: failedRun });
    expect(
      resolveBotActivity([running, failed, activityThread("ask", { question: true })]),
    ).toEqual(activity({ activity: "needs_input", pendingQuestionsCount: 1 }));
    expect(
      resolveBotActivity([
        running,
        activityThread("ask", { question: true }),
        activityThread("approve", { approval: true }),
      ]),
    ).toEqual(
      activity({ activity: "needs_approval", pendingApprovalsCount: 1, pendingQuestionsCount: 1 }),
    );
    expect(resolveBotActivity([running, failed]).activity).toBe("working");
    expect(resolveBotActivity([failed]).activity).toBe("error");
  });

  it("clears the error once the user opens the failed thread or a later run succeeds", () => {
    const opened = activityThread("child", {
      runtime: "failed",
      latestRun: failedRun,
      lastVisitedAt: "2026-04-25T12:05:00.000Z",
    });
    expect(resolveBotActivity([opened]).activity).toBe("idle");
    const recovered = activityThread("child", {
      runtime: "idle",
      latestRun: runSummary({ completedAt: "2026-04-25T12:10:00.000Z" }),
    });
    expect(resolveBotActivity([recovered]).activity).toBe("idle");
  });

  it("ignores archived threads", () => {
    expect(
      resolveBotActivity([
        activityThread("child", { runtime: "running", archivedAt: "2026-04-25T12:30:00.000Z" }),
      ]).activity,
    ).toBe("idle");
  });
});

describe("withEffectiveBotActivity", () => {
  it("gives each bot the status of its own threads only", () => {
    const sentinel = bot({ id: "bot-sentinel" as BotId, mainThreadId: "main" as ThreadId });
    const other = bot({ id: "bot-other" as BotId, mainThreadId: "other-main" as ThreadId });
    const [updated, untouched] = withEffectiveBotActivity(
      [sentinel, other],
      [
        activityThread("main"),
        activityThread("child", { parent: "main", runtime: "running" }),
        activityThread("user", { runtime: "running" }),
      ],
    );
    expect(updated?.activity).toBe("working");
    expect(untouched?.activity).toBe("idle");
  });
});
