import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { R3MoveInRecord } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as R3MoveIn from "./R3MoveIn.ts";
import { writeMoveInRecord } from "./record.ts";

const moveInRecord = (sourceDir: string): R3MoveInRecord => ({
  version: 1,
  status: "done",
  mode: "merge",
  sourceDir,
  sourceEnvironmentId: "env",
  startedAt: "2026-12-03T00:00:00.000Z",
  finishedAt: "2026-12-03T00:01:00.000Z",
  attempts: 1,
  summary: null,
  skipped: [],
  error: null,
  acknowledgedAt: null,
  t3AutostartDisabled: [],
});

/** A home with T3's background service enabled, and R3 serving `<home>/<baseDirName>`. */
const setUp = Effect.fn(function* (baseDirName: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-move-in-rpc-" });
  const unitDir = path.join(home, ".config", "systemd", "user");
  yield* fs.makeDirectory(unitDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(unitDir, "t3code.service"),
    `ExecStart=${home}/.t3/runtime/versions/0.1.14/t3 __service-launcher`,
  );
  const service = { enabled: true, commands: [] as Array<string> };
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        service.commands.push(input.args.join(" "));
        if (input.args[1] === "disable") service.enabled = false;
        if (input.args[1] === "enable") service.enabled = true;
        return {
          stdout: input.args[1] === "is-enabled" ? (service.enabled ? "enabled" : "disabled") : "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(home, path.join(home, baseDirName))),
  );
  const moveIn = yield* R3MoveIn.make.pipe(
    Effect.provideService(ServerConfig.ServerConfig, config),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
  );
  const host = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, {}),
    );
  return { home, path, config, moveIn, host, service };
});

it.layer(NodeServices.layer)("R3 move-in RPCs", (it) => {
  it.effect("acknowledges with T3's startup turned off, then turns exactly that back on", () =>
    Effect.gen(function* () {
      // R3 on a home of its own: T3's server can't fight it for the lock.
      const { home, path, config, moveIn, host, service } = yield* setUp("r3-home");

      assert.isNull(yield* moveIn.get.pipe(host));
      const refused = yield* moveIn.setT3Autostart({ enabled: false }).pipe(host, Effect.flip);
      assert.strictEqual(refused.message, "R3 never moved data into this home.");
      assert.isTrue(service.enabled);

      yield* writeMoveInRecord(
        config.stateDir,
        moveInRecord(path.join(home, ".r3-code", "userdata")),
      );
      const acknowledged = yield* moveIn.acknowledge({ stopT3Autostart: true }).pipe(host);
      assert.isNotNull(acknowledged.record.acknowledgedAt);
      assert.isFalse(acknowledged.servesT3Home);
      assert.deepStrictEqual(acknowledged.record.t3AutostartDisabled, [
        "systemd-user:t3code.service",
      ]);
      assert.isTrue(acknowledged.t3Autostart.stoppedByR3);
      assert.isFalse(service.enabled);

      const restored = yield* moveIn.setT3Autostart({ enabled: true }).pipe(host);
      assert.isFalse(restored.stoppedByR3);
      assert.deepStrictEqual(
        restored.entries.map((entry) => entry.state),
        ["on"],
      );
      const view = yield* moveIn.get.pipe(host);
      assert.deepStrictEqual(view?.record.t3AutostartDisabled, []);
      assert.deepStrictEqual(
        service.commands.filter((command) => !command.includes("is-enabled")),
        ["--user disable --now t3code.service", "--user enable t3code.service"],
      );

      // Turned off outside R3, as a switch script does: it reads off, and turning it on works.
      service.enabled = false;
      const offElsewhere = yield* moveIn.get.pipe(host);
      assert.deepStrictEqual(
        offElsewhere?.t3Autostart.entries.map((entry) => entry.state),
        ["off"],
      );
      assert.isFalse(offElsewhere?.t3Autostart.stoppedByR3);
      const turnedOn = yield* moveIn.setT3Autostart({ enabled: true }).pipe(host);
      assert.deepStrictEqual(
        turnedOn.entries.map((entry) => entry.state),
        ["on"],
      );
      assert.isTrue(service.enabled);
    }),
  );

  it.effect("refuses to let T3 Code open at login while R3 serves T3's own home", () =>
    Effect.gen(function* () {
      const { home, path, config, moveIn, host, service } = yield* setUp(".t3");
      yield* writeMoveInRecord(
        config.stateDir,
        moveInRecord(path.join(home, ".r3-code", "userdata")),
      );
      const acknowledged = yield* moveIn.acknowledge({ stopT3Autostart: true }).pipe(host);
      assert.isTrue(acknowledged.servesT3Home);
      assert.isFalse(service.enabled);

      const refused = yield* moveIn.setT3Autostart({ enabled: true }).pipe(host, Effect.flip);
      assert.match(refused.message, /SinaBot now runs on T3 Code's data/);
      assert.isFalse(service.enabled);
      assert.isFalse(service.commands.some((command) => command.includes(" enable ")));
      const view = yield* moveIn.get.pipe(host);
      assert.isTrue(view?.servesT3Home);
      assert.deepStrictEqual(view?.record.t3AutostartDisabled, ["systemd-user:t3code.service"]);
      assert.deepStrictEqual(
        view?.t3Autostart.entries.map((entry) => entry.state),
        ["off"],
      );

      // Turning it off stays allowed: that is what keeps the two servers apart.
      service.enabled = true;
      const off = yield* moveIn.setT3Autostart({ enabled: false }).pipe(host);
      assert.deepStrictEqual(
        off.entries.map((entry) => entry.state),
        ["off"],
      );
    }),
  );
});
