import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BOT_NOTESMD_TEST_CONTENT, BOT_NOTESMD_TEST_NOTE } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { checkNotesMd } from "./BotNotesMd.ts";

it.effect("looks up NotesMD on the host and verifies only the selected vault", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "sinabot-notesmd-test-" });
    const vault = yield* fs.realPath(directory);
    const fixture = (
      platform: "linux" | "win32",
      registered: boolean,
      readNote: boolean,
      installed = true,
    ) =>
      checkNotesMd(vault).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            if (!ChildProcess.isStandardCommand(command))
              return Effect.die("Expected a direct command");
            assert.equal(command.command, platform === "win32" ? "notesmd-cli.exe" : "notesmd-cli");
            if (!installed)
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "ChildProcess",
                  method: "spawn",
                }),
              );
            const listing = command.args[0] === "list-vaults";
            assert.deepEqual(
              command.args,
              listing
                ? ["list-vaults", "--json"]
                : ["print", BOT_NOTESMD_TEST_NOTE, "--vault", "Fixture Vault"],
            );
            const output = listing
              ? JSON.stringify(registered ? [{ name: "Fixture Vault", path: vault }] : [])
              : readNote
                ? `${BOT_NOTESMD_TEST_CONTENT}\n`
                : "Other note content";
            const code = ChildProcessSpawner.ExitCode(0);
            return Effect.succeed(
              ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                exitCode: Effect.succeed(code),
                exitStatus: Effect.succeed({ _tag: "Exited", code }),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.make(new TextEncoder().encode(output)),
                stderr: Stream.empty,
                all: Stream.empty,
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              }),
            );
          }),
        ),
      );
    assert.equal((yield* fixture("linux", true, true)).status, "verified");
    assert.equal((yield* fixture("win32", true, false)).status, "registered");
    assert.equal((yield* fixture("win32", false, false)).status, "unregistered");
    assert.equal((yield* fixture("win32", false, false, false)).status, "missing");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
