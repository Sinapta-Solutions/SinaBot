import type { OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "./ThreadManagementService.ts";

type Service = ThreadManagementService.ThreadManagementService["Service"];
type Shell = OrchestrationV2ThreadShell;
type ShellSeed = { readonly id: ThreadId; readonly [key: string]: unknown };
type Command = Parameters<Service["dispatch"]>[0];

const streamMethods = new Set<PropertyKey>([
  "searchThreadStream",
  "streamStoredEvents",
  "streamStoredEventsFrom",
  "streamDomainEvents",
  "streamDomainEventsFrom",
]);

export const make = (
  input: {
    readonly shells?: ReadonlyArray<ShellSeed>;
    readonly at?: string;
    readonly overrides?: Partial<Service>;
  } = {},
) => {
  const shells = new Map((input.shells ?? []).map((shell) => [shell.id, { ...shell }]));
  const commands: Array<Command> = [];
  const settled: Array<Parameters<Service["settleThread"]>[0]> = [];
  const methods: Partial<Service> = {
    getThreadShell: (id) => Effect.succeed((shells.get(id) ?? null) as never),
    dispatch: (command) => {
      commands.push(command);
      const threadId = "threadId" in command ? command.threadId : undefined;
      const shell = threadId === undefined ? undefined : shells.get(threadId);
      if (shell !== undefined) {
        const updated =
          command.type === "thread.pin"
            ? { ...shell, pinnedAt: input.at ?? "2026-01-01T00:00:00.000Z" }
            : command.type === "thread.unpin"
              ? { ...shell, pinnedAt: null }
              : command.type === "thread.runtime-mode.set"
                ? { ...shell, runtimeMode: command.runtimeMode }
                : command.type === "thread.metadata.update"
                  ? { ...shell, title: command.title }
                  : shell;
        if (threadId !== undefined) shells.set(threadId, updated);
      }
      return Effect.succeed({ sequence: commands.length, storedEvents: [] });
    },
    settleThread: (command) =>
      Effect.sync(() => {
        settled.push(command);
        return { sequence: settled.length };
      }),
    ...input.overrides,
  };
  // shortcut: unlisted orchestration calls fail; add an in-memory handler when a test reaches them.
  const service = new Proxy(methods, {
    get(target, property, receiver) {
      if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
      const name = String(property);
      return streamMethods.has(property)
        ? () => Stream.die(new Error(`Unimplemented ThreadManagementService.${name}`))
        : () => Effect.die(new Error(`Unimplemented ThreadManagementService.${name}`));
    },
  }) as Service;

  return {
    layer: Layer.succeed(ThreadManagementService.ThreadManagementService, service),
    shells,
    commands,
    settled,
    setShell: (shell: ShellSeed) => shells.set(shell.id, { ...shell }),
    updateShell: (id: Shell["id"], fields: Partial<Shell>) => {
      const shell = shells.get(id);
      if (shell !== undefined) shells.set(id, { ...shell, ...fields });
    },
  };
};
