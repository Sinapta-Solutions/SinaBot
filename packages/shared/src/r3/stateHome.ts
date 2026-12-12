// oxlint-disable effecttsgo/node-builtin-import -- packaged manifests are read synchronously during startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * R3 Code runs on T3 Code's own home (`~/.t3`), so each machine is one environment with one
 * pairing. R3's own folder keeps only its source updater's config, backups, worktrees and log;
 * older R3 builds also kept their data and `t3` launcher there.
 */
export const R3_HOME_NAME = ".r3-code";

/** How the server's refusal to open data a newer build wrote begins; the desktop matches on it. */
export const R3_NEWER_DATA_MESSAGE = "This data was written by a newer T3 Code or R3 Code";
/** Leads the refusal when the newer data is R3's own old folder, which T3 Code never wrote. */
export const R3_NEWER_SOURCE_MESSAGE = "R3 Code's old data was written by a newer R3 Code";

export function normalizeAppFlavor(value: string | null | undefined): "standard" | "r3" {
  const normalized = value?.trim().toLowerCase();
  return normalized === "r3" || normalized === "bots" ? "r3" : "standard";
}

/**
 * Reads `t3codeAppFlavor` from the packaged app manifest beside the bundled server entry:
 * `app.asar/package.json` on macOS/Linux, or the sibling `app.asar/package.json` when running from
 * Windows `resources/server.asar`. Unpacked dev checkouts carry no `t3codeAppFlavor` field.
 */
export function readPackagedR3AppFlavor(moduleDir: string | undefined): "r3" | undefined {
  if (!moduleDir) return undefined;
  const candidates = [
    NodePath.resolve(moduleDir, "../../..", "package.json"),
    NodePath.resolve(moduleDir, "../../../..", "app.asar", "package.json"),
  ];
  for (const manifestPath of candidates) {
    try {
      const parsed: unknown = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "t3codeAppFlavor" in parsed &&
        typeof parsed.t3codeAppFlavor === "string" &&
        normalizeAppFlavor(parsed.t3codeAppFlavor) === "r3"
      ) {
        return "r3";
      }
    } catch {
      // Missing or unreadable manifest: keep checking candidates.
    }
  }
  return undefined;
}
