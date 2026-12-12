// oxlint-disable effecttsgo/node-builtin-import -- Derives electron-builder's NSIS GUIDs the way it does.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { r3ReleaseFeed } from "@t3tools/shared/r3ReleaseFeed";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { createBuildConfig } from "../build-desktop-artifact.ts";
import { planR3Release } from "./model.ts";
import { checkR3WindowsFeed, uninstallerPath, windowsOutputProblem } from "./windows.ts";
import { R3_WINDOWS_NSIS_GUID, T3_WINDOWS_NSIS_GUID } from "./windowsIdentity.ts";

const plan = planR3Release("v0.1.14-nightly.20261127.5359.r3.1")!;

/** RFC 4122 UUID v5, which electron-builder derives an NSIS GUID with from the appId. */
const uuidV5 = (name: string, namespace: string) => {
  const hash = NodeCrypto.createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name)
    .digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const ELECTRON_BUILDER_NAMESPACE = "50e065bc-3134-11e6-9bab-38c9862bdaf3";

const windowsConfig = (flavor: "r3" | "standard", version = plan.version) =>
  createBuildConfig(
    "win",
    "nsis",
    version,
    false,
    false,
    undefined,
    undefined,
    false,
    "x64",
    flavor,
  );

describe("R3 Windows installer identity", () => {
  it("pins the GUIDs electron-builder derives from each app's id", () => {
    assert.equal(uuidV5("com.rohit3a.r3code", ELECTRON_BUILDER_NAMESPACE), R3_WINDOWS_NSIS_GUID);
    assert.equal(uuidV5("com.t3tools.t3code", ELECTRON_BUILDER_NAMESPACE), T3_WINDOWS_NSIS_GUID);
    assert.notEqual(R3_WINDOWS_NSIS_GUID, T3_WINDOWS_NSIS_GUID);
  });

  it.effect("installs into its own folder under its own name, on R3's own feed", () =>
    Effect.gen(function* () {
      const r3 = yield* windowsConfig("r3");
      assert.equal(r3.appId, "com.rohit3a.r3code");
      assert.equal(r3.productName, "R3 Code");
      assert.equal(r3.artifactName, "R3-Code-${version}-${arch}.${ext}");
      // The per-user NSIS folder, `Programs\<name>`, and the updater cache come from the name.
      assert.deepEqual(r3.extraMetadata, { name: "r3code" });
      assert.deepEqual(r3.nsis, {
        differentialPackage: true,
        include: "apps/desktop/resources/installer.nsh",
        guid: R3_WINDOWS_NSIS_GUID,
      });
      assert.deepEqual(r3.publish, [r3ReleaseFeed("nightly")]);
      // Unsigned: app-update.yml pins no publisher, so electron-updater accepts R3's installers.
      assert.isFalse((r3.win as { verifyUpdateCodeSignature?: boolean }).verifyUpdateCodeSignature);
      assert.isNull(r3.afterPack);
      assert.notInclude(JSON.stringify(r3), "t3code://");
      assert.notInclude(JSON.stringify(r3), "pingdotgg");
      // A build at an upstream version is a local build with no feed at all.
      assert.isNull((yield* windowsConfig("r3", "1.2.3")).publish);

      const official = yield* windowsConfig("standard", "1.2.3");
      assert.equal(official.appId, "com.t3tools.t3code");
      assert.isUndefined(official.extraMetadata);
      assert.notProperty(official.nsis as object, "guid");
      assert.notProperty(official.win as object, "verifyUpdateCodeSignature");
      assert.match(String(official.afterPack), /prepare-server-compile-cache\.cjs$/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("accepts exactly the planned installer, its blockmap and its channel file", () => {
    const installer = plan.windowsInstaller;
    assert.equal(installer, "R3-Code-0.1.14-nightly.20261127.5359.r3.1-x64.exe");
    assert.equal(plan.windowsMetadata, "nightly.yml");
    const set = [installer, `${installer}.blockmap`, "nightly.yml"];
    assert.isUndefined(
      windowsOutputProblem([...set, "builder-debug.yml", "builder-effective-config.yaml"], plan),
    );
    assert.match(windowsOutputProblem([], plan) ?? "", /x64\.exe is missing/);
    assert.match(
      windowsOutputProblem([installer, "nightly.yml"], plan) ?? "",
      /blockmap is missing/,
    );
    assert.match(
      windowsOutputProblem([installer, `${installer}.blockmap`], plan) ?? "",
      /nightly\.yml is missing/,
    );
    for (const stray of ["latest.yml", "T3-Code-0.1.14-x64.exe", "T3-Code-0.1.14-x64.exe.blockmap"])
      assert.match(windowsOutputProblem([...set, stray], plan) ?? "", /not part of the planned/);
  });

  it.effect("resolves the planned installer from the packaged R3 feed, and nothing else", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const output = yield* fs.makeTempDirectoryScoped({ prefix: "r3-windows-feed-" });
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "r3-windows-scratch-" });
        const installer = Buffer.from("R3 Code installer");
        yield* fs.writeFile(path.join(output, plan.windowsInstaller), installer);
        const sha512 = NodeCrypto.createHash("sha512").update(installer).digest("base64");
        const channelFile = (size: number) =>
          `version: ${plan.version}\nfiles:\n  - url: ${plan.windowsInstaller}\n    sha512: ${sha512}\n    size: ${size}\npath: ${plan.windowsInstaller}\nsha512: ${sha512}\nreleaseDate: '2026-12-04T00:00:00.000Z'\n`;
        yield* fs.writeFileString(path.join(output, "nightly.yml"), channelFile(installer.length));
        const r3Feed =
          "provider: github\nowner: Sinapta-Solutions\nrepo: r3-code\nchannel: nightly\nreleaseType: prerelease\nupdaterCacheDirName: r3code-updater\n";
        const results = (feed: string | undefined) =>
          checkR3WindowsFeed({ feed, output, plan, scratch }).pipe(
            Effect.map((checks) => Object.fromEntries(checks.map((check) => [check.name, check]))),
          );

        const packaged = yield* results(r3Feed);
        assert.isTrue(packaged["packaged feed is R3's own"]?.ok);
        const resolved = packaged["update check resolves the R3 channel file"];
        assert.isTrue(resolved?.ok, resolved?.detail);
        assert.include(
          resolved?.detail ?? "",
          `https://github.com/Sinapta-Solutions/r3-code/releases/download/${plan.tag}/nightly.yml`,
        );

        // No feed, T3 Code's feed, or a pinned publisher never passes.
        assert.isFalse((yield* results(undefined))["packaged feed is R3's own"]?.ok);
        const official = yield* results(
          "provider: github\nowner: pingdotgg\nrepo: t3code\nchannel: nightly\nupdaterCacheDirName: r3code-updater\n",
        );
        assert.isFalse(official["packaged feed is R3's own"]?.ok);
        assert.isFalse(official["update check resolves the R3 channel file"]?.ok);
        const pinned = yield* results(`${r3Feed}publisherName:\n  - T3 Tools Inc.\n`);
        assert.isFalse(pinned["packaged feed is R3's own"]?.ok);
        assert.isFalse(
          (yield* results(r3Feed.replace("channel: nightly", "channel: latest")))[
            "packaged feed is R3's own"
          ]?.ok,
        );

        // A channel file that misstates the installer, or none at all, is no update.
        yield* fs.writeFileString(path.join(output, "nightly.yml"), channelFile(1));
        assert.isFalse((yield* results(r3Feed))["update check resolves the R3 channel file"]?.ok);
        yield* fs.remove(path.join(output, "nightly.yml"));
        const missing = (yield* results(r3Feed))["update check resolves the R3 channel file"];
        assert.isFalse(missing?.ok);
        assert.include(missing?.detail ?? "", "nightly.yml");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("finds the uninstaller an NSIS uninstall entry runs", () => {
    assert.equal(
      uninstallerPath(
        '"C:\\Users\\a\\AppData\\Local\\Programs\\r3code\\Uninstall R3 Code.exe" /currentuser',
      ),
      "C:\\Users\\a\\AppData\\Local\\Programs\\r3code\\Uninstall R3 Code.exe",
    );
    assert.isUndefined(uninstallerPath("C:\\unquoted.exe"));
  });
});
