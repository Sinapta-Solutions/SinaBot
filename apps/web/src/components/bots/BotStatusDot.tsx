import type { BotActivityStatus } from "@t3tools/contracts";
import { msg, useMessages, type Msg } from "gt-react";

import { cn } from "~/lib/utils";

const STATUS_PRESENTATION = {
  working: {
    className: "bg-info",
    label: msg({ context: "bot status" })`Working`,
  },
  needs_approval: {
    className: "bg-warning",
    label: msg({ context: "bot status" })`Needs approval`,
  },
  needs_input: {
    className: "bg-warning",
    label: msg({ context: "bot status" })`Needs input`,
  },
  error: {
    className: "bg-error",
    label: msg({ context: "bot status" })`Error`,
  },
  idle: {
    className: "bg-muted-foreground",
    label: msg({ context: "bot status" })`Idle`,
  },
} as const satisfies Record<BotActivityStatus, { className: string; label: string | Msg }>;

/** The bot status in words; resolve it with `useMessages()`. */
export function botActivityLabel(status: BotActivityStatus): string | Msg {
  return STATUS_PRESENTATION[status].label;
}

export function BotStatusDot({
  status,
  decorative = false,
  className,
}: {
  readonly status: BotActivityStatus;
  readonly decorative?: boolean;
  readonly className?: string;
}) {
  const m = useMessages();
  const presentation = STATUS_PRESENTATION[status];
  return (
    <span
      aria-hidden={decorative || undefined}
      className={cn("inline-flex size-2 shrink-0 rounded-full", presentation.className, className)}
    >
      {decorative ? null : <span className="sr-only">{m(presentation.label)}</span>}
    </span>
  );
}
