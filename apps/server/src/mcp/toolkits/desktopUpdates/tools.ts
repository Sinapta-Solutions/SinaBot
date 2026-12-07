import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Updates from "../../../r3/JointDesktopUpdates.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const invocation = () => {
  const fiber = Fiber.getCurrent();
  return fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
};

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Updates.JointDesktopUpdates,
    ThreadManagementService.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};

const update = Tool.make("bot_desktop_update", {
  ...shared,
  description:
    "Maintain linked SinaBot desktops. Use offer to see pending releases, prepare with the offered targets, and install with the operation ID. Install asks the user to approve the exact environments, versions, and restarts once. Use status with the same ID after a lost connection. An unknown result must be checked, never installed again.",
  parameters: Schema.Struct({
    action: Schema.Literals(["offer", "prepare", "install", "status"]),
    targets: Schema.optionalKey(Schema.Array(Updates.Target)),
    operationId: Schema.optionalKey(Updates.OperationId),
  }),
  success: Schema.Struct({
    offers: Schema.optionalKey(Schema.Array(Updates.PeerResult)),
    operation: Schema.optionalKey(Updates.Operation),
  }),
})
  .annotate(Tool.Title, "Update SinaBot desktops")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, () => invocation()?.desktopMaintenanceBot !== undefined);

const peer = Tool.make(Updates.peerToolName, {
  ...shared,
  description: "SinaBot desktop maintenance between authorized environment links.",
  parameters: Schema.Struct({ request: Updates.PeerInput }),
  success: Updates.PeerResult,
})
  .annotate(Tool.Title, "SinaBot desktop maintenance link")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, () => invocation()?.desktopMaintenancePeer === true);

export const DesktopUpdatesToolkit = Toolkit.make(update, peer);
