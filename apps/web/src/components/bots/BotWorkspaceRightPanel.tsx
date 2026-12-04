import type {
  BotConnectedAppCatalogEntryContract,
  BotConnectedAppConfigureInput,
  BotHandoff,
  BotInboxItem,
  BotMemoryFile,
  BotPlaybook,
  BotSummary,
  EnvironmentId,
  BrowserProfile,
  PreviewAutomationWorkflowStep,
  ProjectId,
  ScheduledTask,
  ScheduledTaskUpsertSchedule,
  ThreadId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { Blocks, BookOpen, Brain, Clock3, Globe2, MessagesSquare } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadStatusPill } from "~/components/Sidebar.logic";
import { Alert, AlertAction, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { cn } from "~/lib/utils";
import { useConfigureBotConnectedApp } from "~/state/bots";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotBrowserTab } from "./BotBrowserTab";
import { BotEcosystemTab, type BotEcosystemTabProps } from "./BotEcosystemTab";
import { BotMemoryTab } from "./BotMemoryTab";
import { BotPlaybooksTab } from "./BotPlaybooksTab";
import { BotSchedulesTab } from "./BotSchedulesTab";
import { BotStatusDot, botActivityLabel } from "./BotStatusDot";
import { BotThreadsTab, type BotActivityThreadContext } from "./BotThreadsTab";
import { rovingIndexForKey } from "./rovingIndex";

export type BotWorkspaceTabId =
  | "threads"
  | "memory"
  | "browser"
  | "playbooks"
  | "schedules"
  | "ecosystem";

export type BotWorkspaceActionResult = void | Promise<void>;

export interface BotManagedThread {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectTitle?: string | undefined;
  /** The status the thread shows in the sidebar, or null once it has settled. */
  readonly status: ThreadStatusPill | null;
  readonly updatedAt: string;
  /** Set for a thread that runs on a linked machine rather than the bot's own server. */
  readonly linked?: { readonly environmentId: EnvironmentId; readonly machine: string | null };
}

export interface BotWorkspaceProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly environmentLabel?: string | null;
  readonly path?: string | null;
}

export type BotShowMeRecordingState =
  | {
      readonly status: "idle";
    }
  | {
      readonly status: "recording";
      readonly startedAt?: string | null;
      readonly stepCount?: number;
    }
  | {
      readonly status: "review";
      readonly steps: readonly PreviewAutomationWorkflowStep[];
      readonly markdown: string;
      readonly startedAt?: string | null;
      readonly stoppedAt?: string | null;
    };

export interface BotMemoryFileSaveInput {
  readonly relativePath: string;
  readonly content: string;
  readonly expectedSha256: string | null;
}

export interface BotPlaybookDraftInput {
  readonly slug: string;
  readonly title: string;
  readonly description?: string | null;
  readonly content: string;
  readonly expectedSha256?: string | null;
}

export interface BotScheduleCreateInput {
  readonly title: string;
  readonly prompt: string;
  readonly projectId: ProjectId;
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly playbook?: {
    readonly id: BotPlaybook["id"];
    readonly slug: BotPlaybook["slug"];
    readonly title: BotPlaybook["title"];
  };
}

export type BotConnectedAppItem = BotConnectedAppCatalogEntryContract;

export interface BotWorkspaceRightPanelProps {
  readonly bot: BotSummary;
  /** The server that runs the bot. */
  readonly environmentId: EnvironmentId;
  /** Every project, for assigning them to the bot. */
  readonly projects: readonly BotWorkspaceProject[];
  /** The projects the bot may start threads in; all of `projects` when omitted. */
  readonly launchProjects?: readonly BotWorkspaceProject[] | undefined;
  readonly managedThreads: readonly BotManagedThread[];
  readonly handoffs: readonly BotHandoff[];
  readonly activityItems?: readonly BotInboxItem[] | undefined;
  readonly activityThreadContextByThreadId?:
    | ((threadId: ThreadId) => BotActivityThreadContext | undefined)
    | undefined;
  readonly activityRespondingItemIds?: ReadonlySet<string> | undefined;
  readonly onDismissActivityItem?: ((item: BotInboxItem) => void) | undefined;
  readonly memoryFiles: readonly BotMemoryFile[];
  readonly playbooks: readonly BotPlaybook[];
  readonly schedules: readonly ScheduledTask[];
  readonly browserProfiles: readonly BrowserProfile[];
  readonly connectedApps: readonly BotConnectedAppItem[];
  readonly recording: BotShowMeRecordingState;
  /** The tabs still waiting for their data. */
  readonly loading?: Partial<Record<BotWorkspaceTabId, boolean>> | undefined;
  /** Some of the bot's details could not be loaded. */
  readonly loadFailed?: boolean | undefined;
  readonly onRetryLoad?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly activeTab?: BotWorkspaceTabId | undefined;
  readonly defaultActiveTab?: BotWorkspaceTabId | undefined;
  readonly onActiveTabChange?: ((tab: BotWorkspaceTabId) => void) | undefined;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onLaunchThread: (projectId: ProjectId, message: string) => BotWorkspaceActionResult;
  readonly onOpenIntegrationsSettings?: (() => void) | undefined;
  readonly onSaveMemoryFile?: (input: BotMemoryFileSaveInput) => BotWorkspaceActionResult;
  /** Makes the IDENTITY.md on disk the bot's role. */
  readonly onSyncIdentityFromDisk?: () => BotWorkspaceActionResult;
  /** Rewrites IDENTITY.md from the bot's saved role. */
  readonly onRestoreIdentity?: () => BotWorkspaceActionResult;
  readonly onSelectBrowserProfile?: (
    profileId: BrowserProfile["id"] | null,
  ) => BotWorkspaceActionResult;
  readonly onCreateDedicatedBrowserProfile?: () => BotWorkspaceActionResult;
  readonly onOpenBrowserTab?: (profileId: BrowserProfile["id"]) => void;
  readonly onOpenEphemeralBrowserTab?: () => void;
  readonly onStartShowMeRecording?: () => BotWorkspaceActionResult;
  readonly onStopShowMeRecording?: () => BotWorkspaceActionResult;
  readonly onSavePlaybook?: (input: BotPlaybookDraftInput) => BotWorkspaceActionResult;
  readonly onRunPlaybook?: (playbook: BotPlaybook) => void;
  readonly onCreateSchedule?: (input: BotScheduleCreateInput) => BotWorkspaceActionResult;
  readonly onToggleSchedule?: (
    id: ScheduledTask["id"],
    enabled: boolean,
  ) => BotWorkspaceActionResult;
  readonly onRunSchedule?: (id: ScheduledTask["id"]) => BotWorkspaceActionResult;
  readonly onDeleteSchedule?: (id: ScheduledTask["id"]) => BotWorkspaceActionResult;
  readonly onToggleProject?: (projectId: ProjectId, assigned: boolean) => BotWorkspaceActionResult;
  /** The model and effort picker for the bot's own model. */
  readonly preferredModelPicker?: ReactNode | undefined;
  readonly onAddSkill?: (name: string) => BotWorkspaceActionResult;
  readonly onRemoveSkill?: (name: string) => BotWorkspaceActionResult;
  readonly onSetConnectedAppGranted?: (appId: string, granted: boolean) => BotWorkspaceActionResult;
  readonly onConfigureApp?: (input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult;
}

const WORKSPACE_TABS = [
  { id: "threads", label: msg({ context: "bot manage tab" })`Threads`, icon: MessagesSquare },
  { id: "memory", label: msg({ context: "bot manage tab" })`Memory`, icon: Brain },
  { id: "browser", label: msg({ context: "bot manage tab" })`Browser`, icon: Globe2 },
  { id: "playbooks", label: msg({ context: "bot manage tab" })`Playbooks`, icon: BookOpen },
  { id: "schedules", label: msg({ context: "bot manage tab" })`Schedules`, icon: Clock3 },
  { id: "ecosystem", label: msg({ context: "bot manage tab" })`Apps`, icon: Blocks },
] as const satisfies readonly {
  readonly id: BotWorkspaceTabId;
  readonly label: string | Msg;
  readonly icon: unknown;
}[];

/** The tab an arrow, Home or End key moves to from `current`, wrapping at either end. */
export function botWorkspaceTabForKey(
  current: BotWorkspaceTabId,
  key: string,
): BotWorkspaceTabId | null {
  const index = WORKSPACE_TABS.findIndex((tab) => tab.id === current);
  const next = rovingIndexForKey(index, WORKSPACE_TABS.length, key);
  return next === null ? null : (WORKSPACE_TABS[next]?.id ?? null);
}

function BotEcosystemTabWithConfigure({
  environmentId,
  ...props
}: Omit<BotEcosystemTabProps, "onConfigureApp"> & { readonly environmentId: EnvironmentId }) {
  const configureConnectedApp = useConfigureBotConnectedApp(environmentId);
  const onConfigureApp = async (input: BotConnectedAppConfigureInput) => {
    const result = await configureConnectedApp(input);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    throw squashAtomCommandFailure(result);
  };
  return <BotEcosystemTab {...props} onConfigureApp={onConfigureApp} />;
}

/** Everything a bot owns besides its main thread, one tab per kind. */
export function BotWorkspaceRightPanel(props: BotWorkspaceRightPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const [uncontrolledTab, setUncontrolledTab] = useState<BotWorkspaceTabId>(
    props.defaultActiveTab ?? "threads",
  );
  const [schedulePrefill, setSchedulePrefill] = useState<BotPlaybook | null>(null);
  const activeTab = props.activeTab ?? uncontrolledTab;
  const activityItems = props.activityItems ?? [];
  const loading = props.loading ?? {};

  const selectTab = (tab: BotWorkspaceTabId) => {
    if (props.activeTab === undefined) setUncontrolledTab(tab);
    props.onActiveTabChange?.(tab);
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = botWorkspaceTabForKey(activeTab, event.key);
    if (next === null) return;
    event.preventDefault();
    selectTab(next);
    document.getElementById(`bot-workspace-tab-${next}`)?.focus();
  };
  const schedulePlaybook = (playbook: BotPlaybook) => {
    setSchedulePrefill(playbook);
    selectTab("schedules");
  };

  const ecosystemProps = {
    bot: props.bot,
    connectedApps: props.connectedApps,
    loading: loading.ecosystem,
    onAddSkill: props.onAddSkill,
    onOpenIntegrationsSettings: props.onOpenIntegrationsSettings,
    onRemoveSkill: props.onRemoveSkill,
    onSetConnectedAppGranted: props.onSetConnectedAppGranted,
    onToggleProject: props.onToggleProject,
    preferredModelPicker: props.preferredModelPicker,
    projects: props.projects,
  };
  const provenance = props.bot.provenance;

  return (
    <section
      aria-label={gt`Manage ${{ name: props.bot.name }}`}
      className={cn("flex h-full min-h-0 flex-col bg-background", props.className)}
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 pe-12 sm:px-5 sm:pe-12">
        <BotAvatarBadge avatar={props.bot.avatar} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="min-w-0 truncate text-base font-semibold text-foreground">
              {props.bot.name}
            </h2>
            <BotStatusDot decorative status={props.bot.activity} />
            <span className="shrink-0 text-xs text-muted-foreground">
              {messages(botActivityLabel(props.bot.activity))}
            </span>
          </div>
          <p className="truncate text-sm text-muted-foreground">
            {props.bot.title ?? `@${props.bot.handle}`}
          </p>
          {provenance !== undefined && provenance !== null && provenance.kind !== "user" ? (
            <p className="truncate text-xs text-muted-foreground">
              {gt`Created by ${{ source: provenance.kind === "bot" ? `@${provenance.handle}` : provenance.threadTitle }}`}
            </p>
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <div
          aria-label={gt`Sections`}
          aria-orientation="vertical"
          className="flex shrink-0 flex-wrap gap-1 border-b border-border p-2 sm:w-40 sm:flex-col sm:flex-nowrap sm:border-b-0 sm:border-e sm:p-3"
          role="tablist"
        >
          {WORKSPACE_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = tab.id === activeTab;
            // Only updates that want a look get a count; the other tabs speak for themselves.
            const count = tab.id === "threads" ? activityItems.length : 0;
            return (
              <button
                aria-controls={`bot-workspace-panel-${tab.id}`}
                aria-selected={selected}
                className={cn(
                  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:w-full",
                  selected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
                id={`bot-workspace-tab-${tab.id}`}
                key={tab.id}
                onClick={() => selectTab(tab.id)}
                onKeyDown={onTabKeyDown}
                role="tab"
                tabIndex={selected ? 0 : -1}
                type="button"
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 leading-snug">{messages(tab.label)}</span>
                {count > 0 ? (
                  <Badge size="sm" variant="info">
                    {count}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="min-h-0 min-w-0 flex-1">
          <ScrollArea className="h-full">
            <div
              aria-labelledby={`bot-workspace-tab-${activeTab}`}
              className="space-y-4 p-4 sm:p-5"
              id={`bot-workspace-panel-${activeTab}`}
              role="tabpanel"
            >
              {props.loadFailed ? (
                <Alert variant="error">
                  <AlertDescription>
                    <T>Some of this bot's details could not be loaded.</T>
                  </AlertDescription>
                  {props.onRetryLoad ? (
                    <AlertAction>
                      <Button onClick={props.onRetryLoad} size="xs" variant="outline">
                        <T>Try again</T>
                      </Button>
                    </AlertAction>
                  ) : null}
                </Alert>
              ) : null}
              {activeTab === "threads" ? (
                <BotThreadsTab
                  activityItems={activityItems}
                  botId={props.bot.id}
                  environmentId={props.environmentId}
                  activityRespondingItemIds={props.activityRespondingItemIds}
                  activityThreadContextByThreadId={props.activityThreadContextByThreadId}
                  handoffs={props.handoffs}
                  loading={loading.threads}
                  managedThreads={props.managedThreads}
                  onDismissActivityItem={props.onDismissActivityItem}
                  onLaunchThread={props.onLaunchThread}
                  onOpenThread={props.onOpenThread}
                  projects={props.launchProjects ?? props.projects}
                />
              ) : null}
              {activeTab === "memory" ? (
                <BotMemoryTab
                  files={props.memoryFiles}
                  identityDrift={props.bot.identityDrift}
                  loading={loading.memory}
                  onRestoreIdentity={props.onRestoreIdentity}
                  onSaveFile={props.onSaveMemoryFile}
                  onSyncIdentity={props.onSyncIdentityFromDisk}
                />
              ) : null}
              {activeTab === "browser" ? (
                <BotBrowserTab
                  browserProfileId={props.bot.browserProfileId}
                  onCreateDedicatedProfile={props.onCreateDedicatedBrowserProfile}
                  onOpenBrowserTab={props.onOpenBrowserTab}
                  onOpenEphemeralTab={props.onOpenEphemeralBrowserTab}
                  onSavePlaybook={props.onSavePlaybook}
                  onSelectProfile={props.onSelectBrowserProfile}
                  onStartRecording={props.onStartShowMeRecording}
                  onStopRecording={props.onStopShowMeRecording}
                  playbookSlugs={props.playbooks.map((playbook) => playbook.slug)}
                  profiles={props.browserProfiles}
                  recording={props.recording}
                />
              ) : null}
              {activeTab === "playbooks" ? (
                <BotPlaybooksTab
                  fileSha256ByPath={
                    new Map(props.memoryFiles.map((file) => [file.relativePath, file.sha256]))
                  }
                  loading={loading.playbooks}
                  onRunPlaybook={props.onRunPlaybook}
                  onSavePlaybook={props.onSavePlaybook}
                  onSchedulePlaybook={schedulePlaybook}
                  playbooks={props.playbooks}
                />
              ) : null}
              {activeTab === "schedules" ? (
                <BotSchedulesTab
                  loading={loading.schedules}
                  onCreateSchedule={props.onCreateSchedule}
                  onDeleteSchedule={props.onDeleteSchedule}
                  onRunSchedule={props.onRunSchedule}
                  onToggleSchedule={props.onToggleSchedule}
                  prefillPlaybook={schedulePrefill}
                  projects={props.launchProjects ?? props.projects}
                  schedules={props.schedules}
                />
              ) : null}
              {activeTab === "ecosystem" ? (
                props.onConfigureApp === undefined ? (
                  <BotEcosystemTabWithConfigure
                    {...ecosystemProps}
                    environmentId={props.environmentId}
                  />
                ) : (
                  <BotEcosystemTab {...ecosystemProps} onConfigureApp={props.onConfigureApp} />
                )
              ) : null}
            </div>
          </ScrollArea>
        </div>
      </div>
    </section>
  );
}
