import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  type BotCreateInput,
  type BotRecord,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { McpSchema, McpServer } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as BotConnectedAppsService from "../../../bots/BotConnectedAppsService.ts";
import type { BotFactoryCaller } from "../../../bots/BotFactoryPolicy.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
import * as ServerConfig from "../../../config.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementServiceTestkit from "../../../orchestration-v2/ThreadManagementService.testkit.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../../../peer/PeerLinks.testkit.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskServiceTestkit from "../../../scheduledTasks/ScheduledTaskService.testkit.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as BotsHandlers from "./handlers.ts";
import { BotsToolkit } from "./tools.ts";

// Hatch on one machine manages bots on another through the link between them. The machine
// that calls checks who called; the machine that holds the bots asks the person, through
// the calling thread, before it creates one.

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const boxProject = ProjectId.make("project:box");
const at = "2026-11-30T00:00:00.000Z";
const designer = ThreadId.make("thread:laptop-designer");
const runId = RunId.make("run:laptop-designer");
const messageId = MessageId.make("message:laptop-designer");

const boxBot = (id: string, provenance?: BotRecord["provenance"]): BotRecord => ({
  id: BotId.make(id),
  name: id,
  handle: id,
  rolePrompt: "Keep the box tidy.",
  identityHash: "0".repeat(64),
  avatar: { kind: "monogram", value: "B", color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [boxProject],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: `/tmp/${id}`,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  ...(provenance === undefined ? {} : { provenance }),
});

interface Created {
  readonly input: BotCreateInput;
  readonly caller: BotFactoryCaller | undefined;
}

/** What both machines' bot tools need, beyond the bots each one holds. */
const quietServices = (prefix: string) =>
  Layer.mergeAll(
    Layer.succeed(BotStore.BotStore, {
      countFactoryCreations: () => Effect.succeed({ fleet: 0, burst: 0, daily: 0 }),
    } as never),
    Layer.succeed(BotMemoryService.BotMemoryService, {} as never),
    Layer.succeed(ThreadLaunch.ThreadLaunchService, {} as never),
    Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
      namedProjectsRoot: "/p",
    } as never),
    ScheduledTaskServiceTestkit.make().layer,
    Layer.succeed(BotConnectedAppsService.BotConnectedAppsService, {} as never),
    Layer.succeed(ConnectedAppMcpClient.ConnectedAppMcpClient, {} as never),
    Layer.succeed(ProviderRegistry.ProviderRegistry, { getProviders: Effect.succeed([]) } as never),
    Layer.succeed(ServerSettings.ServerSettingsService, {
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    } as never),
    Layer.succeed(ProjectService.ProjectService, {
      getById: (id) =>
        Effect.succeed(id === boxProject ? Option.some({ id } as never) : Option.none()),
    } satisfies Partial<ProjectService.ProjectService["Service"]> as never),
    DocumentText.layer,
    ServerConfig.layerTest(process.cwd(), { prefix }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

/** The box: its bots behind its real `/mcp` and OAuth, recording each bot it is asked to create. */
const serveBox = (created: Ref.Ref<ReadonlyArray<Created>>) => {
  const bots: Array<BotRecord> = [boxBot("box-keeper")];
  return servePeer(
    box,
    McpHttpServer.toolkitRegistration(BotsToolkit, BotsHandlers.layer).pipe(
      Layer.provide(
        Layer.succeed(BotService.BotService, {
          // bot_create also starts the new bot's main thread, which needs a model there.
          getSettings: Effect.succeed({
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-opus",
            },
          }),
          setMainThreadId: () => Effect.succeed(boxBot("scout")),
          list: () => Effect.succeed(bots),
          threadOwner: () => Effect.succeed(null),
          get: ({ id }) => Effect.succeed(bots.find((bot) => bot.id === id) ?? null),
          create: (input, factory) =>
            Ref.update(created, (seen) => [...seen, { input, caller: factory?.caller }]).pipe(
              Effect.as(boxBot("scout")),
            ),
        } satisfies Partial<BotService.BotService["Service"]> as never),
      ),
      Layer.provide(ThreadManagementServiceTestkit.make().layer),
      Layer.provide(Layer.succeed(ProjectionStore.ProjectionStoreV2, {} as never)),
      Layer.provide(
        Layer.succeed(ThreadLaunch.ThreadLaunchService, {
          launch: () => Effect.succeed({ threadId: ThreadId.make("thread:scout-main") } as never),
        } as never),
      ),
      Layer.provide(quietServices("t3-linked-bots-box-")),
    ),
  );
};

/**
 * The laptop: the same bot tools, forwarding to linked environments, called by its own thread
 * `designer`. `person` answers what the thread's client is asked, or cannot be asked at all.
 */
const makeLaptop = (createdBy: "user" | "agent") =>
  Effect.gen(function* () {
    const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    const here = yield* Layer.build(
      McpHttpServer.toolkitRegistration(BotsToolkit, BotsHandlers.layer).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(PeerForwarding.layer),
        Layer.provide(Layer.succeedContext(linking)),
        Layer.provideMerge(
          ThreadManagementServiceTestkit.make({
            overrides: {
              getThreadShell: (id) =>
                Effect.succeed(
                  id === designer
                    ? { ...liveThreadShell(id, { activeRunId: runId }), title: "Design", createdBy }
                    : null,
                ),
            },
          }).layer,
        ),
        Layer.provide(
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadRecords: () =>
              Effect.succeed({ runs: [{ id: runId, userMessageId: messageId }] } as never),
            getMessagesById: () => Effect.succeed(new Map([[messageId, {}]]) as never),
          } as never),
        ),
        Layer.provide(
          Layer.succeed(BotService.BotService, {
            list: () => Effect.succeed([]),
            threadOwner: () => Effect.succeed(null),
            create: () => Effect.die("a linked environment's bot is created there"),
          } as never),
        ),
        Layer.provide(quietServices("t3-linked-bots-laptop-")),
        Layer.fresh,
      ),
    );
    const server = Context.get(here, McpServer.McpServer);
    const call = (
      name: string,
      args: Record<string, unknown>,
      person: { readonly answer: "accept" | "decline"; readonly asked: Array<string> } | null,
    ) =>
      server.callTool({ name, arguments: args }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: laptop.environmentId,
          requestNamespace: "provider-session:designer",
          thread: {
            threadId: designer,
            providerSessionId: "provider-session:designer",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration", "bots"]),
          issuedAt: 1,
        }),
        Effect.provideService(
          McpSchema.McpServerClient,
          McpSchema.McpServerClient.of({
            clientId: 1,
            protocolVersion: "2025-06-18",
            clientCapabilities: person === null ? {} : { elicitation: {} },
            clientInfo: { name: "linked-bots-test", version: "1" },
            initializePayload: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "linked-bots-test", version: "1" },
            },
            getClient: Effect.succeed({
              elicit: (request: { readonly message: string }) =>
                Effect.sync(() => {
                  person?.asked.push(request.message);
                  return { action: person?.answer ?? "decline", content: {} };
                }),
            } as never),
          }),
        ),
      );
    return { links: Context.get(linking, PeerLinks.PeerLinks), call };
  });

const failureOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text"
    ? (JSON.parse(text.text) as { readonly code: string; readonly message: string })
    : undefined;
};

const design = {
  environmentId: box.environmentId,
  name: "Scout",
  rolePrompt: "Read new mentions. Stay quiet without results.",
  assignedProjectIds: [boxProject],
};

it.effect("lists a linked environment's bots and creates one there once the user approves", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const created = yield* Ref.make<ReadonlyArray<Created>>([]);
      const b = yield* serveBox(created);
      const a = yield* makeLaptop("user");
      yield* linkTo(a.links, b, "auto");
      const [session] = yield* b.linkedSessions;

      const listed = yield* a.call("bot_list", { environmentId: box.environmentId }, null);
      assert.equal(listed.isError, false, JSON.stringify(listed.content));
      assert.deepStrictEqual(
        (listed.structuredContent as { bots: ReadonlyArray<{ id: string }> }).bots.map(
          ({ id }) => id,
        ),
        ["box-keeper"],
      );

      // The card reaches the person behind the laptop's thread, naming where the bot goes.
      const asked: Array<string> = [];
      const result = yield* a.call("bot_create", design, { answer: "accept", asked });
      assert.equal(result.isError, false, JSON.stringify(result.content));
      assert.lengthOf(asked, 1);
      assert.include(asked[0]!, 'On Box: Create the bot "Scout" (@Scout)?');
      // The bot is the box's, created for the laptop's thread through this link.
      const [create] = yield* Ref.get(created);
      assert.equal(create?.input.name, "Scout");
      assert.equal(create?.caller?.threadId, designer);
      assert.equal(create?.caller?.threadTitle, "Design");
      assert.equal(create?.caller?.linkOrigin?.sessionId, session?.sessionId);
      assert.equal(create?.caller?.botId, undefined);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("creates nothing there when the user declines or cannot be asked", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const created = yield* Ref.make<ReadonlyArray<Created>>([]);
      const b = yield* serveBox(created);
      const a = yield* makeLaptop("user");
      yield* linkTo(a.links, b, "auto");

      const asked: Array<string> = [];
      const declined = failureOf(yield* a.call("bot_create", design, { answer: "decline", asked }));
      assert.equal(declined?.code, "capability_denied");
      assert.include(declined?.message ?? "", "declined");
      assert.lengthOf(asked, 1);

      const unasked = failureOf(yield* a.call("bot_create", design, null));
      assert.equal(unasked?.code, "capability_denied");
      assert.include(unasked?.message ?? "", "Bots screen");
      assert.deepStrictEqual(yield* Ref.get(created), []);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("holds the calling thread to the factory rule before anything leaves", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const created = yield* Ref.make<ReadonlyArray<Created>>([]);
      const b = yield* serveBox(created);
      // A thread an agent started is no person's decision, wherever the bot would go.
      const a = yield* makeLaptop("agent");
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(b.bearers, []);

      const asked: Array<string> = [];
      const refused = failureOf(yield* a.call("bot_create", design, { answer: "accept", asked }));
      assert.equal(refused?.code, "capability_denied");
      assert.include(refused?.message ?? "", "user-created thread");
      assert.lengthOf(asked, 0);
      assert.deepStrictEqual(yield* Ref.get(b.bearers), []);
      assert.deepStrictEqual(yield* Ref.get(created), []);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
