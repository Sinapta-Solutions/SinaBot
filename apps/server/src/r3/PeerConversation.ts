import {
  OrchestratorMcpFailure,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  R3ThreadCopyInput,
  type EnvironmentId,
  type OrchestratorMcpThreadReadInput,
  type OrchestratorMcpThreadDetail,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const decodeCopy = Schema.decodeUnknownEffect(Schema.toCodecJson(R3ThreadCopyInput));

export const readPeerConversation = Effect.fn("readPeerConversation")(function* (
  scope: McpInvocationScope,
  {
    sourceEnvironmentId,
    sourceThreadId,
    targetProjectId,
  }: {
    readonly sourceEnvironmentId: EnvironmentId;
    readonly sourceThreadId: ThreadId;
    readonly targetProjectId: ProjectId;
  },
) {
  const peer = yield* PeerForwarding.PeerForwarding;
  const source = { environmentId: sourceEnvironmentId, threadId: sourceThreadId };
  let thread: OrchestratorMcpThreadDetail | undefined;
  let requests = 0;
  const read = Effect.fnUntraced(function* (cursor: Partial<OrchestratorMcpThreadReadInput>) {
    // shortcut: bounded remote reads per copy, raise the limit if large histories need more pages.
    if (++requests > 512) return yield* invalid("The conversation needs too many pages to copy.");
    const response = yield* peer.readThread(scope, sourceEnvironmentId, {
      threadId: sourceThreadId,
      view: "messages",
      runLimit: 1,
      limit: 100,
      maxCharsPerItem: 20_000,
      ...cursor,
    });
    if (response.thread.threadId !== sourceThreadId || response.thread.activeRunId !== null) {
      return yield* invalid("Choose a source conversation that is idle.");
    }
    if (thread !== undefined && response.thread.updatedAt !== thread.updatedAt) {
      return yield* invalid("The source conversation changed while reading it. Try again.");
    }
    thread ??= response.thread;
    return response;
  });

  const messages = [];
  let textBytes = 0;
  let afterPosition = -1;
  for (;;) {
    const page = yield* read({ afterPosition });
    for (const item of page.items) {
      if (item.type !== "user_message" && item.type !== "assistant_message") continue;
      if (item.text === null || item.createdBy === "system" || item.visibility === "synthetic")
        continue;

      let part = item;
      const chunks = [];
      let offset = 0;
      for (;;) {
        const chunk = part.text ?? "";
        textBytes += Buffer.byteLength(chunk);
        if (textBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          return yield* invalid("The conversation is too large to copy.");
        }
        chunks.push(chunk);
        if (!part.textTruncated) break;
        const next = part.nextTextOffset;
        if (next == null || next <= offset || next !== offset + chunk.length) {
          return yield* invalid("The source did not return a complete message.");
        }
        const continuation = yield* read({ itemId: item.itemId, textOffset: next });
        const row = continuation.items.find((candidate) => candidate.itemId === item.itemId);
        if (row?.text == null || row.updatedAt !== item.updatedAt) {
          return yield* invalid("The source did not return a complete message.");
        }
        offset = next;
        part = row;
      }
      const message = chunks.join("");
      if (message.trim() === "") continue;
      if (messages.length === 10_000)
        return yield* invalid("The conversation has too many messages.");
      messages.push({
        role: item.type === "user_message" ? "user" : "assistant",
        text: message,
        createdAt: item.updatedAt,
        // shortcut: linked MCP reads expose text, add files when peers expose attachment reads.
        attachments: [],
      });
    }
    if (!page.hasMore) break;
    if (page.nextPosition === null || page.nextPosition <= afterPosition) {
      return yield* invalid("The source did not return the next page of messages.");
    }
    afterPosition = page.nextPosition;
  }
  if (thread === undefined || messages.length === 0) {
    return yield* invalid("The source conversation has no text messages to copy.");
  }
  return yield* decodeCopy({
    source,
    projectId: targetProjectId,
    title: thread.title,
    modelSelection: { instanceId: thread.providerInstanceId, model: thread.model },
    driver: null,
    createdAt: thread.createdAt,
    messages,
    attachmentBytes: {},
  }).pipe(Effect.mapError(() => invalid("The source conversation has invalid copy data.")));
});
