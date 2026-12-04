import * as Option from "effect/Option";

import { normalizeAppFlavor } from "@t3tools/shared/r3StateHome";

const DESKTOP_APP_FLAVORS = ["standard", "r3"] as const;
export type DesktopAppFlavor = (typeof DESKTOP_APP_FLAVORS)[number];

export function normalizeDesktopAppFlavor(value: string | null | undefined): DesktopAppFlavor {
  return normalizeAppFlavor(value);
}

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  readonly defaultBaseDir?: string | undefined;
}): string {
  return Option.getOrElse(
    normalizeConfiguredBaseDir(input.t3Home),
    () => input.defaultBaseDir ?? input.joinPath(input.homeDirectory, ".t3"),
  );
}

export function resolveR3DesktopHome(input: {
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly xdgDataHome: Option.Option<string>;
  readonly localAppDataDirectory: Option.Option<string>;
}): string | undefined {
  const { platform, homeDirectory, joinPath } = input;
  if (platform === "win32") {
    const local = Option.getOrElse(input.localAppDataDirectory, () =>
      joinPath(homeDirectory, "AppData", "Local"),
    );
    return joinPath(local, "R3Code", "ServerHome");
  }
  if (platform === "linux") {
    const data = Option.getOrElse(input.xdgDataHome, () =>
      joinPath(homeDirectory, ".local", "share"),
    );
    return joinPath(data, "r3code", "server");
  }
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
