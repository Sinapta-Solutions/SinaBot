import { R3MoveInError, type R3MoveInRecord, type R3MoveInView } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { readMoveInRecord, servesT3Home, writeMoveInRecord } from "./record.ts";
import { readT3Autostart, startT3Autostart, stopT3Autostart } from "./T3Autostart.ts";

const isR3MoveInError = Schema.is(R3MoveInError);

const toMoveInError = (message: string) => (cause: unknown) =>
  isR3MoveInError(cause)
    ? cause
    : new R3MoveInError({
        message:
          cause instanceof Error && cause.message.length > 0
            ? `${message} ${cause.message}`
            : message,
      });

/**
 * What an R3 client sees of the move-in and T3 Code's startup entries. It runs on whichever
 * server the client is connected to, so remote, relay and tunnel clients reach it too.
 */
export const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ProcessRunner.ProcessRunner
  >();
  const lock = yield* Semaphore.make(1);
  const serialized = <A, E, R>(effect: Effect.Effect<A, E, R>) => lock.withPermits(1)(effect);

  const requireRecord = readMoveInRecord(stateDir).pipe(
    Effect.flatMap(Effect.fromOption),
    Effect.catchTags({
      NoSuchElementError: () =>
        new R3MoveInError({ message: "R3 never moved data into this home." }),
    }),
  );

  /** Turns T3's startup entries off and records which, so turning them on restores exactly those. */
  const stopAndRecord = Effect.fn("R3MoveIn.stopT3Autostart")(function* (record: R3MoveInRecord) {
    const { turnedOff, failed } = yield* stopT3Autostart();
    const next = {
      ...record,
      t3AutostartDisabled: [...new Set([...record.t3AutostartDisabled, ...turnedOff])],
    };
    yield* writeMoveInRecord(stateDir, next);
    if (failed.length > 0) {
      return yield* new R3MoveInError({
        message: `R3 could not turn off ${failed.join(", ")}. The others are off.`,
      });
    }
    return next;
  });

  const get: Effect.Effect<R3MoveInView | null, R3MoveInError> = Effect.gen(function* () {
    const record = Option.getOrNull(yield* readMoveInRecord(stateDir));
    if (record === null) return null;
    return {
      record,
      t3Autostart: yield* readT3Autostart(record.t3AutostartDisabled),
      servesT3Home: yield* servesT3Home(stateDir),
    };
  }).pipe(
    Effect.mapError(toMoveInError("Could not read the move-in.")),
    Effect.provide(context),
    Effect.withSpan("R3MoveIn.get"),
  );

  const acknowledge = Effect.fn("R3MoveIn.acknowledge")(
    function* (input: { readonly stopT3Autostart: boolean }) {
      let record = yield* requireRecord;
      if (input.stopT3Autostart) record = yield* stopAndRecord(record);
      record = { ...record, acknowledgedAt: DateTime.formatIso(yield* DateTime.now) };
      yield* writeMoveInRecord(stateDir, record);
      return {
        record,
        t3Autostart: yield* readT3Autostart(record.t3AutostartDisabled),
        servesT3Home: yield* servesT3Home(stateDir),
      };
    },
    (effect) =>
      effect.pipe(
        Effect.mapError(toMoveInError("Could not save that.")),
        Effect.provide(context),
        serialized,
      ),
  );

  const setT3Autostart = Effect.fn("R3MoveIn.setT3Autostart")(
    function* (input: { readonly enabled: boolean }) {
      let record = yield* requireRecord;
      if (!input.enabled) {
        record = yield* stopAndRecord(record);
      } else {
        if (yield* servesT3Home(stateDir)) {
          return yield* new R3MoveInError({
            message:
              "SinaBot now runs on T3 Code's data, so T3 Code can't also open at login: both would start on the same data.",
          });
        }
        const { stillOff } = yield* startT3Autostart();
        record = {
          ...record,
          t3AutostartDisabled: record.t3AutostartDisabled.filter((id) => stillOff.includes(id)),
        };
        yield* writeMoveInRecord(stateDir, record);
        if (stillOff.length > 0) {
          return yield* new R3MoveInError({
            message: `R3 could not turn ${stillOff.join(", ")} back on.`,
          });
        }
      }
      return yield* readT3Autostart(record.t3AutostartDisabled);
    },
    (effect) =>
      effect.pipe(
        Effect.mapError(toMoveInError("Could not change T3 Code's startup.")),
        Effect.provide(context),
        serialized,
      ),
  );

  return { get, acknowledge, setT3Autostart };
});
