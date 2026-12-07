import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";

export interface BotDatabaseOptions {
  readonly filename: string;
  /** Legacy pre-isolation database to copy local bot rows from once, when present. */
  readonly legacyStateDbPath?: string | undefined;
}

/**
 * The bots database client. It is deliberately a SqlClient value under a
 * separate service key so bots never share the statev2 client's schema or migrations.
 */
export class BotDatabase extends Context.Service<BotDatabase, SqlClient.SqlClient>()(
  "t3/bots/BotDatabase",
) {}

const sqliteString = (value: string) => `'${value.replaceAll("'", "''")}'`;

const bootstrapSchema = Effect.fn("BotDatabase.bootstrapSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`PRAGMA busy_timeout = 5000`;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* sql`PRAGMA journal_mode = WAL`;
  yield* sql`PRAGMA synchronous = NORMAL`;
  yield* sql`PRAGMA temp_store = MEMORY`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_desktop_update_operations (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      confirmed_at INTEGER
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_desktop_update_handoffs (
      id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL,
      requested_at INTEGER NOT NULL
    )
  `;

  yield* sql`
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bots_handle_active ON bots (handle)
      WHERE archived_at IS NULL
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_avatars (
        bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
        hash TEXT NOT NULL,
        base64 TEXT NOT NULL
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_memory_snapshots (
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        root TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        PRIMARY KEY (bot_id, root)
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_viking_capture (
        run_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        connection TEXT NOT NULL,
        content TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'staged',
        attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_factory_creations (
        bot_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        created_at TEXT
      )
    `;
  const creationColumns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(bot_factory_creations)`;
  if (!creationColumns.some(({ name }) => name === "created_at")) {
    yield* sql`ALTER TABLE bot_factory_creations ADD COLUMN created_at TEXT`;
    // A deleted bot's row has no time left to recover, so it counts toward no window.
    yield* sql`
      UPDATE bot_factory_creations
      SET created_at = (SELECT created_at FROM bots WHERE bots.id = bot_factory_creations.bot_id)
    `;
  }
  yield* sql`CREATE INDEX IF NOT EXISTS bot_factory_creations_thread ON bot_factory_creations (thread_id)`;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_router_cursor (
        key TEXT PRIMARY KEY,
        last_sequence INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  // Threads that moved to another machine; they stay read-only here.
  yield* sql`
      CREATE TABLE IF NOT EXISTS r3_thread_moves (
        source_thread_id TEXT PRIMARY KEY,
        target_environment_id TEXT NOT NULL,
        target_label TEXT NOT NULL,
        target_thread_id TEXT NOT NULL,
        moved_at TEXT NOT NULL
      )
    `;
  // Routines archiving a bot paused, so restoring it resumes those and not ones the user paused.
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_archive_paused_routines (
        scheduled_task_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        paused_at TEXT NOT NULL
      )
    `;
  // What a move-in from an R3 install wrote here, claimed before each write so a rerun skips it.
  yield* sql`
      CREATE TABLE IF NOT EXISTS r3_move_in_items (
        source_env_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        source_key TEXT NOT NULL,
        target_key TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        PRIMARY KEY (source_env_id, kind, source_key)
      )
    `;
});

const botsDatabaseEmpty = Effect.fn("BotDatabase.empty")(function* (sql: SqlClient.SqlClient) {
  const rows = yield* sql<{ readonly count: number | bigint }>`
      SELECT (
        (SELECT COUNT(*) FROM bots) +
        (SELECT COUNT(*) FROM bot_router_cursor)
      ) AS count
    `;
  return Number(rows[0]?.count ?? 0) === 0;
});

const copyLegacyRows = Effect.fn("BotDatabase.copyLegacyRows")(function* (
  sql: SqlClient.SqlClient,
  legacyStateDbPath: string | undefined,
) {
  if (legacyStateDbPath === undefined) return;
  if (!(yield* botsDatabaseEmpty(sql))) return;
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(legacyStateDbPath))) return;

  const attach = sql.unsafe(
    `ATTACH DATABASE ${sqliteString(legacyStateDbPath)} AS legacy_bots_state`,
  );
  const detach = sql
    .unsafe(`DETACH DATABASE legacy_bots_state`)
    .pipe(Effect.catchCause(() => Effect.void));
  yield* Effect.acquireUseRelease(
    attach,
    () =>
      Effect.gen(function* () {
        const legacyBots = yield* sql`
            SELECT 1 FROM legacy_bots_state.sqlite_schema
            WHERE type = 'table' AND name = 'bots' LIMIT 1
          `;
        if (legacyBots.length === 0) return;

        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
                INSERT OR IGNORE INTO bots (id, handle, payload_json, archived_at, created_at, updated_at)
                SELECT id, handle, payload_json, archived_at, created_at, updated_at
                FROM legacy_bots_state.bots
              `;
            yield* sql`
                INSERT OR IGNORE INTO bot_router_cursor (key, last_sequence, updated_at)
                SELECT key, last_sequence, updated_at FROM legacy_bots_state.bot_router_cursor
              `;

            const scheduledTaskColumns = yield* sql<{ readonly name: string }>`
                PRAGMA legacy_bots_state.table_info(scheduled_tasks)
              `;
            if (scheduledTaskColumns.some((column) => column.name === "managed_by_bot_id")) {
              const copiedAt = DateTime.formatIso(yield* DateTime.now);
              // Read once by the bot service, which moves these routines into the bots' main chats.
              yield* sql`
                  CREATE TABLE IF NOT EXISTS bot_schedule_links (
                    scheduled_task_id TEXT PRIMARY KEY,
                    bot_id TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                  )
                `;
              yield* sql`
                  INSERT OR IGNORE INTO bot_schedule_links (scheduled_task_id, bot_id, updated_at)
                  SELECT task_id, managed_by_bot_id, ${copiedAt}
                  FROM legacy_bots_state.scheduled_tasks
                  WHERE managed_by_bot_id IS NOT NULL
                `;
            }
          }),
        );
      }),
    () => detach,
  );
});

/** Legacy bot tables and their primary key; early R3 builds kept them in statev2.sqlite. */
const LEGACY_TABLES = [
  ["bots", "id"],
  // The inbox and handoffs are retired, so their rows are not kept anywhere.
  ["bot_inbox_items", undefined],
  ["bot_handoffs", undefined],
  ["bot_router_cursor", undefined],
] as const;

/**
 * Removes the early R3 bot schema from statev2.sqlite (four tables plus a column and index on
 * upstream's `scheduled_tasks`), so upstream migrations never collide with it. Each table goes
 * only when every row it holds is already in bots.sqlite; otherwise it is left and logged.
 */
const dropLegacyTables = Effect.fn("BotDatabase.dropLegacyTables")(function* (
  sql: SqlClient.SqlClient,
  legacyStateDbPath: string | undefined,
) {
  if (legacyStateDbPath === undefined) return true;
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(legacyStateDbPath))) return true;
  const attach = sql.unsafe(
    `ATTACH DATABASE ${sqliteString(legacyStateDbPath)} AS legacy_bots_state`,
  );
  const detach = sql
    .unsafe(`DETACH DATABASE legacy_bots_state`)
    .pipe(Effect.catchCause(() => Effect.void));
  return yield* Effect.acquireUseRelease(
    attach,
    () =>
      Effect.gen(function* () {
        const present = new Set(
          (yield* sql<{ readonly name: string }>`
            SELECT name FROM legacy_bots_state.sqlite_schema WHERE type = 'table'
          `).map((row) => row.name),
        );
        const linked = present.has("scheduled_tasks")
          ? (yield* sql<{ readonly name: string }>`
              PRAGMA legacy_bots_state.table_info(scheduled_tasks)
            `).some((column) => column.name === "managed_by_bot_id")
          : false;
        const kept: Array<string> = [];
        const drop: Array<string> = [];
        for (const [table, key] of LEGACY_TABLES) {
          if (!present.has(table)) continue;
          const missing =
            key === undefined
              ? []
              : yield* sql.unsafe<{ readonly count: number | bigint }>(
                  `SELECT COUNT(*) AS count FROM legacy_bots_state.${table}
                   WHERE ${key} NOT IN (SELECT ${key} FROM main.${table})`,
                );
          if (Number(missing[0]?.count ?? 0) === 0) drop.push(table);
          else kept.push(table);
        }
        // Once the bot service moved the links into main chats, the column holds nothing to keep.
        const linksHere =
          (yield* sql`
            SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = 'bot_schedule_links'
          `).length > 0;
        const unlinked =
          linked && linksHere
            ? yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM legacy_bots_state.scheduled_tasks
              WHERE managed_by_bot_id IS NOT NULL
                AND task_id NOT IN (SELECT scheduled_task_id FROM main.bot_schedule_links)
            `
            : [];
        const dropColumn = linked && Number(unlinked[0]?.count ?? 0) === 0;
        if (linked && !dropColumn) kept.push("scheduled_tasks.managed_by_bot_id");
        if (drop.length > 0 || dropColumn)
          yield* sql.withTransaction(
            Effect.gen(function* () {
              for (const table of drop)
                yield* sql.unsafe(`DROP TABLE IF EXISTS legacy_bots_state.${table}`);
              if (dropColumn) {
                yield* sql.unsafe(
                  `DROP INDEX IF EXISTS legacy_bots_state.idx_scheduled_tasks_managed_by_bot_id`,
                );
                yield* sql.unsafe(
                  `ALTER TABLE legacy_bots_state.scheduled_tasks DROP COLUMN managed_by_bot_id`,
                );
              }
            }),
          );
        if (kept.length > 0)
          yield* Effect.logWarning(
            "Kept legacy bot data in statev2.sqlite not found in bots.sqlite",
            {
              kept,
            },
          );
        else if (drop.length > 0 || dropColumn)
          yield* Effect.logInfo("Removed legacy bot schema from statev2.sqlite", {
            tables: drop,
            column: dropColumn,
          });
        return kept.length === 0;
      }),
    () => detach,
  );
});

const make = Effect.fn("BotDatabase.make")(function* (options: BotDatabaseOptions) {
  if (options.filename !== ":memory:" && options.filename !== "") {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(options.filename), { recursive: true });
  }
  const sql = yield* SqlClient.SqlClient;
  yield* bootstrapSchema(sql);

  const readVersion = sql<{ readonly user_version: number | bigint }>`PRAGMA user_version`.pipe(
    Effect.map((rows) => Number(rows[0]?.user_version ?? 0)),
  );
  // user_version 1: legacy rows copied in. 2: the legacy statev2 schema is gone.
  if ((yield* readVersion) === 0) {
    yield* copyLegacyRows(sql, options.legacyStateDbPath).pipe(
      Effect.andThen(sql`PRAGMA user_version = 1`),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not copy legacy bot rows into the bots database", { cause }),
      ),
    );
  }
  if ((yield* readVersion) === 1) {
    yield* dropLegacyTables(sql, options.legacyStateDbPath).pipe(
      Effect.flatMap((done) => (done ? sql`PRAGMA user_version = 2` : Effect.void)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not remove legacy bot tables from statev2.sqlite", { cause }),
      ),
    );
  }
  return sql;
});

export const layer = (options: BotDatabaseOptions) =>
  Layer.effect(BotDatabase, make(options)).pipe(
    Layer.provide(
      NodeSqliteClient.layer({
        filename: options.filename,
        readerWorker: options.filename !== ":memory:",
        writerWorker: options.filename !== ":memory:",
        spanAttributes: {
          "db.name": "bots.sqlite",
          "service.name": "t3code-server",
        },
      }),
    ),
  );

export const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layer({
      filename: path.join(config.stateDir, "bots.sqlite"),
      legacyStateDbPath: config.dbPath,
    });
  }),
);
