import {
  BotId,
  BotPlaybookId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type BotPlaybook,
  type BotSummary,
  type ScheduledTask,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  botDelegatedThreads,
  botSchedulesForBot,
  botScheduleUpsertInput,
  botWorkflowRecordingStarted,
  botWorkflowRecordingStopped,
  runBotPlaybookNow,
} from "./BotWorkspaceView.logic";

const at = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project:a");
const threadId = ThreadId.make("thread:a");
const sha = "a".repeat(64);

const bot: BotSummary = {
  id: BotId.make("bot:a"),
  name: "Ada",
  handle: "ada",
  title: "Repository operator",
  rolePrompt: "You are Ada.",
  identityHash: sha,
  avatar: { kind: "monogram", value: "AD", color: "blue" },
  preferredModelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
  defaultRuntimeMode: "full-access",
  assignedProjectIds: [projectId],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: threadId,
  memoryRoot: "/tmp/ada",
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  identityDrift: false,
};

function schedule(id: string, boundTo: ThreadId | null): ScheduledTask {
  return {
    id: ScheduledTaskId.make(id),
    title: id,
    prompt: "Run the routine.",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId,
    threadId: boundTo,
    sendMode: "queue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: at,
    updatedAt: at,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

const playbook: BotPlaybook = {
  id: BotPlaybookId.make("playbook:a"),
  slug: "weekly-review",
  title: "Weekly review",
  description: null,
  relativePath: "playbooks/weekly-review.md",
  content: "Review the repository and report what changed.",
  updatedAt: at,
};

describe("BotWorkspaceView live schedule logic", () => {
  it("lists the scheduled tasks that post into the bot's main chat as its routines", () => {
    const own = schedule("schedule:own", threadId);
    const other = schedule("schedule:other", ThreadId.make("thread:other"));
    const unbound = schedule("schedule:unbound", null);

    expect(botSchedulesForBot([own, other, unbound], threadId)).toEqual([own]);
    expect(botSchedulesForBot([own, other, unbound], null)).toEqual([]);
  });

  it("binds a new routine to the main chat, in a fresh session and the chat's own mode", () => {
    expect(
      botScheduleUpsertInput({
        mainThread: {
          id: threadId,
          projectId,
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
        },
        title: "Morning triage",
        prompt: "Triage the repository.",
        schedule: { type: "webhook", signature: null },
        modelSelection: bot.preferredModelSelection!,
      }),
    ).toEqual({
      title: "Morning triage",
      prompt: "Triage the repository.",
      enabled: true,
      schedule: { type: "webhook", signature: null },
      projectId,
      threadId,
      threadMode: "fresh_session",
      workspaceStrategy: { type: "root" },
      modelSelection: bot.preferredModelSelection,
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
    });
  });
});

describe("BotWorkspaceView Threads tab", () => {
  it("lists the open work the main chat delegated, here and on linked machines, newest first", () => {
    const rog = EnvironmentId.make("environment:rog");
    const mac = EnvironmentId.make("environment:mac");
    const main = ThreadId.make("thread:main");
    const manager = { id: bot.id, environmentId: rog, mainThreadId: main };
    const shell = (id: string, extra: object = {}) => ({
      id: ThreadId.make(id),
      environmentId: rog,
      lineage: {
        parentThreadId: main,
        relationshipToParent: "subagent" as const,
        rootThreadId: main,
      },
      archivedAt: null,
      settledOverride: null,
      updatedAt: "2026-12-01T10:00:00.000Z",
      ...extra,
    });
    const root = { parentThreadId: null, relationshipToParent: null, rootThreadId: main };

    expect(
      botDelegatedThreads(manager, [
        shell("thread:main", { lineage: root }),
        shell("thread:task", { updatedAt: "2026-12-01T09:00:00.000Z" }),
        shell("thread:sync", {
          environmentId: mac,
          lineage: { ...root, rootThreadId: ThreadId.make("thread:sync") },
          delegatedFrom: { environmentId: rog, threadId: main, title: "Manager" },
          updatedAt: "2026-12-01T11:00:00.000Z",
        }),
        // thread.auto-settle dispatches thread.settle, so the shell carries the same flag.
        shell("thread:settled", { settledOverride: "settled" }),
        shell("thread:archived", { archivedAt: "2026-12-01T12:00:00.000Z" }),
        shell("thread:user", { lineage: { ...root, rootThreadId: ThreadId.make("thread:user") } }),
      ]).map((thread) => thread.id),
    ).toEqual(["thread:sync", "thread:task"]);
  });
});

describe("BotWorkspaceView Show Me recording logic", () => {
  it("maps workflow start and stop RPC results into recording state", () => {
    expect(botWorkflowRecordingStarted({ tabId: "tab:1", startedAt: at })).toEqual({
      status: "recording",
      startedAt: at,
    });

    const steps = [
      {
        action: "click" as const,
        url: "https://example.com",
        timestamp: at,
        ariaLabel: "Save",
      },
    ];
    expect(
      botWorkflowRecordingStopped({
        tabId: "tab:1",
        startedAt: at,
        stoppedAt: "2026-01-01T00:01:00.000Z",
        startUrl: "https://example.com",
        steps,
        markdown: "# Recorded workflow",
      }),
    ).toEqual({
      status: "review",
      steps,
      markdown: "# Recorded workflow",
      startedAt: at,
      stoppedAt: "2026-01-01T00:01:00.000Z",
    });
  });
});

describe("BotWorkspaceView playbook run logic", () => {
  it("dispatches the playbook content into the bot main thread immediately", async () => {
    const startTurn = vi.fn(async () => AsyncResult.success({ sequence: 1 }));
    const messageId = MessageId.make("message:a");

    await runBotPlaybookNow({
      environmentId: EnvironmentId.make("environment:a"),
      bot,
      playbook,
      messageId,
      startTurn,
      modelSelection: bot.preferredModelSelection,
    });

    expect(startTurn).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("environment:a"),
      input: {
        threadId,
        message: {
          messageId,
          role: "user",
          text: playbook.content,
          attachments: [],
        },
        modelSelection: bot.preferredModelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        dispatchMode: "queue",
      },
    });
  });

  it("refuses to dispatch before the bot main thread is ready", async () => {
    const startTurn = vi.fn(async () => AsyncResult.success({ sequence: 1 }));

    await expect(
      runBotPlaybookNow({
        environmentId: EnvironmentId.make("environment:a"),
        bot: { ...bot, mainThreadId: null },
        playbook,
        messageId: MessageId.make("message:b"),
        startTurn,
        modelSelection: null,
      }),
    ).rejects.toThrow("main thread");

    expect(startTurn).not.toHaveBeenCalled();
  });
});
