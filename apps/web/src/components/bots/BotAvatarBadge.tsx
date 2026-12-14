import type { BotAvatar, BotId, EnvironmentId } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";
import { BotIcon } from "lucide-react";
import { createElement, lazy, Suspense } from "react";
import { botAvatarAtom } from "~/state/bots";
import { useEnvironmentQueryData } from "~/state/query";

import { cn } from "~/lib/utils";

type BotAvatarIconProps = {
  readonly name: string;
  readonly className: string;
};

const LazyBotAvatarIcon = lazy(() =>
  import("~/lib/lucideIconByName").then(({ lucideIconByName }) => ({
    default: function LazyBotAvatarIcon({ name, className }: BotAvatarIconProps) {
      return createElement(lucideIconByName(name) ?? BotIcon, {
        "aria-hidden": true,
        className,
      });
    },
  })),
);

export function BotAvatarIcon({ name, className }: BotAvatarIconProps) {
  return (
    <Suspense fallback={<BotIcon aria-hidden className={className} />}>
      <LazyBotAvatarIcon name={name} className={className} />
    </Suspense>
  );
}

export type BotAvatarSemanticColor =
  | "neutral"
  | "accent"
  | "info"
  | "success"
  | "warning"
  | "error";

export const BOT_AVATAR_COLORS: ReadonlyArray<{
  readonly value: BotAvatarSemanticColor;
  readonly label: string | Msg;
  readonly className: string;
  readonly swatchClassName: string;
}> = [
  {
    value: "accent",
    label: msg({ context: "bot avatar colour" })`Accent`,
    className: "border-primary/30 bg-primary/10 text-primary",
    swatchClassName: "bg-primary",
  },
  {
    value: "info",
    label: msg({ context: "bot avatar colour" })`Blue`,
    className: "border-info/30 bg-info/10 text-info-foreground",
    swatchClassName: "bg-info",
  },
  {
    value: "success",
    label: msg({ context: "bot avatar colour" })`Green`,
    className: "border-success/30 bg-success/10 text-success-foreground",
    swatchClassName: "bg-success",
  },
  {
    value: "warning",
    label: msg({ context: "bot avatar colour" })`Amber`,
    className: "border-warning/30 bg-warning-surface text-warning-foreground",
    swatchClassName: "bg-warning",
  },
  {
    value: "error",
    label: msg({ context: "bot avatar colour" })`Red`,
    className: "border-error/30 bg-error-surface text-error-foreground",
    swatchClassName: "bg-error",
  },
  {
    value: "neutral",
    label: msg({ context: "bot avatar colour" })`Neutral`,
    className: "border-border bg-secondary text-secondary-foreground",
    swatchClassName: "bg-muted-foreground",
  },
];

const COLOR_ALIASES: Record<string, BotAvatarSemanticColor> = {
  accent: "accent",
  primary: "accent",
  violet: "accent",
  purple: "accent",
  fuchsia: "accent",
  pink: "accent",
  indigo: "accent",
  info: "info",
  blue: "info",
  sky: "info",
  cyan: "info",
  teal: "info",
  success: "success",
  green: "success",
  emerald: "success",
  lime: "success",
  warning: "warning",
  amber: "warning",
  orange: "warning",
  yellow: "warning",
  error: "error",
  destructive: "error",
  red: "error",
  rose: "error",
  neutral: "neutral",
  gray: "neutral",
  grey: "neutral",
  slate: "neutral",
  zinc: "neutral",
};

const COLOR_CLASS_NAMES = Object.fromEntries(
  BOT_AVATAR_COLORS.map((color) => [color.value, color.className]),
) as Record<BotAvatarSemanticColor, string>;

export function resolveBotAvatarColor(color: string): BotAvatarSemanticColor {
  return COLOR_ALIASES[color.trim().toLowerCase()] ?? "accent";
}

const SIZE_CLASS_NAMES = {
  sm: "size-6 text-2xs",
  md: "size-7 text-xs",
  lg: "size-10 text-sm",
} as const;

const ICON_SIZE_CLASS_NAMES = {
  sm: "size-3",
  md: "size-3.5",
  lg: "size-5",
} as const;

export function BotAvatarBadge({
  avatar,
  imageOwner,
  imageData,
  size = "md",
  decorative = true,
  label,
  className,
}: {
  readonly avatar: BotAvatar;
  readonly imageOwner?:
    | { readonly botId: BotId; readonly environmentId: EnvironmentId }
    | undefined;
  readonly imageData?: string | null | undefined;
  readonly size?: keyof typeof SIZE_CLASS_NAMES;
  readonly decorative?: boolean;
  readonly label?: string;
  readonly className?: string;
}) {
  const color = resolveBotAvatarColor(avatar.color);
  const stored = useEnvironmentQueryData(
    imageData === undefined && imageOwner !== undefined && avatar.imageHash !== undefined
      ? botAvatarAtom({
          environmentId: imageOwner.environmentId,
          input: { botId: imageOwner.botId, hash: avatar.imageHash },
        })
      : null,
  );
  const image = imageData === undefined ? stored?.base64 : imageData;
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : (label ?? avatar.value)}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border font-semibold",
        SIZE_CLASS_NAMES[size],
        COLOR_CLASS_NAMES[color],
        className,
      )}
    >
      {image ? (
        <img
          alt=""
          src={`data:image/webp;base64,${image}`}
          className="size-full object-contain motion-reduce:hidden"
        />
      ) : null}
      <span className={image ? "hidden motion-reduce:contents" : "contents"}>
        {avatar.kind === "emoji" ? (
          <span aria-hidden>{avatar.value}</span>
        ) : avatar.kind === "monogram" ? (
          <span aria-hidden className="max-w-full truncate uppercase">
            {avatar.value.slice(0, 2)}
          </span>
        ) : (
          <BotAvatarIcon name={avatar.value} className={ICON_SIZE_CLASS_NAMES[size]} />
        )}
      </span>
    </span>
  );
}
