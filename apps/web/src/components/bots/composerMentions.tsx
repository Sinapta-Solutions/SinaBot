import { useAtomValue } from "@effect/atom-react";
import { threadSearchSubject } from "@t3tools/client-runtime/state/thread-search";
import {
  BOT_MENTION_KIND,
  isListedThreadLineage,
  type BotWithLiveState,
  type EnvironmentId,
  type ThreadContextRecord,
} from "@t3tools/contracts";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import { foldSearchQuery, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { Link } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { BotIcon, MessagesSquareIcon } from "lucide-react";
import { use, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { botsListAtom, type EnvironmentBot, useBotEnvironmentIds } from "~/state/bots";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { useProjects } from "~/state/entities";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { ComposerContextActionsContext } from "../composerContextActions";
import { ThreadContextChip } from "../ThreadContextChip";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type {
  MentionMenuInput,
  MentionOptionProps,
  MentionProvider,
  MentionSection,
} from "../chat/composerMentionProviders";
import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotStatusDot } from "./BotStatusDot";
import { useBotLinkClickHandlers } from "./botLinkClick";
import { type BotActivity, withEffectiveBotActivity } from "./botActivity";
import { botMentionMarkdown, resolveTypedBotMentions } from "./botMentionTokens";

/** A composer can mention the bots its own server runs, since that server delivers the mention. */
function botsOnEnvironment<B extends EnvironmentBot>(
  bots: readonly B[],
  environmentId: EnvironmentId | null,
): B[] {
  return bots.filter((bot) => bot.environmentId === environmentId);
}

export function useForkMentionInput(input: MentionMenuInput) {
  const botEnvironmentIds = useBotEnvironmentIds();
  const bots = botsOnEnvironment(useAtomValue(botsListAtom), input.environmentId);
  const projects = useProjects();
  return {
    ...input,
    query:
      input.environmentId !== null && botEnvironmentIds.includes(input.environmentId)
        ? input.query
        : null,
    bots,
    projects,
    m: useMessages(),
  };
}

function matchingMentionBots<B extends BotWithLiveState>(bots: ReadonlyArray<B>, query: string) {
  const normalized = query.trim().toLowerCase();
  const handleQuery = normalized.replace(/^@/, "");
  const matches = bots.filter(
    (bot) =>
      bot.archivedAt === null &&
      (bot.name.toLowerCase().includes(normalized) ||
        bot.handle.toLowerCase().includes(handleQuery)),
  );
  const exact = matches.find((bot) => bot.handle === handleQuery);
  return exact ? [exact, ...matches.filter((bot) => bot !== exact)] : matches;
}

function BotStrip({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-9 items-center gap-1.5 overflow-x-auto px-1 [scrollbar-width:none]"
    >
      {children}
    </div>
  );
}

function BotOption({
  bot,
  optionId,
  isActive,
  onHighlight,
  onSelect,
}: MentionOptionProps & { bot: EnvironmentBot & BotActivity }) {
  const label = `${bot.name} (@${bot.handle})`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          id={optionId}
          type="button"
          role="option"
          tabIndex={-1}
          aria-label={label}
          aria-selected={isActive}
          data-composer-item-id={`bot:${bot.id}`}
          onMouseMove={onHighlight}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onSelect}
          className={cn(
            "relative inline-flex size-7 shrink-0 cursor-pointer rounded-full outline-none",
            isActive ? "ring-2 ring-primary" : "hover:ring-2 hover:ring-foreground/25",
          )}
        />
      }
      label={label}
    >
      <BotAvatarBadge
        avatar={bot.avatar}
        imageOwner={{ botId: bot.id, environmentId: bot.environmentId }}
        size="md"
      />
      <BotStatusDot
        status={bot.activity}
        decorative
        className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-background"
      />
    </SharedTooltipTrigger>
  );
}

function BotMentionChip(props: {
  contextId: string;
  label: string;
  copyMarkdown?: string | undefined;
}) {
  const bots = useAtomValue(botsListAtom);
  const bot = bots.find(
    ({ id }) => toKindScopedComposerContextId(BOT_MENTION_KIND, id) === props.contextId,
  );
  const clickHandlers = useBotLinkClickHandlers(bot?.id ?? null);
  return (
    <ContextChip
      kind="thread"
      {...(bot
        ? {
            render: (
              <Link
                {...clickHandlers}
                to="/bots/$botId"
                params={{ botId: bot.id }}
                draggable={false}
              />
            ),
          }
        : { state: "unresolved" as const })}
      data-markdown-copy={props.copyMarkdown}
      title={bot ? `@${bot.handle}` : props.label}
    >
      {bot ? (
        <BotAvatarBadge
          avatar={bot.avatar}
          imageOwner={{ botId: bot.id, environmentId: bot.environmentId }}
          size="sm"
          className="size-[1em] self-center text-3xs"
        />
      ) : (
        <BotIcon aria-hidden />
      )}
      <ContextChipLabel>{bot?.name ?? props.label}</ContextChipLabel>
    </ContextChip>
  );
}

function MentionedThreadChip(props: {
  record: ThreadContextRecord;
  copyMarkdown?: string | undefined;
}) {
  const { environmentId } = use(ComposerContextActionsContext);
  const linked = useLinkedEnvironments(environmentId);
  const botEnvironmentIds = useBotEnvironmentIds();
  return (
    <ThreadContextChip
      record={props.record}
      {...(props.copyMarkdown === undefined ? {} : { copyMarkdown: props.copyMarkdown })}
      unreadable={
        environmentId !== null &&
        props.record.environmentId !== environmentId &&
        !linked.has(props.record.environmentId)
      }
      {...(botEnvironmentIds.includes(props.record.environmentId)
        ? { icon: <MessagesSquareIcon aria-hidden /> }
        : {})}
    />
  );
}

type ForkMentionInput = ReturnType<typeof useForkMentionInput>;

function threadMentionSection(input: ForkMentionInput): MentionSection | null {
  if (input.query === null) return null;
  const query = foldSearchQuery(input.query);
  const projects = new Map(
    input.projects
      .filter((project) => project.environmentId === input.environmentId)
      .map((project) => [project.id, project.title]),
  );
  const items = input.shells
    .filter(
      (shell) =>
        shell.environmentId === input.environmentId &&
        shell.id !== input.activeThreadId &&
        shell.archivedAt === null &&
        (isListedThreadLineage(shell.lineage) ||
          (shell.lineage.sideChat === true &&
            shell.lineage.parentThreadId === input.activeThreadId &&
            shell.latestUserMessageAt !== null)) &&
        (query.length === 0 ||
          scoreThreadSearch(
            query,
            threadSearchSubject(shell, projects.get(shell.projectId)),
            input.now,
            { picks: false },
          ) !== null),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, query.length === 0 ? 3 : 5)
    .map((shell) => ({
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread" as const,
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: [
        projects.get(shell.projectId),
        formatRelativeTimeLabel(shell.updatedAt, input.now, input.m),
      ]
        .filter(Boolean)
        .join(" · "),
    }));
  return {
    id: "threads",
    label: input.m(msg("Threads")),
    items,
    replaces: (item) => item.type === "thread" && item.thread.environmentId === input.environmentId,
  };
}

export const forkMentionProviders: ReadonlyArray<MentionProvider<ForkMentionInput>> = [
  {
    kind: BOT_MENTION_KIND,
    menu: (input) => {
      if (input.query === null) return null;
      const bots = withEffectiveBotActivity(
        matchingMentionBots(input.bots, input.query),
        input.shells,
      );
      return {
        id: "bots",
        label: input.m(msg("Bots to mention")),
        layout: "horizontal",
        Renderer: BotStrip,
        items: bots.map((bot) => ({
          id: `bot:${bot.id}`,
          type: "extension-mention",
          label: bot.name,
          description: `@${bot.handle}`,
          replacement: botMentionMarkdown(bot),
          renderOption: (props) => <BotOption {...props} bot={bot} />,
        })),
      };
    },
    renderChip: (props) => <BotMentionChip {...props} />,
    resolveTypedTokens: (prompt, environmentId) =>
      prompt.includes("@")
        ? resolveTypedBotMentions(
            prompt,
            botsOnEnvironment(appAtomRegistry.get(botsListAtom), environmentId),
          )
        : prompt,
  },
  {
    kind: "thread",
    menu: threadMentionSection,
    renderChip: ({ record, copyMarkdown }) =>
      record?.kind === "thread" && "threadId" in record ? (
        <MentionedThreadChip record={record} copyMarkdown={copyMarkdown} />
      ) : null,
  },
];
