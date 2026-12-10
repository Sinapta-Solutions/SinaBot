import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  GitRefName,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ChatAttachmentId, ChatFileAttachment, ChatImageAttachment } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

/** Moves a thread, with its history and branch, to a linked R3 environment. */
export const R3ThreadMoveInput = Schema.Struct({
  threadId: ThreadId,
  targetEnvironmentId: EnvironmentId,
  /** The project there; by default the one whose checkout has this thread's git remote. */
  targetProjectId: Schema.optional(ProjectId),
  /** Carry uncommitted changes in a pushed WIP commit on `transfer/<thread>` instead of refusing. */
  includeUncommitted: Schema.optional(Schema.Boolean),
});
export type R3ThreadMoveInput = typeof R3ThreadMoveInput.Type;

export const R3ThreadMoveResult = Schema.Struct({
  sourceThreadId: ThreadId,
  targetEnvironmentId: EnvironmentId,
  targetProjectId: ProjectId,
  targetThreadId: ThreadId,
  branch: Schema.NullOr(GitRefName),
  /** The pushed branch holding the WIP commit, when uncommitted changes moved. */
  uncommittedBranch: Schema.NullOr(GitRefName),
});
export type R3ThreadMoveResult = typeof R3ThreadMoveResult.Type;

export const R3_THREAD_COPY_MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
export const R3ThreadCopyAttachment = Schema.Union([ChatImageAttachment, ChatFileAttachment]);
export type R3ThreadCopyAttachment = typeof R3ThreadCopyAttachment.Type;

export const R3ThreadCopyInput = Schema.Struct({
  source: Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId }),
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  modelSelection: ModelSelection,
  driver: Schema.NullOr(ProviderDriverKind),
  createdAt: Schema.DateTimeUtc,
  messages: Schema.NonEmptyArray(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      createdAt: Schema.DateTimeUtc,
      attachments: Schema.Array(R3ThreadCopyAttachment),
    }),
  ).check(Schema.isMaxLength(10_000)),
  attachmentBytes: Schema.Record(ChatAttachmentId, Schema.String),
});
export type R3ThreadCopyInput = typeof R3ThreadCopyInput.Type;

export const R3ThreadCopyResult = Schema.Struct({
  threadId: ThreadId,
  created: Schema.Boolean,
});
export type R3ThreadCopyResult = typeof R3ThreadCopyResult.Type;

export class R3ThreadMoveError extends Schema.TaggedError<R3ThreadMoveError>()(
  "R3ThreadMoveError",
  { message: Schema.String },
) {}
