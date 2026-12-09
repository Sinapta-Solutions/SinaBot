import {
  BotId,
  EnvironmentId,
  isLiveSubagentShell,
  type ManagedBotMaintenance,
  OrchestratorMcpFailure,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as BotDatabase from "../bots/BotDatabase.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { r3UpdateDrain } from "./UpdateDrain.ts";

export const OperationId = TrimmedNonEmptyString.check(
  Schema.makeFilter((value) => /^[a-f0-9]{64}$/.test(value)),
);

const Version = TrimmedNonEmptyString;
export const Target = Schema.Struct({
  environmentId: EnvironmentId,
  os: Schema.Literals(["linux", "windows", "darwin", "unknown"]),
  currentVersion: Version,
  targetVersion: Version,
});
const TargetProgress = Target.mapFields((fields) => ({
  ...fields,
  state: Schema.Literals(["pending", "dispatching", "complete"]),
}));
export const Operation = Schema.Struct({
  id: OperationId,
  botId: BotId,
  threadId: ThreadId,
  targets: Schema.Array(TargetProgress),
  confirmedAt: Schema.NullOr(Schema.Number),
  approvedRunId: Schema.NullOr(RunId),
  detail: Schema.NullOr(Schema.String),
});
type Operation = typeof Operation.Type;
type Target = typeof Target.Type;

export const PeerInput = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["offer", "version"]), environmentId: EnvironmentId }),
  Schema.Struct({
    action: Schema.Literals(["prepare", "install"]),
    target: Target,
    operationId: OperationId,
  }),
]);
export const PeerResult = Schema.Struct({
  environmentId: EnvironmentId,
  currentVersion: Version,
  target: Schema.NullOr(Target),
  blocked: Schema.optionalKey(Schema.String),
});
type PeerInput = typeof PeerInput.Type;
type PeerResult = typeof PeerResult.Type;

export const peerToolName = "bot_desktop_update_peer";

const encodeOperation = Schema.encodeEffect(Schema.fromJsonString(Operation));
const decodeOperation = Schema.decodeEffect(Schema.fromJsonString(Operation));

const failure = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });
export const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Desktop maintenance is not authorized for this caller or environment.",
});

interface Actor {
  readonly botId: BotId;
  readonly threadId: ThreadId;
}

export class JointDesktopUpdates extends Context.Service<
  JointDesktopUpdates,
  {
    readonly botMaintenance: ManagedBotMaintenance | undefined;
    readonly offers: (
      actor: Actor,
    ) => Effect.Effect<ReadonlyArray<PeerResult>, OrchestratorMcpFailure>;
    readonly prepare: (
      actor: Actor,
      targets: ReadonlyArray<Target>,
    ) => Effect.Effect<Operation, OrchestratorMcpFailure>;
    readonly status: (actor: Actor, id: string) => Effect.Effect<Operation, OrchestratorMcpFailure>;
    readonly confirm: <R>(
      actor: Actor,
      id: string,
      approve: (operation: Operation) => Effect.Effect<boolean, OrchestratorMcpFailure, R>,
    ) => Effect.Effect<Operation, OrchestratorMcpFailure, R>;
    readonly validateConfirmation: (
      threadId: ThreadId,
      id: string,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly recordConfirmation: (
      threadId: ThreadId,
      id: string,
    ) => Effect.Effect<Operation, OrchestratorMcpFailure>;
    readonly peer: (
      sessionId: string,
      input: PeerInput,
    ) => Effect.Effect<PeerResult, OrchestratorMcpFailure>;
  }
>()("t3/r3/JointDesktopUpdates") {}

const make = Effect.gen(function* () {
  const sql = yield* BotDatabase.BotDatabase;
  const bots = yield* BotStore.BotStore;
  const desktop = yield* DesktopAppUpdate.DesktopAppUpdate;
  const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  const update = yield* ServerSelfUpdate.ServerSelfUpdate;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const localId = yield* environment.getEnvironmentId;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const policy = managedPolicy.document;
  const grants = yield* ManagedPolicy.loadBotMaintenance(managedPolicy);
  const scope = yield* Effect.scope;
  const hashing = yield* Digest.Digest;
  const digest = (value: unknown) =>
    hashing
      .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(value)))
      .pipe(Effect.map(Hex.encode));
  const hostLock = yield* Semaphore.make(1);
  const operationLock = yield* KeyedLock.make<string>();
  const approvalLock = yield* KeyedLock.make<string>();
  const running = new Set<string>();

  const dbError = (error: unknown) =>
    Effect.logError("Could not read or save the desktop update receipt.", error).pipe(
      Effect.andThen(Effect.fail(failure("Could not read or save the desktop update receipt."))),
    );

  const authorizedEnvironments = Effect.fn("JointDesktopUpdates.authorizedEnvironments")(function* (
    actor: Actor,
  ) {
    const grant = grants?.bots?.find(
      ({ botId, threadId }) => botId === actor.botId && threadId === actor.threadId,
    );
    if (grant === undefined) return yield* denied;
    const bot = yield* bots.getBot(actor.botId).pipe(Effect.catch(dbError));
    if (bot?.archivedAt !== null || bot.mainThreadId !== actor.threadId) return yield* denied;
    return Array.from(new Set(grant.environmentIds));
  });

  const readOperation = (id: string) =>
    sql<{
      readonly payload_json: string;
    }>`SELECT payload_json FROM bot_desktop_update_operations WHERE id = ${id}`.pipe(
      Effect.flatMap(([row]) =>
        row === undefined ? Effect.succeed(null) : decodeOperation(row.payload_json),
      ),
      Effect.catch(dbError),
    );

  const saveOperation = (operation: Operation) =>
    encodeOperation(operation).pipe(
      Effect.flatMap(
        (json) =>
          sql`INSERT INTO bot_desktop_update_operations (id, payload_json, confirmed_at)
          VALUES (${operation.id}, ${json}, ${operation.confirmedAt})
          ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, confirmed_at = excluded.confirmed_at`,
      ),
      Effect.as(operation),
      Effect.catch(dbError),
    );

  const allowedOperation = Effect.fn("JointDesktopUpdates.allowedOperation")(function* (
    actor: Actor,
    id: string,
  ) {
    const ids = yield* authorizedEnvironments(actor);
    const operation = yield* readOperation(id);
    if (
      operation === null ||
      operation.botId !== actor.botId ||
      operation.threadId !== actor.threadId ||
      !operation.targets.every(({ environmentId }) => ids.includes(environmentId))
    )
      return yield* denied;
    return operation;
  });

  const localState = Effect.fn("JointDesktopUpdates.localState")(function* () {
    if (!desktop.available) return yield* failure("This environment has no desktop updater.");
    const { latest } = yield* Effect.scoped(receiver.desktopUpdates);
    if (Option.isNone(latest))
      return yield* failure("The desktop updater has not reported its state.");
    return latest.value.state;
  });

  const offer = Effect.fn("JointDesktopUpdates.offer")(function* (): Effect.fn.Return<
    PeerResult,
    OrchestratorMcpFailure
  > {
    const state = yield* localState();
    const platform = (yield* environment.getDescriptor).platform;
    const reason = managedUpdateRefusal(policy, state.channel === "latest" ? "stable" : "nightly");
    if (reason !== undefined || !state.enabled || state.status === "disabled") {
      return yield* failure(reason ?? "This environment's desktop updates are disabled.");
    }
    if (state.status === "checking")
      return yield* failure("The desktop updater is checking for its offer.");
    const version = state.downloadedVersion ?? state.availableVersion;
    return {
      environmentId: localId,
      currentVersion: state.currentVersion,
      target:
        version !== null && compareSemverVersions(version, state.currentVersion) > 0
          ? {
              environmentId: localId,
              os: platform.os,
              currentVersion: state.currentVersion,
              targetVersion: version,
            }
          : null,
    };
  });

  const prepareLocal = Effect.fn("JointDesktopUpdates.prepareLocal")(function* (target: Target) {
    const observed = yield* offer();
    if (target.environmentId !== localId) return yield* denied;
    if (observed.currentVersion === target.targetVersion) return undefined;
    if (
      observed.target?.targetVersion !== target.targetVersion ||
      observed.currentVersion !== target.currentVersion ||
      observed.target.os !== target.os
    )
      return yield* failure("The desktop update offer changed. Prepare the current offer.");
    const prepared = yield* update
      .update({
        targetVersion: target.targetVersion,
        requireExactDesktopVersion: true,
      })
      .pipe(Effect.mapError((error) => failure(error.reason)));
    return prepared.desktopUpdateToken;
  });

  const requestHostInstall = Effect.fn("JointDesktopUpdates.requestHostInstall")(function* (
    operationId: string,
    target: Target,
    except?: { readonly threadId: ThreadId; readonly approvedRunId: RunId | null },
  ) {
    return yield* hostLock.withPermits(1)(
      Effect.gen(function* () {
        if (target.environmentId !== localId) return yield* denied;
        if ((yield* localState()).currentVersion === target.targetVersion) return undefined;
        const key = yield* digest([localId, target.currentVersion, target.targetVersion]);
        const prior = yield* sql<{ readonly id: string }>`
        SELECT id FROM bot_desktop_update_handoffs WHERE id = ${key}`.pipe(Effect.catch(dbError));
        if (prior.length > 0) return undefined;
        const token = yield* prepareLocal(target);
        if (token === undefined) return undefined;
        if (!r3UpdateDrain.close(key, yield* Clock.currentTimeMillis)) {
          return "This environment is starting work or already preparing to restart.";
        }
        let handedOff = false;
        return yield* Effect.gen(function* () {
          // The local projection contains work executed here; it does not include mirrored peer turns.
          const { threads, archivedThreads } = yield* projections
            .getShellSnapshot()
            .pipe(Effect.catch(dbError));
          if (
            [...threads, ...archivedThreads].some(
              (thread) =>
                isLiveSubagentShell(thread) &&
                !(
                  thread.id === except?.threadId &&
                  thread.activeRunId !== null &&
                  thread.activeRunId === except.approvedRunId
                ),
            )
          ) {
            return "This environment has active work. Try after it finishes.";
          }
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              yield* sql`INSERT INTO bot_desktop_update_handoffs (id, operation_id, requested_at)
              VALUES (${key}, ${operationId}, ${yield* Clock.currentTimeMillis})`.pipe(
                Effect.catch(dbError),
              );
              yield* update.commitDesktopUpdate(token).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Desktop update handoff ended before restart.", {
                    operationId,
                    reason: error.reason,
                  }),
                ),
                Effect.ensuring(Effect.sync(() => r3UpdateDrain.reopen(key))),
                Effect.forkIn(scope),
              );
              handedOff = true;
            }),
          );
          return undefined;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (!handedOff) r3UpdateDrain.reopen(key);
            }),
          ),
        );
      }),
    );
  });

  const onHost = Effect.fn("JointDesktopUpdates.onHost")(function* (
    input: PeerInput,
    except?: { readonly threadId: ThreadId; readonly approvedRunId: RunId | null },
  ) {
    const id = "environmentId" in input ? input.environmentId : input.target.environmentId;
    if (id !== localId) {
      const result = yield* peer.call({
        environmentId: id,
        tool: peerToolName,
        arguments: { request: input },
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: PeerResult,
      });
      if (result.environmentId !== id) return yield* denied;
      return result;
    }
    if (input.action === "prepare") yield* prepareLocal(input.target);
    const blocked =
      input.action === "install"
        ? yield* requestHostInstall(input.operationId, input.target, except)
        : undefined;
    // Verification after a restart only needs the current version, even if discovery is offline.
    if (input.action === "install" || input.action === "version") {
      return {
        environmentId: localId,
        currentVersion: (yield* localState()).currentVersion,
        target: null,
        ...(blocked === undefined ? {} : { blocked }),
      };
    }
    return yield* offer();
  });

  const targetOrder = (a: Target, b: Target) =>
    Number(b.os === "linux") - Number(a.os === "linux") ||
    a.environmentId.localeCompare(b.environmentId);

  const offers: JointDesktopUpdates["Service"]["offers"] = Effect.fn("JointDesktopUpdates.offers")(
    function* (actor) {
      const ids = yield* authorizedEnvironments(actor);
      return yield* Effect.forEach(ids, (environmentId) =>
        onHost({ action: "offer", environmentId }),
      );
    },
  );

  const prepare: JointDesktopUpdates["Service"]["prepare"] = Effect.fn(
    "JointDesktopUpdates.prepare",
  )(function* (actor, selected) {
    const actual = (yield* offers(actor))
      .flatMap(({ target }) => (target === null ? [] : [target]))
      .sort(targetOrder);
    if (actual.length === 0) return yield* failure("There are no pending desktop updates.");
    const ordered = selected.toSorted(targetOrder);
    if (
      actual.length !== ordered.length ||
      actual.some((target, index) => {
        const chosen = ordered[index];
        return (
          chosen?.environmentId !== target.environmentId ||
          chosen.targetVersion !== target.targetVersion ||
          chosen.currentVersion !== target.currentVersion
        );
      })
    ) {
      return yield* failure(
        "The selected environments or versions no longer match the pending offers.",
      );
    }
    const id = yield* digest([actor.botId, actor.threadId, actual]);
    return yield* operationLock.withLock(
      id,
      Effect.gen(function* () {
        const existing = yield* readOperation(id);
        if (existing !== null) return existing;
        for (const target of actual) yield* onHost({ action: "prepare", target, operationId: id });
        return yield* saveOperation({
          id,
          ...actor,
          targets: actual.map((target) => ({ ...target, state: "pending" })),
          confirmedAt: null,
          approvedRunId: null,
          detail: null,
        });
      }),
    );
  });

  const reconcile = Effect.fn("JointDesktopUpdates.reconcile")(function* (id: string) {
    let operation = yield* readOperation(id);
    if (operation === null || operation.confirmedAt === null) return;
    const ids = yield* authorizedEnvironments(operation);
    if (!operation.targets.every(({ environmentId }) => ids.includes(environmentId)))
      return yield* denied;
    for (const target of operation.targets) {
      if (target.state === "complete") continue;
      const setTarget = (
        operation: Operation,
        state: (typeof TargetProgress.Type)["state"],
        detail: string | null,
      ) =>
        saveOperation({
          ...operation,
          targets: operation.targets.map((entry) =>
            entry.environmentId === target.environmentId ? { ...entry, state } : entry,
          ),
          detail,
        });
      let observed = yield* onHost({
        action: target.state === "pending" ? "offer" : "version",
        environmentId: target.environmentId,
      }).pipe(Effect.option);
      if (Option.isSome(observed) && observed.value.currentVersion === target.targetVersion) {
        operation = yield* setTarget(operation, "complete", null);
        continue;
      }
      if (target.state === "pending") {
        if (
          Option.isNone(observed) ||
          observed.value.target?.targetVersion !== target.targetVersion ||
          observed.value.currentVersion !== target.currentVersion
        ) {
          yield* setTarget(
            operation,
            "pending",
            "The authorized offer is not currently available.",
          );
          return;
        }
        yield* onHost({ action: "prepare", target, operationId: id });
        operation = yield* setTarget(operation, "dispatching", null);
        const commit = yield* onHost(
          { action: "install", target, operationId: id },
          operation,
        ).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Update commit reply unavailable.", {
              operationId: id,
              reason: error.message,
            }),
          ),
          Effect.option,
        );
        if (Option.isSome(commit) && commit.value.blocked !== undefined) {
          yield* setTarget(operation, "pending", commit.value.blocked);
          return;
        }
      }
      // Only version reads are retried after handoff. An old or unreachable host is inconclusive.
      observed = yield* onHost({ action: "version", environmentId: target.environmentId }).pipe(
        Effect.filterOrFail(
          (result) => result.currentVersion === target.targetVersion,
          () => failure("Waiting for the authorized version."),
        ),
        Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }),
        Effect.option,
      );
      if (Option.isNone(observed)) {
        yield* setTarget(
          operation,
          "dispatching",
          "Installation outcome is unknown. The restart will not be requested again.",
        );
        return;
      }
      operation = yield* setTarget(operation, "complete", null);
    }
  });

  const resume = (id: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (running.has(id)) return;
        running.add(id);
        yield* reconcile(id).pipe(
          Effect.catch((error) =>
            readOperation(id).pipe(
              Effect.flatMap((operation) =>
                operation === null
                  ? Effect.void
                  : saveOperation({ ...operation, detail: error.message }),
              ),
              Effect.catch((error) =>
                Effect.logError("Could not record desktop update failure.", error),
              ),
            ),
          ),
          Effect.ensuring(Effect.sync(() => running.delete(id))),
          Effect.interruptible,
          Effect.forkIn(scope),
        );
      }),
    );

  const status: JointDesktopUpdates["Service"]["status"] = Effect.fn("JointDesktopUpdates.status")(
    function* (actor, id) {
      const operation = yield* allowedOperation(actor, id);
      if (
        operation.confirmedAt !== null &&
        operation.targets.some(({ state }) => state !== "complete")
      )
        yield* resume(id);
      return operation;
    },
  );

  const operationForConfirmation = Effect.fn("JointDesktopUpdates.operationForConfirmation")(
    function* (threadId: ThreadId, id: string) {
      const stored = yield* readOperation(id);
      if (stored === null || stored.threadId !== threadId) return yield* denied;
      return yield* allowedOperation(stored, id);
    },
  );

  const validateConfirmation = Effect.fn("JointDesktopUpdates.validateConfirmation")(function* (
    threadId: ThreadId,
    id: string,
  ) {
    const operation = yield* operationForConfirmation(threadId, id);
    if (operation.confirmedAt !== null) return;
    for (const target of operation.targets) {
      const { target: offered } = yield* onHost({
        action: "offer",
        environmentId: target.environmentId,
      });
      if (
        offered?.currentVersion !== target.currentVersion ||
        offered.targetVersion !== target.targetVersion ||
        offered.os !== target.os
      )
        return yield* failure("The desktop update offer changed. Prepare the current offer.");
    }
  });

  const recordConfirmation = Effect.fn("JointDesktopUpdates.recordConfirmation")(function* (
    threadId: ThreadId,
    id: string,
    exceptCurrentRun = true,
  ) {
    const confirmed = yield* operationLock.withLock(
      id,
      Effect.gen(function* () {
        const operation = yield* operationForConfirmation(threadId, id);
        if (operation.confirmedAt !== null) return operation;
        const caller = exceptCurrentRun
          ? yield* projections.getThreadShell(threadId).pipe(Effect.catch(dbError))
          : null;
        return yield* saveOperation({
          ...operation,
          confirmedAt: yield* Clock.currentTimeMillis,
          approvedRunId: caller?.activeRunId ?? null,
        });
      }),
    );
    yield* resume(id);
    return confirmed;
  }, Effect.uninterruptible);

  const confirm: JointDesktopUpdates["Service"]["confirm"] = Effect.fn(
    "JointDesktopUpdates.confirm",
  )(function* <R>(
    actor: Actor,
    id: string,
    approve: (operation: Operation) => Effect.Effect<boolean, OrchestratorMcpFailure, R>,
  ) {
    return yield* approvalLock.withLock(
      id,
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const current = yield* allowedOperation(actor, id);
          if (current.confirmedAt === null && (yield* restore(approve(current)))) {
            return yield* recordConfirmation(actor.threadId, id);
          }
          if (current.confirmedAt !== null) yield* resume(id);
          return current;
        }),
      ),
    );
  });

  if (grants?.bots?.length) {
    yield* sql<{
      readonly id: string;
      readonly payload_json: string;
      readonly confirmed_at: number | null;
    }>`SELECT id, payload_json, confirmed_at FROM bot_desktop_update_operations`.pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(
          rows,
          (row) =>
            Effect.gen(function* () {
              if (row.confirmed_at !== null) return yield* resume(row.id);
              const operation = yield* decodeOperation(row.payload_json);
              // A user response may have been recorded just before the server lost its transport.
              const { runtimeRequests } = yield* projections.getThreadRecords(operation.threadId, [
                "runtimeRequests",
              ]);
              if (
                runtimeRequests.some(
                  (request) =>
                    request.desktopUpdateOperationId === row.id &&
                    request.status === "resolved" &&
                    (request.decision === "accept" || request.decision === "acceptForSession"),
                )
              )
                yield* recordConfirmation(operation.threadId, row.id, false);
            }).pipe(
              Effect.catch((error) =>
                Effect.logWarning("A desktop update could not be resumed.", {
                  operationId: row.id,
                  reason: error.message,
                }),
              ),
            ),
          { discard: true },
        ),
      ),
      Effect.catch((error) =>
        Effect.logError("Could not resume authorized desktop updates.", error),
      ),
      Effect.forkScoped,
    );
  }

  return JointDesktopUpdates.of({
    botMaintenance: grants,
    offers,
    prepare,
    status,
    confirm,
    validateConfirmation,
    recordConfirmation,
    peer: Effect.fn("JointDesktopUpdates.peer")((sessionId, input) =>
      ("environmentId" in input ? input.environmentId : input.target.environmentId) === localId &&
      grants?.incomingPeerSessions?.some((allowed) => allowed === sessionId)
        ? onHost(input)
        : Effect.fail(denied),
    ),
  });
});

export const layer = Layer.effect(JointDesktopUpdates, make);
