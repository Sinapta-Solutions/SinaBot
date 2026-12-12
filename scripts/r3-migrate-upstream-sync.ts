#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- This explicit offline migration owns native SQLite transactions.
import * as NodeSqlite from "node:sqlite";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { updateHost } from "./r3-update/host.ts";
import { readRuntime } from "./r3-update/server.ts";
import { failure, formatJson, guardPath, holdLock, readText, updatePaths } from "./r3-update/io.ts";
import {
  isLegacyUpstreamSyncMemory,
  legacyUpstreamSyncPlaybooks,
  r3FixReleasePlaybook,
  r3FixReleasePlaybookSlug,
  r3FixReleasePlaybookTitle,
  upstreamSyncIdentity,
  upstreamSyncPlaybook,
  upstreamSyncPlaybookSlug,
  upstreamSyncMemory,
  upstreamSyncPlaybookTitle,
} from "./r3-update/upstreamSyncBot.ts";

const BotRow = Schema.Struct({ id: Schema.String, payload_json: Schema.String });
const BotIdentity = Schema.Struct({
  id: Schema.String,
  handle: Schema.Literal("upstream-sync"),
  memoryRoot: Schema.String,
  rolePrompt: Schema.String,
  identityHash: Schema.String,
  mainThreadId: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeBot = Schema.decodeEffect(Schema.fromJsonString(BotIdentity));
const decodeSchedules = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, prompt: Schema.String })),
);
const legacyUpdater = /\b(?:sync:upstream|sync-upstream\.ts|backup\/pre-sync)\b/;
const sha256 = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
};
const playbookContent = (title: string, body: string) =>
  `---\ntitle: ${formatJson(title)}\ndescription: null\n---\n\n${body}\n`;
const fixPlaybookFile = `${r3FixReleasePlaybookSlug}.md`;

export const planBotMigration = (input: {
  readonly files: ReadonlyArray<{ readonly name: string; readonly text: string }>;
  readonly schedules: ReadonlyArray<{ readonly id: string; readonly prompt: string }>;
}) => {
  const prior = input.files.filter(
    ({ name, text }) =>
      /^[a-z0-9][a-z0-9_-]{0,63}\.md$/.test(name) &&
      (name === `${upstreamSyncPlaybookSlug}.md` ||
        text.includes(`title: "${upstreamSyncPlaybookTitle}"`)),
  );
  const playbooks = [
    ...(prior.length === 0 ? [`${upstreamSyncPlaybookSlug}.md`] : prior.map(({ name }) => name)),
    fixPlaybookFile,
  ];
  return {
    playbooks,
    retire: input.files
      .filter(
        ({ name, text }) =>
          !playbooks.includes(name) &&
          ((legacyUpstreamSyncPlaybooks as ReadonlyArray<string>).includes(name) ||
            legacyUpdater.test(text)),
      )
      .map(({ name }) => name),
    schedules: input.schedules
      .filter(
        ({ prompt }) =>
          prompt.trim() !== upstreamSyncPlaybook.trim() &&
          (legacyUpdater.test(prompt) ||
            (prompt.includes("scripts/r3-update.ts --dry-run") &&
              prompt.includes("ready to install")) ||
            prior.some(({ text }) => text.trim().endsWith(prompt.trim()))),
      )
      .map(({ id }) => id),
  };
};

/** The bot's routines: those in its main chat, and any older R3 still links to it in bots.sqlite. */
const readMatchingSchedules = (
  stateDb: string,
  botDb: string,
  bot: { readonly id: string; readonly mainThreadId?: string | null | undefined },
) => {
  using db = new NodeSqlite.DatabaseSync(stateDb);
  db.prepare("ATTACH DATABASE ? AS bot_data").run(botDb);
  const linked =
    db.prepare("SELECT 1 FROM bot_data.sqlite_schema WHERE name = 'bot_schedule_links'").get() !==
    undefined;
  return linked
    ? db
        .prepare(`
    SELECT task_id AS id, prompt FROM scheduled_tasks
    WHERE thread_id = ?
      OR task_id IN (SELECT scheduled_task_id FROM bot_data.bot_schedule_links WHERE bot_id = ?)
  `)
        .all(bot.mainThreadId ?? null, bot.id)
    : db
        .prepare("SELECT task_id AS id, prompt FROM scheduled_tasks WHERE thread_id = ?")
        .all(bot.mainThreadId ?? null);
};

const persist = (input: {
  readonly botDb: string;
  readonly stateDb: string;
  readonly row: typeof BotRow.Type;
  readonly roleHash: string;
  readonly time: string;
  readonly schedules: ReadonlyArray<string>;
}) => {
  using db = new NodeSqlite.DatabaseSync(input.botDb);
  db.prepare("ATTACH DATABASE ? AS state").run(input.stateDb);
  db.exec("BEGIN IMMEDIATE");
  const changed = db
    .prepare(`
    UPDATE bots SET payload_json = json_set(payload_json, '$.rolePrompt', ?, '$.identityHash', ?, '$.updatedAt', ?),
      updated_at = ?
    WHERE id = ? AND payload_json = ?
    AND (json_extract(payload_json, '$.rolePrompt') <> ? OR json_extract(payload_json, '$.identityHash') <> ?)
  `)
    .run(
      upstreamSyncIdentity,
      input.roleHash,
      input.time,
      input.time,
      input.row.id,
      input.row.payload_json,
      upstreamSyncIdentity,
      input.roleHash,
    );
  for (const id of input.schedules) {
    db.prepare("UPDATE state.scheduled_tasks SET prompt = ?, updated_at = ? WHERE task_id = ?").run(
      upstreamSyncPlaybook,
      input.time,
      id,
    );
  }
  db.exec("COMMIT");
  return changed.changes;
};

const migration = Command.make(
  "r3-migrate-upstream-sync",
  {
    apply: Flag.Boolean("apply").pipe(Flag.withDefault(false)),
  },
  ({ apply }) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (!apply)
          return yield* failure("migrate upstream-sync", "pass --apply while R3 Code is closed");
        const host = yield* updateHost;
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* updatePaths;
        if ((yield* fs.realPath(paths.state)) !== paths.state)
          return yield* failure("verify R3 state path", paths.state);
        yield* guardPath(paths.lock);
        yield* holdLock(paths.lock);
        if ((yield* host.appCount(host.app)) !== 0)
          return yield* failure(
            "migrate upstream-sync",
            "quit R3 Code before applying the migration",
          );
        const runtime = yield* readRuntime(paths.state);
        if (runtime && (yield* host.isAlive(runtime.pid))) {
          return yield* failure("migrate upstream-sync", "the R3 server is still running");
        }
        const botDb = path.join(paths.state, "bots.sqlite");
        const stateDb = path.join(paths.state, "statev2.sqlite");
        for (const file of [botDb, stateDb]) {
          if ((yield* fs.realPath(file)) !== file)
            return yield* failure("verify R3 database path", file);
        }
        const row = yield* Effect.try({
          try: () => {
            using db = new NodeSqlite.DatabaseSync(botDb, { readOnly: true });
            return db
              .prepare("SELECT id, payload_json FROM bots WHERE handle = ? AND archived_at IS NULL")
              .get("upstream-sync");
          },
          catch: (cause) => failure("read upstream-sync bot", cause),
        }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(BotRow)));
        const bot = yield* decodeBot(row.payload_json);
        const memory = path.join(paths.state, "bots", row.id);
        if (
          !/^[\w-]+$/.test(row.id) ||
          bot.id !== row.id ||
          bot.memoryRoot !== memory ||
          (yield* fs.realPath(memory)) !== memory
        ) {
          return yield* failure("verify upstream-sync memory location", memory);
        }
        const playbooks = path.join(memory, "playbooks");
        yield* fs.makeDirectory(playbooks, { recursive: true, mode: 0o700 });
        if ((yield* fs.realPath(playbooks)) !== playbooks)
          return yield* failure("verify playbooks path", playbooks);
        const names = (yield* fs.readDirectory(playbooks)).filter((name) => name.endsWith(".md"));
        const files = yield* Effect.forEach(
          names,
          Effect.fnUntraced(function* (name) {
            const file = path.join(playbooks, name);
            const actual = yield* fs.realPath(file);
            return { name, text: actual === file ? ((yield* readText(file)) ?? "") : "" };
          }),
        );
        const schedules = yield* Effect.try({
          try: () => readMatchingSchedules(stateDb, botDb, bot),
          catch: (cause) => failure("read upstream-sync schedules", cause),
        }).pipe(Effect.flatMap(decodeSchedules));
        const plan = planBotMigration({ files, schedules });
        for (const [file, contents] of [
          [path.join(memory, "IDENTITY.md"), upstreamSyncIdentity] as const,
          ...plan.playbooks.map(
            (name) =>
              [
                path.join(playbooks, name),
                name === fixPlaybookFile
                  ? playbookContent(r3FixReleasePlaybookTitle, r3FixReleasePlaybook)
                  : playbookContent(upstreamSyncPlaybookTitle, upstreamSyncPlaybook),
              ] as const,
          ),
        ]) {
          if (yield* fs.exists(file)) {
            if ((yield* fs.realPath(file)) !== file) return yield* failure("verify bot file", file);
            if ((yield* readText(file)) === contents) continue;
          }
          yield* writeFileStringAtomically({ filePath: file, contents });
        }
        // Retired playbooks and stale memory leave the bot's memory, so it can never follow them.
        const memoryFile = path.join(memory, "MEMORY.md");
        const previousMemory = (yield* fs.exists(memoryFile))
          ? (yield* fs.realPath(memoryFile)) === memoryFile
            ? ((yield* readText(memoryFile)) ?? "")
            : yield* failure("verify bot file", memoryFile)
          : "";
        const staleMemory = isLegacyUpstreamSyncMemory(previousMemory);
        if (plan.retire.length > 0 || staleMemory) {
          const stamp = DateTime.formatIso(yield* DateTime.now).replace(/[-:.]/g, "");
          const archive = path.join(paths.backups, `upstream-sync-legacy-${stamp}`);
          yield* fs.makeDirectory(path.join(archive, "playbooks"), {
            recursive: true,
            mode: 0o700,
          });
          for (const name of plan.retire)
            yield* fs.rename(path.join(playbooks, name), path.join(archive, "playbooks", name));
          if (staleMemory) {
            yield* fs.copyFile(memoryFile, path.join(archive, "MEMORY.md"));
            const note = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)} migration: retired the in-place sync flow${plan.retire.length > 0 ? ` (${plan.retire.join(", ")})` : ""}; old copies are in ${archive}.`;
            yield* writeFileStringAtomically({
              filePath: memoryFile,
              contents: upstreamSyncMemory(previousMemory, note),
            });
          }
        }
        const roleHash = yield* Effect.tryPromise({
          try: () => sha256(upstreamSyncIdentity),
          catch: (cause) => failure("hash upstream-sync identity", cause),
        });
        const time = DateTime.formatIso(yield* DateTime.now);
        yield* Effect.try({
          try: () => persist({ botDb, stateDb, row, roleHash, time, schedules: plan.schedules }),
          catch: (cause) => failure("save upstream-sync bot and schedules", cause),
        });
        yield* Console.log(formatJson({ ...plan, refreshedMemory: staleMemory }));
      }),
    ),
);

if (import.meta.main) {
  Command.run(migration, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
