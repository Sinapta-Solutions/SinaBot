import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  R3ThreadMoveError,
  ThreadId,
  type AuthMcpClientAccess,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as R3Handlers from "../mcp/toolkits/r3/handlers.ts";
import { R3Toolkit } from "../mcp/toolkits/r3/tools.ts";
import * as ThreadManagementTestkit from "../orchestration-v2/ThreadManagementService.testkit.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadMove from "./ThreadMove.ts";
import {
  decodeThreadTransfer,
  encodeThreadTransfer,
  type ThreadTransferV1,
} from "./ThreadTransfer.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");

const transfer: ThreadTransferV1 = {
  version: 1,
  source: {
    environmentId: laptop.environmentId,
    label: "Laptop",
    threadId: ThreadId.make("thread-1"),
  },
  thread: {
    title: "Fix the build",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" },
    driver: null,
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt: DateTime.makeUnsafe("2026-11-30T10:00:00.000Z"),
  },
  managingBotHandle: "builder",
  repository: {
    remoteUrl: "git@github.com:owner/repo.git",
    branch: "fix-build",
    commit: "a".repeat(40),
    uncommitted: null,
  },
  messages: [],
  turnItems: [],
  attachments: [{ id: "thread-1-00000000-0000-0000-0000-000000000001", base64: "AQID" }],
};

/** Box takes in moves with the real receive tool; its import only records what arrived. */
const serveBox = (received: Ref.Ref<ReadonlyArray<ThreadTransferV1>>) =>
  servePeer(
    box,
    McpHttpServer.toolkitRegistration(R3Toolkit, R3Handlers.layer).pipe(
      Layer.provide(
        Layer.succeed(ThreadMove.ThreadMove, {
          receive: (input) =>
            Effect.gen(function* () {
              const decoded = decodeThreadTransfer(input.transfer);
              if (Result.isFailure(decoded)) {
                return yield* new R3ThreadMoveError({ message: decoded.failure });
              }
              yield* Ref.update(received, (all) => [...all, decoded.success]);
              return {
                threadId: ThreadId.make("moved:thread-1"),
                projectId: input.targetProjectId ?? ProjectId.make("project-box"),
                branch: decoded.success.repository?.branch ?? null,
                worktreePath: null,
              };
            }),
        } satisfies Partial<ThreadMove.ThreadMove["Service"]> as never),
      ),
      Layer.provide(ThreadManagementTestkit.make().layer),
      Layer.provide(Layer.succeed(PeerForwarding.PeerForwarding, {} as never)),
      Layer.provide(Layer.succeed(ProjectService.ProjectService, {} as never)),
    ),
  );

const linkLaptopToBox = (access: AuthMcpClientAccess) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<ThreadTransferV1>>([]);
    const b = yield* serveBox(received);
    const here = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    yield* linkTo(Context.get(here, PeerLinks.PeerLinks), b, access);
    return { received, peer: Context.get(here, PeerMcpClient.PeerMcpClient) };
  });

it.effect("a move reaches the linked machine over its full-access link intact", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { received, peer } = yield* linkLaptopToBox("full-access");
      const result = yield* ThreadMove.sendTransfer(peer, {
        environmentId: box.environmentId,
        transfer: encodeThreadTransfer(transfer),
        targetProjectId: ProjectId.make("project-chosen"),
      });

      expect(result).toEqual({
        threadId: "moved:thread-1",
        projectId: "project-chosen",
        branch: "fix-build",
        worktreePath: null,
      });
      expect(yield* Ref.get(received)).toEqual([transfer]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a link without full access cannot move a thread in", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { received, peer } = yield* linkLaptopToBox("auto");
      const error = yield* ThreadMove.sendTransfer(peer, {
        environmentId: box.environmentId,
        transfer: encodeThreadTransfer(transfer),
      }).pipe(Effect.flip);

      expect(error).toBeInstanceOf(R3ThreadMoveError);
      expect(error.message).toContain("below the full access needed");
      expect(yield* Ref.get(received)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("the linked machine refuses a transfer format it does not read", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { peer } = yield* linkLaptopToBox("full-access");
      const error = yield* ThreadMove.sendTransfer(peer, {
        environmentId: box.environmentId,
        transfer: encodeThreadTransfer(transfer).replace('"version":1', '"version":2'),
      }).pipe(Effect.flip);

      expect(error.message).toContain("version 1, not 2");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
