import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ContextMenuSource,
  type EnvironmentId,
  type LocalApi,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { botsListAtom } from "~/state/bots";
import { readEnvironmentScope } from "~/state/session";

import { botThreadMoveTargets, useBotTargetLabel, useMoveThreadToBot } from "./BotThreadMoveMenu";
import { type BotOwnedThread, threadBotOwner } from "./botActivity";

const PREFIX = "r3-move-to-bot:";

type MenuThread = BotOwnedThread & {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
};

/**
 * Adds R3's "Move to bot" / "Assign to bot" entries to a thread's context menu and handles them,
 * so the menu's own caller only ever sees its own items. Bots from every connected server are
 * offered: the thread stays where it runs, and only its owner can live elsewhere.
 */
export function useBotThreadContextMenu() {
  const gt = useGT();
  const bots = useAtomValue(botsListAtom);
  const move = useMoveThreadToBot();
  const labelOf = useBotTargetLabel();

  const botItems = (thread: MenuThread): ReadonlyArray<ContextMenuItem> => {
    if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) return [];
    const owner = threadBotOwner(thread);
    const targets = botThreadMoveTargets(bots, thread, owner);
    if (targets.length === 0) return [];
    return [
      {
        id: `${PREFIX}menu`,
        label: owner === null ? gt`Assign to bot` : gt`Move to bot`,
        separatorBefore: true,
        children: targets.map((target) => ({
          id: `${PREFIX}${target.environmentId}:${target.id}`,
          label: labelOf(target),
        })),
      },
    ];
  };

  return (contextMenu: LocalApi["contextMenu"], thread: MenuThread) =>
    async <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { readonly x: number; readonly y: number },
      source?: ContextMenuSource,
    ): Promise<T | null> => {
      const clicked = await contextMenu.show<string>(
        [...items, ...botItems(thread)],
        position,
        source,
      );
      // Anything without the prefix is one of the caller's own items.
      if (clicked === null || !clicked.startsWith(PREFIX)) return clicked as T | null;
      const target = bots.find((bot) => `${PREFIX}${bot.environmentId}:${bot.id}` === clicked);
      if (target !== undefined) move(thread.environmentId, thread.id, target);
      return null;
    };
}
