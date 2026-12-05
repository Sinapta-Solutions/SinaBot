import {
  type ChatAttachment,
  EnvironmentId,
  EventId,
  GitRefName,
  MessageId,
  ModelSelection,
  type NodeId,
  OrchestrationV2ConversationMessage,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  type ProjectId,
  ProviderDriverKind,
  ProviderInteractionMode,
  RuntimeMode,
  type RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { createDeterministicAttachmentId } from "../attachmentStore.ts";

/**
 * The wire format a thread moves in, version 1. It carries the conversation as stored rows, so
 * both environments must decode the same orchestration schemas; a newer version is refused.
 */
const THREAD_TRANSFER_VERSION = 1;

const CommitSha = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));

export const ThreadTransferRepository = Schema.Struct({
  remoteUrl: TrimmedNonEmptyString,
  branch: GitRefName,
  commit: CommitSha,
  /** The pushed WIP commit holding uncommitted changes, on top of `commit`. */
  uncommitted: Schema.NullOr(Schema.Struct({ branch: GitRefName, commit: CommitSha })),
});
export type ThreadTransferRepository = typeof ThreadTransferRepository.Type;

export const ThreadTransferV1 = Schema.Struct({
  version: Schema.Literal(THREAD_TRANSFER_VERSION),
  source: Schema.Struct({
    environmentId: EnvironmentId,
    label: Schema.String,
    threadId: ThreadId,
  }),
  thread: Schema.Struct({
    title: TrimmedNonEmptyString,
    modelSelection: ModelSelection,
    /** The model's provider driver, so a machine without that instance can pick its own. */
    driver: Schema.NullOr(ProviderDriverKind),
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    createdAt: Schema.DateTimeUtc,
  }),
  /** Always null: bots no longer own moved threads. Older R3 peers still require the key. */
  managingBotHandle: Schema.NullOr(TrimmedNonEmptyString),
  repository: Schema.NullOr(ThreadTransferRepository),
  messages: Schema.Array(OrchestrationV2ConversationMessage),
  turnItems: Schema.Array(OrchestrationV2TurnItem),
  /** Base64 bytes of the attachments the messages name, by their id here. */
  attachments: Schema.Array(Schema.Struct({ id: TrimmedNonEmptyString, base64: Schema.String })),
});
export type ThreadTransferV1 = typeof ThreadTransferV1.Type;

const ThreadTransferJson = Schema.fromJsonString(Schema.toCodecJson(ThreadTransferV1));
const encodeJson = Schema.encodeSync(ThreadTransferJson);
const decodeJson = Schema.decodeUnknownResult(ThreadTransferJson);
const decodeVersion = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Struct({ version: Schema.Unknown })),
);

export const encodeThreadTransfer = (transfer: ThreadTransferV1): string => encodeJson(transfer);

/** The transfer in `json`, or why it cannot be read here, in words for whoever moved it. */
export function decodeThreadTransfer(json: string): Result.Result<ThreadTransferV1, string> {
  const version = decodeVersion(json);
  if (Result.isFailure(version)) return Result.fail("The thread transfer is not valid JSON.");
  if (version.success.version !== THREAD_TRANSFER_VERSION) {
    return Result.fail(
      `This machine reads thread transfer version ${THREAD_TRANSFER_VERSION}, not ${String(version.success.version)}. Update R3 Code on both machines.`,
    );
  }
  return Result.mapError(
    decodeJson(json),
    () =>
      "The thread transfer does not match this R3 Code version. Update R3 Code on both machines.",
  );
}

const ACTIVE_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

/** Why a thread cannot move now, or null when nothing in it runs or waits to run. */
export function busyReason(runs: ReadonlyArray<Pick<OrchestrationV2Run, "status">>) {
  if (runs.some((run) => run.status !== "queued" && ACTIVE_RUN_STATUSES.has(run.status))) {
    return "A turn is running in this thread. Wait or interrupt first.";
  }
  if (runs.some((run) => run.status === "queued")) {
    return "This thread has queued messages. Wait or interrupt first.";
  }
  return null;
}

/** Item types that read as history without the run, provider session or request behind them. */
const HISTORY_ITEM_TYPES = new Set<OrchestrationV2TurnItem["type"]>([
  "user_message",
  "assistant_message",
  "reasoning",
  "proposed_plan",
  "file_change",
  "command_execution",
  "file_search",
  "web_search",
  "dynamic_tool",
  "system_notice",
  "error",
]);

type ExportedProjection = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "nodes" | "messages" | "turnItems"
>;

/**
 * Whether a node is subagent work: a subagent node, or one under it on the way up to the run's
 * root. The main agent's replies and tools sit on nodes of their own under the root.
 */
function underSubagent(
  nodeId: NodeId,
  nodes: ReadonlyMap<NodeId, OrchestrationV2ExecutionNode>,
): boolean {
  const seen = new Set<NodeId>();
  for (let node = nodes.get(nodeId); node !== undefined && !seen.has(node.id);) {
    if (node.kind === "subagent") return true;
    seen.add(node.id);
    node = node.parentNodeId === null ? undefined : nodes.get(node.parentNodeId);
  }
  return false;
}

/**
 * The visible conversation of a thread in send order: the main agent's history items of every
 * run that was not rolled back, with the messages they show. Subagent work stays behind.
 */
export function transferHistory(projection: Omit<ExportedProjection, "thread">) {
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const nodes = new Map(projection.nodes.map((node) => [node.id, node]));
  const turnItems = projection.turnItems
    .filter((item) => {
      if (!HISTORY_ITEM_TYPES.has(item.type)) return false;
      if (item.nodeId !== null && underSubagent(item.nodeId, nodes)) return false;
      if (item.runId === null) return true;
      const run = runs.get(item.runId);
      return run !== undefined && run.status !== "rolled_back";
    })
    .toSorted(
      (left, right) =>
        (left.runId === null ? 0 : (runs.get(left.runId)?.ordinal ?? 0)) -
          (right.runId === null ? 0 : (runs.get(right.runId)?.ordinal ?? 0)) ||
        left.ordinal - right.ordinal,
    );
  const shown = new Set(
    turnItems.flatMap((item) =>
      item.type === "user_message" || item.type === "assistant_message" ? [item.messageId] : [],
    ),
  );
  const messages = projection.messages.filter((message) => shown.has(message.id));
  return { turnItems, messages };
}

export function attachmentsOf(
  history: Pick<ReturnType<typeof transferHistory>, "messages">,
): ReadonlyArray<ChatAttachment> {
  const byId = new Map<string, ChatAttachment>();
  for (const message of history.messages) {
    for (const attachment of message.attachments) byId.set(attachment.id, attachment);
  }
  return [...byId.values()];
}

export function exportThreadTransfer(input: {
  readonly projection: ExportedProjection;
  readonly source: ThreadTransferV1["source"];
  readonly driver: ProviderDriverKind | null;
  readonly repository: ThreadTransferRepository | null;
  readonly attachments: ThreadTransferV1["attachments"];
}): ThreadTransferV1 {
  const { thread } = input.projection;
  return {
    version: THREAD_TRANSFER_VERSION,
    source: input.source,
    thread: {
      title: thread.title,
      modelSelection: thread.modelSelection,
      driver: input.driver,
      runtimeMode: thread.runtimeMode,
      interactionMode: thread.interactionMode,
      createdAt: thread.createdAt,
    },
    managingBotHandle: null,
    repository: input.repository,
    ...transferHistory(input.projection),
    attachments: input.attachments,
  };
}

/** The same thread moved from the same place always lands on the same id, so a retry finds it. */
export const movedThreadId = Effect.fn("ThreadTransfer.movedThreadId")(function* (
  source: Pick<ThreadTransferV1["source"], "environmentId" | "threadId">,
  kind: "moved" | "copied" = "moved",
) {
  const digest = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(`${source.environmentId}\0${source.threadId}`);
  const hash = Hex.encode(yield* digest.digest(Digest.sha256, bytes).pipe(Effect.orDie));
  return ThreadId.make(`${kind}:${hash.slice(0, 32)}`);
});

const TERMINAL_ITEM_STATUS = new Set(["completed", "failed", "cancelled", "interrupted", "idle"]);

export interface ImportedThread {
  readonly thread: OrchestrationV2AppThread;
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  /** Files to write before the thread shows them, under their new ids. */
  readonly attachments: ReadonlyArray<{
    readonly attachment: ChatAttachment;
    readonly bytes: Uint8Array;
  }>;
}

/**
 * The new thread a transfer becomes: its history as run-less rows under fresh ids, which a
 * `v1_import` origin hands to the first turn's new provider session as the transcript.
 */
export function importThreadTransfer(
  transfer: ThreadTransferV1,
  target: {
    readonly threadId: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly projectId: ProjectId;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly now: DateTime.Utc;
    readonly copy?: boolean;
  },
): ImportedThread {
  const { threadId, now } = target;
  const bytes = new Map(transfer.attachments.map(({ id, base64 }) => [id, base64]));
  const attachments = new Map<string, ImportedThread["attachments"][number]>();
  const rekeyAttachment = (attachment: ChatAttachment): ChatAttachment => {
    const id = createDeterministicAttachmentId(threadId, `move:${attachment.id}`);
    if (id === null) return attachment;
    const moved = { ...attachment, id };
    const base64 = bytes.get(attachment.id);
    if (base64 !== undefined) {
      attachments.set(id, { attachment: moved, bytes: Buffer.from(base64, "base64") });
    }
    return moved;
  };
  const messageIds = new Map(
    transfer.messages.map((message, index) => [
      message.id,
      MessageId.make(`${threadId}:moved-message:${index}`),
    ]),
  );
  const itemIds = new Map(
    transfer.turnItems.map((item, index) => [
      item.id,
      TurnItemId.make(`${threadId}:moved-item:${index}`),
    ]),
  );
  const event = (key: string) => EventId.make(`r3-move:${threadId}:${key}`);

  const messageEvents = transfer.messages.map((message, index): OrchestrationV2DomainEvent => {
    const {
      scheduledTaskId: _scheduledTaskId,
      senderThreadId: _senderThreadId,
      linkedSender: _linkedSender,
      delegatedCompletion: _delegatedCompletion,
      notification: _notification,
      idleCompaction: _idleCompaction,
      followsThreadSelection: _followsThreadSelection,
      ...kept
    } = message;
    return {
      id: event(`message:${index}`),
      type: "message.updated",
      threadId,
      occurredAt: message.updatedAt,
      payload: {
        ...kept,
        id: messageIds.get(message.id)!,
        threadId,
        runId: null,
        nodeId: null,
        streaming: false,
        attachments: message.attachments.map(rekeyAttachment),
      },
    };
  });

  const planMessages: Array<OrchestrationV2DomainEvent> = [];
  const itemEvents = transfer.turnItems.map((item, index): OrchestrationV2DomainEvent => {
    const {
      deferredWork: _deferredWork,
      textOmitted: _textOmitted,
      resultOmitted: _resultOmitted,
      outputOmitted: _outputOmitted,
      ...rest
    } = item as OrchestrationV2TurnItem & Record<string, unknown>;
    const base = {
      id: itemIds.get(item.id)!,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: item.parentItemId === null ? null : (itemIds.get(item.parentItemId) ?? null),
      ordinal: index + 1,
      status: TERMINAL_ITEM_STATUS.has(item.status) ? item.status : ("interrupted" as const),
    };
    let payload: OrchestrationV2TurnItem;
    switch (item.type) {
      case "user_message": {
        const {
          scheduledTaskId: _scheduledTaskId,
          senderThreadId: _senderThreadId,
          linkedSender: _linkedSender,
          idleCompaction: _idleCompaction,
          freshContext: _freshContext,
          ...message
        } = rest as typeof item;
        payload = {
          ...message,
          ...base,
          messageId: messageIds.get(item.messageId) ?? MessageId.make(`${base.id}:message`),
          attachments: item.attachments.map(rekeyAttachment),
        };
        break;
      }
      case "assistant_message":
        payload = {
          ...(rest as typeof item),
          ...base,
          messageId: messageIds.get(item.messageId) ?? MessageId.make(`${base.id}:message`),
          streaming: false,
          ...(item.attachments === undefined
            ? {}
            : { attachments: item.attachments.map(rekeyAttachment) }),
        };
        break;
      case "proposed_plan": {
        // The plan artifact stays behind, so its text moves as what the agent answered.
        const messageId = MessageId.make(`${base.id}:plan`);
        planMessages.push({
          id: event(`plan:${index}`),
          type: "message.updated",
          threadId,
          occurredAt: item.updatedAt,
          payload: {
            createdBy: "agent",
            creationSource: "server",
            id: messageId,
            threadId,
            runId: null,
            nodeId: null,
            role: "assistant",
            text: item.markdown,
            attachments: [],
            streaming: false,
            createdAt: item.startedAt ?? item.updatedAt,
            updatedAt: item.updatedAt,
          },
        });
        payload = {
          ...base,
          title: item.title,
          startedAt: item.startedAt,
          completedAt: item.completedAt,
          updatedAt: item.updatedAt,
          type: "assistant_message",
          messageId,
          text: item.markdown,
          streaming: false,
        };
        break;
      }
      case "reasoning":
        payload = { ...(rest as typeof item), ...base, streaming: false };
        break;
      default:
        payload = { ...(rest as typeof item), ...base } as OrchestrationV2TurnItem;
    }
    return {
      id: event(`item:${index}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: item.updatedAt,
      payload,
    };
  });

  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "server",
    id: threadId,
    projectId: target.projectId,
    title: transfer.thread.title,
    providerInstanceId: target.modelSelection.instanceId,
    modelSelection: target.modelSelection,
    runtimeMode: target.runtimeMode,
    interactionMode: transfer.thread.interactionMode,
    branch: target.branch,
    worktreePath: target.worktreePath,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    historyOrigin: "v1_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: transfer.thread.createdAt,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    // The moved title is the person's, so a generated title must not replace it.
    titleRenamed: true,
    deletedAt: null,
  };

  const notice = moveNoticeEvent({
    threadId,
    itemId: TurnItemId.make(`${threadId}:${target.copy === true ? "copied" : "moved"}-from`),
    runId: null,
    message: `${target.copy === true ? "Copied" : "Moved"} here from ${noticeLabel(transfer.source.label)}: ${transfer.thread.title}. Its earlier turns ran there; the next turn starts a fresh session here with this history.`,
    at: now,
  });

  return {
    thread,
    events: [
      {
        id: event("created"),
        type: "thread.created",
        threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: thread,
      },
      ...messageEvents,
      ...planMessages,
      ...itemEvents,
      notice,
    ],
    attachments: [...attachments.values()],
  };
}

const noticeLabel = (label: string) => label.trim() || "another machine";

/**
 * Move notices are `system_notice` rows, not replies: a reply after the moved history becomes
 * that history's answer, and the timeline folds the real last answer into its work. Notice rows
 * show plain text, so they name the other machine and thread instead of linking to it.
 */
export function moveNoticeEvent(input: {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly runId: RunId | null;
  readonly message: string;
  readonly at: DateTime.Utc;
  /** An existing row's position; EventSink keeps it. A new row goes after the items there. */
  readonly ordinal?: number;
}): OrchestrationV2DomainEvent {
  const { threadId, runId, at } = input;
  return {
    id: EventId.make(`r3-move:${input.itemId}:notice`),
    type: "turn-item.updated",
    threadId,
    ...(runId === null ? {} : { runId }),
    occurredAt: at,
    payload: {
      id: input.itemId,
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: input.ordinal ?? 0,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "system_notice",
      level: "info",
      message: input.message,
    },
  };
}

/** The notice the source thread gets once the move landed. */
export const movedAwayText = (input: { readonly label: string; readonly title: string }) =>
  `Moved to ${noticeLabel(input.label)}: ${input.title}. This copy is read-only and archived; continue there, or fork it to keep working here.`;
