import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopUpdatePolicy from "../updates/DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { makeHarness } from "../updates/updatesTestHarness.ts";

const r3Feed = (channel: "latest" | "nightly") =>
  `provider: github\nowner: Sinapta-Solutions\nrepo: r3-code\nchannel: ${channel}\nupdaterCacheDirName: r3code-updater\n`;
const officialFeed = "provider: github\nowner: pingdotgg\nrepo: t3code\n";
const upstreamR3Feed = r3Feed("nightly")
  .replace("Sinapta-Solutions", "rohit3a")
  .replace("repo: r3-code", "repo: r3-code-releases");
const r3Version = "1.2.3-nightly.20261127.5.r3.1";

describe("R3 updates on Windows", () => {
  it.effect("updates from the packaged R3 feed with the standard updater", () => {
    const harness = makeHarness({
      platform: "win32",
      env: { T3CODE_APP_FLAVOR: "r3" },
      appVersion: r3Version,
      appUpdateYml: r3Feed("nightly"),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const desktopState = yield* DesktopState.DesktopState;
        yield* updates.configure;
        const state = yield* updates.getState;
        assert.equal(state.status, "idle");
        assert.equal(state.channel, "nightly");
        assert.isTrue(state.enabled);
        assert.isTrue(yield* Ref.get(desktopState.canInstallUpdates));
        // The packaged feed answers; nothing points the updater anywhere else.
        assert.deepEqual(harness.feedUrls(), []);
        assert.isTrue((yield* updates.check("menu")).checked);
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("never follows T3 Code's feed, an altered R3 feed, or a mirror", () =>
    Effect.gen(function* () {
      const feeds = [
        undefined,
        officialFeed,
        upstreamR3Feed,
        `${r3Feed("nightly")}host: example.com\n`,
      ];
      const policies = [
        DesktopUpdatePolicy.unmanagedUpdatePolicy,
        {
          ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
          feedUrl: "https://updates.example.com/t3code",
        },
      ];
      for (const appUpdateYml of feeds) {
        for (const policy of policies) {
          const harness = makeHarness({
            platform: "win32",
            // The harness turns mock updates on; R3 must ignore them too.
            env: { T3CODE_APP_FLAVOR: "r3" },
            appVersion: r3Version,
            policy,
            ...(appUpdateYml === undefined ? {} : { appUpdateYml }),
          });
          yield* Effect.scoped(
            Effect.gen(function* () {
              const updates = yield* DesktopUpdates.DesktopUpdates;
              const desktopState = yield* DesktopState.DesktopState;
              yield* updates.configure;
              yield* TestClock.adjust("2 hours");
              const state = yield* updates.getState;
              assert.equal(state.status, "disabled");
              assert.isFalse(state.enabled);
              assert.isFalse((yield* updates.check("menu")).checked);
              assert.isFalse(yield* Ref.get(desktopState.canInstallUpdates));
              assert.equal(harness.checkCount(), 0);
              assert.deepEqual(harness.feedUrls(), []);
              assert.equal(harness.listenerCount(), 0);
            }),
          ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
        }
      }
    }),
  );

  it.effect("keeps official T3 Code's Windows updater on its own feed", () => {
    const harness = makeHarness({ platform: "win32", appUpdateYml: officialFeed });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.notEqual((yield* updates.getState).status, "disabled");
      }),
    ).pipe(Effect.provide(harness.layer));
  });
});
