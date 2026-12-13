import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, it } from "@effect/vitest";

import * as DevAppCleanup from "./dev-app-cleanup.ts";

import { resolveElectronLauncherFlavor } from "./electron-launcher.mjs";

it("keeps the legacy bots flavor as an R3 alias", () => {
  assert.equal(resolveElectronLauncherFlavor("r3"), "r3");
  assert.equal(resolveElectronLauncherFlavor("bots"), "r3");
  assert.equal(resolveElectronLauncherFlavor("standard"), "standard");
});

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
async function runDevElectronStartup({ desktopDir = "/repo/apps/desktop", spawn, ...context }) {
  const source = NodeFS.readFileSync(new URL("./dev-electron.mjs", import.meta.url), "utf8");
  await NodeVM.runInNewContext(
    `(async () => { ${source.replace(/^import\s[\s\S]*?;\n/gm, "")} })()`,
    {
      NodeChildProcess: {
        execFileSync: () => undefined,
        spawnSync: () => {
          throw new Error("Unexpected direct process cleanup.");
        },
        spawn: spawn ?? (() => new NodeEvents.EventEmitter()),
      },
      NodeFS: { watch: () => ({ close: () => undefined }) },
      NodeOS: { platform: () => "linux" },
      NodePath,
      desktopDir,
      resolveDevProtocolClient: () => null,
      resolveElectronLaunchCommand: (args) => ({ electronPath: "electron", args }),
      waitForResources: async () => undefined,
      URL,
      ...makeFakeClock(),
      process: {
        env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
        execPath: "node",
        ppid: 1,
        once: () => undefined,
      },
      ...context,
    },
  );
}

async function startupCleanupRoot(desktopDir) {
  const cleanedRoots = [];
  const cleanup = {
    ...DevAppCleanup,
    terminateDevApps: (root) => {
      cleanedRoots.push(root);
      return Promise.resolve();
    },
    runDevAppCleanup: (effect) => effect,
  };
  await runDevElectronStartup({ desktopDir, DevAppCleanup: cleanup });
  assert.deepEqual(cleanedRoots, [desktopDir]);
}

function makeFakeClock() {
  let now = 0;
  let timers = [];
  const schedule = (callback, delay, repeat) => {
    const timer = { callback, due: now + (delay ?? 0), repeat: repeat ? (delay ?? 0) : null };
    timer.handle = { unref: () => timer.handle, ref: () => timer.handle };
    timers.push(timer);
    return timer.handle;
  };
  const clear = (handle) => {
    timers = timers.filter((timer) => timer.handle !== handle);
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 50; index += 1) await Promise.resolve();
  };
  return {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: clear,
    clearInterval: clear,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flushMicrotasks();
        const next = timers
          .filter((timer) => timer.due <= end)
          .toSorted((a, b) => a.due - b.due)[0];
        if (!next) break;
        now = next.due;
        if (next.repeat === null) clear(next.handle);
        else next.due = now + Math.max(next.repeat, 1);
        next.callback();
      }
      now = end;
      await flushMicrotasks();
    },
  };
}
it.each([
  "/tmp/t3-feature.one/apps/desktop",
  "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
])("startup delegates cleanup for its checkout: %s", async (desktopDir) => {
  await startupCleanupRoot(desktopDir);
});

it.effect.each([
  "/tmp/t3-feature.one/apps/desktop",
  "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
])("dev cleanup matches only the literal root argument: %s", (desktopDir) =>
  Effect.gen(function* () {
    const commands = [];
    let pgrepCalls = 0;
    const spawner = {
      lines: (childProcess) => {
        const command = childProcess.command;
        const args = childProcess.args;
        commands.push({ command, args });
        assert.equal(command, "pgrep");
        return Effect.succeed(pgrepCalls++ === 0 ? ["123"] : []);
      },
      exitCode: (childProcess) => {
        const command = childProcess.command;
        const args = childProcess.args;
        commands.push({ command, args });
        assert.equal(command, "pkill");
        return Effect.succeed(ChildProcessSpawner.ExitCode(0));
      },
    };
    yield* DevAppCleanup.terminateDevApps(desktopDir).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    const pattern = DevAppCleanup.devAppPattern(desktopDir);
    assert.deepEqual(commands, [
      { command: "pgrep", args: ["-f", "--", pattern] },
      { command: "pkill", args: ["-TERM", "-f", "--", pattern] },
      { command: "pgrep", args: ["-f", "--", pattern] },
    ]);
    const flag = `--t3code-dev-root=${desktopDir}`;
    const argvCases = [
      [flag, true],
      [`${flag} main.cjs`, true],
      [flag.replace(".one", "Xone"), false],
      [`${flag}-two`, false],
      [`prefix${flag}`, false],
      [`--t3code-dev-root=/other${desktopDir}`, false],
    ];
    for (const [argv, expected] of argvCases) {
      assert.equal(new RegExp(pattern).test(argv), expected, argv);
    }
  }),
);
