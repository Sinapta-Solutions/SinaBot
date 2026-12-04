import type { EnvironmentId, OrchestrationV2LinkedBot, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { MoreHorizontal } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { type EnvironmentBot, botsListAtom, useMoveBotThread } from "~/state/bots";
import { readEnvironment, usePrimaryEnvironmentId } from "~/state/environments";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { unwrapBotCommandResult } from "./BotWorkspaceView.logic";

/**
 * Bots a thread can go to, from every connected server: every active bot but its owner. A bot's
 * main thread stays with its bot, even one from before threads recorded their manager.
 */
export function botThreadMoveTargets<B extends EnvironmentBot>(
  bots: readonly B[],
  thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId },
  owner: OrchestrationV2LinkedBot | null,
): readonly B[] {
  if (
    bots.some((bot) => bot.mainThreadId === thread.id && bot.environmentId === thread.environmentId)
  )
    return [];
  return bots.filter(
    (bot) =>
      bot.archivedAt === null &&
      !(owner !== null && bot.id === owner.botId && bot.environmentId === owner.environmentId),
  );
}

/** A bot's name, with its machine when that is not the primary server, as the bots list shows it. */
export function useBotTargetLabel() {
  const primary = usePrimaryEnvironmentId();
  return (bot: EnvironmentBot) => {
    if (bot.environmentId === primary) return bot.name;
    const machine = readEnvironment(bot.environmentId)?.label;
    return machine === undefined ? bot.name : `${bot.name} · ${machine}`;
  };
}

/** Hands a thread to a bot, on its own server or a linked one, and reports it in a toast. */
export function useMoveThreadToBot() {
  const gt = useGT();
  const moveThread = useMoveBotThread();
  return (environmentId: EnvironmentId, threadId: ThreadId, target: EnvironmentBot) => {
    const input =
      target.environmentId === environmentId
        ? { threadId, toBotId: target.id }
        : { threadId, toBotId: target.id, toBotEnvironmentId: target.environmentId };
    unwrapBotCommandResult(moveThread(environmentId, input)).then(
      () => toastManager.add({ type: "success", title: gt`Moved to ${{ bot: target.name }}` }),
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not move the thread`,
          description: error instanceof Error ? error.message : String(error),
        }),
    );
  };
}

/** A thread's "Move to bot" menu, or "Assign to bot" when no bot manages it yet. */
export function BotThreadMoveMenu(props: {
  /** The server the thread runs on, which records its owner. */
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly owner: OrchestrationV2LinkedBot | null;
  /** Classes for the wrapper, such as positioning it over a row. */
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const bots = useAtomValue(botsListAtom);
  const move = useMoveThreadToBot();
  const labelOf = useBotTargetLabel();
  const targets = botThreadMoveTargets(
    bots,
    { environmentId: props.environmentId, id: props.threadId },
    props.owner,
  );
  if (targets.length === 0) return null;

  return (
    <span className={props.className}>
      <Menu>
        <MenuTrigger
          render={
            <Button aria-label={gt`Thread actions`} size="icon-xs" variant="ghost">
              <MoreHorizontal aria-hidden />
            </Button>
          }
        />
        <MenuPopup align="end">
          <MenuGroup>
            <MenuGroupLabel>
              {props.owner === null ? gt`Assign to bot` : gt`Move to bot`}
            </MenuGroupLabel>
            {targets.map((target) => (
              <MenuItem
                key={`${target.environmentId}:${target.id}`}
                onClick={() => move(props.environmentId, props.threadId, target)}
              >
                <BotAvatarBadge avatar={target.avatar} size="sm" />
                <span className="min-w-0 truncate">{labelOf(target)}</span>
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </span>
  );
}
