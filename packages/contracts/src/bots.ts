import * as Schema from "effect/Schema";

import {
  BotId,
  BotPlaybookId,
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2LinkOrigin } from "./orchestrationV2.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { PreviewTabId } from "./preview.ts";
import { PreviewAutomationWorkflowStep } from "./previewAutomation.ts";

export const BOT_MENTION_KIND = "r3-bot";

export const BOT_HANDLE_PATTERN = /^[a-z0-9][a-z0-9-_]{0,31}$/;
export const BotHandle = TrimmedNonEmptyString.check(Schema.isPattern(BOT_HANDLE_PATTERN));
export type BotHandle = typeof BotHandle.Type;

const Sha256Hex = TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const BotTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
const BotSlug = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9-_]{0,63}$/));

const BotAvatarAppearance = Schema.Struct({
  kind: Schema.Literals(["icon", "emoji", "monogram"]),
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  color: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export const BotAvatar = Schema.Struct({
  ...BotAvatarAppearance.fields,
  imageHash: Schema.optionalKey(Sha256Hex),
});
export type BotAvatar = typeof BotAvatar.Type;

export const BOT_AVATAR_MAX_BYTES = 512_000;
export const BOT_AVATAR_MAX_DIMENSION = 512;
const BotAvatarBase64 = Schema.String.check(
  Schema.isMaxLength(Math.ceil(BOT_AVATAR_MAX_BYTES / 3) * 4),
);
export const BotAvatarImageInput = Schema.Struct({ botId: BotId, hash: Sha256Hex });
export const BotAvatarImageResult = Schema.Struct({ base64: Schema.NullOr(BotAvatarBase64) });

export const BotProvenance = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), createdAt: IsoDateTime }),
  Schema.Struct({
    kind: Schema.Literal("thread"),
    threadId: ThreadId,
    threadTitle: Schema.String,
    /** Set when a linked environment's thread created it; `threadId` is that environment's. */
    linkOrigin: Schema.optional(OrchestrationV2LinkOrigin),
    createdAt: IsoDateTime,
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: BotId,
    handle: BotHandle,
    threadId: ThreadId,
    threadTitle: Schema.String,
    createdAt: IsoDateTime,
  }),
]);
export type BotProvenance = typeof BotProvenance.Type;

export const BotTemplate = Schema.Literal("hatch");
export type BotTemplate = typeof BotTemplate.Type;

const BotVaultDirectory = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));
const BotVaultPath = Schema.NullOr(BotVaultDirectory);

export const BotRecord = Schema.Struct({
  id: BotId,
  name: BotName,
  handle: BotHandle,
  title: Schema.optional(BotTitle),
  description: Schema.optional(Schema.String),
  rolePrompt: Schema.String,
  identityHash: Sha256Hex,
  avatar: BotAvatar,
  preferredModelSelection: Schema.NullOr(ModelSelection),
  defaultRuntimeMode: Schema.NullOr(RuntimeMode),
  assignedProjectIds: Schema.Array(ProjectId),
  skillNames: Schema.Array(TrimmedNonEmptyString),
  connectedAppIds: Schema.Array(TrimmedNonEmptyString),
  browserProfileId: Schema.NullOr(Schema.String),
  mainThreadId: Schema.NullOr(ThreadId),
  memoryRoot: Schema.String,
  vaultPath: Schema.optional(BotVaultPath),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  provenance: Schema.optional(BotProvenance),
  canCreateBots: Schema.optional(Schema.Boolean),
  template: Schema.optional(BotTemplate),
});
export type BotRecord = typeof BotRecord.Type;

export const BotLiveState = Schema.Struct({
  identityDrift: Schema.Boolean,
  vaultUnavailable: Schema.optional(Schema.Boolean),
});
export type BotLiveState = typeof BotLiveState.Type;

export const BotSummary = Schema.Struct({
  ...BotRecord.fields,
  ...BotLiveState.fields,
});
export type BotSummary = typeof BotSummary.Type;

export const BotWithLiveState = BotSummary;
export type BotWithLiveState = BotSummary;

export const BotMemoryFileKind = Schema.Literals(["identity", "memory", "topic", "playbook"]);
export type BotMemoryFileKind = typeof BotMemoryFileKind.Type;

export const BotMemoryFile = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  kind: BotMemoryFileKind,
  content: Schema.String,
  sha256: Sha256Hex,
  updatedAt: IsoDateTime,
});
export type BotMemoryFile = typeof BotMemoryFile.Type;

export const BotPlaybook = Schema.Struct({
  id: BotPlaybookId,
  slug: BotSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.NullOr(Schema.String),
  relativePath: TrimmedNonEmptyString,
  content: Schema.String,
  updatedAt: IsoDateTime,
});
export type BotPlaybook = typeof BotPlaybook.Type;

export const BotCreateInput = Schema.Struct({
  template: Schema.optional(BotTemplate),
  name: BotName,
  handle: Schema.optional(TrimmedNonEmptyString),
  title: Schema.optional(Schema.NullOr(BotTitle)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  rolePrompt: Schema.optional(Schema.String),
  avatar: Schema.optional(BotAvatarAppearance),
  avatarImage: Schema.optionalKey(BotAvatarBase64),
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(Schema.Array(ProjectId)),
  skillNames: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  connectedAppIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  browserProfileId: Schema.optional(Schema.NullOr(Schema.String)),
  mainThreadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  id: BotId,
  name: Schema.optional(BotName),
  handle: Schema.optional(TrimmedNonEmptyString),
  title: Schema.optional(Schema.NullOr(BotTitle)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  rolePrompt: Schema.optional(Schema.String),
  vaultPath: Schema.optional(BotVaultPath),
  expectedIdentitySha256: Schema.optional(Schema.NullOr(Sha256Hex)),
  avatar: Schema.optional(BotAvatarAppearance),
  avatarImage: Schema.optionalKey(Schema.NullOr(BotAvatarBase64)),
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(Schema.Array(ProjectId)),
  skillNames: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  connectedAppIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  browserProfileId: Schema.optional(Schema.NullOr(Schema.String)),
  mainThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  archived: Schema.optional(Schema.Boolean),
  canCreateBots: Schema.optional(Schema.Boolean),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotNotesMdCheckInput = Schema.Struct({ vaultPath: BotVaultDirectory });
export const BotNotesMdCheckResult = Schema.Struct({
  status: Schema.Literals(["missing", "unregistered", "registered", "verified", "failed"]),
});
export type BotNotesMdCheckResult = typeof BotNotesMdCheckResult.Type;
export const BOT_NOTESMD_TEST_NOTE = "SinaBot NotesMD Test";
export const BOT_NOTESMD_TEST_CONTENT = "sinabot-notesmd-ok";

const OpenVikingEndpoint = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export const BotOpenVikingUpdateInput = Schema.Struct({
  endpoint: Schema.NullOr(OpenVikingEndpoint),
  apiKey: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
  // Older clients can still send the former provider setting.
  externalCapture: Schema.optional(Schema.Array(ProviderInstanceId).check(Schema.isMaxLength(32))),
});
export type BotOpenVikingUpdateInput = typeof BotOpenVikingUpdateInput.Type;
export const BotOpenVikingSettings = Schema.Struct({
  endpoint: Schema.NullOr(OpenVikingEndpoint),
  hasApiKey: Schema.Boolean,
  // Older clients expect this field. SinaBot now always handles capture itself.
  externalCapture: Schema.Array(ProviderInstanceId),
  status: Schema.Literals(["disabled", "connected", "unavailable"]),
  pending: NonNegativeInt,
  retrying: NonNegativeInt,
});
export type BotOpenVikingSettings = typeof BotOpenVikingSettings.Type;

export const BotMemoryFact = Schema.Struct({
  kind: Schema.Literals(["decision", "preference", "verified-result", "follow-up"]),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(360)),
});
export type BotMemoryFact = typeof BotMemoryFact.Type;

export const BotListInput = Schema.Struct({
  includeArchived: Schema.optional(Schema.Boolean),
});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(BotSummary),
});
export type BotListResult = typeof BotListResult.Type;

export const BotGetInput = Schema.Struct({
  id: BotId,
});
export type BotGetInput = typeof BotGetInput.Type;

export const BotGetResult = Schema.Struct({
  bot: BotSummary,
});
export type BotGetResult = typeof BotGetResult.Type;

export const BotMutationResult = Schema.Struct({
  bot: BotRecord,
});
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteInput = Schema.Struct({
  id: BotId,
});
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotDeleteResult = Schema.Struct({
  id: BotId,
});
export type BotDeleteResult = typeof BotDeleteResult.Type;

export const BotSetMainThreadInput = Schema.Struct({
  id: BotId,
  threadId: Schema.NullOr(ThreadId),
});
export type BotSetMainThreadInput = typeof BotSetMainThreadInput.Type;

export const BotMemoryReadInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
});
export type BotMemoryReadInput = typeof BotMemoryReadInput.Type;

export const BotMemoryReadResult = Schema.Struct({
  file: Schema.NullOr(BotMemoryFile),
});
export type BotMemoryReadResult = typeof BotMemoryReadResult.Type;

export const BotMemoryListInput = Schema.Struct({
  botId: BotId,
});
export type BotMemoryListInput = typeof BotMemoryListInput.Type;

export const BotMemoryListResult = Schema.Struct({
  files: Schema.Array(BotMemoryFile),
  identityDrift: Schema.Boolean,
});
export type BotMemoryListResult = typeof BotMemoryListResult.Type;

export const BotMemoryWriteInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
  content: Schema.String,
  expectedSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotMemoryWriteInput = typeof BotMemoryWriteInput.Type;

export const BotMemoryWriteResult = Schema.Struct({
  file: BotMemoryFile,
});
export type BotMemoryWriteResult = typeof BotMemoryWriteResult.Type;

export const BotPlaybookSaveInput = Schema.Struct({
  botId: BotId,
  slug: BotSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.String,
  expectedSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotPlaybookSaveInput = typeof BotPlaybookSaveInput.Type;

export const BotFactoryPlaybook = Schema.Struct({
  slug: BotPlaybookSaveInput.fields.slug,
  title: BotPlaybookSaveInput.fields.title,
  description: BotPlaybookSaveInput.fields.description,
  content: BotPlaybookSaveInput.fields.content.check(Schema.isMaxLength(24_000)),
});
export type BotFactoryPlaybook = typeof BotFactoryPlaybook.Type;

const {
  template: _template,
  mainThreadId: _createMainThreadId,
  avatarImage: _createAvatarImage,
  ...agentCreateFields
} = BotCreateInput.fields;
const {
  canCreateBots: _grant,
  mainThreadId: _updateMainThreadId,
  avatarImage: _updateAvatarImage,
  ...agentUpdateFields
} = BotUpdateInput.fields;

/** Runs one of the new bot's playbooks on a schedule. Factory routines run at most hourly. */
export const BotFactoryRoutine = Schema.Struct({
  playbook: BotSlug.annotate({ description: "A slug from `playbooks`." }),
  schedule: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("fixed_time"),
      timeOfDay: TrimmedNonEmptyString.check(
        Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/),
      ).annotate({ description: "Local HH:MM." }),
      weekdays: Schema.optional(
        Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))).annotate({
          description: "0 is Sunday. Default: daily.",
        }),
      ),
    }),
    Schema.Struct({
      type: Schema.Literal("interval"),
      everyMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(3_600_000)).annotate({
        description: "Min 3600000.",
      }),
    }),
  ]),
});
export type BotFactoryRoutine = typeof BotFactoryRoutine.Type;

export const BotFactoryCreateInput = Schema.Struct({
  ...agentCreateFields,
  rolePrompt: TrimmedNonEmptyString.check(Schema.isMaxLength(24_000)),
  playbooks: Schema.optional(Schema.Array(BotFactoryPlaybook).check(Schema.isMaxLength(8))),
  firstTask: Schema.optional(
    Schema.Struct({
      // Short enough that the approval card shows all of it.
      message: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
    }),
  ),
  routines: Schema.optional(Schema.Array(BotFactoryRoutine).check(Schema.isMaxLength(4))),
});
export type BotFactoryCreateInput = typeof BotFactoryCreateInput.Type;

export const BotFactoryUpdateInput = Schema.Struct({
  ...agentUpdateFields,
  rolePrompt: Schema.optional(Schema.String.check(Schema.isMaxLength(24_000))),
});
export type BotFactoryUpdateInput = typeof BotFactoryUpdateInput.Type;

export const BotPlaybookSaveResult = Schema.Struct({
  playbook: BotPlaybook,
});
export type BotPlaybookSaveResult = typeof BotPlaybookSaveResult.Type;

export const BotEnsureMainThreadInput = Schema.Struct({
  botId: BotId,
});
export type BotEnsureMainThreadInput = typeof BotEnsureMainThreadInput.Type;

export const BotEnsureMainThreadResult = Schema.Struct({
  bot: BotWithLiveState,
  threadId: ThreadId,
});
export type BotEnsureMainThreadResult = typeof BotEnsureMainThreadResult.Type;

export const BotPlaybookListInput = Schema.Struct({
  botId: BotId,
});
export type BotPlaybookListInput = typeof BotPlaybookListInput.Type;

export const BotPlaybookListResult = Schema.Struct({
  playbooks: ForwardCompatibleArray(BotPlaybook),
});
export type BotPlaybookListResult = typeof BotPlaybookListResult.Type;

export const BotWorkflowStartInput = Schema.Struct({
  botId: BotId,
  threadId: ThreadId,
  tabId: Schema.optional(PreviewTabId),
});
export type BotWorkflowStartInput = typeof BotWorkflowStartInput.Type;

export const BotWorkflowStartResult = Schema.Struct({
  tabId: PreviewTabId,
  startedAt: IsoDateTime,
});
export type BotWorkflowStartResult = typeof BotWorkflowStartResult.Type;

export const BotWorkflowStopInput = Schema.Struct({
  botId: BotId,
  threadId: ThreadId,
  tabId: Schema.optional(PreviewTabId),
});
export type BotWorkflowStopInput = typeof BotWorkflowStopInput.Type;

export const BotWorkflowStopResult = Schema.Struct({
  tabId: PreviewTabId,
  startedAt: IsoDateTime,
  stoppedAt: IsoDateTime,
  startUrl: Schema.String,
  steps: Schema.Array(PreviewAutomationWorkflowStep),
  markdown: Schema.String,
});
export type BotWorkflowStopResult = typeof BotWorkflowStopResult.Type;

export const BotConnectedAppCategoryContract = Schema.Literals([
  "email",
  "messaging",
  "developer",
  "documents",
  "project_management",
  "calendar",
  "integration",
  "custom",
]);
export type BotConnectedAppCategoryContract = typeof BotConnectedAppCategoryContract.Type;

export const BotConnectedAppAuthKindContract = Schema.Literals(["composio", "mcp", "builtin"]);
export type BotConnectedAppAuthKindContract = typeof BotConnectedAppAuthKindContract.Type;

export const BotConnectedAppStatusContract = Schema.Literals([
  "connected",
  "available",
  "needs_config",
]);
export type BotConnectedAppStatusContract = typeof BotConnectedAppStatusContract.Type;

export const BotConnectedAppScopeContract = Schema.Literals(["read", "write"]);
export type BotConnectedAppScopeContract = typeof BotConnectedAppScopeContract.Type;

export const BotConnectedAppSetupRecipeInput = Schema.Struct({
  appId: TrimmedNonEmptyString,
});
export type BotConnectedAppSetupRecipeInput = typeof BotConnectedAppSetupRecipeInput.Type;

export const BotConnectedAppSetupEnvVarContract = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.String,
  required: Schema.Boolean,
  secret: Schema.Boolean,
});
export type BotConnectedAppSetupEnvVarContract = typeof BotConnectedAppSetupEnvVarContract.Type;

export const BotConnectedAppMcpServerRecipeContract = Schema.Struct({
  name: TrimmedNonEmptyString,
  transport: Schema.Literal("streamable-http"),
  url: TrimmedNonEmptyString,
  headers: Schema.Array(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      valueFromEnvVar: TrimmedNonEmptyString,
    }),
  ),
});
export type BotConnectedAppMcpServerRecipeContract =
  typeof BotConnectedAppMcpServerRecipeContract.Type;

export const BotConnectedAppSetupRecipeContract = Schema.Struct({
  appId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  authKind: BotConnectedAppAuthKindContract,
  summary: Schema.String,
  steps: Schema.Array(Schema.String),
  envVars: Schema.Array(BotConnectedAppSetupEnvVarContract),
  settingsPath: Schema.optionalKey(TrimmedNonEmptyString),
  mcpServer: Schema.optionalKey(BotConnectedAppMcpServerRecipeContract),
  docsUrl: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotConnectedAppSetupRecipeContract = typeof BotConnectedAppSetupRecipeContract.Type;

export const BotConnectedAppCatalogEntryContract = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  category: BotConnectedAppCategoryContract,
  description: Schema.String,
  icon: TrimmedNonEmptyString,
  authKind: BotConnectedAppAuthKindContract,
  setupHint: Schema.String,
  defaultScope: BotConnectedAppScopeContract,
  status: BotConnectedAppStatusContract,
  setup: Schema.optionalKey(BotConnectedAppSetupRecipeContract),
});
export type BotConnectedAppCatalogEntryContract = typeof BotConnectedAppCatalogEntryContract.Type;

export const BotConnectedAppCatalogResult = Schema.Struct({
  apps: ForwardCompatibleArray(BotConnectedAppCatalogEntryContract),
});
export type BotConnectedAppCatalogResult = typeof BotConnectedAppCatalogResult.Type;

export const BotConnectedAppSetupRecipeResult = Schema.Struct({
  recipe: Schema.NullOr(BotConnectedAppSetupRecipeContract),
});
export type BotConnectedAppSetupRecipeResult = typeof BotConnectedAppSetupRecipeResult.Type;

export const BotConnectedAppConfigureInput = Schema.Struct({
  appId: TrimmedNonEmptyString,
  mcpUrl: Schema.optional(Schema.String),
  apiKey: Schema.optional(Schema.String),
  clear: Schema.optional(Schema.Boolean),
});
export type BotConnectedAppConfigureInput = typeof BotConnectedAppConfigureInput.Type;

export const BotConnectedAppConfigureResult = Schema.Struct({
  entry: BotConnectedAppCatalogEntryContract,
});
export type BotConnectedAppConfigureResult = typeof BotConnectedAppConfigureResult.Type;

/** Settings shared by every bot, kept in bots.sqlite (never the state database). */
export const BotGlobalSettings = Schema.Struct({
  /** The model a bot without its own preferred model runs on; null falls back to the workspace. */
  defaultModelSelection: Schema.NullOr(ModelSelection),
  defaultVaultPath: Schema.optional(BotVaultPath),
});
export type BotGlobalSettings = typeof BotGlobalSettings.Type;

export const BotSettingsGetInput = Schema.Struct({});
export type BotSettingsGetInput = typeof BotSettingsGetInput.Type;

export const BotSettingsUpdateInput = Schema.Struct({
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultVaultPath: Schema.optional(BotVaultPath),
});
export type BotSettingsUpdateInput = typeof BotSettingsUpdateInput.Type;

export const BotSettingsResult = Schema.Struct({
  settings: BotGlobalSettings,
});
export type BotSettingsResult = typeof BotSettingsResult.Type;

export class BotOperationError extends Schema.TaggedError<BotOperationError>()(
  "BotOperationError",
  {
    message: Schema.String,
    botId: Schema.optional(BotId),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
