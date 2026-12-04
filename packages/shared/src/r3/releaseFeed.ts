import { fromYaml } from "../schemaYaml.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const R3_RELEASE_OWNER = "Sinapta-Solutions";
const R3_RELEASE_REPO = "r3-code";
export const R3_RELEASE_REPOSITORY = `${R3_RELEASE_OWNER}/${R3_RELEASE_REPO}`;
export const R3_RELEASE_TEAM = "BHAM5T9649";
const R3_UPDATER_CACHE = "r3code-updater";

export function r3ReleaseFeed(channel: "latest" | "nightly") {
  return {
    provider: "github",
    owner: R3_RELEASE_OWNER,
    repo: R3_RELEASE_REPO,
    channel,
    releaseType: channel === "nightly" ? "prerelease" : "release",
    // electron-builder derives `t3code-updater` from the package name, which is T3 Code's own
    // download cache. A shared cache lets either app clear the other's pending update.
    updaterCacheDirName: R3_UPDATER_CACHE,
  } as const;
}

/**
 * Platforms R3's source-checkout updater (`scripts/r3-update`) runs on. Release builds on every
 * platform, Windows included, update from the R3 feed through electron-updater instead.
 */
export const isR3UpdatePlatform = (platform: string) =>
  platform === "darwin" || platform === "linux";

function isR3ReleaseFeed(config: Readonly<Record<string, unknown>>): boolean {
  return (
    config.provider === "github" &&
    config.owner === R3_RELEASE_OWNER &&
    config.repo === R3_RELEASE_REPO &&
    config.updaterCacheDirName === R3_UPDATER_CACHE &&
    config.host === undefined &&
    config.protocol === undefined &&
    config.private === undefined &&
    config.token === undefined
  );
}

const decodeUpdateFeed = Schema.decodeEffect(
  fromYaml(Schema.Record(Schema.String, Schema.Unknown)),
);
export const readR3ReleaseFeed = (raw: string) =>
  decodeUpdateFeed(raw).pipe(
    Effect.map(isR3ReleaseFeed),
    Effect.orElseSucceed(() => false),
  );
