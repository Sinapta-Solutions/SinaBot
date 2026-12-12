import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, type RuntimeMode, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagementServiceTestkit from "../orchestration-v2/ThreadManagementService.testkit.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskServiceTestkit from "../scheduledTasks/ScheduledTaskService.testkit.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";

const mainThreadId = ThreadId.make("thread:bot-main");
const managedThreadId = ThreadId.make("thread:bot-managed");

// A bot's turns run in its main thread, so that thread is the MCP caller.
const botScope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "bot-session",
  thread: {
    threadId: mainThreadId,
    providerSessionId: "bot-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration", "bots"]),
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-organize", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-organize", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const organizeAsBot = (modes: { readonly bot: RuntimeMode; readonly managed: RuntimeMode }) => {
  const settled: Array<{ threadId: ThreadId; byOwnAgent?: boolean }> = [];
  const shellOf = (id: ThreadId) => ({
    ...McpToolAccessTestkit.liveThreadShell(
      id,
      id === mainThreadId
        ? { runtimeMode: modes.bot }
        : { runtimeMode: modes.managed, activeRunId: null },
    ),
    // The managed thread is one the bot's main chat delegated.
    ...(id === managedThreadId
      ? {
          lineage: {
            parentThreadId: mainThreadId,
            relationshipToParent: "subagent" as const,
            rootThreadId: mainThreadId,
          },
        }
      : {}),
  });
  const threads = ThreadManagementServiceTestkit.make({
    overrides: {
      getThreadShell: (id) => Effect.succeed(shellOf(id)),
      getProjectThreadRecords: ({ threadId }) =>
        Effect.succeed(McpToolAccessTestkit.idleThreadProjection(shellOf(threadId))),
      settleThread: (command) => {
        settled.push(command);
        return Effect.succeed({ sequence: 1 });
      },
    },
  });
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({
        name: "t3_thread_organize",
        arguments: { threadId: managedThreadId, action: "settle" },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, botScope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    return { result, settled };
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(Layer.succeed(ThreadSearch.ThreadSearch, {} as never)),
        Layer.provide(ScheduledTaskServiceTestkit.make().layer),
        Layer.provide(Layer.succeed(PeerForwarding.PeerForwarding, {} as never)),
        Layer.provide(Layer.succeed(PeerLinkRequests.PeerLinkRequests, {} as never)),
        Layer.provide(Layer.succeed(PeerLinks.PeerLinks, {} as never)),
        Layer.provide(
          Layer.succeed(ProviderRegistry.ProviderRegistry, {
            getProviders: Effect.succeed([]),
          } as never),
        ),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(threads.layer),
      ),
    ),
  );
};

it.effect("a bot settles a thread it manages with t3_thread_organize", () =>
  Effect.gen(function* () {
    const { result, settled } = yield* organizeAsBot({
      bot: "approval-required",
      managed: "approval-required",
    });
    expect(result.isError).not.toBe(true);
    expect(settled).toMatchObject([{ threadId: managedThreadId, byOwnAgent: false }]);
  }),
);

it.effect("a bot cannot settle a managed thread the user raised above the bot's mode", () =>
  Effect.gen(function* () {
    const { result, settled } = yield* organizeAsBot({
      bot: "approval-required",
      managed: "full-access",
    });
    expect(result.isError).toBe(true);
    expect(result.content).toMatchObject([
      { type: "text", text: expect.stringContaining("runtime_mode_escalation_denied") },
    ]);
    expect(settled).toEqual([]);
  }),
);
