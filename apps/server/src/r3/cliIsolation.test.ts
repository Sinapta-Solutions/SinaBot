// @effect-diagnostics nodeBuiltinImport:off -- Symlink and desktop IPC socket regression fixtures use real filesystem and socket handles.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it, vi } from "@effect/vitest";
import type { DesktopAppActivationRequest } from "@t3tools/contracts";
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import { ChildProcessSpawner } from "effect/process";

import { makeCli } from "../binCli.ts";
import { browserCommand } from "../cli/browser.ts";
import { resolveServerConfig, type CliServerFlags } from "../cli/config.ts";
import { DEFAULT_PORT } from "../config.ts";
import * as serviceLauncher from "../serviceLauncher.ts";

const REFUSAL_PREFIX = "Refusing to use official T3 Code data directory";

const assertOfficialHomeRefusal = (result: Result.Result<unknown, unknown>, label: string) => {
  assert.isTrue(
    Result.isFailure(result) &&
      CliError.isCliError(result.failure) &&
      result.failure.message.includes(REFUSAL_PREFIX),
    `${label} (got: ${Result.isFailure(result) ? String(result.failure) : "success"})`,
  );
};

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

const startFakeDesktop = Effect.fn(function* (baseDir: string) {
  const platform = yield* HostProcess.Platform;
  const userId = yield* HostProcess.UserId;
  const target = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(baseDir, "userdata"),
    platform,
    tempDir: NodeOS.tmpdir(),
    userId,
    joinPath: NodePath.join,
  });
  return yield* Effect.acquireRelease(
    Effect.promise(async () => {
      if (target.directory !== null) {
        await NodeFSP.mkdir(target.directory, { recursive: true, mode: 0o700 });
        await NodeFSP.unlink(target.address).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      const received: DesktopAppActivationRequest[] = [];
      const server = NodeNet.createServer((socket) => {
        socket.setEncoding("utf8");
        let buffer = "";
        socket.on("data", (chunk) => {
          buffer += chunk;
          const newline = buffer.indexOf("\n");
          if (newline === -1) return;
          const request = JSON.parse(buffer.slice(0, newline)) as DesktopAppActivationRequest;
          received.push(request);
          socket.end(
            `${JSON.stringify({
              version: 1,
              requestId: request.requestId,
              ok: true,
              projectId: "project-1",
              threadId: "thread-1",
            })}\n`,
          );
        });
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(target.address, resolve);
      });
      return { server, received, target };
    }),
    ({ server, target: ownedTarget }) =>
      Effect.promise(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        if (ownedTarget.directory !== null) {
          await NodeFSP.unlink(ownedTarget.address).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        }
      }),
  );
});

describe("R3 server CLI isolation", () => {
  it.layer(NodeServices.layer)("official T3 home guard", (it) => {
    it.effect(
      "refuses official T3 homes, variants, subfolders, ~, and symlinks in R3 mode while allowing worktrees",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-home-" });
          const officialT3 = path.join(home, ".t3");
          const officialNightly = path.join(home, ".t3-nightly");
          const worktreeDir = path.join(officialNightly, "worktrees", "r3code", "branch");
          const worktreeStateDir = path.join(worktreeDir, ".t3");
          yield* fs.makeDirectory(officialT3, { recursive: true });
          yield* fs.makeDirectory(officialNightly, { recursive: true });
          yield* fs.makeDirectory(worktreeDir, { recursive: true });
          yield* fs.symlink(officialT3, path.join(home, "t3-link"));
          yield* fs.symlink(officialNightly, path.join(home, "nightly-link"));
          yield* fs.symlink(path.join(home, ".t3-dev"), path.join(home, "dangling-dev-link"));
          yield* fs.symlink(path.join(officialT3, "userdata"), path.join(worktreeDir, "evil-link"));
          yield* fs.symlink(officialNightly, path.join(worktreeDir, "nightly-escape"));

          const forbidden = [
            "~/.t3",
            "~\\.t3",
            "~/.t3/userdata",
            "~/.t3/worktrees",
            "~/.t3/worktrees/r3code",
            "~/.t3-nightly",
            "~/.t3-nightly/userdata",
            "~/.t3-dev",
            "~/.t3-dev/sub",
            officialT3,
            `${home}/./.t3`,
            `${home}/other/../.t3-nightly`,
            path.join(home, "t3-link"),
            path.join(home, "t3-link", "new-child"),
            path.join(home, "nightly-link", "userdata"),
            path.join(home, "dangling-dev-link"),
            path.join(home, "dangling-dev-link", "nested"),
            path.join(worktreeDir, "evil-link"),
            path.join(worktreeDir, "nightly-escape"),
          ];

          for (const candidate of forbidden) {
            const viaFlag = yield* resolveConfigWithEnv({
              home,
              flags: { baseDir: Option.some(candidate) },
              env: { T3CODE_APP_FLAVOR: "r3" },
              prepareDirectories: true,
              selectAutomaticPort: () => Effect.succeed(3774),
            }).pipe(Effect.result);
            assertOfficialHomeRefusal(
              viaFlag,
              `expected --base-dir ${candidate} to be refused in R3 mode`,
            );

            const viaEnv = yield* resolveConfigWithEnv({
              home,
              env: { T3CODE_APP_FLAVOR: "r3", T3CODE_HOME: candidate },
              prepareDirectories: true,
              selectAutomaticPort: () => Effect.succeed(3774),
            }).pipe(Effect.result);
            assertOfficialHomeRefusal(
              viaEnv,
              `expected T3CODE_HOME=${candidate} to be refused in R3 mode`,
            );
          }

          // Refusal happens before directory preparation, so no userdata directory was created.
          assert.isFalse(yield* fs.exists(path.join(officialT3, "userdata")));
          assert.isFalse(yield* fs.exists(path.join(officialNightly, "userdata")));
          assert.isFalse(yield* fs.exists(path.join(home, ".t3-dev")));

          // Linked git worktree checkouts under <officialHome>/worktrees/<project>/<worktree>/... stay allowed.
          const allowedViaFlag = yield* resolveConfigWithEnv({
            home,
            flags: { baseDir: Option.some(worktreeStateDir) },
            env: { T3CODE_APP_FLAVOR: "r3" },
            selectAutomaticPort: () => Effect.succeed(3774),
          });
          assert.equal(allowedViaFlag.baseDir, worktreeStateDir);

          const allowedViaEnv = yield* resolveConfigWithEnv({
            home,
            env: { T3CODE_APP_FLAVOR: "r3", T3CODE_HOME: worktreeStateDir },
            selectAutomaticPort: () => Effect.succeed(3774),
          });
          assert.equal(allowedViaEnv.baseDir, worktreeStateDir);
        }).pipe(Effect.scoped),
    );

    it.effect("defaults R3 to ~/.r3-code and leaves stock T3 Code unchanged", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-default-" });

        const r3Default = yield* resolveConfigWithEnv({
          home,
          env: { T3CODE_APP_FLAVOR: "r3" },
          selectAutomaticPort: () => Effect.succeed(3774),
        });
        assert.equal(r3Default.baseDir, path.join(home, ".r3-code"));

        const r3Custom = yield* resolveConfigWithEnv({
          home,
          flags: { baseDir: Option.some(path.join(home, ".t3-other")) },
          env: { T3CODE_APP_FLAVOR: "r3" },
          selectAutomaticPort: () => Effect.succeed(3774),
        });
        assert.equal(r3Custom.baseDir, path.join(home, ".t3-other"));

        const stockDefault = yield* resolveConfigWithEnv({
          home,
          selectAutomaticPort: () => Effect.succeed(3773),
        });
        assert.equal(stockDefault.baseDir, path.join(home, ".t3"));

        const stockExplicit = yield* resolveConfigWithEnv({
          home,
          flags: { baseDir: Option.some("~/.t3-nightly") },
          env: { T3CODE_APP_FLAVOR: "standard" },
          selectAutomaticPort: () => Effect.succeed(3773),
        });
        assert.equal(stockExplicit.baseDir, path.join(home, ".t3-nightly"));
      }).pipe(Effect.scoped),
    );

    it.effect("refuses t3 app --base-dir ~/.t3 and official T3CODE_HOME in R3 mode", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-app-" });
        const officialT3 = path.join(home, ".t3");
        const workspace = path.join(home, "project");
        yield* fs.makeDirectory(officialT3, { recursive: true });
        yield* fs.makeDirectory(workspace, { recursive: true });
        yield* fs.symlink(officialT3, path.join(home, "t3-link"));

        const desktop = yield* startFakeDesktop(officialT3);

        const runApp = (args: ReadonlyArray<string>, env: Record<string, string>) =>
          Command.runWith(makeCli(), { version: "0.0.0" })(["app", ...args]).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                NetService.layer,
                ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
              ),
            ),
            Effect.provideService(HostProcess.HomeDirectory, home),
            Effect.provideService(HostProcess.WorkingDirectory, workspace),
          );

        const byFlag = yield* runApp(["--base-dir", "~/.t3", workspace], {
          T3CODE_APP_FLAVOR: "r3",
        }).pipe(Effect.result);
        assertOfficialHomeRefusal(byFlag, "expected t3 app --base-dir ~/.t3 to be refused");

        const bySymlink = yield* runApp(["--base-dir", path.join(home, "t3-link"), workspace], {
          T3CODE_APP_FLAVOR: "r3",
        }).pipe(Effect.result);
        assertOfficialHomeRefusal(bySymlink, "expected t3 app symlink --base-dir to be refused");

        const byEnv = yield* runApp([workspace], {
          T3CODE_APP_FLAVOR: "r3",
          T3CODE_HOME: "~/.t3",
        }).pipe(Effect.result);
        assertOfficialHomeRefusal(byEnv, "expected t3 app T3CODE_HOME=~/.t3 to be refused");

        assert.equal(desktop.received.length, 0);

        // Stock T3 Code still reaches the official desktop socket.
        yield* runApp(["--base-dir", "~/.t3", workspace], {});
        assert.equal(desktop.received.length, 1);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "probes SUDO_USER's ~/.r3-code in browser setup under R3 mode and ~/.t3 in stock mode",
      () =>
        Effect.gen(function* () {
          const runBrowserSetupUnderSudo = (flavor?: string) => {
            const probedDirs: Array<string> = [];
            const fileSystem = FileSystem.makeNoop({
              exists: () => Effect.succeed(false),
              readFileString: () => Effect.succeed("0\n"),
              readDirectory: (dir) =>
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
          assert.deepEqual(r3Dirs, ["/home/alice/.r3-code/tools/chrome-headless-shell"]);

          const stockDirs = yield* runBrowserSetupUnderSudo();
          assert.deepEqual(stockDirs, ["/home/alice/.t3/tools/chrome-headless-shell"]);
        }),
    );

    it.effect("refuses official T3 homes in standalone serviceLauncher.main in R3 mode", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-launcher-" });
        const officialT3 = path.join(home, ".t3");
        const worktreeDir = path.join(officialT3, "worktrees", "r3code", "branch");
        yield* fs.makeDirectory(officialT3, { recursive: true });
        yield* fs.makeDirectory(worktreeDir, { recursive: true });
        yield* fs.symlink(officialT3, path.join(home, "t3-link"));
        yield* fs.symlink(path.join(officialT3, "userdata"), path.join(worktreeDir, "evil-link"));

        const existingDirLogFile = path.join(home, "launcher.log");
        const missingDirLogFile = path.join(home, "missing-dir", "launcher.log");

        yield* Effect.promise(async () => {
          vi.stubEnv("HOME", home);
          vi.stubEnv("USERPROFILE", home);
          vi.stubEnv("T3CODE_APP_FLAVOR", "r3");
          try {
            const cases: ReadonlyArray<{
              readonly label: string;
              readonly options: serviceLauncher.LauncherOptions;
              readonly t3Home?: string;
            }> = [
              { label: "~/.t3", options: { baseDir: "~/.t3", logFile: missingDirLogFile } },
              {
                label: "~/.t3-nightly",
                options: { baseDir: "~/.t3-nightly", logFile: missingDirLogFile },
              },
              {
                label: "t3-link",
                options: { baseDir: path.join(home, "t3-link"), logFile: existingDirLogFile },
              },
              {
                label: "worktree evil-link",
                options: {
                  baseDir: path.join(worktreeDir, "evil-link"),
                  logFile: existingDirLogFile,
                },
              },
              {
                label: "T3CODE_HOME=~/.t3",
                options: { logFile: missingDirLogFile },
                t3Home: "~/.t3",
              },
            ];

            for (const testCase of cases) {
              if (testCase.t3Home !== undefined) {
                vi.stubEnv("T3CODE_HOME", testCase.t3Home);
              } else {
                vi.stubEnv("T3CODE_HOME", "");
              }
              let caught: unknown;
              try {
                await serviceLauncher.main(testCase.options);
              } catch (error) {
                caught = error;
              }
              assert.isTrue(
                caught instanceof Error && caught.message.includes(REFUSAL_PREFIX),
                `expected serviceLauncher.main(${testCase.label}) to refuse official T3 home, got: ${String(caught)}`,
              );
            }
          } finally {
            vi.unstubAllEnvs();
          }
        });

        assert.isFalse(yield* fs.exists(existingDirLogFile));
      }).pipe(Effect.scoped),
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
