import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ThreadId,
  type DesktopUpdateState,
} from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as BotDatabase from "../bots/BotDatabase.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as SelfUpdate from "../cloud/selfUpdate.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DesktopReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as Updates from "./JointDesktopUpdates.ts";

const actor = {
  botId: BotId.make("bot:maintenance"),
  threadId: ThreadId.make("thread:maintenance"),
};
const windows = EnvironmentId.make("windows");
const linux = EnvironmentId.make("linux");
const current = "1.2.3";
const targetVersion = "1.2.4";
const decodePeerInput = Schema.decodeUnknownEffect(Updates.PeerInput);

const state = (currentVersion: string): DesktopUpdateState => ({
  enabled: true,
  status: currentVersion === targetVersion ? "idle" : "downloaded",
  currentVersion,
  channel: "latest",
  appArch: "x64",
  hostArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: currentVersion === targetVersion ? null : targetVersion,
  downloadedVersion: currentVersion === targetVersion ? null : targetVersion,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
  releaseNotes: [],
  omittedReleaseCount: 0,
});

const makeHarness = (both: boolean, configured = true) => {
  const calls: Array<string> = [];
  let local: string = current;
  let remote: string = both ? current : targetVersion;
  let advancesLocal = true;
  let busy = false;
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    Layer.succeed(BotStore.BotStore, {
      getBot: (id) =>
        Effect.succeed(
          id === actor.botId
            ? {
                id,
                name: "Maintenance",
                handle: "maintenance",
                rolePrompt: "Maintain an isolated test fleet.",
                identityHash: "0".repeat(64),
                avatar: { kind: "monogram", value: "M", color: "blue" },
                preferredModelSelection: null,
                defaultRuntimeMode: "full-access",
                assignedProjectIds: [],
                skillNames: [],
                connectedAppIds: [],
                browserProfileId: null,
                mainThreadId: actor.threadId,
                memoryRoot: "/fixture/maintenance",
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                archivedAt: null,
              }
            : null,
        ),
    } satisfies Partial<BotStore.BotStore["Service"]> as never),
    Layer.succeed(DesktopAppUpdate.DesktopAppUpdate, { available: true } as never),
    DesktopReceiver.layerTest({
      desktopUpdates: Effect.sync(() => ({
        latest: Option.some({
          version: 1 as const,
          type: "desktopUpdateStatus" as const,
          state: state(local),
        }),
        changes: Stream.never,
      })),
    }),
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(windows),
      getDescriptor: Effect.succeed({
        ...descriptorOf(windows, "Mk5"),
        platform: { os: "windows", arch: "x64" },
      }),
    } as never),
    Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      getThreadShell: () => Effect.succeed(null),
      getShellSnapshot: () =>
        Effect.sync(() => ({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: busy ? [liveThreadShell(ThreadId.make("actual-local-run"))] : [],
          archivedThreads: [],
        })),
    } as never),
    Layer.succeed(SelfUpdate.ServerSelfUpdate, {
      update: (input) =>
        Effect.sync(() => {
          expect(input).toEqual({ targetVersion, requireExactDesktopVersion: true });
          return {
            targetVersion,
            method: "desktop-app" as const,
            desktopUpdateToken: "windows-token",
          };
        }),
      commitDesktopUpdate: (token) =>
        Effect.sync(() => {
          expect(token).toBe("windows-token");
          calls.push("windows");
          if (advancesLocal) local = targetVersion;
        }).pipe(Effect.andThen(Effect.never)),
    } satisfies Partial<SelfUpdate.ServerSelfUpdate["Service"]> as never),
    Layer.succeed(PeerMcpClient.PeerMcpClient, {
      call: ({ arguments: args, success }) =>
        Effect.gen(function* () {
          const input = yield* decodePeerInput(args.request);
          expect("environmentId" in input ? input.environmentId : input.target.environmentId).toBe(
            linux,
          );
          if (input.action === "install") {
            calls.push("linux");
            remote = targetVersion;
            return yield* new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Transport lost after accepting the request.",
            });
          }
          return yield* Schema.decodeEffect(success)({
            environmentId: linux,
            currentVersion: remote,
            target:
              remote === targetVersion
                ? null
                : { environmentId: linux, os: "linux", currentVersion: remote, targetVersion },
          });
        }).pipe(Effect.catchTags({ SchemaError: (cause) => Effect.die(cause) })),
    } satisfies Partial<PeerMcpClient.PeerMcpClient["Service"]> as never),
    ManagedPolicy.layerTest(),
    Layer.succeed(HostProcess.Platform, "win32"),
    FileSystem.layerNoop({
      exists: (path) =>
        Effect.succeed(configured && path === "C:\\Program Files\\SinaBot\\bot-maintenance.json"),
      readFileString: () =>
        Effect.succeed(
          JSON.stringify({
            schemaVersion: 1,
            botMaintenance: {
              bots: [{ ...actor, environmentIds: [windows, linux] }],
              incomingPeerSessions: ["approved-link"],
            },
          }),
        ),
    }),
  );
  return {
    calls,
    restartWithoutApplying: () => {
      advancesLocal = false;
    },
    observedVersion: (version: string) => {
      local = version;
    },
    setLocalBusy: (value: boolean) => {
      busy = value;
    },
    layer: Updates.layer.pipe(
      Layer.provide(dependencies),
      Layer.provide(
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_APP_FLAVOR: "r3" } })),
      ),
    ),
  };
};

const prepare = Effect.gen(function* () {
  const service = yield* Updates.JointDesktopUpdates;
  const offers = yield* service.offers(actor);
  const targets = offers.flatMap(({ target }) => (target === null ? [] : [target]));
  const [first, second] = yield* Effect.all(
    [service.prepare(actor, targets), service.prepare(actor, targets)],
    { concurrency: "unbounded" },
  );
  expect(first.id).toBe(second.id);
  return first;
});

const database = BotDatabase.layer({ filename: ":memory:" }).pipe(
  Layer.provide(NodeServices.layer),
);

it.layer(TestClock.layer())("joint desktop updates", (it) => {
  it.effect(
    "uses one approval and installs Linux before Mk5 even if Linux closes the transport",
    () => {
      const harness = makeHarness(true);
      return Effect.gen(function* () {
        const service = yield* Updates.JointDesktopUpdates;
        const operation = yield* prepare;
        expect(operation.targets.map(({ environmentId }) => environmentId)).toEqual([
          linux,
          windows,
        ]);
        expect(harness.calls).toEqual([]);
        let prompts = 0;
        const approve = () =>
          Effect.sync(() => {
            prompts += 1;
            return true;
          });
        yield* Effect.all(
          [
            service.confirm(actor, operation.id, approve),
            service.confirm(actor, operation.id, approve),
          ],
          { concurrency: "unbounded" },
        );
        yield* TestClock.adjust("10 seconds");
        expect(prompts).toBe(1);
        expect(harness.calls).toEqual(["linux", "windows"]);
        expect(
          (yield* service.status(actor, operation.id)).targets.map(({ state }) => state),
        ).toEqual(["complete", "complete"]);
      }).pipe(Effect.provide(harness.layer.pipe(Layer.provide(database))));
    },
  );

  it.effect(
    "recovers a single pending host after restarting the service without reissuing its commit",
    () => {
      const harness = makeHarness(false);
      harness.restartWithoutApplying();
      return Effect.gen(function* () {
        const id = yield* Effect.gen(function* () {
          const service = yield* Updates.JointDesktopUpdates;
          const operation = yield* prepare;
          expect(operation.targets.map(({ environmentId }) => environmentId)).toEqual([windows]);
          yield* service.confirm(actor, operation.id, () => Effect.succeed(true));
          yield* TestClock.adjust("70 seconds");
          const receipt = yield* service.status(actor, operation.id);
          expect(receipt.targets[0]?.state).toBe("dispatching");
          expect(receipt.detail).toContain("unknown");
          expect(harness.calls).toEqual(["windows"]);
          return operation.id;
        }).pipe(Effect.provide(harness.layer));
        harness.observedVersion(targetVersion);
        yield* Effect.gen(function* () {
          const service = yield* Updates.JointDesktopUpdates;
          yield* TestClock.adjust("5 seconds");
          expect((yield* service.status(actor, id)).targets[0]?.state).toBe("complete");
          expect(harness.calls).toEqual(["windows"]);
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.provide(database));
    },
  );

  it.effect("denies foreign actors and peers, and preparation alone never commits", () => {
    const harness = makeHarness(false);
    return Effect.gen(function* () {
      const service = yield* Updates.JointDesktopUpdates;
      expect(
        Result.isFailure(
          yield* Effect.result(service.offers({ ...actor, botId: BotId.make("another-bot") })),
        ),
      ).toBe(true);
      expect(
        Result.isFailure(
          yield* Effect.result(
            service.offers({ ...actor, threadId: ThreadId.make("another-thread") }),
          ),
        ),
      ).toBe(true);
      expect(
        Result.isFailure(
          yield* Effect.result(
            service.peer("unknown", { action: "version", environmentId: windows }),
          ),
        ),
      ).toBe(true);
      expect(
        yield* service.peer("approved-link", { action: "version", environmentId: windows }),
      ).toMatchObject({ environmentId: windows, currentVersion: current });
      expect(
        yield* Effect.flip(
          service.peer("approved-link", { action: "version", environmentId: linux }),
        ),
      ).toMatchObject({ code: "capability_denied" });
      expect(
        yield* Effect.flip(
          service.prepare(actor, [
            {
              environmentId: EnvironmentId.make("foreign-environment"),
              os: "windows",
              currentVersion: current,
              targetVersion,
            },
          ]),
        ),
      ).toMatchObject({ message: expect.stringContaining("selected environments") });
      const operation = yield* prepare;
      yield* service.confirm(actor, operation.id, () => Effect.succeed(false));
      expect((yield* service.status(actor, operation.id)).confirmedAt).toBeNull();
      expect(harness.calls).toEqual([]);
    }).pipe(Effect.provide(harness.layer.pipe(Layer.provide(database))));
  });

  it.effect("denies bot and peer maintenance with no configured grants", () => {
    const harness = makeHarness(true, false);
    return Effect.gen(function* () {
      const service = yield* Updates.JointDesktopUpdates;
      expect(yield* Effect.flip(service.offers(actor))).toMatchObject({
        code: "capability_denied",
      });
      expect(
        yield* Effect.flip(
          service.peer("approved-link", { action: "version", environmentId: windows }),
        ),
      ).toMatchObject({ code: "capability_denied" });
      expect(harness.calls).toEqual([]);
    }).pipe(Effect.provide(harness.layer.pipe(Layer.provide(database))));
  });

  it.effect("blocks the host executing work and continues the approved operation once idle", () => {
    const harness = makeHarness(true);
    harness.setLocalBusy(true);
    return Effect.gen(function* () {
      const service = yield* Updates.JointDesktopUpdates;
      const operation = yield* prepare;
      yield* service.confirm(actor, operation.id, () => Effect.succeed(true));
      yield* TestClock.adjust("5 seconds");
      const blocked = yield* service.status(actor, operation.id);
      expect(blocked.targets.map(({ state }) => state)).toEqual(["complete", "pending"]);
      expect(blocked.detail).toContain("active work");
      expect(harness.calls).toEqual(["linux"]);
      harness.setLocalBusy(false);
      yield* TestClock.adjust("10 seconds");
      expect(
        (yield* service.status(actor, operation.id)).targets.map(({ state }) => state),
      ).toEqual(["complete", "complete"]);
      expect(harness.calls).toEqual(["linux", "windows"]);
    }).pipe(Effect.provide(harness.layer.pipe(Layer.provide(database))));
  });
});
