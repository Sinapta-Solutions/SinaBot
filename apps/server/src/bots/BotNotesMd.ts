import {
  BOT_NOTESMD_TEST_CONTENT,
  BOT_NOTESMD_TEST_NOTE,
  type BotNotesMdCheckResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const MAX_OUTPUT_CHARS = 64 * 1024;
const registrations = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, path: Schema.NonEmptyString })),
  ),
);

export const checkNotesMd = Effect.fn("BotNotesMd.check")(function* (vault: string) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const executable = platform === "win32" ? "notesmd-cli.exe" : "notesmd-cli";
  const status = (value: BotNotesMdCheckResult["status"]): BotNotesMdCheckResult => ({
    status: value,
  });
  const run = Effect.fnUntraced(
    function* (args: ReadonlyArray<string>) {
      const child = yield* spawner.spawn(ChildProcess.make(executable, args, { stderr: "ignore" }));
      const [output, code] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (text, chunk) =>
                text.length > MAX_OUTPUT_CHARS
                  ? text
                  : (text + chunk).slice(0, MAX_OUTPUT_CHARS + 1),
            ),
          ),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { output: output.length > MAX_OUTPUT_CHARS ? "" : output, code };
    },
    Effect.scoped,
    Effect.timeout("4 seconds"),
  );

  const listed = yield* run(["list-vaults", "--json"]).pipe(Effect.result);
  if (listed._tag === "Failure") {
    return status(
      listed.failure._tag === "PlatformError" && listed.failure.reason._tag === "NotFound"
        ? "missing"
        : "failed",
    );
  }
  if (listed.success.code !== 0) return status("unregistered");
  const entries = yield* registrations(listed.success.output).pipe(Effect.result);
  if (entries._tag === "Failure") return status("failed");
  for (const entry of entries.success) {
    const canonical = yield* fs.realPath(entry.path).pipe(Effect.orElseSucceed(() => null));
    if (canonical !== vault) continue;
    if (entries.success.some((other) => other !== entry && other.name === entry.name))
      return status("failed");
    const note = yield* run(["print", BOT_NOTESMD_TEST_NOTE, "--vault", entry.name]).pipe(
      Effect.result,
    );
    return status(
      note._tag === "Success" &&
        note.success.code === 0 &&
        note.success.output.trim() === BOT_NOTESMD_TEST_CONTENT
        ? "verified"
        : "registered",
    );
  }
  return status("unregistered");
});
