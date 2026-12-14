import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  type RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as EffectWorker from "../EffectWorker.ts";
import * as EffectOutbox from "../EffectOutbox.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { providerStreamContinuationEffectId } from "../ProviderStreamContinuation.ts";
import { type CapturedTurn, makeCapturingCodexAdapter } from "./CapturingCodexAdapter.ts";
import { layerWithRegistry } from "./ProviderReplayHarness.ts";

const threadId = ThreadId.make("provider-stream-recovery");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test-model" };
const original = "Original objective with a potentially pending side effect";

it.effect.each([
  "complete",
  "two losses then completion",
  "third loss",
  "manual",
  "detach",
  "protocol error",
  "reconfigured",
  "settled",
  "stop",
  "approval",
  "restart",
  "held handback",
] as const)("handles provider stream loss with %s", (scenario) =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const loseFirst = yield* Deferred.make<"disconnect" | "protocol error">();
    const retired = yield* Deferred.make<void>();
    const adapter = makeCapturingCodexAdapter(captured, {
      response: "Finished with context",
      modelSelection,
      turnOutcome: (ordinal) =>
        ordinal === 1
          ? Deferred.await(loseFirst)
          : Effect.succeed(
              (scenario === "two losses then completion" && ordinal === 2) ||
                (scenario === "third loss" && ordinal <= 3)
                ? "disconnect"
                : "completed",
            ),
    });
    const registry = Layer.succeed(ProviderAdapterRegistry.ProviderAdapterRegistryV2, {
      get: () =>
        Effect.succeed({
          ...adapter,
          retired: Deferred.await(retired),
          isRetired: Deferred.isDone(retired),
        }),
      list: () => Effect.succeed([modelSelection.instanceId]),
    });
    const databaseLayer =
      scenario === "restart"
        ? yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stream-loss-" });
            return SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite")).pipe(
              Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
            );
          }).pipe(Effect.provide(NodeServices.layer))
        : undefined;
    const runtime = (recoverOnStartup: boolean) =>
      layerWithRegistry({ name: `stream-recovery-${scenario}` }, registry, {
        ...(databaseLayer === undefined ? {} : { databaseLayer }),
        recoverOnStartup,
        runEffectWorker: recoverOnStartup,
      });
    const endsWithoutRecovery =
      scenario === "detach" ||
      scenario === "protocol error" ||
      scenario === "reconfigured" ||
      scenario === "manual" ||
      scenario === "settled" ||
      scenario === "stop" ||
      scenario === "approval";
    const handback = "Agent result waiting for the current work";
    const handbackMessageId = MessageId.make("message:held-handback");
    const { sequence, sourceRunId } = yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const dispatch = (text: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:${text}`),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:create-stream-recovery"),
        projectId: ProjectId.make("project:stream-recovery"),
        threadId,
        title: "Stream recovery",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const read = orchestrator.getThreadProjection(threadId);
      const sequence = yield* eventSink.latestSequence({ threadId });
      yield* dispatch(original);
      yield* worker.drain();
      const active = yield* read;
      assert.equal(active.runs[0]?.status, "running");
      if (scenario === "held handback") {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:queue-handback"),
          threadId,
          messageId: handbackMessageId,
          text: handback,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("thread:handback-sender"),
        });
        const queued = (yield* read).runs.find((run) => run.userMessageId === handbackMessageId)!;
        assert.equal(queued.status, "queued");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:hold-handback"),
              type: "run.updated",
              threadId,
              runId: queued.id,
              occurredAt: yield* DateTime.now,
              payload: { ...queued, queueHeld: true },
            },
          ],
        });
      }
      if (scenario === "approval") {
        yield* eventSink.stream({ threadId, afterSequence: sequence }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.runHead,
        );
        const providerTurn = (yield* read).providerTurns.find((turn) => turn.status === "running")!;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:stream-recovery-approval"),
              type: "runtime-request.updated",
              threadId,
              nodeId: providerTurn.nodeId,
              occurredAt: now,
              payload: {
                id: RuntimeRequestId.make("request:stream-recovery-approval"),
                nodeId: providerTurn.nodeId,
                providerTurnId: providerTurn.id,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: active.providerSessions[0]!.id,
                },
                createdAt: now,
                resolvedAt: null,
              },
            },
          ],
        });
      }
      if (scenario === "detach") {
        yield* manager.release({
          providerSessionId: active.providerSessions[0]!.id,
          reason: "manual_shutdown",
        });
      } else {
        if (scenario === "reconfigured") yield* Deferred.succeed(retired, undefined);
        yield* Deferred.succeed(
          loseFirst,
          scenario === "protocol error" ? "protocol error" : "disconnect",
        );
      }
      yield* eventSink.stream({ threadId, afterSequence: sequence }).pipe(
        Stream.filter(
          ({ event }) => event.type === "run.updated" && event.payload.status === "failed",
        ),
        Stream.runHead,
      );
      const afterLoss = yield* read;
      const source = afterLoss.runs[0]!;
      assert.equal(source.status, "failed");
      assert.isTrue(
        afterLoss.turnItems.some((item) => item.type === "error" && item.runId === source.id),
      );
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const intent = yield* outbox.get(providerStreamContinuationEffectId(source.id));
      if (scenario === "detach" || scenario === "protocol error" || scenario === "reconfigured") {
        assert.isTrue(Option.isNone(intent));
      } else if (scenario === "restart") {
        assert.equal(Option.getOrUndefined(intent)?.status, "pending");
      }
      if (scenario === "manual") yield* dispatch("Manually continue");
      if (scenario === "settled")
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("command:settle-stream-recovery"),
          threadId,
        });
      if (scenario === "stop")
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("command:stop-stream-recovery"),
          threadId,
        });
      if (scenario !== "restart") yield* verify(sequence, source.id);
      return { sequence, sourceRunId: source.id };
    }).pipe(Effect.provide(runtime(false)));
    if (scenario === "restart")
      yield* verify(sequence, sourceRunId).pipe(Effect.provide(runtime(true)));

    function verify(sequence: number, sourceRunId: RunId) {
      return Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const read = orchestrator.getThreadProjection(threadId);
        yield* TestClock.adjust("3 seconds");
        yield* worker.drain();
        if (scenario === "restart") {
          const recoveryEffectId = providerStreamContinuationEffectId(sourceRunId);
          // The startup daemon and explicit drain may claim the durable intent concurrently.
          yield* outbox.awaitSettled(recoveryEffectId);
          assert.equal(
            Option.getOrUndefined(yield* outbox.get(recoveryEffectId))?.status,
            "succeeded",
          );
        }
        const after = yield* read;
        if (endsWithoutRecovery) {
          assert.lengthOf(after.runs, scenario === "manual" ? 2 : 1);
          assert.isFalse(
            after.messages.some((message) => message.notification?.source.kind === "system"),
          );
          return;
        }
        // Assert creation before waiting for the provider so the regression fails without a timeout.
        const recovered = after.runs.filter((run) => run.userMessageId !== handbackMessageId);
        assert.lengthOf(recovered, 2);
        yield* eventSink.stream({ threadId, afterSequence: sequence }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.payload.id === recovered[1]!.id &&
              event.payload.status ===
                (scenario === "two losses then completion" || scenario === "third loss"
                  ? "failed"
                  : "completed"),
          ),
          Stream.runHead,
        );
        yield* TestClock.adjust("10 seconds");
        yield* worker.drain();
        const expectedStatuses =
          scenario === "third loss"
            ? ["failed", "failed", "failed"]
            : scenario === "two losses then completion"
              ? ["failed", "failed", "completed"]
              : ["failed", "completed"];
        if (expectedStatuses.length === 3) {
          assert.lengthOf((yield* read).runs, 3);
          yield* eventSink.stream({ threadId, afterSequence: sequence }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.ordinal === 3 &&
                event.payload.status === expectedStatuses[2],
            ),
            Stream.runHead,
          );
          if (scenario === "third loss") {
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
          }
        }
        const projection = yield* read;
        const queued = projection.runs.find((run) => run.userMessageId === handbackMessageId);
        if (scenario === "held handback") {
          const before = after.runs.find((run) => run.userMessageId === handbackMessageId);
          assert.exists(queued);
          assert.equal(queued.status, "queued");
          assert.equal(queued.queueHeld, true);
          assert.equal(queued.queuePosition, before?.queuePosition);
          assert.equal(
            projection.messages.find((message) => message.id === handbackMessageId)?.text,
            handback,
          );
        }
        const final = {
          ...projection,
          runs: projection.runs.filter((run) => run.id !== queued?.id),
          attempts: projection.attempts.filter((attempt) => attempt.runId !== queued?.id),
        };
        assert.deepEqual(
          final.runs.map((run) => run.status),
          expectedStatuses,
        );
        assert.equal(final.runs[1]?.restartContinuationOfRunId, sourceRunId);
        if (expectedStatuses.length === 3)
          assert.equal(final.runs[2]?.restartContinuationOfRunId, final.runs[1]?.id);
        const secondIntent = Option.getOrUndefined(
          yield* outbox.get(providerStreamContinuationEffectId(final.runs[1]!.id)),
        );
        if (expectedStatuses.length === 3) assert.equal(secondIntent?.status, "succeeded");
        else assert.isUndefined(secondIntent);
        if (scenario === "third loss") {
          const thirdIntent = Option.getOrUndefined(
            yield* outbox.get(providerStreamContinuationEffectId(final.runs[2]!.id)),
          );
          assert.equal(thirdIntent?.status, "succeeded");
        }
        assert.deepEqual(final.runs[1]?.modelSelection, modelSelection);
        assert.lengthOf(final.providerThreads, 1);
        assert.deepEqual(
          final.attempts.map((attempt) => attempt.nativeThreadId),
          [
            final.providerThreads[0]?.nativeThreadRef?.nativeId,
            ...Array.from(
              { length: expectedStatuses.length - 1 },
              () => final.providerThreads[0]?.nativeThreadRef?.nativeId,
            ),
          ],
        );
        assert.deepEqual(
          final.attempts.map((attempt) => attempt.startedModes),
          Array.from(
            { length: expectedStatuses.length },
            () =>
              ({
                runtimeMode: "approval-required",
                interactionMode: "plan",
              }) as const,
          ),
        );
        const turns = yield* Ref.get(captured);
        assert.lengthOf(turns, expectedStatuses.length);
        assert.equal(turns[1]?.threadId, threadId);
        assert.equal(turns[1]?.providerThreadId, turns[0]?.providerThreadId);
        if (expectedStatuses.length === 3) {
          assert.equal(turns[2]?.threadId, turns[0]?.threadId);
          assert.equal(turns[2]?.providerThreadId, turns[0]?.providerThreadId);
        }
        assert.include(turns[1]?.text, "provider disconnected");
        assert.include(turns[1]?.text, "pending side effects");
        assert.include(turns[1]?.text, "prior approvals");
        assert.notInclude(turns[1]?.text, original);
        assert.lengthOf(
          final.turnItems.filter((item) => item.type === "error"),
          expectedStatuses.filter((status) => status === "failed").length,
        );
      });
    }
  }),
);
