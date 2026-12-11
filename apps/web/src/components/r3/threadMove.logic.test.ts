import { EnvironmentId, ThreadId, type OrchestrationV2AppThreadLineage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionMenuItems, type ThreadActionMenuState } from "../threadActionMenu.logic";
import {
  canMoveThreadToMachine,
  MOVE_TO_MACHINE_ACTION,
  moveTargetMachines,
} from "./threadMove.logic";

const here = EnvironmentId.make("env-here");
const laptop = EnvironmentId.make("env-laptop");
const desktop = EnvironmentId.make("env-desktop");

const thread = (lineage: Partial<OrchestrationV2AppThreadLineage>) => ({
  environmentId: here,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread-1"),
    ...lineage,
  },
});

const menuState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: false,
  supports: {
    settlement: false,
    autoSettleOptOut: false,
    snooze: false,
    pinning: false,
    titleRegeneration: false,
  },
  snoozePresets: [],
};

const moveItem = (state: Partial<ThreadActionMenuState>) =>
  buildThreadActionMenuItems({ ...menuState, ...state }).find(
    (item) => item.id === MOVE_TO_MACHINE_ACTION,
  );

describe("canMoveThreadToMachine", () => {
  it("moves a thread of its own from a machine that links to another", () => {
    expect(canMoveThreadToMachine(thread({}), new Set([here]))).toBe(true);
    expect(canMoveThreadToMachine(thread({ relationshipToParent: "fork" }), new Set([here]))).toBe(
      true,
    );
  });

  it("keeps threads that live in another thread's view", () => {
    const movable = new Set([here]);
    expect(canMoveThreadToMachine(thread({ relationshipToParent: "subagent" }), movable)).toBe(
      false,
    );
    expect(canMoveThreadToMachine(thread({ sideChat: true }), movable)).toBe(false);
    expect(canMoveThreadToMachine(thread({ workflowStep: true }), movable)).toBe(false);
  });

  it("offers nothing before the thread loads or without a linked machine", () => {
    expect(canMoveThreadToMachine(null, new Set([here]))).toBe(false);
    expect(canMoveThreadToMachine(thread({}), new Set([laptop]))).toBe(false);
  });
});

describe("move to machine menu item", () => {
  it("appears only where the thread can move", () => {
    expect(moveItem({})).toBeUndefined();
    expect(moveItem({ canMoveToMachine: false })).toBeUndefined();
    expect(moveItem({ canMoveToMachine: true })).toMatchObject({
      icon: "monitor-up",
      disabled: false,
    });
  });

  it("waits for a running thread and needs the operate scope", () => {
    expect(moveItem({ canMoveToMachine: true, isRunning: true })?.disabled).toBe(true);
    expect(moveItem({ canMoveToMachine: true, canOperate: false })?.disabled).toBe(true);
  });
});

describe("moveTargetMachines", () => {
  it("lists linked machines by name", () => {
    expect(
      moveTargetMachines(
        new Map([
          [laptop, "Laptop"],
          [desktop, "Desktop"],
        ]),
      ),
    ).toEqual([
      { environmentId: desktop, label: "Desktop" },
      { environmentId: laptop, label: "Laptop" },
    ]);
  });
});
