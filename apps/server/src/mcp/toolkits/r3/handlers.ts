import { OrchestratorMcpFailure, ProjectId } from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { readPeerConversation } from "../../../r3/PeerConversation.ts";
import * as ThreadMove from "../../../r3/ThreadMove.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { newCommandId } from "../../threadAccess.ts";
import { ProjectToolkit } from "../project/tools.ts";
import { R3Toolkit } from "./tools.ts";

const refused = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const botImportScope = McpInvocationContext.McpInvocationContext.pipe(
  Effect.filterOrFail(
    (scope) => scope.thread !== undefined && scope.capabilities.has("bots"),
    () =>
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Import needs a bot session.",
      }),
  ),
  Effect.filterOrFail(
    (scope) => scope.linkedEnvironments !== false,
    () => PeerForwarding.linkedEnvironmentsOff,
  ),
);

export const layer = McpToolAccess.toLayer(R3Toolkit, {
  t3_project_import: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const scope = yield* botImportScope;
      const { sourceEnvironmentId, sourceProjectId, workspaceRoot } = input;
      if (sourceEnvironmentId === scope.environmentId) {
        return yield* refused({ message: "Choose a different source environment." });
      }
      const peer = yield* PeerForwarding.PeerForwarding;
      let title: string | undefined;
      let cursor = 0;
      while (cursor < 10_000) {
        const page = yield* peer.call(
          scope,
          ProjectToolkit.tools.t3_project_list,
          sourceEnvironmentId,
          {
            cursor,
            limit: 100,
          },
        );
        title = page.projects.find(({ id }) => id === sourceProjectId)?.title;
        if (title !== undefined || page.nextCursor === null || page.nextCursor <= cursor) break;
        cursor = page.nextCursor;
      }
      if (title === undefined)
        return yield* refused({ message: "The source project was not found." });
      const projects = yield* ProjectService.ProjectService;
      const commandId = yield* newCommandId();
      yield* check;
      const { project, created } = yield* projects
        .bootstrap({ commandId, projectId: ProjectId.make(commandId), workspaceRoot, title })
        .pipe(
          Effect.catchTags({
            ProjectConflictError: (error) =>
              projects.getByWorkspaceRoot(workspaceRoot).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.fail(error),
                    onSome: (project) => Effect.succeed({ project, created: false }),
                  }),
                ),
              ),
          }),
          Effect.mapError(refused),
        );
      return { projectId: project.id, title: project.title, created };
    }),
  ),
  t3_thread_copy: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const scope = yield* botImportScope;
      if (input.sourceEnvironmentId === scope.environmentId) {
        return yield* refused({ message: "Choose a different source environment." });
      }
      const copy = yield* readPeerConversation(scope, input);
      const moves = yield* ThreadMove.ThreadMove;
      yield* check;
      const result = yield* moves.copy(copy).pipe(Effect.mapError(refused));
      return {
        ...result,
        link: formatThreadLink({ environmentId: scope.environmentId, threadId: result.threadId }),
        attachmentsCopied: false as const,
      };
    }),
  ),
  t3_thread_move: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const moves = yield* ThreadMove.ThreadMove;
      const result = yield* moves.move(input).pipe(Effect.mapError(refused));
      return {
        ...result,
        link: formatThreadLink({
          environmentId: result.targetEnvironmentId,
          threadId: result.targetThreadId,
        }),
      };
    }),
  ),
  // The calling machine's link must have full access: the thread lands in its own modes.
  t3_thread_move_receive: McpToolAccess.writesEnvironment(
    (input) =>
      Effect.flatMap(ThreadMove.ThreadMove, (moves) =>
        moves.receive(input).pipe(Effect.mapError(refused)),
      ),
    { linkedCallers: "allowed" },
  ),
});
