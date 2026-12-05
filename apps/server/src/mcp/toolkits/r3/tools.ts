import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectCreatePayload,
  ProjectId,
  R3ThreadCopyResult,
  R3ThreadMoveResult,
  ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadMove from "../../../r3/ThreadMove.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadMove.ThreadMove,
  ],
};

const ThreadMoveTool = Tool.make("t3_thread_move", {
  ...shared,
  description:
    "Move an idle thread to a linked machine from `t3_environment_links`, with its history, title, model, modes, branch and managing bot. Pushes the branch first. Uncommitted changes refuse the move unless `includeUncommitted` pushes them as a WIP commit on `transfer/<thread>`. `targetProjectId` defaults to the project there with the same git remote. The thread here becomes read-only and archived. Needs full access, and a full-access link.",
  parameters: Schema.Struct({
    threadId: ThreadId,
    targetEnvironmentId: EnvironmentId,
    targetProjectId: Schema.optional(ProjectId),
    includeUncommitted: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ ...R3ThreadMoveResult.fields, link: Schema.String }),
})
  .annotate(Tool.Title, "Move a thread to another machine")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

const ThreadMoveReceiveTool = Tool.make(ThreadMove.RECEIVE_TOOL, {
  ...shared,
  description:
    "Takes in a thread a linked R3 machine moves here with `t3_thread_move`. Only that machine's link calls it.",
  parameters: Schema.Struct({
    transfer: Schema.String,
    targetProjectId: Schema.optional(ProjectId),
  }),
  success: ThreadMove.ThreadMoveReceived,
})
  .annotate(Tool.Destructive, true)
  .annotate(
    McpSchema.EnabledWhen,
    () => McpInvocationContext.hiddenFromThreads() && McpInvocationContext.hiddenWhileLinksOff(),
  );

const ProjectImportTool = Tool.make("t3_project_import", {
  ...shared,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PeerForwarding.PeerForwarding,
    ProjectService.ProjectService,
    SecureRandom.SecureRandom,
  ],
  description:
    "Import a project from linked T3 Code. Find it with t3_project_list on the source environment. Give the existing workspaceRoot on this machine. Registers or reuses that folder here. New projects use the source project's title. To copy specific conversations, call t3_thread_copy afterwards. Needs full access here.",
  parameters: Schema.Struct({
    sourceEnvironmentId: EnvironmentId,
    sourceProjectId: ProjectId,
    workspaceRoot: ProjectCreatePayload.fields.workspaceRoot,
  }),
  success: Schema.Struct({ projectId: ProjectId, title: Schema.String, created: Schema.Boolean }),
})
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBotThread);

const ThreadCopyTool = Tool.make("t3_thread_copy", {
  ...shared,
  dependencies: [...shared.dependencies, PeerForwarding.PeerForwarding],
  description:
    "Import the messages from an idle conversation on linked T3 Code. Find it with t3_thread_list on the source environment. Creates a separate conversation in the target project here. This copies text only, without attachments, and starts no run. Retries reuse the same copy. Needs full access here.",
  parameters: Schema.Struct({
    sourceEnvironmentId: EnvironmentId,
    sourceThreadId: ThreadId,
    targetProjectId: ProjectId,
  }),
  success: Schema.Struct({
    ...R3ThreadCopyResult.fields,
    link: Schema.String,
    attachmentsCopied: Schema.Literal(false),
  }),
})
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBotThread);

export const R3Toolkit = Toolkit.make(
  ThreadMoveTool,
  ThreadMoveReceiveTool,
  ProjectImportTool,
  ThreadCopyTool,
);
