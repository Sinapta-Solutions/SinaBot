import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import {
  busyReason,
  decodeThreadTransfer,
  encodeThreadTransfer,
  exportThreadTransfer,
  importThreadTransfer,
  movedThreadId,
} from "./ThreadTransfer.ts";

const decodeRun = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2Run));
const decodeMessage = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ConversationMessage),
);
const decodeItem = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2TurnItem));
const decodeThread = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2AppThread));
const decodeNode = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ExecutionNode));
const encodeEvent = Schema.encodeSync(OrchestrationV2DomainEvent);

const sourceThreadId = ThreadId.make("thread-source");
const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, "0")}:00.000Z`;
const model = { instanceId: "codex", model: "gpt-test" };

// Node ids as the orchestrator writes them: a run's root, and a node per provider item under it.
const rootOf = (runId: string) => `node:run:${runId}:root`;
const native = (key: string) => `node:provider:codex:native-item:${key}`;

const run = (id: string, ordinal: number, status: string) =>
  decodeRun({
    id,
    threadId: sourceThreadId,
    ordinal,
    providerInstanceId: "codex",
    modelSelection: model,
    providerThreadId: "provider-thread",
    userMessageId: `${id}:user`,
    rootNodeId: rootOf(id),
    activeAttemptId: null,
    status,
    requestedAt: at(ordinal),
    startedAt: at(ordinal),
    completedAt: at(ordinal),
    checkpointId: null,
    contextHandoffId: null,
  });

const image = {
  type: "image",
  id: "thread-source-00000000-0000-0000-0000-000000000001",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 4,
};

const message = (id: string, runId: string, role: "user" | "assistant", text: string) =>
  decodeMessage({
    createdBy: role === "user" ? "user" : "agent",
    creationSource: "web",
    id,
    threadId: sourceThreadId,
    runId,
    nodeId: rootOf(runId),
    role,
    text,
    attachments: role === "user" ? [image] : [],
    streaming: false,
    createdAt: at(1),
    updatedAt: at(1),
    ...(role === "user" ? { senderThreadId: "thread-elsewhere" } : {}),
  });

const item = (fields: Record<string, unknown>) =>
  decodeItem({
    threadId: sourceThreadId,
    providerThreadId: "provider-thread",
    providerTurnId: "provider-turn",
    nativeItemRef: null,
    parentItemId: null,
    status: "completed",
    title: null,
    startedAt: at(2),
    completedAt: at(2),
    updatedAt: at(2),
    ...fields,
  });

const node = (id: string, runId: string, parentNodeId: string | null, kind: string) =>
  decodeNode({
    id,
    threadId: sourceThreadId,
    runId,
    parentNodeId,
    rootNodeId: rootOf(runId),
    kind,
    status: "completed",
    countsForRun: true,
    providerThreadId: "provider-thread",
    providerTurnId: "provider-turn",
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: at(2),
    completedAt: at(2),
  });

const nodes = [
  node(rootOf("run-1"), "run-1", null, "root_turn"),
  node(native("reasoning-1"), "run-1", rootOf("run-1"), "reasoning"),
  node(native("command-1"), "run-1", rootOf("run-1"), "tool_call"),
  node(native("approval-1"), "run-1", rootOf("run-1"), "approval_request"),
  // A subagent the main agent started, and its own reply under it.
  node(native("subagent-1"), "run-1", rootOf("run-1"), "subagent"),
  node(native("subagent-1-reply"), "run-1", native("subagent-1"), "assistant_message"),
  node(native("plan-1"), "run-1", rootOf("run-1"), "plan"),
  node(native("msg-1"), "run-1", rootOf("run-1"), "assistant_message"),
  node(rootOf("run-2"), "run-2", null, "root_turn"),
  node(rootOf("run-3"), "run-3", null, "root_turn"),
  node(native("msg-3"), "run-3", rootOf("run-3"), "assistant_message"),
];

const runs = [
  run("run-1", 1, "completed"),
  run("run-2", 2, "rolled_back"),
  run("run-3", 3, "interrupted"),
];
const messages = [
  message("message-1", "run-1", "user", "Fix the build"),
  message("message-2", "run-1", "assistant", "Fixed it."),
  message("message-rolled-back", "run-2", "user", "Undo that"),
  message("message-3", "run-3", "user", "Now the tests"),
];
const turnItems = [
  // Out of order on purpose: history follows run then item order.
  item({
    id: "item-3a",
    runId: "run-3",
    nodeId: rootOf("run-3"),
    ordinal: 1,
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: "message-3",
    inputIntent: "turn_start",
    text: "Now the tests",
    attachments: [],
  }),
  item({
    id: "item-1a",
    runId: "run-1",
    nodeId: rootOf("run-1"),
    ordinal: 1,
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: "message-1",
    inputIntent: "turn_start",
    text: "Fix the build",
    attachments: [image],
    senderThreadId: "thread-elsewhere",
  }),
  item({
    id: "item-1b",
    runId: "run-1",
    nodeId: native("reasoning-1"),
    ordinal: 2,
    type: "reasoning",
    text: "Looking at the log",
    streaming: false,
  }),
  item({
    id: "item-1c",
    runId: "run-1",
    nodeId: native("command-1"),
    ordinal: 3,
    type: "command_execution",
    input: "vp build",
    output: "ok",
    exitCode: 0,
  }),
  item({
    id: "item-1d",
    runId: "run-1",
    nodeId: native("approval-1"),
    ordinal: 4,
    type: "approval_request",
    requestId: "request-1",
    requestKind: "command",
  }),
  item({
    id: "item-1e",
    runId: "run-1",
    nodeId: native("subagent-1-reply"),
    ordinal: 5,
    type: "assistant_message",
    messageId: "message-subagent",
    text: "Subagent detail",
    streaming: false,
  }),
  item({
    id: "item-1f",
    runId: "run-1",
    nodeId: native("plan-1"),
    ordinal: 6,
    type: "proposed_plan",
    planId: "plan-1",
    markdown: "1. Fix it",
    streaming: false,
  }),
  item({
    id: "item-1g",
    runId: "run-1",
    nodeId: native("msg-1"),
    ordinal: 7,
    type: "assistant_message",
    messageId: "message-2",
    text: "Fixed it.",
    streaming: false,
  }),
  item({
    id: "item-2a",
    runId: "run-2",
    nodeId: rootOf("run-2"),
    ordinal: 1,
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: "message-rolled-back",
    inputIntent: "turn_start",
    text: "Undo that",
    attachments: [],
  }),
  item({
    id: "item-3b",
    runId: "run-3",
    nodeId: native("msg-3"),
    ordinal: 2,
    type: "assistant_message",
    messageId: "message-3-answer",
    text: "Half way",
    status: "running",
    streaming: true,
  }),
];

const sourceThread = decodeThread({
  createdBy: "user",
  creationSource: "web",
  id: sourceThreadId,
  projectId: "project-source",
  title: "Fix the build",
  providerInstanceId: "codex",
  modelSelection: model,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: sourceThreadId },
  forkedFrom: null,
  createdAt: at(0),
  updatedAt: at(5),
  archivedAt: null,
  deletedAt: null,
});

const source = {
  environmentId: EnvironmentId.make("environment-laptop"),
  label: "Laptop",
  threadId: sourceThreadId,
};

const exported = exportThreadTransfer({
  projection: { thread: sourceThread, runs, nodes, messages, turnItems },
  source,
  driver: ProviderDriverKind.make("codex"),
  repository: {
    remoteUrl: "git@github.com:owner/repo.git",
    branch: "fix-build",
    commit: "a".repeat(40),
    uncommitted: { branch: "transfer/thread-source", commit: "b".repeat(40) },
  },
  attachments: [{ id: image.id, base64: Buffer.from([1, 2, 3, 4]).toString("base64") }],
});

const targetThreadId = ThreadId.make("moved:0123456789abcdef0123456789abcdef");
const target = {
  threadId: targetThreadId,
  environmentId: EnvironmentId.make("environment-box"),
  label: "Box",
  projectId: ProjectId.make("project-target"),
  modelSelection: exported.thread.modelSelection,
  runtimeMode: "full-access" as const,
  branch: "fix-build",
  worktreePath: "/work/repo-fix-build",
  now: DateTime.makeUnsafe(at(30)),
};

it("a transfer survives its JSON form and keeps only the visible conversation", () => {
  const decoded = decodeThreadTransfer(encodeThreadTransfer(exported));
  expect(Result.isSuccess(decoded) ? decoded.success : decoded.failure).toEqual(exported);

  // Rolled-back runs, subagent nodes and pending requests stay behind.
  expect(exported.turnItems.map((entry) => entry.id)).toEqual([
    "item-1a",
    "item-1b",
    "item-1c",
    "item-1f",
    "item-1g",
    "item-3a",
    "item-3b",
  ]);
  expect(exported.messages.map((entry) => entry.id)).toEqual([
    "message-1",
    "message-2",
    "message-3",
  ]);
  expect(exported.thread).toMatchObject({ title: "Fix the build", driver: "codex" });
});

it("the main agent's replies on their own provider nodes move, and subagent work stays", () => {
  const history = exported.turnItems.map(({ id, type }) => `${id} ${type}`);
  // Replies, reasoning, tools and plans sit on provider nodes under the run root, not on it.
  expect(history).toContain("item-1g assistant_message");
  expect(history).toContain("item-3b assistant_message");
  expect(history).toContain("item-1b reasoning");
  expect(history).toContain("item-1c command_execution");
  expect(history).not.toContain("item-1e assistant_message");
  expect(exported.messages.map((entry) => entry.text)).toContain("Fixed it.");
});

it("imports as a run-less v1 import under new ids, with its files and a note naming its source", () => {
  const imported = importThreadTransfer(exported, target);

  expect(imported.thread).toMatchObject({
    id: targetThreadId,
    projectId: "project-target",
    title: "Fix the build",
    historyOrigin: "v1_import",
    titleRenamed: true,
    activeProviderThreadId: null,
    branch: "fix-build",
    worktreePath: "/work/repo-fix-build",
  });

  // Every event is a valid domain event for this thread, with no run or provider behind it.
  for (const event of imported.events) {
    expect(() => encodeEvent(event)).not.toThrow();
    expect(event.threadId).toBe(targetThreadId);
  }
  const items = imported.events.flatMap((event) =>
    event.type === "turn-item.updated" ? [event.payload] : [],
  );
  const movedItems = items.slice(0, -1);
  expect(movedItems.map(({ type, ordinal, status }) => ({ type, ordinal, status }))).toEqual([
    { type: "user_message", ordinal: 1, status: "completed" },
    { type: "reasoning", ordinal: 2, status: "completed" },
    { type: "command_execution", ordinal: 3, status: "completed" },
    // The plan's text moves as what the agent answered.
    { type: "assistant_message", ordinal: 4, status: "completed" },
    { type: "assistant_message", ordinal: 5, status: "completed" },
    { type: "user_message", ordinal: 6, status: "completed" },
    // A message that was still streaming lands finished.
    { type: "assistant_message", ordinal: 7, status: "interrupted" },
  ]);
  for (const moved of items) {
    expect(moved).toMatchObject({
      threadId: targetThreadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
    });
    expect(moved.id.startsWith(targetThreadId)).toBe(true);
  }
  const firstUser = movedItems[0]!;
  // Who sent it from where only means something on the machine it came from.
  expect(firstUser.type).toBe("user_message");
  expect("senderThreadId" in firstUser).toBe(false);

  const movedMessages = imported.events.flatMap((event) =>
    event.type === "message.updated" ? [event.payload] : [],
  );
  expect(
    movedMessages.every((moved) => moved.runId === null && moved.threadId === targetThreadId),
  ).toBe(true);
  expect(movedMessages.some((moved) => moved.text === "1. Fix it")).toBe(true);

  // The image moves under an id this thread owns, with its bytes.
  expect(imported.attachments).toHaveLength(1);
  const [file] = imported.attachments;
  expect(file!.attachment.id).not.toBe(image.id);
  expect([...file!.bytes]).toEqual([1, 2, 3, 4]);
  expect(
    resolveAttachmentPath({ attachmentsDir: "/attachments", attachment: file!.attachment }),
  ).not.toBeNull();
  expect(firstUser.type === "user_message" && firstUser.attachments[0]?.id).toBe(
    file!.attachment.id,
  );

  // A notice, not a reply, so the moved history's last answer stays its answer.
  const notice = items.at(-1)!;
  expect(notice.type === "system_notice" && notice.message).toMatch(
    /^Moved here from Laptop: Fix the build\./,
  );
});

it("importing the same transfer twice writes the same events", () => {
  const first = importThreadTransfer(exported, target);
  const second = importThreadTransfer(exported, target);
  expect(second.events.map((event) => event.id)).toEqual(first.events.map((event) => event.id));
});

it("refuses a transfer from another format version in words a person can act on", () => {
  const newer = encodeThreadTransfer(exported).replace('"version":1', '"version":2');
  const decoded = decodeThreadTransfer(newer);
  expect(Result.isFailure(decoded) && decoded.failure).toBe(
    "This machine reads thread transfer version 1, not 2. Update R3 Code on both machines.",
  );
  expect(Result.isFailure(decodeThreadTransfer("{"))).toBe(true);
});

it("a thread with a turn running or queued cannot move", () => {
  expect(busyReason([{ status: "completed" }, { status: "interrupted" }])).toBeNull();
  expect(busyReason([{ status: "running" }])).toBe(
    "A turn is running in this thread. Wait or interrupt first.",
  );
  expect(busyReason([{ status: "waiting" }])).toBe(
    "A turn is running in this thread. Wait or interrupt first.",
  );
  expect(busyReason([{ status: "queued" }])).toBe(
    "This thread has queued messages. Wait or interrupt first.",
  );
});

it.effect("the same source thread always lands on the same id", () =>
  Effect.gen(function* () {
    const first = yield* movedThreadId(source);
    expect(yield* movedThreadId(source)).toBe(first);
    expect(yield* movedThreadId({ ...source, threadId: ThreadId.make("thread-other") })).not.toBe(
      first,
    );
    expect(first).toMatch(/^moved:[0-9a-f]{32}$/);
    const copied = yield* movedThreadId(source, "copied");
    expect(copied).toMatch(/^copied:[0-9a-f]{32}$/);
    expect(yield* movedThreadId(source, "copied")).toBe(copied);
    expect(copied).not.toBe(first);
  }).pipe(Effect.provide(NodeCrypto.layer)),
);
