import type { BotHandoff, BotId, BotInboxItem, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, T, useGT, useLocale, useMessages, type Msg } from "gt-react";
import { ArrowRightLeft, AtSign, CircleCheck, CircleX, GitBranch, Send } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { BotThreadMoveMenu } from "./BotThreadMoveMenu";

import type {
  BotManagedThread,
  BotWorkspaceActionResult,
  BotWorkspaceProject,
} from "./BotWorkspaceRightPanel";

export interface BotActivityThreadContext {
  readonly title: string;
  readonly projectTitle?: string | undefined;
}

export interface BotThreadsTabProps {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly projects: readonly BotWorkspaceProject[];
  readonly managedThreads: readonly BotManagedThread[];
  readonly handoffs: readonly BotHandoff[];
  readonly activityItems?: readonly BotInboxItem[] | undefined;
  readonly activityThreadContextByThreadId?:
    | ((threadId: ThreadId) => BotActivityThreadContext | undefined)
    | undefined;
  readonly activityRespondingItemIds?: ReadonlySet<string> | undefined;
  readonly loading?: boolean | undefined;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onLaunchThread: (projectId: ProjectId, message: string) => BotWorkspaceActionResult;
  readonly onDismissActivityItem?: ((item: BotInboxItem) => void) | undefined;
}

const HANDOFF_STATUS = {
  pending: { variant: "warning", label: msg({ context: "handoff status" })`Waiting` },
  working: { variant: "info", label: msg({ context: "handoff status" })`Working` },
  completed: { variant: "success", label: msg({ context: "handoff status" })`Done` },
  failed: { variant: "error", label: msg({ context: "handoff status" })`Failed` },
  cancelled: { variant: "outline", label: msg({ context: "handoff status" })`Cancelled` },
} as const satisfies Record<BotHandoff["status"], { variant: string; label: string | Msg }>;

export function formatBotThreadTime(value: string, locale: string | undefined): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(time));
}

function ListSkeleton() {
  return (
    <div className="space-y-2">
      {[0, 1, 2].map((row) => (
        <div className="rounded-lg border border-border p-3" key={row}>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="mt-2 h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

function EmptyNote({ children }: { readonly children: string }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function activityPresentation(kind: BotInboxItem["kind"]) {
  if (kind === "run_completed") return { icon: CircleCheck, tone: "text-success-foreground" };
  if (kind === "run_failed") return { icon: CircleX, tone: "text-error-foreground" };
  if (kind === "mention") return { icon: AtSign, tone: "text-info-foreground" };
  if (kind === "pr_update") return { icon: GitBranch, tone: "text-info-foreground" };
  return { icon: ArrowRightLeft, tone: "text-muted-foreground" };
}

function ActivityRow(props: {
  readonly item: BotInboxItem;
  readonly context: BotActivityThreadContext | undefined;
  readonly disabled: boolean;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onDismiss?: ((item: BotInboxItem) => void) | undefined;
}) {
  const item = props.item;
  const presentation = activityPresentation(item.kind);
  const Icon = presentation.icon;
  return (
    <article className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex min-w-0 items-start gap-3">
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", presentation.tone)} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="min-w-0 truncate text-sm font-medium text-foreground">{item.title}</h4>
            <span className="text-xs text-muted-foreground">
              {formatBotThreadTime(item.updatedAt, props.locale)}
            </span>
          </div>
          {item.summary ? (
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.summary}</p>
          ) : null}
          {props.context?.title ? (
            <p className="mt-1 truncate text-xs text-muted-foreground">{props.context.title}</p>
          ) : null}
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => props.onOpenThread(item.threadId)} size="xs" variant="outline">
          <T>Open thread</T>
        </Button>
        {props.onDismiss ? (
          <Button
            disabled={props.disabled}
            onClick={() => props.onDismiss?.(item)}
            size="xs"
            variant="ghost-muted"
          >
            <T>Dismiss</T>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function ManagedThreadRow(props: {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly thread: BotManagedThread;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const m = useMessages();
  const thread = props.thread;
  return (
    <div className="flex items-center gap-1 rounded-lg border border-border bg-card pr-2 transition-colors hover:bg-accent/50">
      <button
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => props.onOpenThread(thread.threadId, thread.linked?.environmentId)}
        type="button"
      >
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{thread.title}</span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {thread.status ? (
            <span
              className={cn("inline-flex shrink-0 items-center gap-1", thread.status.colorClass)}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  thread.status.dotClass,
                  thread.status.pulse && "animate-pulse",
                )}
              />
              {m(thread.status.label)}
            </span>
          ) : null}
          {thread.projectTitle ? <span className="truncate">{thread.projectTitle}</span> : null}
          {thread.linked?.machine ? (
            <span className="shrink-0">{thread.linked.machine}</span>
          ) : null}
          <span className="shrink-0">{formatBotThreadTime(thread.updatedAt, props.locale)}</span>
        </span>
      </button>
      <BotThreadMoveMenu
        environmentId={thread.linked?.environmentId ?? props.environmentId}
        owner={{ botId: props.botId, environmentId: props.environmentId }}
        threadId={thread.threadId}
      />
    </div>
  );
}

function HandoffRow(props: {
  readonly handoff: BotHandoff;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const m = useMessages();
  const handoff = props.handoff;
  const targetThreadId = handoff.targetThreadId;
  const status = HANDOFF_STATUS[handoff.status];
  return (
    <button
      className={cn(
        "flex w-full items-start gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        targetThreadId !== null && "cursor-pointer transition-colors hover:bg-accent/50",
      )}
      disabled={targetThreadId === null}
      onClick={() => {
        if (targetThreadId !== null) props.onOpenThread(targetThreadId);
      }}
      type="button"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {handoff.prompt}
          </span>
          <Badge size="sm" variant={status.variant}>
            {m(status.label)}
          </Badge>
        </div>
        {handoff.summary ? (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{handoff.summary}</p>
        ) : null}
        <p className="mt-1 text-xs text-muted-foreground">
          {formatBotThreadTime(handoff.updatedAt, props.locale)}
        </p>
      </div>
    </button>
  );
}

export function BotThreadsTab(props: BotThreadsTabProps) {
  const gt = useGT();
  const locale = useLocale();
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const selectedProject =
    props.projects.find((project) => project.id === selectedProjectId) ?? props.projects[0];
  const activityItems = props.activityItems ?? [];

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const prompt = message.trim();
    if (!selectedProject || prompt.length === 0 || launching) return;
    setLaunchError(null);
    setLaunching(true);
    // The message stays until the thread exists, so a refused launch loses nothing.
    void Promise.resolve()
      .then(() => props.onLaunchThread(selectedProject.id, prompt))
      .then(
        () => setMessage(""),
        (error: unknown) => setLaunchError(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => setLaunching(false));
  };

  return (
    <div className="space-y-5">
      {activityItems.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Updates</T>
          </h3>
          <div className="space-y-2">
            {activityItems.map((item) => (
              <ActivityRow
                context={props.activityThreadContextByThreadId?.(item.threadId)}
                disabled={props.activityRespondingItemIds?.has(item.id) === true}
                item={item}
                key={item.id}
                locale={locale}
                onDismiss={props.onDismissActivityItem}
                onOpenThread={props.onOpenThread}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">
          <T>Threads</T>
        </h3>
        {props.loading ? (
          <ListSkeleton />
        ) : props.managedThreads.length === 0 ? (
          <EmptyNote>{gt`Threads this bot starts show up here.`}</EmptyNote>
        ) : (
          <div className="space-y-2">
            {props.managedThreads.map((thread) => (
              <ManagedThreadRow
                botId={props.botId}
                environmentId={props.environmentId}
                key={thread.threadId}
                locale={locale}
                onOpenThread={props.onOpenThread}
                thread={thread}
              />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-card p-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            <T>New thread</T>
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            <T>Start work for this bot in one of its projects.</T>
          </p>
        </div>
        <form className="space-y-3" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="bot-thread-project">
              <T>Project</T>
            </Label>
            <Select
              disabled={props.projects.length === 0}
              onValueChange={(value) => setSelectedProjectId(value)}
              value={selectedProject?.id ?? null}
            >
              <SelectTrigger id="bot-thread-project">
                <SelectValue placeholder={gt`No projects`}>{selectedProject?.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {props.projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    <span className="min-w-0">
                      <span className="block truncate">{project.title}</span>
                      {project.environmentLabel ? (
                        <span className="block truncate text-xs text-muted-foreground">
                          {project.environmentLabel}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bot-thread-prompt">
              <T>Message</T>
            </Label>
            <Textarea
              id="bot-thread-prompt"
              onChange={(event) => setMessage(event.target.value)}
              placeholder={gt`What should this bot work on?`}
              rows={3}
              value={message}
            />
          </div>
          {launchError ? (
            <Alert variant="error">
              <AlertDescription>{launchError}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex justify-end">
            <Button
              disabled={!selectedProject || message.trim().length === 0 || launching}
              size="sm"
              type="submit"
            >
              <Send aria-hidden />
              <T>Start thread</T>
            </Button>
          </div>
        </form>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">
          <T>Handoffs</T>
        </h3>
        {props.loading ? (
          <ListSkeleton />
        ) : props.handoffs.length === 0 ? (
          <EmptyNote>{gt`Work this bot hands to other bots shows up here.`}</EmptyNote>
        ) : (
          <div className="space-y-2">
            {props.handoffs.map((handoff) => (
              <HandoffRow
                handoff={handoff}
                key={handoff.id}
                locale={locale}
                onOpenThread={props.onOpenThread}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
