import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { acceptsTrackSwitchRelease, desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { r3ReleaseFeed, readR3ReleaseFeed } from "@t3tools/shared/r3ReleaseFeed";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import { createBuildConfig, resolveDesktopUpdateChannel } from "./build-desktop-artifact.ts";
// @ts-expect-error electron-builder hooks are untyped CommonJS.
import { useR3UpdaterCache } from "./r3-after-pack.cjs";
import { missingDraftAssets } from "./r3-release/github.ts";
import { planR3Release, releaseAssetNames } from "./r3-release/model.ts";
import { runSignedBuilder, withAppleSigning, withoutAppleSigning } from "./r3-release/signing.ts";
import { matchesReadySource } from "./r3-release/source.ts";

const nightlyTag = "v0.1.14-nightly.20261127.5359.r3.1";
const stableTag = "v0.1.14-r3.2";
const nightly = planR3Release(nightlyTag)!;
const stable = planR3Release(stableTag)!;
const sourceCommit = "a".repeat(40);

describe("R3 release plan", () => {
  it("maps valid R3 revisions onto GitHub and packaged desktop channels", () => {
    assert.equal(nightly.upstreamTag, "v0.1.14-nightly.20261127.5359");
    assert.equal(nightly.channel, "nightly");
    assert.equal(nightly.metadata, "nightly-mac.yml");
    assert.isTrue(nightly.prerelease);
    assert.equal(desktopUpdateChannelOf(nightly.version), nightly.channel);
    assert.equal(stable.upstreamTag, "v0.1.14");
    assert.equal(stable.channel, "latest");
    assert.equal(stable.metadata, "latest-mac.yml");
    assert.isFalse(stable.prerelease);
    assert.equal(desktopUpdateChannelOf(stable.version), stable.channel);
    assert.isTrue(acceptsTrackSwitchRelease(stable.version, "latest", "0.1.14"));
    assert.isFalse(acceptsTrackSwitchRelease(stable.version, "latest", "0.1.14-r3.3"));
    assert.isBelow(compareSemverVersions(nightly.version, "0.1.14-nightly.20261127.5359.r3.2"), 0);
    assert.isBelow(compareSemverVersions(nightly.version, stable.version), 0);
    assert.isBelow(compareSemverVersions("0.1.14-r3.9", "0.1.14-r3.10"), 0);
    assert.deepEqual(releaseAssetNames(stable), [
      "R3-Code-0.1.14-r3.2-arm64.dmg",
      "R3-Code-0.1.14-r3.2-arm64.zip",
      "R3-Code-0.1.14-r3.2-arm64.zip.blockmap",
      "latest-mac.yml",
    ]);
    // electron-updater replaces an installed AppImage in place only when its name has no version.
    assert.deepEqual(releaseAssetNames(nightly, "linux"), [
      "R3-Code-Nightly-x86_64.AppImage",
      "nightly-linux.yml",
    ]);
    assert.deepEqual(releaseAssetNames(stable, "linux"), [
      "R3-Code-x86_64.AppImage",
      "latest-linux.yml",
    ]);
  });

  it.each([
    "v0.1.14",
    "v0.1.14-nightly.20261127.5359",
    "v0.1.14-preview.20261127.5359.r3.1",
    "v0.1.14-r3.0",
    "v0.1.14-r3.01",
    "v0.01.14-r3.1",
    "v0.1.14-nightly.20261127.01.r3.1",
    "0.1.14-r3.1",
    "v0.1.14-r3.1+metadata",
  ])("rejects %s", (tag) => assert.isUndefined(planR3Release(tag)));

  it.effect("bakes the feed into signed macOS release builds but not local ones", () =>
    Effect.gen(function* () {
      for (const plan of [nightly, stable]) {
        const config = yield* createBuildConfig(
          "mac",
          "dmg",
          plan.version,
          true,
          false,
          undefined,
          undefined,
          false,
          "arm64",
          "r3",
        );
        assert.deepEqual(config.publish, [
          {
            provider: "github",
            owner: "Sinapta-Solutions",
            repo: "r3-code",
            channel: plan.channel,
            releaseType: plan.prerelease ? "prerelease" : "release",
            updaterCacheDirName: "r3code-updater",
          },
        ]);
        assert.include(config.mac, { forceCodeSigning: true, notarize: true });
        assert.match(String(config.afterPack), /scripts\/r3-after-pack\.cjs$/);
        assert.include(config.dmg, { sign: true, writeUpdateInfo: false });
        const local = yield* createBuildConfig(
          "mac",
          "dmg",
          plan.version,
          false,
          false,
          undefined,
          undefined,
          false,
          "arm64",
          "r3",
        );
        assert.isNull(local.publish);
        assert.include(local.mac, { identity: "-", notarize: false });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("bakes the R3 feed into Linux AppImages at a release version only", () =>
    Effect.gen(function* () {
      const linux = (version: string, flavor: "r3" | "standard") =>
        createBuildConfig(
          "linux",
          "AppImage",
          version,
          false,
          false,
          undefined,
          undefined,
          false,
          "x64",
          flavor,
        );
      for (const plan of [nightly, stable]) {
        const config = yield* linux(plan.version, "r3");
        assert.deepEqual(config.publish, [r3ReleaseFeed(plan.channel)]);
        assert.deepEqual(config.extraMetadata, { name: "r3code" });
        assert.deepEqual((config.linux as { target: unknown }).target, ["AppImage"]);
        const artifactName = (config.appImage as { artifactName: string }).artifactName
          .replace("${arch}", "x86_64")
          .replace("${ext}", "AppImage");
        assert.equal(artifactName, plan.appImage);
      }
      const local = yield* linux(nightly.upstreamTag.slice(1), "r3");
      assert.isNull(local.publish);
      assert.isUndefined(local.appImage);
      const official = yield* linux(nightly.upstreamTag.slice(1), "standard");
      assert.deepEqual((official.linux as { target: unknown }).target, ["AppImage", "deb"]);
      assert.isUndefined(official.extraMetadata);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("binds readiness to the exact source, upstream tag and dry run", () => {
    const worktree = "/tmp/sync";
    const status = {
      phase: "ready" as const,
      targetTag: nightly.upstreamTag,
      worktree,
      sourceCommit,
      dryRun: true,
      startedAt: "",
      updatedAt: "",
      backupPath: null,
      error: null,
      rolledBack: false,
    };
    assert.isTrue(matchesReadySource(status, worktree, sourceCommit, nightly));
    assert.isFalse(
      matchesReadySource({ ...status, phase: "conflicts" }, worktree, sourceCommit, nightly),
    );
    assert.isFalse(
      matchesReadySource({ ...status, dryRun: false }, worktree, sourceCommit, nightly),
    );
    assert.isFalse(matchesReadySource(status, "/tmp/other", sourceCommit, nightly));
    assert.isFalse(matchesReadySource(status, "b".repeat(40), sourceCommit, nightly));
    assert.isFalse(matchesReadySource(status, worktree, sourceCommit, stable));
  });

  it("allows completing a matching draft and rejects a changed GitHub asset", () => {
    const asset = { name: nightly.zip, size: 1, digest: `sha256:${"a".repeat(64)}` };
    const manifest = { tag: nightly.tag, sourceCommit, assets: [asset] };
    const draft = {
      tagName: nightly.tag,
      isDraft: true,
      isPrerelease: true,
      body: `<!-- r3-source: ${sourceCommit} -->`,
      url: "https://example.test/draft",
      assets: [],
    };
    assert.deepEqual(missingDraftAssets(draft, manifest, nightly), [asset]);
    assert.deepEqual(
      missingDraftAssets(
        { ...draft, assets: [{ ...asset, state: "uploaded" }] },
        manifest,
        nightly,
      ),
      [],
    );
    assert.throws(
      () =>
        missingDraftAssets(
          { ...draft, assets: [{ ...asset, size: 2, state: "uploaded" }] },
          manifest,
          nightly,
        ),
      /differs/,
    );
    assert.throws(
      () => missingDraftAssets({ ...draft, body: "changed" }, manifest, nightly),
      /different release metadata/,
    );
  });
});

describe("R3 signing credentials", () => {
  const env = {
    APPLE_CERTIFICATE: "fake-p12",
    APPLE_CERTIFICATE_PASSWORD: "fake-password",
    ASC_KEY_ID: "fake-key-id",
    ASC_ISSUER_ID: "fake-issuer",
    ASC_PRIVATE_KEY: "fake-p8-contents\n",
    GH_TOKEN: "fake-github-token",
  };

  it.effect("uses a private temp key and cleans it up on success and failure", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const node = yield* HostProcess.ExecutablePath;
      const cwd = yield* HostProcess.WorkingDirectory;
      let keyPath = "";
      const build = (fail: boolean) =>
        withAppleSigning(env, ({ buildEnv }) =>
          Effect.gen(function* () {
            keyPath = buildEnv.APPLE_API_KEY ?? "";
            assert.isNotEmpty(keyPath);
            assert.equal(yield* fs.readFileString(keyPath), env.ASC_PRIVATE_KEY);
            assert.equal((yield* fs.stat(keyPath)).mode & 0o777, 0o600);
            assert.equal(buildEnv.CSC_LINK, env.APPLE_CERTIFICATE);
            assert.isUndefined(buildEnv.ASC_PRIVATE_KEY);
            assert.isUndefined(buildEnv.GH_TOKEN);
            if (fail) {
              yield* runSignedBuilder(
                node,
                [
                  "-e",
                  [
                    "console.log(process.env.CSC_LINK, process.env.CSC_KEY_PASSWORD)",
                    "console.error(process.env.APPLE_API_KEY_ID, process.env.APPLE_API_ISSUER)",
                    "process.exit(7)",
                  ].join(";"),
                ],
                cwd,
                buildEnv,
              );
            }
          }),
        );
      assert.deepEqual(withoutAppleSigning({ ...env, PATH: "/bin" }), {
        PATH: "/bin",
        GH_TOKEN: env.GH_TOKEN,
      });
      yield* build(false);
      assert.isFalse(yield* fs.exists(keyPath));

      const failure = yield* Effect.result(build(true));
      assert.isTrue(Result.isFailure(failure));
      if (Result.isFailure(failure)) {
        assert.include(String(failure.failure), "exited with code 7");
        assert.include(String(failure.failure), "[redacted]");
        for (const secret of Object.values(env)) assert.notInclude(String(failure.failure), secret);
      }
      assert.isFalse(yield* fs.exists(keyPath));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

it("stages the nightly installer artwork for R3 nightly releases", () => {
  // The DMG background is staged by channel; a mismatch fails the signed build after notarization.
  assert.strictEqual(resolveDesktopUpdateChannel(nightly.version), nightly.channel);
  assert.strictEqual(resolveDesktopUpdateChannel(stable.version), stable.channel);
  assert.strictEqual(resolveDesktopUpdateChannel("0.1.14-nightly.20261127.5359"), "nightly");
  assert.strictEqual(resolveDesktopUpdateChannel("0.1.14-nightly.20261127.5359.r3.0"), "latest");
});

it.effect("keeps R3's update downloads out of T3 Code's updater cache", () =>
  Effect.gen(function* () {
    assert.strictEqual(r3ReleaseFeed("nightly").updaterCacheDirName, "r3code-updater");
    const feed = (cache: string) =>
      `owner: Sinapta-Solutions\nrepo: r3-code\nprovider: github\nchannel: nightly\nreleaseType: prerelease\nupdaterCacheDirName: ${cache}\n`;
    assert.isTrue(yield* readR3ReleaseFeed(feed("r3code-updater")));
    // The first signed build shipped with T3 Code's cache; it must not download updates.
    assert.isFalse(yield* readR3ReleaseFeed(feed("t3code-updater")));
  }),
);

it.effect("rewrites the packaged feed to R3's updater cache before signing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = `${dir}/app-update.yml`;
      yield* fs.writeFileString(
        file,
        "owner: Sinapta-Solutions\nrepo: r3-code\nprovider: github\nchannel: nightly\nreleaseType: prerelease\nupdaterCacheDirName: t3code-updater\n",
      );
      assert.isTrue(useR3UpdaterCache(file));
      assert.isTrue(yield* readR3ReleaseFeed(yield* fs.readFileString(file)));
      assert.isFalse(useR3UpdaterCache(`${dir}/missing.yml`));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
