import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isListedThreadLineage,
  type ContextMenuItem,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export const MOVE_TO_MACHINE_ACTION = "move-to-machine";

/**
 * Subagents, side chats and workflow steps live inside another thread's view, so only a thread
 * of its own moves, and only from a machine that links to another one.
 */
export function canMoveThreadToMachine(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "lineage"> | null,
  movableEnvironmentIds: ReadonlySet<EnvironmentId>,
): boolean {
  return (
    thread !== null &&
    movableEnvironmentIds.has(thread.environmentId) &&
    isListedThreadLineage(thread.lineage)
  );
}

/** The move waits for a running thread to stop, since its session cannot follow it. */
export function moveToMachineMenuItems(
  state: { readonly canMoveToMachine?: boolean; readonly isRunning: boolean },
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<typeof MOVE_TO_MACHINE_ACTION>> {
  if (state.canMoveToMachine !== true) return [];
  return [
    {
      id: MOVE_TO_MACHINE_ACTION,
      label: resolve(msg("Move to machine…")),
      icon: "monitor-up",
      disabled: state.isRunning,
    },
  ];
}

/** The machines a thread can move to, by name, for the picker. */
export function moveTargetMachines(
  linked: ReadonlyMap<EnvironmentId, string>,
): ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }> {
  return [...linked]
    .map(([environmentId, label]) => ({ environmentId, label }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}
