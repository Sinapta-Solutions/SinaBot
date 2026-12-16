import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";

const serverExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  backendConfig: Effect.succeed({
    port: 3774,
    bindHost: "127.0.0.1",
    httpBaseUrl: new URL("http://127.0.0.1:3774"),
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  }),
} as DesktopServerExposure.DesktopServerExposure["Service"]);

/** The local backend's start config for a packaged app started with `env`. */
const primaryStartConfig = (home: string, env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
    return yield* configuration.resolvePrimary;
  }).pipe(
    Effect.provide(
      DesktopBackendConfiguration.layer.pipe(
        Layer.provide(
          Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
            installIntoProcess: Effect.succeed(true),
            awaitDiscovery: Effect.succeed(true),
            awaitUserShellDiscovery: Effect.succeed(true),
            discoveryFinished: Effect.succeed(true),
            updates: Stream.empty,
          }),
        ),
        Layer.provide(DesktopState.layer),
        Layer.provideMerge(serverExposure),
        Layer.provideMerge(DesktopAppSettings.layerTest()),
        Layer.provideMerge(DesktopWslEnvironment.layerTest()),
        Layer.provideMerge(DesktopWslServerTree.layerTest()),
        Layer.provideMerge(
          DesktopEnvironment.layer({
            dirname: "/repo/apps/desktop/src",
            homeDirectory: home,
            platform: "darwin",
            processArch: "arm64",
            appVersion: "1.2.3-nightly.20261127.5.r3.1",
            appPath: "/repo",
            isPackaged: true,
            resourcesPath: "/missing/resources",
            runningUnderArm64Translation: false,
          }).pipe(
            Layer.provide(
              Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, DesktopConfig.layerTest(env)),
            ),
          ),
        ),
      ),
    ),
    Effect.provideService(HostProcess.Environment, { ...env }),
  );

describe("R3's backend home", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("start config", (it) => {
    it.effect("runs R3's server on T3 Code's home, exactly as official T3 Code does", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-backend-home-" });
        const t3Home = path.join(home, ".t3");

        for (const flavor of [{ T3CODE_APP_FLAVOR: "r3" }, {}]) {
          const config = yield* primaryStartConfig(home, flavor);
          assert.notProperty(config.env, "T3CODE_HOME");
          assert.equal(config.bootstrap.t3Home, t3Home);

          const inherited = yield* primaryStartConfig(home, { ...flavor, T3CODE_HOME: t3Home });
          assert.notProperty(inherited.env, "T3CODE_HOME");
          assert.equal(inherited.bootstrap.t3Home, t3Home);

          const custom = path.join(home, "elsewhere");
          const customConfig = yield* primaryStartConfig(home, { ...flavor, T3CODE_HOME: custom });
          assert.equal(customConfig.bootstrap.t3Home, custom);
        }
      }).pipe(Effect.scoped),
    );
  });
});
