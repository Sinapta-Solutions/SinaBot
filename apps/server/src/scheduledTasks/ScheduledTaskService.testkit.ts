import { ScheduledTaskError, ScheduledTaskId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ScheduledTaskService from "./ScheduledTaskService.ts";

type Service = ScheduledTaskService.ScheduledTaskService["Service"];
type Seed = {
  readonly id?: string | ScheduledTaskId | undefined;
  readonly threadId?: string | null | undefined;
  readonly [key: string]: unknown;
};

export const make = (
  input: {
    readonly tasks?: ReadonlyArray<Seed>;
    readonly onUpsert?: (change: Parameters<Service["upsert"]>[0]) => void;
  } = {},
) => {
  const tasks = new Map<string, Seed>(
    input.tasks?.map((task, index) => {
      const id = ScheduledTaskId.make(task.id ?? `task:test-seed-${index + 1}`);
      return [String(id), { ...task, id, threadId: task.threadId ?? null }] as const;
    }) ?? [],
  );
  const enabled = new Map([...tasks].map(([id, task]) => [id, task.enabled !== false]));
  const modes = new Map([...tasks].map(([id, task]) => [id, task.runtimeMode ?? "auto"]));
  const upserts: Array<Parameters<Service["upsert"]>[0]> = [];
  const enabledChanges: Array<Parameters<Service["setEnabled"]>[0]> = [];
  const refused = new Set<string>();

  const list = () =>
    Effect.sync(
      () =>
        ({
          tasks: [...tasks].map(([id, task]) => ({
            ...task,
            schedule: task.schedule ?? { type: "daily", time: "09:00" },
            enabled: enabled.get(id) ?? true,
            runtimeMode: modes.get(id) ?? "auto",
            createdBy: "agent",
            creationSource: "mcp",
          })),
        }) as never,
    );

  const methods: Partial<Service> = {
    list,
    find: (id) => Effect.succeed((tasks.get(String(id)) ?? null) as never),
    subscribeList: () => Stream.fromEffect(list()),
    setEnabled: (change) => {
      const id = String(change.id);
      enabledChanges.push(change);
      if (change.enabled && refused.has(id)) {
        return Effect.fail(new ScheduledTaskError({ message: "Blocked by policy." }));
      }
      return Effect.sync(() => {
        enabled.set(id, change.enabled);
        return { task: tasks.get(id) ?? null } as never;
      });
    },
    upsert: (change) =>
      Effect.sync(() => {
        upserts.push(change);
        input.onUpsert?.(change);
        const taskId = change.id ?? ScheduledTaskId.make(`task:test-${tasks.size + 1}`);
        const id = String(taskId);
        const task = { ...tasks.get(id), ...change, id: taskId };
        tasks.set(id, task);
        enabled.set(id, change.enabled);
        modes.set(id, change.runtimeMode);
        return { task } as never;
      }),
    delete: (change) =>
      Effect.sync(() => {
        tasks.delete(String(change.id));
        return { id: change.id } as never;
      }),
    deleteForThread: (threadId) =>
      Effect.sync(() => {
        for (const [id, task] of tasks) {
          if (task.threadId === threadId) tasks.delete(id);
        }
      }),
    moveThreadTasks: (change) =>
      Effect.sync(() => {
        for (const [id, task] of tasks) {
          if (task.threadId !== null && change.threadIds.includes(task.threadId as never)) {
            tasks.set(id, { ...task, projectId: change.projectId });
          }
        }
      }),
  };
  // shortcut: unlisted scheduler calls fail; add an in-memory handler when a test reaches them.
  const service = new Proxy(methods, {
    get(target, property, receiver) {
      if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
      const name = String(property);
      return property === "subscribeList"
        ? () => Stream.die(new Error(`Unimplemented ScheduledTaskService.${name}`))
        : () => Effect.die(new Error(`Unimplemented ScheduledTaskService.${name}`));
    },
  }) as Service;

  return {
    layer: Layer.succeed(ScheduledTaskService.ScheduledTaskService, service),
    tasks,
    enabled,
    modes,
    upserts,
    enabledChanges,
    refused,
  };
};
