import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const {
  appendSwitchMock,
  getSwitchValueMock,
  hasSwitchMock,
  registerSchemesMock,
  setDesktopNameMock,
  mkdirSyncMock,
  writeFileSyncMock,
  copyFileSyncMock,
  execFileSyncMock,
  readFileSyncMock,
  symlinkSyncMock,
} = vi.hoisted(() => ({
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn(),
  hasSwitchMock: vi.fn(),
  registerSchemesMock: vi.fn(),
  setDesktopNameMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  copyFileSyncMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  symlinkSyncMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    isPackaged: true,
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: appendSwitchMock,
      getSwitchValue: getSwitchValueMock,
      hasSwitch: hasSwitchMock,
    },
  },
  protocol: {
    registerSchemesAsPrivileged: registerSchemesMock,
  },
}));

vi.mock("node:fs", () => ({
  readFileSync: readFileSyncMock,
  existsSync: () => false,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  copyFileSync: copyFileSyncMock,
  symlinkSync: symlinkSyncMock,
}));

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

describe("DesktopPreReadyPlatform", () => {
  beforeEach(() => {
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset();
    hasSwitchMock.mockReset();
    registerSchemesMock.mockReset();
    setDesktopNameMock.mockReset();
    mkdirSyncMock.mockReset();
    writeFileSyncMock.mockReset();
    copyFileSyncMock.mockReset();
    execFileSyncMock.mockReset();
    readFileSyncMock.mockReset().mockReturnValue("{}");
    symlinkSyncMock.mockReset();
  });

  it.effect.each([
    { appFlavor: undefined, t3Home: undefined, xdgHome: undefined, label: "default R3 home" },
    { appFlavor: undefined, t3Home: undefined, xdgHome: "/data", label: "custom XDG data home" },
    {
      appFlavor: undefined,
      t3Home: "/home/alice/.t3",
      xdgHome: undefined,
      label: "T3CODE_HOME inherited official T3 home",
    },
    {
      appFlavor: "",
      t3Home: "/home/alice/.t3",
      xdgHome: undefined,
      label: "empty T3CODE_APP_FLAVOR with inherited T3CODE_HOME",
    },
    {
      appFlavor: "   ",
      t3Home: "/home/alice/.t3",
      xdgHome: undefined,
      label: "whitespace T3CODE_APP_FLAVOR with inherited T3CODE_HOME",
    },
  ])(
    "packaged R3 Linux scaling uses the configured home ($label)",
    ({ appFlavor, t3Home, xdgHome }) => {
      vi.stubEnv("T3CODE_APP_FLAVOR", appFlavor);
      vi.stubEnv("T3CODE_HOME", t3Home);
      vi.stubEnv("XDG_DATA_HOME", xdgHome);
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      const packagedManifestPath = "/tmp/.mount_T3/resources/app.asar/package.json";
      const scalePath = `${t3Home ?? `${xdgHome ?? "/home/alice/.local/share"}/r3code/server`}/userdata/linux-device-scale-factor`;
      const files = new Map<string, string>([
        [packagedManifestPath, JSON.stringify({ t3codeAppFlavor: "r3" })],
        [scalePath, "2"],
      ]);
      const reads: Array<string> = [];
      const writes: Array<string> = [];
      const commandLine = new Map<string, string>();
      readFileSyncMock.mockImplementation((path: string) => {
        reads.push(path);
        const contents = files.get(path);
        if (contents === undefined) throw new Error("ENOENT");
        return contents;
      });
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        writes.push(path);
        files.set(path, String(contents));
      });
      hasSwitchMock.mockImplementation((name: string) => commandLine.has(name));
      getSwitchValueMock.mockImplementation((name: string) => commandLine.get(name) ?? "");
      appendSwitchMock.mockImplementation((name: string, value: string) => {
        commandLine.set(name, value);
      });

      const provideEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provide(DesktopConfig.layerTest({})),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.HomeDirectory, "/home/alice"),
        );

      return Effect.gen(function* () {
        // Packaged R3 restores the scale from its configured data home.
        yield* provideEnv(DesktopPreReadyPlatform.make);
        assert.equal(commandLine.get("force-device-scale-factor"), "2");
        assert.equal(
          reads.filter((path) => path === packagedManifestPath).length,
          1,
          "packaged manifest should be read once per startup",
        );

        // An explicit scale is saved there too.
        commandLine.set("force-device-scale-factor", "1.5");
        yield* provideEnv(DesktopPreReadyPlatform.make);
        assert.equal(files.get(scalePath), "1.5");
        assert.isFalse(writes.some((path) => path.startsWith("/home/alice/.r3-code/")));
        if (!t3Home) assert.isFalse(writes.some((path) => path.startsWith("/home/alice/.t3/")));

        commandLine.clear();
        yield* provideEnv(DesktopPreReadyPlatform.make);
        assert.equal(commandLine.get("force-device-scale-factor"), "1.5");
      }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );

  it.effect.each([
    { previousEntry: undefined, label: "missing" },
    { previousEntry: 'Exec="/Applications/deleted-previous.AppImage" %U', label: "stale" },
  ])("prepares a $label Linux desktop entry before startup yields", ({ previousEntry }) => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    let desktopName = "t3code.desktop";
    let desktopEntry = previousEntry;
    let iconInstalled = false;
    let handler: string | undefined;
    const iconSource = "/tmp/.mount_T3/resources/app.asar/apps/desktop/prod-resources/icon.png";
    const iconPath = "/xdg/icons/com.t3tools.T3Code.desktop.png";
    const iconBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    readFileSyncMock.mockImplementation((path: string) => {
      if (path === iconSource) return iconBytes;
      return "{}";
    });
    setDesktopNameMock.mockImplementation((name: string) => {
      desktopName = name;
    });
    writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
      if (path === "/xdg/applications/com.t3tools.T3Code.desktop") desktopEntry = String(contents);
      if (path === "/xdg/com.t3tools.T3Code/open-url") handler = String(contents);
      if (path === iconPath) iconInstalled = Buffer.compare(Buffer.from(contents), iconBytes) === 0;
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const portalIdentity = Promise.resolve().then(() => ({
          desktopName,
          desktopEntry,
          iconInstalled,
          handler,
        }));
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(
              DesktopConfig.layerTest({
                XDG_DATA_HOME: "/xdg",
                APPIMAGE: "/Applications/current.AppImage",
                T3CODE_HOME: " /home/alice/.t3-desktop ",
              }),
            ),
          ),
        );
        const identity = yield* Effect.promise(() => portalIdentity);
        assert.equal(identity.desktopName, "com.t3tools.T3Code.desktop");
        assert.include(identity.desktopEntry ?? "", "Exec=/xdg/com.t3tools.T3Code/open-url %U");
        assert.include(identity.handler ?? "", "app='/Applications/current.AppImage'");
        assert.include(identity.handler ?? "", "T3CODE_HOME='/home/alice/.t3-desktop'");
        assert.include(identity.desktopEntry ?? "", "Name=T3 Code (Beta)");
        assert.include(identity.desktopEntry ?? "", "MimeType=x-scheme-handler/t3code;");
        assert.include(
          identity.desktopEntry ?? "",
          "Icon=/xdg/icons/com.t3tools.T3Code.desktop.png",
        );
        assert.equal(
          copyFileSyncMock.mock.calls.length,
          0,
          "icon must not be copied out of the app bundle",
        );
        assert.isTrue(identity.iconInstalled, "icon must be written from the bundled bytes");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect.each([{ relaunchedByUpdater: "true", restored: true }])(
    "restores the versioned AppImage path an update removed (updater relaunch: $relaunchedByUpdater)",
    ({ relaunchedByUpdater, restored }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const entryPath = "/xdg/applications/com.t3tools.T3Code.desktop";
      const files = new Map([[entryPath, "Exec=/Applications/T3-Code-0.1.8-x86_64.AppImage %U\n"]]);
      readFileSyncMock.mockImplementation((path: string) => files.get(path) ?? "{}");
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        files.set(path, String(contents));
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              Layer.provide(
                DesktopConfig.layerTest({
                  XDG_DATA_HOME: "/xdg",
                  APPIMAGE: "/Applications/T3-Code-x86_64.AppImage",
                  APPIMAGE_SILENT_INSTALL: relaunchedByUpdater,
                }),
              ),
            ),
          );
          assert.deepEqual(
            symlinkSyncMock.mock.calls,
            restored
              ? [["T3-Code-x86_64.AppImage", "/Applications/T3-Code-0.1.8-x86_64.AppImage"]]
              : [],
          );
          assert.include(
            files.get("/xdg/com.t3tools.T3Code/open-url"),
            "app='/Applications/T3-Code-x86_64.AppImage'",
          );
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );
});
