import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Updates from "../../../r3/JointDesktopUpdates.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DesktopUpdatesToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const layer = McpToolAccess.toLayer(DesktopUpdatesToolkit, {
  bot_desktop_update: McpToolAccess.writesEnvironment((input, recheck) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.desktopMaintenanceBot === undefined || scope.thread === undefined)
        return yield* Updates.denied;
      const actor = { botId: scope.desktopMaintenanceBot, threadId: scope.thread.threadId };
      const service = yield* Updates.JointDesktopUpdates;
      if (input.action === "offer") return { offers: yield* service.offers(actor) };
      if (input.action === "prepare") {
        if (input.targets === undefined)
          return yield* invalid("Pass the pending targets returned by offer.");
        return { operation: yield* service.prepare(actor, input.targets) };
      }
      if (input.operationId === undefined) return yield* invalid("Pass the prepared operation ID.");
      if (input.action === "status")
        return { operation: yield* service.status(actor, input.operationId) };
      const operation = yield* service.confirm(actor, input.operationId, (operation) =>
        Effect.gen(function* () {
          const answer = yield* McpClientInput.askApproval({
            key: "desktop-update",
            state: operation.id,
            message: [
              "Install and restart these SinaBot desktops?",
              ...operation.targets.map(
                (target) =>
                  `${target.os} (${target.environmentId}): ${target.currentVersion} → ${target.targetVersion}`,
              ),
              `Operation: ${operation.id}`,
            ].join("\n"),
            desktopUpdateOperationId: operation.id,
          });
          if (answer === "asked") return false;
          if (answer !== "accepted") {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                answer === "declined"
                  ? "The update was declined."
                  : "This update needs approval recorded by SinaBot.",
            });
          }
          yield* recheck;
          return true;
        }),
      );
      return { operation };
    }),
  ),
  bot_desktop_update_peer: McpToolAccess.writesEnvironment(
    ({ request }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.desktopMaintenancePeer !== true || scope.client?.linked !== true)
          return yield* Updates.denied;
        return yield* (yield* Updates.JointDesktopUpdates).peer(scope.client.sessionId, request);
      }),
    { linkedCallers: "allowed" },
  ),
});
