import type { BrowserProfile, PreviewAutomationWorkflowStep } from "@t3tools/contracts";
import { T, msg, useGT, useMessages, part, plural, type Msg } from "gt-react";
import { CircleStop, Globe2, Play, Plus, Save, Video } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";

import { botPlaybookFreeSlug } from "./BotPlaybooksTab";
import type {
  BotPlaybookDraftInput,
  BotShowMeRecordingState,
  BotWorkspaceActionResult,
} from "./BotWorkspaceRightPanel";

export interface BotBrowserTabProps {
  readonly browserProfileId: string | null;
  readonly profiles: readonly BrowserProfile[];
  readonly recording: BotShowMeRecordingState;
  /** Slugs already used by this bot's playbooks; a recording never overwrites one. */
  readonly playbookSlugs?: readonly string[] | undefined;
  readonly loading?: boolean | undefined;
  /** Null leaves the bot without a profile of its own. */
  readonly onSelectProfile?:
    | ((profileId: BrowserProfile["id"] | null) => BotWorkspaceActionResult)
    | undefined;
  readonly onCreateDedicatedProfile?: (() => BotWorkspaceActionResult) | undefined;
  readonly onOpenBrowserTab?: ((profileId: BrowserProfile["id"]) => void) | undefined;
  readonly onOpenEphemeralTab?: (() => void) | undefined;
  readonly onStartRecording?: (() => BotWorkspaceActionResult) | undefined;
  readonly onStopRecording?: (() => BotWorkspaceActionResult) | undefined;
  readonly onSavePlaybook?:
    | ((input: BotPlaybookDraftInput) => BotWorkspaceActionResult)
    | undefined;
}

function botWorkflowStepKey(step: PreviewAutomationWorkflowStep): string {
  return [
    step.timestamp,
    step.action,
    step.url,
    step.ariaLabel ?? "",
    step.placeholder ?? "",
    step.dataTestId ?? "",
    step.selector ?? "",
    step.value ?? "",
    String(step.checked ?? ""),
  ].join("\n");
}

export function botWorkflowStepTarget(step: PreviewAutomationWorkflowStep): string {
  return (
    step.ariaLabel ?? step.placeholder ?? step.dataTestId ?? step.selector ?? step.role ?? step.url
  );
}

const STEP_ACTIONS = {
  click: { label: msg({ context: "recorded browser step" })`Click`, variant: "secondary" },
  input: { label: msg({ context: "recorded browser step" })`Type`, variant: "info" },
  submit: { label: msg({ context: "recorded browser step" })`Submit`, variant: "warning" },
  navigate: { label: msg({ context: "recorded browser step" })`Go to`, variant: "outline" },
} as const satisfies Record<
  PreviewAutomationWorkflowStep["action"],
  { label: string | Msg; variant: "secondary" | "info" | "warning" | "outline" }
>;

const NO_PROFILE_VALUE = "__bot_no_browser_profile";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function BrowserSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-24 w-full" shape="card" />
      <Skeleton className="h-40 w-full" shape="card" />
    </div>
  );
}

export function BotBrowserTab(props: BotBrowserTabProps) {
  const gt = useGT();
  const m = useMessages();
  const [titleDraft, setTitleDraft] = useState<{
    readonly reviewKey: string;
    readonly value: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectableProfiles = props.profiles.filter(
    (profile, index) =>
      (profile.kind === "persistent" || profile.id === props.browserProfileId) &&
      props.profiles.findIndex((candidate) => candidate.id === profile.id) === index,
  );
  const assignedProfile = selectableProfiles.find(
    (profile) => profile.id === props.browserProfileId,
  );
  const reviewKey =
    props.recording.status === "review"
      ? (props.recording.startedAt ?? props.recording.stoppedAt ?? "review")
      : "";
  const playbookTitle =
    titleDraft?.reviewKey === reviewKey ? titleDraft.value : gt`Recorded workflow`;

  const selectProfile = (value: string | null) => {
    if (value === null) return;
    const profile = selectableProfiles.find((candidate) => candidate.id === value);
    void props.onSelectProfile?.(profile?.id ?? null);
  };

  const savePlaybook = () => {
    const save = props.onSavePlaybook;
    if (props.recording.status !== "review" || !save) return;
    const title = playbookTitle.trim();
    const slug = botPlaybookFreeSlug(title, props.playbookSlugs ?? []);
    if (slug === null) return;
    setSaveError(null);
    setSaving(true);
    void Promise.resolve()
      .then(() =>
        save({
          slug,
          title,
          content: props.recording.status === "review" ? props.recording.markdown : "",
          expectedSha256: null,
        }),
      )
      .then(
        () => setSaving(false),
        (error: unknown) => {
          setSaving(false);
          setSaveError(errorMessage(error));
        },
      );
  };

  if (props.loading) return <BrowserSkeleton />;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-3">
        <h3 className="text-sm font-semibold text-foreground">
          <T>Browser profile</T>
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          <T>Keep this bot's cookies, sign-ins, and browsing state separate.</T>
        </p>

        <div className="mt-3 space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="bot-browser-profile">
              <T>Profile</T>
            </Label>
            <Select onValueChange={selectProfile} value={assignedProfile?.id ?? NO_PROFILE_VALUE}>
              <SelectTrigger aria-label={gt`Browser profile`} id="bot-browser-profile">
                <SelectValue>{assignedProfile?.name ?? gt`None`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={NO_PROFILE_VALUE}>
                  <T>None</T>
                </SelectItem>
                {selectableProfiles.map((profile) => (
                  <SelectItem key={profile.id} value={profile.id}>
                    {profile.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex flex-wrap gap-2">
            {assignedProfile ? (
              <Button
                disabled={!props.onOpenBrowserTab}
                onClick={() => props.onOpenBrowserTab?.(assignedProfile.id)}
                size="sm"
              >
                <Globe2 aria-hidden />
                <T>Open browser tab</T>
              </Button>
            ) : (
              <Button
                disabled={!props.onCreateDedicatedProfile}
                onClick={() => void props.onCreateDedicatedProfile?.()}
                size="sm"
              >
                <Plus aria-hidden />
                <T>New profile for this bot</T>
              </Button>
            )}
            <Button
              disabled={!props.onOpenEphemeralTab}
              onClick={() => props.onOpenEphemeralTab?.()}
              size="sm"
              variant="outline"
            >
              <Play aria-hidden />
              <T>Open private tab</T>
            </Button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              <T>Show me</T>
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Do a task once in the browser and save it as a playbook.</T>
            </p>
          </div>
          <Badge
            size="sm"
            variant={
              props.recording.status === "recording"
                ? "info"
                : props.recording.status === "review"
                  ? "warning"
                  : "outline"
            }
          >
            {props.recording.status === "recording" ? (
              <T>Recording</T>
            ) : props.recording.status === "review" ? (
              <T>Review</T>
            ) : (
              <T>Idle</T>
            )}
          </Badge>
        </div>

        {props.recording.status === "idle" ? (
          <div className="mt-3 rounded-lg border border-dashed border-border px-3 py-4 text-center">
            <Video aria-hidden className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">
              <T>Ready to record</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Open the bot's browser tab, then demonstrate the workflow once.</T>
            </p>
            <div className="mt-3">
              <Button
                disabled={!props.onStartRecording}
                onClick={() => void props.onStartRecording?.()}
                size="sm"
              >
                <Video aria-hidden />
                <T>Start recording</T>
              </Button>
            </div>
          </div>
        ) : null}

        {props.recording.status === "recording" ? (
          <div className="mt-3 rounded-lg border border-info/32 bg-info/8 px-3 py-3">
            <div className="flex items-start gap-2">
              <Video aria-hidden className="mt-0.5 size-4 shrink-0 text-info-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">
                  <T>Recording in the bot's preview tab</T>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {props.recording.stepCount === undefined
                    ? gt`Perform the workflow once. Password values are redacted.`
                    : gt`${plural({ count: props.recording.stepCount }, { one: part`${{ count: props.recording.stepCount }} step captured`, other: part`${{ count: props.recording.stepCount }} steps captured` })}`}
                </p>
                <div className="mt-3">
                  <Button
                    disabled={!props.onStopRecording}
                    onClick={() => void props.onStopRecording?.()}
                    size="sm"
                    variant="outline"
                  >
                    <CircleStop aria-hidden />
                    <T>Stop recording</T>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {props.recording.status === "review" ? (
          <div className="mt-3 space-y-3">
            <div className="rounded-lg border border-border">
              <div className="border-b border-border px-3 py-2">
                <p className="text-sm font-medium text-foreground">
                  {gt`${plural({ count: props.recording.steps.length }, { one: part`${{ count: props.recording.steps.length }} captured step`, other: part`${{ count: props.recording.steps.length }} captured steps` })}`}
                </p>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {props.recording.steps.map((step, index) => (
                  <div
                    className="flex items-start gap-2 border-b border-border px-3 py-2 last:border-b-0"
                    key={botWorkflowStepKey(step)}
                  >
                    <Badge size="sm" variant="outline">
                      {index + 1}
                    </Badge>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge size="sm" variant={STEP_ACTIONS[step.action].variant}>
                          {m(STEP_ACTIONS[step.action].label)}
                        </Badge>
                        <span className="min-w-0 truncate text-sm text-foreground">
                          {botWorkflowStepTarget(step)}
                        </span>
                      </div>
                      {step.value ? (
                        <code className="mt-1 block truncate text-xs text-muted-foreground">
                          {step.value}
                        </code>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="bot-show-me-playbook-title">
                <T>Playbook title</T>
              </Label>
              <Input
                aria-label={gt`Playbook title`}
                id="bot-show-me-playbook-title"
                onChange={(event) => setTitleDraft({ reviewKey, value: event.target.value })}
                placeholder={gt`Name this workflow`}
                value={playbookTitle}
              />
            </div>

            {saveError ? (
              <Alert variant="error">
                <AlertDescription>{saveError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex justify-end">
              <Button
                disabled={saving || playbookTitle.trim().length === 0 || !props.onSavePlaybook}
                onClick={savePlaybook}
                size="sm"
              >
                <Save aria-hidden />
                {saving ? <T>Saving…</T> : <T>Save as playbook</T>}
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
