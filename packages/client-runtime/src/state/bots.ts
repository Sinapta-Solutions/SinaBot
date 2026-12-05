import { WS_METHODS, type BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Atom, AtomRegistry } from "effect/reactivity";

import { configureBotConnectedApp, startBotWorkflow, stopBotWorkflow } from "../rpc/client.ts";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Bot reads are environment-scoped like every other server domain. `bots.subscribe`
 * is the live list; detail collections re-read when that live list changes, which
 * covers memory drift and lifecycle updates without subscribing every component to
 * every collection.
 */
export function createBotEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };

  const live = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:bots:live",
    tag: WS_METHODS.botsSubscribe,
  });
  const liveSignal = (environmentId: Parameters<typeof live>[0]["environmentId"]) =>
    live({ environmentId, input: {} }) as Atom.Atom<unknown>;
  const connectedAppsCatalog = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:connected-apps-catalog",
    tag: WS_METHODS.botsConnectedAppsCatalog,
    staleTimeMs: 5 * 60_000,
  });

  const settings = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:settings",
    tag: WS_METHODS.botsSettingsGet,
    staleTimeMs: 30_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  const openViking = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:open-viking",
    tag: WS_METHODS.botsOpenVikingGet,
    staleTimeMs: 10_000,
  });
  const memory = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:memory",
    tag: WS_METHODS.botsMemoryList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  const playbooks = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:playbooks",
    tag: WS_METHODS.botsPlaybooksList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  // Writes do not move the live bot list, so the reads they change refresh here.
  const refreshBotFiles = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: Parameters<typeof live>[0]["environmentId"];
      readonly input: { readonly botId: BotId };
    },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      registry.refresh(memory({ environmentId, input: { botId: input.botId } }));
      registry.refresh(playbooks({ environmentId, input: { botId: input.botId } }));
    });

  return {
    live,
    avatar: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:avatar",
      tag: WS_METHODS.botsGetAvatar,
      staleTimeMs: 5 * 60_000,
    }),
    settings,
    openViking,
    configureOpenViking: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:configure-open-viking",
      tag: WS_METHODS.botsOpenVikingUpdate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(openViking({ environmentId, input: {} }))),
    }),
    get: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:get",
      tag: WS_METHODS.botsGet,
      staleTimeMs: 5_000,
      refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
    }),
    memory,
    notesMdCheck: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:notesmd-check",
      tag: WS_METHODS.botsNotesMdCheck,
      staleTimeMs: 0,
    }),
    memoryFile: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:memory-file",
      tag: WS_METHODS.botsMemoryRead,
      staleTimeMs: 5_000,
      refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
    }),
    playbooks,
    connectedAppsCatalog,
    connectedAppSetupRecipe: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:connected-app-setup-recipe",
      tag: WS_METHODS.botsConnectedAppsSetupRecipe,
      staleTimeMs: 5 * 60_000,
    }),

    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:create",
      tag: WS_METHODS.botsCreate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:update",
      tag: WS_METHODS.botsUpdate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:delete",
      tag: WS_METHODS.botsDelete,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    ensureMainThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:ensure-main-thread",
      tag: WS_METHODS.botsEnsureMainThread,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.botId]),
      },
    }),
    writeMemoryFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:memory-write",
      tag: WS_METHODS.botsMemoryWrite,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: refreshBotFiles,
    }),
    savePlaybook: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:playbook-save",
      tag: WS_METHODS.botsPlaybooksSave,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: refreshBotFiles,
    }),
    configureConnectedApp: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:connected-app-configure",
      tag: WS_METHODS.botsConnectedAppsConfigure,
      execute: (input) => configureBotConnectedApp(input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(connectedAppsCatalog({ environmentId, input: {} }))),
    }),
    workflowStart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:workflow-start",
      tag: WS_METHODS.botsWorkflowStart,
      execute: (input) => startBotWorkflow(input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    workflowStop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:workflow-stop",
      tag: WS_METHODS.botsWorkflowStop,
      execute: (input) => stopBotWorkflow(input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    updateSettings: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:settings-update",
      tag: WS_METHODS.botsSettingsUpdate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(settings({ environmentId, input: {} }))),
    }),
    moveThreadToMachine: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:r3:thread-move",
      tag: WS_METHODS.r3ThreadsMove,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
