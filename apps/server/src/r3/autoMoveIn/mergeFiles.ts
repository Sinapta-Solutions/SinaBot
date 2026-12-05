import type { R3MoveInSkip } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { moveInError, readRows } from "../moveIn/source.ts";
import { countLeaves } from "./adopt.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Records keyed by MCP server name; an entry is one server, so it is kept or added whole. */
const isMcpServers = (keys: ReadonlyArray<string>) =>
  keys.at(-1) === "mcpServers" &&
  (keys.length === 1 || (keys.length === 3 && keys[0] === "projectSettingsOverrides"));

export interface MergeOutcome<A> {
  readonly merged: A;
  readonly added: number;
  readonly skipped: ReadonlyArray<R3MoveInSkip>;
}

/**
 * T3's settings with R3's added where T3 has nothing: T3's value wins at every leaf, an array
 * is one value, and an MCP server is kept or added whole by name.
 */
export function mergeSettings(t3: unknown, r3: unknown): MergeOutcome<unknown> {
  const skipped: Array<R3MoveInSkip> = [];
  let added = 0;
  const walk = (ours: unknown, theirs: unknown, keys: ReadonlyArray<string>): unknown => {
    if (!isObject(ours) || !isObject(theirs)) {
      if (!sameJson(ours, theirs)) {
        skipped.push({
          kind: "setting",
          name: keys.join("."),
          reason: "T3 Code's value was kept.",
        });
      }
      return ours;
    }
    const out: Json = { ...ours };
    for (const [key, value] of Object.entries(theirs)) {
      const path = [...keys, key];
      if (!(key in ours)) {
        out[key] = value;
        added += countLeaves(value);
      } else if (isMcpServers(keys) && !sameJson(ours[key], value)) {
        skipped.push({
          kind: "setting",
          name: path.join("."),
          reason: "T3 Code has an MCP server with this name; its own was kept.",
        });
      } else if (!isMcpServers(keys)) {
        out[key] = walk(ours[key], value, path);
      }
    }
    return out;
  };
  return { merged: walk(t3, r3, []), added, skipped };
}

interface Keybinding {
  readonly key?: unknown;
  readonly command?: unknown;
  readonly when?: unknown;
}

/** The `when` each current default had before upstream changed it. */
const SUPERSEDED_DEFAULT_WHENS: ReadonlyArray<readonly [RegExp, ReadonlyArray<string | null>]> = [
  [/^thread\.jump\.\d$/, [null, "isDesktop"]],
  [/^modelPicker\.jump\.\d$/, ["modelPickerOpen"]],
];

const isCurrentDefault = (binding: Keybinding) =>
  DEFAULT_KEYBINDINGS.some((rule) => sameBinding(rule, binding));

const sameBinding = (a: Keybinding, b: Keybinding) =>
  a.key === b.key && a.command === b.command && (a.when ?? null) === (b.when ?? null);

/**
 * Drops exact repeats, and an old form of a default the list also has in its current form: T3's
 * startup keeps a file's old copy beside the new one. Nothing else is touched, so a binding the
 * user wrote stays. The last copy of a repeat stays, as the last match wins.
 */
export function dropDuplicateKeybindings(
  bindings: ReadonlyArray<Keybinding>,
): ReadonlyArray<Keybinding> {
  const superseded = (binding: Keybinding) =>
    SUPERSEDED_DEFAULT_WHENS.some(
      ([command, whens]) =>
        typeof binding.command === "string" &&
        command.test(binding.command) &&
        whens.includes(typeof binding.when === "string" ? binding.when : null) &&
        Object.keys(binding).every((field) => ["key", "command", "when"].includes(field)),
    ) &&
    bindings.some(
      (other) =>
        other.key === binding.key && other.command === binding.command && isCurrentDefault(other),
    );
  return bindings.filter(
    (binding, index) =>
      !superseded(binding) && !bindings.slice(index + 1).some((later) => sameJson(later, binding)),
  );
}

/**
 * R3's bindings for a key and `when` T3 doesn't bind. One for a key and command T3 already binds
 * in another context is the same shortcut and stays out, unless it is the current default.
 */
export function mergeKeybindings(
  t3: ReadonlyArray<Keybinding>,
  r3: ReadonlyArray<Keybinding>,
): MergeOutcome<ReadonlyArray<Keybinding>> {
  const slot = (binding: Keybinding) => JSON.stringify([binding.key, binding.when ?? null]);
  const taken = new Map(t3.map((binding) => [slot(binding), binding]));
  const merged = [...t3];
  const skipped: Array<R3MoveInSkip> = [];
  for (const binding of r3) {
    const existing = taken.get(slot(binding));
    if (existing === undefined) {
      const bound = t3.some(
        (other) => other.key === binding.key && other.command === binding.command,
      );
      if (bound && !isCurrentDefault(binding)) continue;
      merged.push(binding);
      taken.set(slot(binding), binding);
    } else if (!sameJson(existing, binding)) {
      skipped.push({
        kind: "keybinding",
        name: `${String(binding.key)}${binding.when === undefined ? "" : ` (${String(binding.when)})`}`,
        reason: `T3 Code binds it to ${String(existing.command)}.`,
      });
    }
  }
  const deduped = dropDuplicateKeybindings(merged);
  return {
    merged: deduped,
    added: deduped.filter((binding) => !t3.some((own) => sameJson(own, binding))).length,
    skipped,
  };
}

/** Secrets tied to R3's own environment, which T3's identity replaces. */
const IDENTITY_SECRETS = new Set([
  "server-signing-key",
  "asset-access-signing-key",
  "mcp-oauth-signing-key",
  "guest-share-signing-key",
  "secret-request-salt",
]);

export function isIdentitySecret(fileName: string): boolean {
  const name = fileName.replace(/\.bin$/, "");
  return (
    IDENTITY_SECRETS.has(name) ||
    name.startsWith("cloud-") ||
    name.startsWith("dpop-proof-") ||
    name.startsWith("peer-link-")
  );
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const readJson = Effect.fn("R3AutoMoveIn.readJson")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.option);
  if (Option.isNone(text)) return Option.none<unknown>();
  return yield* decodeJson(text.value).pipe(
    Effect.asSome,
    Effect.mapError(moveInError(`${file} is not valid JSON.`)),
  );
});

const writeJson = (file: string, value: unknown) =>
  writeFileStringAtomically({ filePath: file, contents: `${JSON.stringify(value, null, 2)}\n` });

/** Takes the repeats an earlier merge left out of `keybindings.json`. Idempotent. */
export const tidyMergedKeybindings = Effect.fn("R3AutoMoveIn.tidyKeybindings")(
  function* (targetDir: string) {
    const file = (yield* Path.Path).join(targetDir, "keybindings.json");
    const current = yield* readJson(file);
    if (Option.isNone(current) || !Array.isArray(current.value)) return;
    const tidied = dropDuplicateKeybindings(current.value);
    if (tidied.length === current.value.length) return;
    yield* writeJson(file, tidied);
    yield* Effect.logInfo("R3 move-in: removed repeated keybindings", {
      removed: current.value.length - tidied.length,
    });
  },
  Effect.catch((cause) =>
    Effect.logWarning("R3 move-in: could not tidy keybindings.json", { cause }),
  ),
);

export interface MergeFilesResult {
  readonly settings: number;
  readonly keybindings: number;
  readonly themes: number;
  readonly secrets: number;
  readonly skipped: ReadonlyArray<R3MoveInSkip>;
}

/**
 * Adds R3's settings, keybindings, themes and secrets where T3 has none, and never overwrites
 * T3's. What belongs to R3's old identity stays behind, listed as skipped.
 */
export const mergeIdentityFiles = Effect.fn("R3AutoMoveIn.mergeFiles")(function* (input: {
  readonly sourceDir: string;
  readonly targetDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const from = (...parts: ReadonlyArray<string>) => path.join(input.sourceDir, ...parts);
  const to = (...parts: ReadonlyArray<string>) => path.join(input.targetDir, ...parts);
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const list = (dir: string) => fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  const skipped: Array<R3MoveInSkip> = [];

  let settings = 0;
  const r3Settings = yield* readJson(from("settings.json"));
  if (Option.isSome(r3Settings)) {
    const t3Settings = yield* readJson(to("settings.json"));
    const outcome = mergeSettings(
      Option.getOrElse(t3Settings, () => ({})),
      r3Settings.value,
    );
    if (outcome.added > 0) {
      yield* writeJson(to("settings.json"), outcome.merged).pipe(
        Effect.mapError(moveInError("Could not write settings.json.")),
      );
    }
    settings = outcome.added;
    skipped.push(...outcome.skipped);
  }

  let keybindings = 0;
  const r3Keys = yield* readJson(from("keybindings.json"));
  if (Option.isSome(r3Keys) && Array.isArray(r3Keys.value)) {
    const t3Keys = yield* readJson(to("keybindings.json"));
    const t3List = Option.getOrElse(t3Keys, () => []);
    if (Array.isArray(t3List)) {
      const outcome = mergeKeybindings(t3List, r3Keys.value);
      if (!sameJson(outcome.merged, t3List)) {
        yield* writeJson(to("keybindings.json"), outcome.merged).pipe(
          Effect.mapError(moveInError("Could not write keybindings.json.")),
        );
      }
      keybindings = outcome.added;
      skipped.push(...outcome.skipped);
    } else {
      skipped.push({
        kind: "keybinding",
        name: "keybindings.json",
        reason: "T3 Code's keybindings file has a shape this build can't merge into.",
      });
    }
  }

  const copyMissing = Effect.fn("R3AutoMoveIn.copyMissing")(function* (
    dir: string,
    kind: "theme" | "secret",
  ) {
    let copied = 0;
    for (const name of (yield* list(from(dir))).toSorted()) {
      if (kind === "secret" && isIdentitySecret(name)) continue;
      if (yield* exists(to(dir, name))) {
        const same = yield* Effect.all([
          fs.readFile(from(dir, name)),
          fs.readFile(to(dir, name)),
        ]).pipe(
          Effect.map(([a, b]) => Buffer.from(a).equals(Buffer.from(b))),
          Effect.orElseSucceed(() => false),
        );
        if (!same) {
          skipped.push({
            kind,
            name: name.replace(/\.bin$/, ""),
            reason: "T3 Code has its own with this name; it was kept.",
          });
        }
        continue;
      }
      yield* fs.makeDirectory(to(dir), { recursive: true });
      yield* fs.copy(from(dir, name), to(dir, name), { preserveTimestamps: true });
      copied += 1;
    }
    return copied;
  });
  const themes = yield* copyMissing("themes", "theme").pipe(
    Effect.mapError(moveInError("Could not copy R3's themes.")),
  );
  const secrets = yield* copyMissing("secrets", "secret").pipe(
    Effect.mapError(moveInError("Could not copy R3's secrets.")),
  );

  const identitySecrets = (yield* list(from("secrets"))).filter(isIdentitySecret).length;
  if (identitySecrets > 0) {
    skipped.push({
      kind: "identity",
      name: "secrets",
      reason: `${identitySecrets} secrets tied to R3's own environment (T3 Connect link, sign-in and signing keys) stayed behind; this machine keeps T3 Code's.`,
    });
  }
  const relayClients = (yield* list(from("relay-clients"))).length;
  if (relayClients > 0) {
    skipped.push({
      kind: "identity",
      name: "relay-clients",
      reason: `${relayClients} devices paired through T3 Connect with R3's old environment stayed behind.`,
    });
  }
  const count = (sql: string) =>
    Effect.try({
      try: () => Number(readRows(from("statev2.sqlite"), sql)[0]?.n ?? 0),
      catch: moveInError("Could not read R3's paired devices."),
    });
  const paired = yield* count(
    "SELECT count(*) AS n FROM auth_sessions WHERE revoked_at IS NULL AND subject NOT LIKE 'mcp%'",
  );
  if (paired > 0) {
    skipped.push({
      kind: "identity",
      name: "paired devices",
      reason: `${paired} sign-ins for the old SinaBot environment stayed behind. Remove that old connection on those devices and pair them again with this machine.`,
    });
  }
  const peers = yield* count("SELECT count(*) AS n FROM peer_environment_links");
  if (peers > 0) {
    skipped.push({
      kind: "identity",
      name: "linked environments",
      reason: `${peers} links R3 made to other machines stayed behind; link them again from this machine.`,
    });
  }
  return { settings, keybindings, themes, secrets, skipped } satisfies MergeFilesResult;
});
