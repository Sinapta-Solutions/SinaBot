import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  BotId,
  EnvironmentId,
  WS_METHODS,
  type AuthSessionState,
  type BotMemoryListInput,
  type BotPlaybookListInput,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import { createBotEnvironmentAtoms } from "./bots.ts";

const environment = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("bots-test-environment"),
  label: "Bots test environment",
  httpBaseUrl: "https://bots.example.test",
  wsBaseUrl: "wss://bots.example.test",
});

const readGrant: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: [AuthOrchestrationReadScope],
  permissions: [AuthOrchestrationReadScope],
};

function connectedState(): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
}

const makeHarness = Effect.fn("BotsStateTest.makeHarness")(function* (rpcSession: RpcSession) {
  const supervisorState = yield* SubscriptionRef.make(connectedState());
  const supervisorSession = yield* SubscriptionRef.make(Option.some(rpcSession));
  const streamGeneration = yield* SubscriptionRef.make(0);
  const supervisor = EnvironmentSupervisor.of({
    target: environment,
    state: supervisorState,
    session: supervisorSession,
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry["Service"]["followStream"] = (_environmentId, stream) =>
    SubscriptionRef.changes(streamGeneration).pipe(
      Stream.switchMap(() => Stream.provideService(stream, EnvironmentSupervisor, supervisor)),
    );
  const registryService = EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(supervisorState),
  } as unknown as EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, registryService));
  const sessionStateAtom = createEnvironmentSessionAtoms(runtime).sessionStateAtom;
  return {
    bots: createBotEnvironmentAtoms(runtime),
    sessionStateAtom,
    registry: AtomRegistry.make(),
  };
});

describe("createBotEnvironmentAtoms queries", () => {
  it.effect("authorizes, invokes, and exposes a guarded memory list RPC", () =>
    Effect.gen(function* () {
      const botId = BotId.make("bot:memory");
      const updatedAt = "2026-01-01T00:00:00.000Z";
      const sha256 = "a".repeat(64);
      const memory = {
        files: [
          {
            relativePath: "IDENTITY.md",
            kind: "identity" as const,
            content: "# Ada",
            sha256,
            updatedAt,
          },
          {
            relativePath: "MEMORY.md",
            kind: "memory" as const,
            content: "Remember the deployment checklist.",
            sha256,
            updatedAt,
          },
        ],
        identityDrift: false,
      };
      const memoryList = vi.fn((_input: BotMemoryListInput) => Effect.succeed(memory));
      const rpcSession = {
        client: {
          [WS_METHODS.botsMemoryList]: memoryList,
        },
      } as unknown as RpcSession;
      const { bots, registry, sessionStateAtom } = yield* makeHarness(rpcSession);
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      registry.set(sessionStateAtom(environment.environmentId), AsyncResult.success(readGrant));

      const atom = bots.memory({ environmentId: environment.environmentId, input: { botId } });
      const unmount = registry.mount(atom);
      yield* Effect.addFinalizer(() => Effect.sync(() => unmount()));
      const value = yield* AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
        Effect.tap(() => Effect.yieldNow),
      );

      expect(memoryList).toHaveBeenCalledTimes(1);
      expect(memoryList).toHaveBeenCalledWith({ botId });
      expect(value).toEqual(memory);
    }),
  );

  it.effect("does not invoke the RPC client without the read grant", () =>
    Effect.gen(function* () {
      const botId = BotId.make("bot:denied");
      const memoryList = vi.fn((_input: BotMemoryListInput) =>
        Effect.succeed({ files: [], identityDrift: false }),
      );
      const rpcSession = {
        client: {
          [WS_METHODS.botsMemoryList]: memoryList,
        },
      } as unknown as RpcSession;
      const { bots, registry, sessionStateAtom } = yield* makeHarness(rpcSession);
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      registry.set(
        sessionStateAtom(environment.environmentId),
        AsyncResult.success({ ...readGrant, scopes: [], permissions: [] }),
      );

      const atom = bots.memory({ environmentId: environment.environmentId, input: { botId } });
      const unmount = registry.mount(atom);
      yield* Effect.addFinalizer(() => Effect.sync(() => unmount()));
      const error = yield* AtomRegistry.getResult(registry, atom, {
        suspendOnWaiting: true,
      }).pipe(
        Effect.flip,
        Effect.tap(() => Effect.yieldNow),
      );

      expect(error).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
      expect(memoryList).not.toHaveBeenCalled();
    }),
  );
});

describe("createBotEnvironmentAtoms commands", () => {
  it.effect("re-reads the bot's playbooks and memory after a playbook save", () =>
    Effect.gen(function* () {
      const botId = BotId.make("bot:playbooks");
      const playbookList = vi.fn((_input: BotPlaybookListInput) =>
        Effect.succeed({ playbooks: [] }),
      );
      const memoryList = vi.fn((_input: BotMemoryListInput) =>
        Effect.succeed({ files: [], identityDrift: false }),
      );
      const savePlaybook = vi.fn(() => Effect.succeed({ playbook: null }));
      const rpcSession = {
        client: {
          [WS_METHODS.botsPlaybooksList]: playbookList,
          [WS_METHODS.botsMemoryList]: memoryList,
          [WS_METHODS.botsPlaybooksSave]: savePlaybook,
        },
      } as unknown as RpcSession;
      const { bots, registry, sessionStateAtom } = yield* makeHarness(rpcSession);
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      registry.set(
        sessionStateAtom(environment.environmentId),
        AsyncResult.success({
          ...readGrant,
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        }),
      );
      const target = { environmentId: environment.environmentId, input: { botId } };
      const playbooks = bots.playbooks(target);
      const memory = bots.memory(target);
      const unmountPlaybooks = registry.mount(playbooks);
      const unmountMemory = registry.mount(memory);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unmountPlaybooks();
          unmountMemory();
        }),
      );
      yield* AtomRegistry.getResult(registry, playbooks, { suspendOnWaiting: true });
      yield* AtomRegistry.getResult(registry, memory, { suspendOnWaiting: true });
      expect(playbookList).toHaveBeenCalledTimes(1);
      expect(memoryList).toHaveBeenCalledTimes(1);

      yield* bots.savePlaybook.run(registry, {
        environmentId: environment.environmentId,
        input: { botId, slug: "triage", title: "Triage", content: "# Triage" },
      });
      yield* Effect.yieldNow;

      expect(savePlaybook).toHaveBeenCalledTimes(1);
      expect(playbookList).toHaveBeenCalledTimes(2);
      expect(memoryList).toHaveBeenCalledTimes(2);
    }),
  );
});
