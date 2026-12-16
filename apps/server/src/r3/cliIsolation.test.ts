import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import type * as CliError from "effect/cli/CliError";
import { ChildProcessSpawner } from "effect/process";

import { browserCommand } from "../cli/browser.ts";
import { resolveServerConfig, type CliServerFlags } from "../cli/config.ts";
import { DEFAULT_PORT } from "../config.ts";

const emptyServerFlags = (overrides: Partial<CliServerFlags> = {}): CliServerFlags => ({
  mode: Option.none(),
  port: Option.none(),
  host: Option.none(),
  baseDir: Option.none(),
  cwd: Option.none(),
  devUrl: Option.none(),
  noBrowser: Option.none(),
  bootstrapFd: Option.none(),
  autoBootstrapProjectFromCwd: Option.none(),
  logWebSocketEvents: Option.none(),
  tailscaleServeEnabled: Option.none(),
  tailscaleServePort: Option.none(),
  lan: Option.none(),
  ...overrides,
});

const resolveConfigWithEnv = (input: {
  readonly home: string;
  readonly flags?: Partial<CliServerFlags>;
  readonly env?: Record<string, string>;
  readonly prepareDirectories?: boolean;
  readonly selectAutomaticPort?: (
    preferred: number,
    host: string | undefined,
  ) => Effect.Effect<number, NetService.NetError | CliError.UserError>;
}) =>
  resolveServerConfig(emptyServerFlags(input.flags), Option.none(), {
    prepareDirectories: input.prepareDirectories ?? false,
    ...(input.selectAutomaticPort ? { selectAutomaticPort: input.selectAutomaticPort } : {}),
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: input.env ?? {} })),
      ),
    ),
    Effect.provideService(HostProcess.HomeDirectory, input.home),
  );

describe("R3 server CLI isolation", () => {
  it.layer(NodeServices.layer)("T3 Code's home", (it) => {
    it.effect("defaults R3 to T3 Code's home and accepts it explicitly, exactly like stock", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-default-" });
        const t3Home = path.join(home, ".t3");

        for (const env of [{ T3CODE_APP_FLAVOR: "r3" }, {}]) {
          const byDefault = yield* resolveConfigWithEnv({
            home,
            env,
            prepareDirectories: true,
            selectAutomaticPort: () => Effect.succeed(3774),
          });
          assert.equal(byDefault.baseDir, t3Home);
          assert.equal(byDefault.stateDir, path.join(t3Home, "userdata"));

          const byFlag = yield* resolveConfigWithEnv({
            home,
            flags: { baseDir: Option.some("~/.t3") },
            env,
            selectAutomaticPort: () => Effect.succeed(3774),
          });
          assert.equal(byFlag.baseDir, t3Home);

          const byEnv = yield* resolveConfigWithEnv({
            home,
            env: { ...env, T3CODE_HOME: "~/.t3" },
            selectAutomaticPort: () => Effect.succeed(3774),
          });
          assert.equal(byEnv.baseDir, t3Home);
        }
        assert.isFalse(yield* fs.exists(path.join(home, ".r3-code")));
      }).pipe(Effect.scoped),
    );

    it.effect("probes SUDO_USER's ~/.t3 in browser setup under R3 and stock", () =>
      Effect.gen(function* () {
        const runBrowserSetupUnderSudo = (flavor?: string) => {
          const probedDirs: Array<string> = [];
          const fileSystem = FileSystem.makeNoop({
            exists: () => Effect.succeed(false),
            readFileString: () => Effect.succeed("0\n"),
            readDirectoryEntries: (dir) =>
              Effect.sync(() => {
                probedDirs.push(dir);
                return [];
              }),
          });
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.sync(() => {
              const { command: name, args } = command as unknown as {
                readonly command: string;
                readonly args: ReadonlyArray<string>;
              };
              const output =
                name === "getent" && args[0] === "passwd" && args[1] === "alice"
                  ? "alice:x:1000:1000::/home/alice:/bin/bash\n"
                  : name === "fc-match"
                    ? "/usr/share/fonts/sans.ttf\n"
                    : "";
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                exitStatus: Effect.succeed({
                  _tag: "Exited",
                  code: ChildProcessSpawner.ExitCode(0),
                }),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.make(new TextEncoder().encode(output)),
                stderr: Stream.empty,
                all: Stream.make(new TextEncoder().encode(output)),
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              });
            }),
          );
          const env = {
            SUDO_USER: "alice",
            ...(flavor === undefined ? {} : { T3CODE_APP_FLAVOR: flavor }),
          };
          return Command.runWith(browserCommand, { version: "0.0.0" })(["setup"]).pipe(
            Effect.as(probedDirs),
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.provideService(HostProcess.UserId, 0),
            Effect.provideService(HostProcess.Environment, env),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                Layer.fresh(TestConsole.layer),
                ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
              ),
            ),
          );
        };

        const r3Dirs = yield* runBrowserSetupUnderSudo("r3");
        assert.deepEqual(r3Dirs, ["/home/alice/.t3/tools/chrome-headless-shell"]);

        const stockDirs = yield* runBrowserSetupUnderSudo();
        assert.deepEqual(stockDirs, ["/home/alice/.t3/tools/chrome-headless-shell"]);
      }),
    );
  });

  it.layer(NodeServices.layer)("automatic port search", (it) => {
    it.effect(
      "starts automatic port search at R3's port (3774) in R3 mode and 3773 in stock mode",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-port-" });
          const probed: Array<number> = [];

          const probePort = (preferred: number) => {
            probed.push(preferred);
            return Effect.succeed(preferred);
          };

          const r3Web = yield* resolveConfigWithEnv({
            home,
            env: { T3CODE_APP_FLAVOR: "r3" },
            selectAutomaticPort: probePort,
          });
          assert.equal(r3Web.port, DEFAULT_PORT + 1);

          const botsAlias = yield* resolveConfigWithEnv({
            home,
            env: { T3CODE_APP_FLAVOR: "bots" },
            selectAutomaticPort: probePort,
          });
          assert.equal(botsAlias.port, DEFAULT_PORT + 1);

          const r3Desktop = yield* resolveConfigWithEnv({
            home,
            flags: { mode: Option.some("desktop") },
            env: { T3CODE_APP_FLAVOR: "r3" },
            selectAutomaticPort: probePort,
          });
          assert.equal(r3Desktop.port, DEFAULT_PORT + 1);

          const stockWeb = yield* resolveConfigWithEnv({
            home,
            selectAutomaticPort: probePort,
          });
          assert.equal(stockWeb.port, DEFAULT_PORT);

          assert.deepEqual(probed, [DEFAULT_PORT + 1, DEFAULT_PORT + 1, DEFAULT_PORT]);
        }).pipe(Effect.scoped),
    );
  });
});
