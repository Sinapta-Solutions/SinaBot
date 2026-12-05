import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  BotAvatarImageInput,
  BotAvatarImageResult,
  BotConnectedAppCatalogResult,
  BotConnectedAppConfigureInput,
  BotConnectedAppConfigureResult,
  BotConnectedAppSetupRecipeInput,
  BotConnectedAppSetupRecipeResult,
  BotCreateInput,
  BotDeleteInput,
  BotDeleteResult,
  BotEnsureMainThreadInput,
  BotEnsureMainThreadResult,
  BotGetInput,
  BotGetResult,
  BotListInput,
  BotListResult,
  BotMemoryListInput,
  BotMemoryListResult,
  BotMemoryReadInput,
  BotMemoryReadResult,
  BotMemoryWriteInput,
  BotMemoryWriteResult,
  BotMutationResult,
  BotNotesMdCheckInput,
  BotNotesMdCheckResult,
  BotOpenVikingSettings,
  BotOpenVikingUpdateInput,
  BotOperationError,
  BotPlaybookListInput,
  BotPlaybookListResult,
  BotPlaybookSaveInput,
  BotPlaybookSaveResult,
  BotUpdateInput,
  BotWorkflowStartInput,
  BotWorkflowStartResult,
  BotWorkflowStopInput,
  BotWorkflowStopResult,
  BotSettingsGetInput,
  BotSettingsUpdateInput,
  BotSettingsResult,
} from "./bots.ts";
import {
  R3MoveInAcknowledgeInput,
  R3MoveInError,
  R3MoveInGetInput,
  R3MoveInGetResult,
  R3MoveInView,
  R3T3Autostart,
  R3T3AutostartSetInput,
} from "./r3MoveIn.ts";
import {
  R3ThreadCopyInput,
  R3ThreadCopyResult,
  R3ThreadMoveError,
  R3ThreadMoveInput,
  R3ThreadMoveResult,
} from "./r3ThreadMove.ts";

export const BOT_WS_METHODS = {
  botsSubscribe: "bots.subscribe",
  botsList: "bots.list",
  botsGet: "bots.get",
  botsGetAvatar: "bots.avatar.get",
  botsCreate: "bots.create",
  botsUpdate: "bots.update",
  botsNotesMdCheck: "bots.notesMd.check",
  botsOpenVikingGet: "bots.openViking.get",
  botsOpenVikingUpdate: "bots.openViking.update",
  botsDelete: "bots.delete",
  botsEnsureMainThread: "bots.ensureMainThread",
  botsMemoryList: "bots.memory.list",
  botsMemoryRead: "bots.memory.read",
  botsMemoryWrite: "bots.memory.write",
  botsPlaybooksList: "bots.playbooks.list",
  botsPlaybooksSave: "bots.playbooks.save",
  botsConnectedAppsCatalog: "bots.connectedApps.catalog",
  botsConnectedAppsSetupRecipe: "bots.connectedApps.setupRecipe",
  botsConnectedAppsConfigure: "bots.connectedApps.configure",
  botsWorkflowStart: "bots.workflowStart",
  botsWorkflowStop: "bots.workflowStop",
  botsSettingsGet: "bots.settings.get",
  botsSettingsUpdate: "bots.settings.update",
  r3ThreadsMove: "r3.threads.move",
  r3ThreadsCopy: "r3.threads.copy",
  r3MoveInGet: "r3.moveIn.get",
  r3MoveInAcknowledge: "r3.moveIn.acknowledge",
  r3T3AutostartSet: "r3.t3Autostart.set",
} as const;

const BotRpcError = Schema.Union([BotOperationError, EnvironmentAuthorizationError]);

const WsBotsSubscribeRpc = Rpc.make(BOT_WS_METHODS.botsSubscribe, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
  stream: true,
});

const WsBotsListRpc = Rpc.make(BOT_WS_METHODS.botsList, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
});

const WsBotsGetRpc = Rpc.make(BOT_WS_METHODS.botsGet, {
  payload: BotGetInput,
  success: BotGetResult,
  error: BotRpcError,
});

const WsBotsGetAvatarRpc = Rpc.make(BOT_WS_METHODS.botsGetAvatar, {
  payload: BotAvatarImageInput,
  success: BotAvatarImageResult,
  error: BotRpcError,
});

const WsBotsCreateRpc = Rpc.make(BOT_WS_METHODS.botsCreate, {
  payload: BotCreateInput,
  success: BotMutationResult,
  error: BotRpcError,
});

const WsBotsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsUpdate, {
  payload: BotUpdateInput,
  success: BotMutationResult,
  error: BotRpcError,
});

const WsBotsNotesMdCheckRpc = Rpc.make(BOT_WS_METHODS.botsNotesMdCheck, {
  payload: BotNotesMdCheckInput,
  success: BotNotesMdCheckResult,
  error: BotRpcError,
});

const WsBotsOpenVikingGetRpc = Rpc.make(BOT_WS_METHODS.botsOpenVikingGet, {
  payload: Schema.Struct({}),
  success: BotOpenVikingSettings,
  error: BotRpcError,
});

const WsBotsOpenVikingUpdateRpc = Rpc.make(BOT_WS_METHODS.botsOpenVikingUpdate, {
  payload: BotOpenVikingUpdateInput,
  success: BotOpenVikingSettings,
  error: BotRpcError,
});

const WsBotsDeleteRpc = Rpc.make(BOT_WS_METHODS.botsDelete, {
  payload: BotDeleteInput,
  success: BotDeleteResult,
  error: BotRpcError,
});

const WsBotsEnsureMainThreadRpc = Rpc.make(BOT_WS_METHODS.botsEnsureMainThread, {
  payload: BotEnsureMainThreadInput,
  success: BotEnsureMainThreadResult,
  error: BotRpcError,
});

const WsBotsMemoryListRpc = Rpc.make(BOT_WS_METHODS.botsMemoryList, {
  payload: BotMemoryListInput,
  success: BotMemoryListResult,
  error: BotRpcError,
});

const WsBotsMemoryReadRpc = Rpc.make(BOT_WS_METHODS.botsMemoryRead, {
  payload: BotMemoryReadInput,
  success: BotMemoryReadResult,
  error: BotRpcError,
});

const WsBotsMemoryWriteRpc = Rpc.make(BOT_WS_METHODS.botsMemoryWrite, {
  payload: BotMemoryWriteInput,
  success: BotMemoryWriteResult,
  error: BotRpcError,
});

const WsBotsPlaybooksListRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksList, {
  payload: BotPlaybookListInput,
  success: BotPlaybookListResult,
  error: BotRpcError,
});

const WsBotsPlaybooksSaveRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksSave, {
  payload: BotPlaybookSaveInput,
  success: BotPlaybookSaveResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsCatalogRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsCatalog, {
  payload: Schema.Struct({}),
  success: BotConnectedAppCatalogResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsSetupRecipeRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsSetupRecipe, {
  payload: BotConnectedAppSetupRecipeInput,
  success: BotConnectedAppSetupRecipeResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsConfigureRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsConfigure, {
  payload: BotConnectedAppConfigureInput,
  success: BotConnectedAppConfigureResult,
  error: BotRpcError,
});

const WsBotsWorkflowStartRpc = Rpc.make(BOT_WS_METHODS.botsWorkflowStart, {
  payload: BotWorkflowStartInput,
  success: BotWorkflowStartResult,
  error: BotRpcError,
});

const WsBotsWorkflowStopRpc = Rpc.make(BOT_WS_METHODS.botsWorkflowStop, {
  payload: BotWorkflowStopInput,
  success: BotWorkflowStopResult,
  error: BotRpcError,
});

const WsBotsSettingsGetRpc = Rpc.make(BOT_WS_METHODS.botsSettingsGet, {
  payload: BotSettingsGetInput,
  success: BotSettingsResult,
  error: BotRpcError,
});

const WsBotsSettingsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsSettingsUpdate, {
  payload: BotSettingsUpdateInput,
  success: BotSettingsResult,
  error: BotRpcError,
});

const WsR3ThreadsMoveRpc = Rpc.make(BOT_WS_METHODS.r3ThreadsMove, {
  payload: R3ThreadMoveInput,
  success: R3ThreadMoveResult,
  error: Schema.Union([R3ThreadMoveError, EnvironmentAuthorizationError]),
});

const WsR3ThreadsCopyRpc = Rpc.make(BOT_WS_METHODS.r3ThreadsCopy, {
  payload: R3ThreadCopyInput,
  success: R3ThreadCopyResult,
  error: Schema.Union([R3ThreadMoveError, EnvironmentAuthorizationError]),
});

const R3MoveInRpcError = Schema.Union([R3MoveInError, EnvironmentAuthorizationError]);

const WsR3MoveInGetRpc = Rpc.make(BOT_WS_METHODS.r3MoveInGet, {
  payload: R3MoveInGetInput,
  success: R3MoveInGetResult,
  error: R3MoveInRpcError,
});

const WsR3MoveInAcknowledgeRpc = Rpc.make(BOT_WS_METHODS.r3MoveInAcknowledge, {
  payload: R3MoveInAcknowledgeInput,
  success: R3MoveInView,
  error: R3MoveInRpcError,
});

const WsR3T3AutostartSetRpc = Rpc.make(BOT_WS_METHODS.r3T3AutostartSet, {
  payload: R3T3AutostartSetInput,
  success: R3T3Autostart,
  error: R3MoveInRpcError,
});

export const BOT_RPCS = [
  WsBotsSubscribeRpc,
  WsBotsListRpc,
  WsBotsGetRpc,
  WsBotsGetAvatarRpc,
  WsBotsCreateRpc,
  WsBotsUpdateRpc,
  WsBotsNotesMdCheckRpc,
  WsBotsOpenVikingGetRpc,
  WsBotsOpenVikingUpdateRpc,
  WsBotsDeleteRpc,
  WsBotsEnsureMainThreadRpc,
  WsBotsMemoryListRpc,
  WsBotsMemoryReadRpc,
  WsBotsMemoryWriteRpc,
  WsBotsPlaybooksListRpc,
  WsBotsPlaybooksSaveRpc,
  WsBotsConnectedAppsCatalogRpc,
  WsBotsConnectedAppsSetupRecipeRpc,
  WsBotsConnectedAppsConfigureRpc,
  WsBotsWorkflowStartRpc,
  WsBotsWorkflowStopRpc,
  WsBotsSettingsGetRpc,
  WsBotsSettingsUpdateRpc,
  WsR3ThreadsMoveRpc,
  WsR3ThreadsCopyRpc,
  WsR3MoveInGetRpc,
  WsR3MoveInAcknowledgeRpc,
  WsR3T3AutostartSetRpc,
] as const;
