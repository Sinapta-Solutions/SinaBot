import type { BotInboxItem, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, MessageCircleQuestionIcon, ShieldAlertIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { BotInboxApprovalActions } from "./BotInboxApprovalActions";
import { approvalRepeatCount } from "./botInboxRepeats";

export interface BotInboxThreadContext {
  readonly title: string;
  readonly projectTitle?: string | undefined;
}

export interface BotInboxStripProps {
  readonly items: readonly BotInboxItem[];
  /** Every inbox item, answered ones included, so an approval asked again can say so. */
  readonly history?: readonly BotInboxItem[] | undefined;
  readonly threadContextByThreadId?: (threadId: ThreadId) => BotInboxThreadContext | undefined;
  /** Where the bot's threads live; approvals get inline controls only when it is known. */
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly onOpenThread: (item: BotInboxItem) => void;
}

function RowText({
  item,
  context,
  approval,
  repeats = 0,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly approval: boolean;
  readonly repeats?: number;
}) {
  const gt = useGT();
  return (
    <>
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          {approval ? gt`Approval needed` : gt`Input needed`}
        </span>
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{item.title}</span>
        {repeats > 0 ? (
          <Badge className="shrink-0 self-center" size="sm" variant="info">
            {gt`Answered · asked again (${{ count: repeats }})`}
          </Badge>
        ) : null}
      </span>
      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="truncate">{context?.title ?? item.threadId}</span>
        {context?.projectTitle ? (
          <Badge size="sm" variant="outline">
            {context.projectTitle}
          </Badge>
        ) : null}
      </span>
    </>
  );
}

function OpenThreadLabel() {
  return (
    <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
      <T>Open thread</T>
      <ChevronRightIcon aria-hidden className="size-3.5" />
    </span>
  );
}

function ApprovalRow({
  item,
  repeats,
  context,
  environmentId,
  onOpenThread,
}: {
  readonly item: BotInboxItem;
  readonly repeats: number;
  readonly context: BotInboxThreadContext | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly onOpenThread: (item: BotInboxItem) => void;
}) {
  return (
    <div className="flex w-full items-start gap-3 rounded-lg border border-warning/30 bg-warning-surface px-3 py-2">
      <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
      <div className="min-w-0 flex-1">
        <RowText approval context={context} item={item} repeats={repeats} />
        {environmentId === null ? null : (
          <BotInboxApprovalActions environmentId={environmentId} item={item} />
        )}
      </div>
      <button
        className="shrink-0 cursor-pointer rounded-md px-1 py-0.5 outline-none hover:bg-warning/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => onOpenThread(item)}
        type="button"
      >
        <OpenThreadLabel />
      </button>
    </div>
  );
}

function QuestionRow({
  item,
  context,
  onOpenThread,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly onOpenThread: (item: BotInboxItem) => void;
}) {
  return (
    <button
      className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-left outline-none transition-colors hover:bg-info/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() => onOpenThread(item)}
      type="button"
    >
      <MessageCircleQuestionIcon aria-hidden className="size-4 shrink-0 text-info-foreground" />
      <span className="min-w-0 flex-1">
        <RowText approval={false} context={context} item={item} />
      </span>
      <OpenThreadLabel />
    </button>
  );
}

/**
 * The bot's pending approvals and questions, each a way into its thread. Approvals can be
 * answered here too; questions need typed answers, so the thread's composer takes those.
 */
export function BotInboxStrip({
  items,
  history = items,
  threadContextByThreadId,
  environmentId = null,
  onOpenThread,
}: BotInboxStripProps) {
  const gt = useGT();
  const pendingActionItems = items.filter(
    (item) =>
      item.status === "pending" &&
      (item.kind === "permission_approval" || item.kind === "user_question"),
  );
  if (pendingActionItems.length === 0) return null;
  // Approvals hold the agent up, so they lead.
  const ordered = [
    ...pendingActionItems.filter((item) => item.kind === "permission_approval"),
    ...pendingActionItems.filter((item) => item.kind === "user_question"),
  ];
  return (
    <section aria-label={gt`Bot action required`} className="space-y-2">
      <div className="flex items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <T>Action required</T>
        </h2>
        <Badge size="sm" variant="warning">
          {pendingActionItems.length}
        </Badge>
      </div>
      <div className="max-h-72 space-y-1.5 overflow-y-auto">
        {ordered.map((item) =>
          item.kind === "permission_approval" ? (
            <ApprovalRow
              key={item.id}
              context={threadContextByThreadId?.(item.threadId)}
              environmentId={environmentId}
              item={item}
              repeats={approvalRepeatCount(item, history)}
              onOpenThread={onOpenThread}
            />
          ) : (
            <QuestionRow
              key={item.id}
              context={threadContextByThreadId?.(item.threadId)}
              item={item}
              onOpenThread={onOpenThread}
            />
          ),
        )}
      </div>
    </section>
  );
}
