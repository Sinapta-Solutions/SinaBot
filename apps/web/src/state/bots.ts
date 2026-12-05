import { createBotEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BROWSER_PROFILE_MAX_COUNT,
  resolveBrowserProfiles,
  type BotConnectedAppConfigureInput,
  type BotConnectedAppConfigureResult,
  type BotCreateInput,
  type BotEnsureMainThreadResult,
  type BotId,
  type BotListResult,
  type BotWithLiveState,
  type BotMemoryListInput,
  type BotMemoryWriteInput,
  type BotPlaybookListInput,
  type BotPlaybookSaveInput,
  type BotSettingsResult,
  type BotSettingsUpdateInput,
  type BotUpdateInput,
  type BotWorkflowStartInput,
  type BotWorkflowStartResult,
  type BotWorkflowStopInput,
  type BotWorkflowStopResult,
  type BrowserProfile,
  type EnvironmentId,
  type ScheduledTaskSetEnabledInput,
  type ScheduledTaskDeleteInput,
  type ScheduledTaskRunNowInput,
  type ScheduledTaskUpsertInput,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { useAtomValue } from "@effect/atom-react";

import { connectionAtomRuntime } from "../connection/runtime";
import {
  ensureClientSettingsHydrated,
  persistClientSettingsUpdate,
  useUpdatePrimarySettings,
} from "../hooks/useSettings";
import { usePrimaryEnvironmentId } from "./environments";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentServerConfigsAtom, primaryServerConfigAtom, serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

const botEnvironment = createBotEnvironmentAtoms(connectionAtomRuntime);
export const botAvatarAtom = botEnvironment.avatar;
export const botNotesMdCheckAtom = botEnvironment.notesMdCheck;
export const botOpenVikingAtom = botEnvironment.openViking;
export const configureBotOpenVikingCommand = botEnvironment.configureOpenViking;

/** A bot, with the server that runs it. Every read and action for the bot goes there. */
export type EnvironmentBot = BotWithLiveState & { readonly environmentId: EnvironmentId };

/**
 * Bots from every connected server that runs them, the primary's first. A bot's id names it on
 * every server, so a bot page or link finds it wherever it runs.
 */
export function createBotListAtoms(input: {
  readonly primaryEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly liveAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<BotListResult, unknown>>;
}) {
  const environmentIdsAtom = Atom.make((get): readonly EnvironmentId[] => {
    const primary = get(input.primaryEnvironmentIdAtom);
    const ids: EnvironmentId[] = [];
    for (const [environmentId, config] of get(input.serverConfigsAtom)) {
      if (config.environment.capabilities.bots === true) ids.push(environmentId);
    }
    return ids.toSorted((left, right) => Number(right === primary) - Number(left === primary));
  }).pipe(Atom.withLabel("web-bot-environment-ids"));

  const liveAtom = Atom.make((get) =>
    get(environmentIdsAtom).map((environmentId) => ({
      environmentId,
      result: get(input.liveAtom(environmentId)),
    })),
  ).pipe(Atom.withLabel("web-bots-live"));

  // A server's list keeps its bots' identities while another server's list changes.
  const annotatedLists = new WeakMap<readonly BotWithLiveState[], readonly EnvironmentBot[]>();
  const withEnvironment = (environmentId: EnvironmentId, bots: readonly BotWithLiveState[]) => {
    let annotated = annotatedLists.get(bots);
    if (annotated === undefined) {
      annotated = bots.map((bot) => ({ ...bot, environmentId }));
      annotatedLists.set(bots, annotated);
    }
    return annotated;
  };

  const listAtom = Atom.make((get): readonly EnvironmentBot[] => {
    const lists = get(liveAtom).flatMap(({ environmentId, result }) =>
      result._tag === "Success" ? [withEnvironment(environmentId, result.value.bots)] : [],
    );
    return lists.length === 1 ? (lists[0] ?? EMPTY_BOT_LIST) : lists.flat();
  }).pipe(Atom.withLabel("web-bots-list"));

  /** Whether every bot list has arrived, so a bot missing from them is really gone. */
  const statusAtom = Atom.make((get): "loading" | "ready" | "error" => {
    const results = get(liveAtom).map(({ result }) => result);
    if (results.some((result) => result._tag === "Initial")) return "loading";
    if (results.length > 0 && results.every((result) => result._tag === "Failure")) return "error";
    return "ready";
  }).pipe(Atom.withLabel("web-bots-list-status"));

  /** The server that runs a bot, or null until a bot list naming it arrives. */
  const botEnvironmentIdAtom = Atom.family((botId: BotId) =>
    Atom.make(
      (get): EnvironmentId | null =>
        get(listAtom).find((bot) => bot.id === botId)?.environmentId ?? null,
    ).pipe(Atom.withLabel(`web-bot-environment-id:${botId}`)),
  );

  return { environmentIdsAtom, listAtom, statusAtom, botEnvironmentIdAtom };
}

const EMPTY_BOT_LIST: readonly EnvironmentBot[] = [];
const botLists = createBotListAtoms({
  primaryEnvironmentIdAtom,
  serverConfigsAtom: environmentServerConfigsAtom,
  liveAtom: (environmentId) => botEnvironment.live({ environmentId, input: {} }),
});
const botEnvironmentIdsAtom = botLists.environmentIdsAtom;
const botEnvironmentIdAtom = botLists.botEnvironmentIdAtom;
export const botsListAtom = botLists.listAtom;
export const botsListStatusAtom = botLists.statusAtom;

const botsSupportedAtom = Atom.make((get): boolean => get(botEnvironmentIdsAtom).length > 0).pipe(
  Atom.withLabel("web-bots-supported"),
);

const primaryBotsSupportedAtom = Atom.make((get): boolean => {
  const config = get(primaryServerConfigAtom);
  return config?.environment.capabilities.bots === true;
}).pipe(Atom.withLabel("web-primary-bots-supported"));

function emptyResult<A>(value: A) {
  return AsyncResult.success(value);
}

export const botMemoryAtom = Atom.family((botId: BotId) =>
  Atom.make((get) => {
    const environmentId = get(botEnvironmentIdAtom(botId));
    if (environmentId === null) return emptyResult({ files: [], identityDrift: false });
    const input: BotMemoryListInput = { botId };
    return get(botEnvironment.memory({ environmentId, input }));
  }).pipe(Atom.withLabel(`web-bot-memory:${botId}`)),
);

export const botPlaybooksAtom = Atom.family((botId: BotId) =>
  Atom.make((get) => {
    const environmentId = get(botEnvironmentIdAtom(botId));
    if (environmentId === null) return emptyResult({ playbooks: [] });
    const input: BotPlaybookListInput = { botId };
    return get(botEnvironment.playbooks({ environmentId, input }));
  }).pipe(Atom.withLabel(`web-bot-playbooks:${botId}`)),
);

export const botConnectedAppsCatalogAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    if (!get(botEnvironmentIdsAtom).includes(environmentId)) return emptyResult({ apps: [] });
    return get(botEnvironment.connectedAppsCatalog({ environmentId, input: {} }));
  }).pipe(Atom.withLabel(`web-bot-connected-apps-catalog:${environmentId}`)),
);

const EMPTY_BOT_SETTINGS: BotSettingsResult = { settings: { defaultModelSelection: null } };
export const botSettingsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    if (!get(botEnvironmentIdsAtom).includes(environmentId)) return emptyResult(EMPTY_BOT_SETTINGS);
    return get(botEnvironment.settings({ environmentId, input: {} }));
  }).pipe(Atom.withLabel(`web-bot-settings:${environmentId}`)),
);

/** A server's default model for its bots without their own, or null while unset or loading. */
export const botsDefaultModelSelectionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(botSettingsAtom(environmentId));
    return result._tag === "Success" ? result.value.settings.defaultModelSelection : null;
  }).pipe(Atom.withLabel(`web-bots-default-model-selection:${environmentId}`)),
);

/** Whether a server's bot settings have arrived, so a null default model means none is set. */
export const botsSettingsLoadedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean => {
    const result = get(botSettingsAtom(environmentId));
    // A failed read that is being retried may still bring a default.
    return result._tag === "Success" || (result._tag === "Failure" && !result.waiting);
  }).pipe(Atom.withLabel(`web-bots-settings-loaded:${environmentId}`)),
);

/** The primary server's bots default model, which the Settings page edits. */
export const primaryBotsDefaultModelSelectionAtom = Atom.make((get) => {
  const environmentId = get(primaryEnvironmentIdAtom);
  return environmentId === null ? null : get(botsDefaultModelSelectionAtom(environmentId));
}).pipe(Atom.withLabel("web-primary-bots-default-model-selection"));

/** Asks a server for bot settings again, for when a read never answered. */
export function refreshBotSettings(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) {
  registry.refresh(botEnvironment.settings({ environmentId, input: {} }));
}

export type BotManageList = "memory" | "playbooks";

/**
 * Re-reads a bot's Manage lists from the server. Refreshing the atoms above only re-runs their
 * read, which hands back the server query's cached copy while it still counts as fresh.
 */
export function refreshBotManageLists(
  registry: AtomRegistry.AtomRegistry,
  botId: BotId,
  lists: ReadonlyArray<BotManageList>,
) {
  const environmentId = registry.get(botEnvironmentIdAtom(botId));
  if (environmentId === null) return;
  const queries: Record<BotManageList, Atom.Atom<unknown>> = {
    memory: botEnvironment.memory({ environmentId, input: { botId } }),
    playbooks: botEnvironment.playbooks({ environmentId, input: { botId } }),
  };
  for (const list of lists) registry.refresh(queries[list]);
}

/** Whether any connected server runs bots. */
export function useBotsSupported(): boolean {
  return useAtomValue(botsSupportedAtom);
}

/** The connected servers that run bots. */
export function useBotEnvironmentIds(): readonly EnvironmentId[] {
  return useAtomValue(botEnvironmentIdsAtom);
}

/** Whether the primary server runs bots, for the bot settings and creation it holds. */
export function usePrimaryBotsSupported(): boolean {
  return useAtomValue(primaryBotsSupportedAtom);
}

function unavailable<A>() {
  return Promise.resolve(
    AsyncResult.failure<A, unknown>(Cause.fail(new Error("The bot's server is not connected."))),
  );
}

/** Runs on the given bot's server, or the primary server when none is given. */
function useBotCommand<W, A, E>(
  command: AtomCommand<{ environmentId: EnvironmentId; input: W }, A, E>,
  target?: EnvironmentId | null,
) {
  const primary = usePrimaryEnvironmentId();
  const environmentId = target === undefined ? primary : target;
  const run = useAtomCommand(command, { reportFailure: false });
  return (input: W) => (environmentId === null ? unavailable<A>() : run({ environmentId, input }));
}

/** Moving a thread to a linked machine needs the operate scope where the thread is now. */
export const moveThreadToMachinePermissionAtom = botEnvironment.moveThreadToMachine.permissionAtom;

export function useMoveThreadToMachine() {
  return useAtomCommand(botEnvironment.moveThreadToMachine, { reportFailure: false });
}

export function useCreateBot() {
  return useBotCommand<BotCreateInput, unknown, unknown>(botEnvironment.create);
}
export function useUpdateBot(environmentId: EnvironmentId | null) {
  return useBotCommand<BotUpdateInput, unknown, unknown>(botEnvironment.update, environmentId);
}
export function useUpdateBotSettings(environmentId?: EnvironmentId) {
  return useBotCommand<BotSettingsUpdateInput, BotSettingsResult, unknown>(
    botEnvironment.updateSettings,
    environmentId,
  );
}
export function useEnsureBotMainThread(environmentId: EnvironmentId | null) {
  return useBotCommand<{ botId: BotId }, BotEnsureMainThreadResult, unknown>(
    botEnvironment.ensureMainThread,
    environmentId,
  );
}
export function useWriteBotMemoryFile(environmentId: EnvironmentId | null) {
  return useBotCommand<BotMemoryWriteInput, unknown, unknown>(
    botEnvironment.writeMemoryFile,
    environmentId,
  );
}
export function useSaveBotPlaybook(environmentId: EnvironmentId | null) {
  return useBotCommand<BotPlaybookSaveInput, unknown, unknown>(
    botEnvironment.savePlaybook,
    environmentId,
  );
}
export function useConfigureBotConnectedApp(environmentId: EnvironmentId | null) {
  return useBotCommand<BotConnectedAppConfigureInput, BotConnectedAppConfigureResult, unknown>(
    botEnvironment.configureConnectedApp,
    environmentId,
  );
}
export function useStartBotWorkflow(environmentId: EnvironmentId | null) {
  return useBotCommand<BotWorkflowStartInput, BotWorkflowStartResult, unknown>(
    botEnvironment.workflowStart,
    environmentId,
  );
}
export function useStopBotWorkflow(environmentId: EnvironmentId | null) {
  return useBotCommand<BotWorkflowStopInput, BotWorkflowStopResult, unknown>(
    botEnvironment.workflowStop,
    environmentId,
  );
}
export function useUpsertBotScheduledTask(environmentId: EnvironmentId | null) {
  return useBotCommand<ScheduledTaskUpsertInput, unknown, unknown>(
    serverEnvironment.upsertScheduledTask,
    environmentId,
  );
}
export function useToggleBotScheduledTask(environmentId: EnvironmentId | null) {
  return useBotCommand<ScheduledTaskSetEnabledInput, unknown, unknown>(
    serverEnvironment.setScheduledTaskEnabled,
    environmentId,
  );
}
export function useRunBotScheduledTaskNow(environmentId: EnvironmentId | null) {
  return useBotCommand<ScheduledTaskRunNowInput, unknown, unknown>(
    serverEnvironment.runScheduledTaskNow,
    environmentId,
  );
}
export function useDeleteBotScheduledTask(environmentId: EnvironmentId | null) {
  return useBotCommand<ScheduledTaskDeleteInput, unknown, unknown>(
    serverEnvironment.deleteScheduledTask,
    environmentId,
  );
}

function botProfileBaseName(botName: string): string {
  const trimmed = botName.trim().replace(/\s+/g, " ");
  return (trimmed.length === 0 ? "Bot" : trimmed).slice(0, 42);
}

/**
 * Creates a persistent profile in client settings. The app-wide BrowserProfileReporter
 * observes the settings write and reports the profile to every operable server-browser host.
 */
export function useCreateBrowserProfileForBot() {
  const updatePrimarySettings = useUpdatePrimarySettings();
  return async (botName: string): Promise<BrowserProfile | null> => {
    await ensureClientSettingsHydrated();
    let created: BrowserProfile | null = null;
    const settings = await persistClientSettingsUpdate((current) => {
      if (current.browserProfiles.length >= BROWSER_PROFILE_MAX_COUNT) return current;
      const taken = new Set(resolveBrowserProfiles(current.browserProfiles).map((p) => p.name));
      const base = botProfileBaseName(botName);
      let name = base;
      for (let index = 2; taken.has(name); index += 1) name = `${base} ${index}`;
      created = {
        id: `bot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        name,
        kind: "persistent" as const,
      };
      return { ...current, browserProfiles: [...current.browserProfiles, created] };
    });
    const profile =
      created ??
      settings.browserProfiles.find(
        (candidate) => candidate.name === botProfileBaseName(botName),
      ) ??
      null;
    if (profile !== null) {
      // Keep the primary-settings write path in the loop; the patch is idempotent here and
      // preserves the same persistence/reporting behavior as other browser profile edits.
      updatePrimarySettings({ browserProfiles: settings.browserProfiles });
    }
    return profile;
  };
}
