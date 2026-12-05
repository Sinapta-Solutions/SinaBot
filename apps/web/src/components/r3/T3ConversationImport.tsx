import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  R3_THREAD_COPY_MAX_ATTACHMENT_BYTES,
  R3ThreadCopyAttachment,
  WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadTranscript,
  type R3ThreadCopyInput,
  type ThreadId,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { connectionAtomRuntime } from "~/connection/runtime";
import { isOtherAppServer } from "~/r3/otherAppServer";
import { assetEnvironment } from "~/state/assets";
import { useProjects } from "~/state/entities";
import {
  readEnvironmentProviders,
  useEnvironments,
  useEnvironmentHttpBaseUrl,
} from "~/state/environments";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

const copyConversation = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:r3:copy-conversation",
  tag: WS_METHODS.r3ThreadsCopy,
});

const supportedAttachment = Schema.is(R3ThreadCopyAttachment);
const projectKey = (project: EnvironmentProject) => `${project.environmentId}:${project.id}`;
type ImportFailure = { id: ThreadId; title: string; error: string };

export function T3ConversationImport() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const targets = environments.filter(
    ({ serverConfig }) => serverConfig?.environment.capabilities.r3ThreadCopy === true,
  );
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (targets.length === 0) return null;

  const sources = environments.filter(
    ({ serverConfig }) =>
      serverConfig?.environment.capabilities.r3ThreadCopy !== true &&
      isOtherAppServer(serverConfig?.environment.serverVersion, "0.0.0.r3.1"),
  );
  const inEnvironment = (ids: ReadonlyArray<{ environmentId: EnvironmentId }>) =>
    projects.filter((project) => ids.some((env) => env.environmentId === project.environmentId));
  return (
    <SettingsRow
      title={gt`Import conversations from T3 Code`}
      description={gt`Copy conversations into an existing SinaBot project.`}
      control={
        <Dialog
          open={open}
          onOpenChange={(value) => {
            if (!busy) setOpen(value);
          }}
        >
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            <T context="verb, opens a page">Open</T>
          </DialogTrigger>
          {open ? (
            <ImportDialog
              sources={inEnvironment(sources)}
              destinations={inEnvironment(targets).filter((project) => project.archivedAt == null)}
              busy={busy}
              setBusy={setBusy}
              label={(id) =>
                environments.find((environment) => environment.environmentId === id)?.label ?? id
              }
            />
          ) : null}
        </Dialog>
      }
    />
  );
}

function ProjectPicker(props: {
  readonly title: string;
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  readonly projects: readonly EnvironmentProject[];
  readonly label: (id: EnvironmentId) => string;
  readonly disabled: boolean;
}) {
  const picked = props.projects.find((project) => projectKey(project) === props.value);
  return (
    <div className="grid gap-1">
      <span className="text-sm font-medium">{props.title}</span>
      <Select value={props.value} onValueChange={props.onChange} disabled={props.disabled}>
        <SelectTrigger aria-label={props.title}>
          <SelectValue placeholder={<T>Choose a project</T>}>
            {picked ? `${picked.title} · ${props.label(picked.environmentId)}` : null}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {props.projects.map((project) => (
            <SelectItem key={projectKey(project)} value={projectKey(project)}>
              {project.title} · {props.label(project.environmentId)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

async function downloadBytes(url: string, size: number): Promise<Uint8Array | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  if (!response.ok || response.body === null) return null;
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return offset === size ? bytes : null;
      if (offset + chunk.value.byteLength > size) return null;
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function conversationMessages(transcript: OrchestrationV2ThreadTranscript) {
  return transcript.items.flatMap(({ item }) => {
    if (item.type !== "user_message" && item.type !== "assistant_message") return [];
    if (item.type === "user_message" && (item.idleCompaction || item.workflowScript)) return [];
    return [
      {
        role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
        text: item.text,
        createdAt: item.startedAt ?? item.updatedAt,
        attachments: item.attachments ?? [],
      },
    ];
  });
}

function ImportDialog(props: {
  readonly sources: ReadonlyArray<EnvironmentProject>;
  readonly destinations: ReadonlyArray<EnvironmentProject>;
  readonly label: (id: EnvironmentId) => string;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [destinationKey, setDestinationKey] = useState<string | null>(null);
  const [threads, setThreads] = useState<ReadonlyArray<OrchestrationV2ThreadShell> | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<ThreadId>>(new Set());
  const { busy, setBusy } = props;
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<readonly ImportFailure[]>([]);
  const source = props.sources.find((project) => projectKey(project) === sourceKey);
  const destination = props.destinations.find((project) => projectKey(project) === destinationKey);
  const sourceUrl = useEnvironmentHttpBaseUrl(source?.environmentId ?? null);
  const canRead = useEnvironmentScope(source?.environmentId ?? null, AuthOrchestrationReadScope);
  const canWrite = useEnvironmentScope(
    destination?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const list = useAtomCommand(orchestrationEnvironment.projectConversations, {
    reportFailure: false,
  });
  const read = useAtomCommand(orchestrationEnvironment.threadTranscript, { reportFailure: false });
  const copy = useAtomCommand(copyConversation, { reportFailure: false });
  const asset = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  const describe = (cause: unknown, fallback: string) =>
    thrownErrorMessage(cause, messages) ?? fallback;

  async function load(value: string | null) {
    setSourceKey(value);
    setThreads(null);
    setSelected(new Set());
    setProgress(null);
    setError(null);
    setFailures([]);
    const source = props.sources.find((project) => projectKey(project) === value);
    if (source === undefined) return;
    setBusy(true);
    const result = await list({
      environmentId: source.environmentId,
      input: { projectId: source.id },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    setThreads(
      [...result.value].sort(
        (a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt),
      ),
    );
  }

  async function start() {
    if (
      source === undefined ||
      destination === undefined ||
      sourceUrl === null ||
      !canRead ||
      !canWrite ||
      busy
    )
      return;
    const batch =
      threads?.filter((thread) => selected.has(thread.id) && thread.activeRunId === null) ?? [];
    if (batch.length === 0) return;
    setBusy(true);
    setError(null);
    setFailures([]);
    let added = 0;
    let existing = 0;
    let skippedAttachments = 0;
    const failed: ImportFailure[] = [];
    for (const [index, thread] of batch.entries()) {
      setProgress(
        gt`Importing ${{ current: index + 1 }} of ${{ total: batch.length }} conversations…`,
      );
      const imported = await (async () => {
        const result = await read({
          environmentId: source.environmentId,
          input: { threadId: thread.id },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        const files = new Map<string, string | null>();
        const history: Array<R3ThreadCopyInput["messages"][number]> = [];
        let fileBytes = 0;
        let skipped = 0;
        for (const message of conversationMessages(result.value)) {
          const attachments: R3ThreadCopyAttachment[] = [];
          for (const attachment of message.attachments) {
            if (!supportedAttachment(attachment)) {
              skipped++;
              continue;
            }
            if (!files.has(attachment.id)) {
              let bytes: Uint8Array | null = null;
              if (attachment.sizeBytes + fileBytes <= R3_THREAD_COPY_MAX_ATTACHMENT_BYTES) {
                bytes = await (async () => {
                  const grant = await asset({
                    environmentId: source.environmentId,
                    input: {
                      resource: {
                        _tag: "attachment",
                        attachmentId: attachment.id,
                        fileName: attachment.name,
                        mimeType: attachment.mimeType,
                      },
                    },
                  });
                  if (grant._tag !== "Success") return null;
                  const url = resolveAssetUrl(sourceUrl, grant.value.relativeUrl);
                  return url === null ? null : downloadBytes(url, attachment.sizeBytes);
                })().catch(() => null);
              }
              files.set(attachment.id, bytes === null ? null : Base64.encode(bytes));
              if (bytes === null) skipped++;
              else fileBytes += bytes.byteLength;
            }
            if (files.get(attachment.id) != null) attachments.push(attachment);
          }
          history.push({ ...message, attachments });
        }
        const [first, ...rest] = history;
        if (first === undefined) throw new Error(gt`This conversation has no messages to import.`);
        const outcome = await copy({
          environmentId: destination.environmentId,
          input: {
            source: { environmentId: source.environmentId, threadId: thread.id },
            projectId: destination.id,
            title: result.value.title || thread.title,
            modelSelection: thread.modelSelection,
            driver:
              readEnvironmentProviders(source.environmentId)?.find(
                (provider) => provider.instanceId === thread.modelSelection.instanceId,
              )?.driver ?? null,
            createdAt: thread.createdAt,
            messages: [first, ...rest],
            attachmentBytes: Object.fromEntries(
              [...files].filter((entry): entry is [string, string] => entry[1] !== null),
            ),
          },
        });
        if (outcome._tag === "Failure") throw squashAtomCommandFailure(outcome);
        return { created: outcome.value.created, skipped };
      })().catch((cause: unknown) => {
        failed.push({
          id: thread.id,
          title: thread.title,
          error: describe(cause, gt`Could not import this conversation.`),
        });
        return null;
      });
      if (imported === null) continue;
      if (imported.created) {
        added++;
        skippedAttachments += imported.skipped;
      } else existing++;
    }
    setSelected(new Set(failed.map(({ id }) => id)));
    setFailures(failed);
    setProgress(
      gt`Imported ${{ added }}. Already imported ${{ existing }}. Failed ${{ failed: failed.length }}.` +
        (skippedAttachments > 0
          ? " " + gt`Attachments skipped ${{ skipped: skippedAttachments }}.`
          : ""),
    );
  }

  const eligible = threads?.filter((thread) => thread.activeRunId === null) ?? [];
  return (
    <DialogContent className="sm:max-w-xl" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>
          <T>Import conversations from T3 Code</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Choose which conversations to copy. The next reply starts a new agent session with their
            history.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {props.sources.length === 0 ? (
          <p>
            <T>Connect to T3 Code in Environments to import its conversations.</T>
          </p>
        ) : null}
        {props.destinations.length === 0 ? (
          <p>
            <T>Add a project to SinaBot before importing conversations.</T>
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <ProjectPicker
            title={gt`T3 Code project`}
            value={sourceKey}
            onChange={(value) =>
              void load(value)
                .catch((cause: unknown) =>
                  setError(describe(cause, gt`Could not read conversations from T3 Code.`)),
                )
                .finally(() => setBusy(false))
            }
            projects={props.sources}
            label={props.label}
            disabled={busy || props.sources.length === 0}
          />
          <ProjectPicker
            title={gt`SinaBot project`}
            value={destinationKey}
            onChange={setDestinationKey}
            projects={props.destinations}
            label={props.label}
            disabled={busy || props.destinations.length === 0}
          />
        </div>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {error}
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => void load(sourceKey)}
            >
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
        {busy && threads === null ? (
          <p role="status">
            <T>Loading conversations…</T>
          </p>
        ) : null}
        {threads?.length === 0 ? (
          <p>
            <T>No conversations in this project.</T>
          </p>
        ) : null}
        {threads && threads.length > 0 ? (
          <div className="grid gap-2">
            <Button
              variant="outline"
              size="xs"
              className="justify-self-start"
              disabled={busy || eligible.length === 0}
              onClick={() =>
                setSelected(
                  selected.size === eligible.length
                    ? new Set()
                    : new Set(eligible.map(({ id }) => id)),
                )
              }
            >
              {selected.size === eligible.length ? <T>Clear selection</T> : <T>Select all</T>}
            </Button>
            <ul className="max-h-60 divide-y overflow-auto rounded-md border">
              {threads.map((thread) => (
                <li key={thread.id}>
                  <label className="flex items-center gap-2 px-3 py-2 text-sm">
                    <Checkbox
                      checked={selected.has(thread.id)}
                      disabled={busy || thread.activeRunId !== null}
                      onCheckedChange={(checked) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (checked) next.add(thread.id);
                          else next.delete(thread.id);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0 flex-1 break-words">{thread.title}</span>
                    {thread.activeRunId !== null ? (
                      <span className="text-muted-foreground">
                        <T>Turn in progress</T>
                      </span>
                    ) : thread.archivedAt !== null ? (
                      <span className="text-muted-foreground">
                        <T>Archived</T>
                      </span>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {progress ? (
          <p role="status" className="text-sm">
            {progress}
          </p>
        ) : null}
        {failures.length > 0 ? (
          <ul className="space-y-1 text-sm text-destructive">
            {failures.map(({ id, title, error }) => (
              <li key={id}>
                {title} · {error}
              </li>
            ))}
          </ul>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button
          disabled={busy || selected.size === 0 || !canRead || !canWrite || sourceUrl === null}
          onClick={() =>
            void start()
              .catch((cause: unknown) =>
                setError(describe(cause, gt`Could not import this conversation.`)),
              )
              .finally(() => setBusy(false))
          }
        >
          <T>Import selected conversations</T>
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
