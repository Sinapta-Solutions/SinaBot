import {
  type BotId,
  type BotGlobalSettings,
  type BotRecord,
  type ScheduledTaskId,
  type ThreadId,
  BotGlobalSettings as BotGlobalSettingsSchema,
  BotRecord as BotRecordSchema,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import * as BotDatabase from "./BotDatabase.ts";

export class BotStoreError extends Schema.TaggedError<
  BotStoreError,
  { readonly brand: unique symbol }
>()("BotStoreError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A bot database operation failed.";
  }
}

/** Bot creations one thread may make in an hour before each further one needs an over-limit approval. */
export const FACTORY_BURST_LIMIT = 3;
/** Bot creations one thread may make in 24 hours, approved or not. */
export const FACTORY_DAILY_LIMIT = 10;
export const BOT_FLEET_LIMIT = 50;

export interface FactoryCreationCounts {
  readonly fleet: number;
  /** This thread's creations in the last hour. */
  readonly burst: number;
  /** This thread's creations in the last 24 hours. */
  readonly daily: number;
}

export class BotCreationLimitError extends Schema.TaggedError<
  BotCreationLimitError,
  { readonly brand: unique symbol }
>()("BotCreationLimitError", { limit: Schema.Literals(["burst", "daily", "fleet"]) }) {
  override get message(): string {
    switch (this.limit) {
      case "burst":
        return `This thread created ${FACTORY_BURST_LIMIT} bots in the last hour. Past that, a bot is created only with the user's approval, asked in an interactive turn of their own thread or a factory bot's main thread.`;
      case "daily":
        return `This thread created ${FACTORY_DAILY_LIMIT} bots in the last 24 hours. Try again later, or create the bot from the Bots screen.`;
      case "fleet":
        return `This environment has reached its limit of ${BOT_FLEET_LIMIT} bots, including archived bots.`;
    }
  }
}

interface BotRow {
  readonly id: string;
  readonly handle: string;
  readonly payload_json: string;
  readonly archived_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface StoredBotAvatar {
  readonly hash: string;
  readonly base64: string;
}

/** A bot routine as early R3 recorded it, before routines posted into the bot's main chat. */
export interface LegacyScheduleBotLink {
  readonly scheduledTaskId: ScheduledTaskId;
  readonly botId: BotId;
}

export class BotStore extends Context.Service<
  BotStore,
  {
    /**
     * Inserts the bot unless that breaks a limit. `pastBurst`: the user approved this creation
     * knowing its thread is past the burst limit, so only the daily and fleet limits apply.
     */
    readonly createBot: (
      bot: BotRecord,
      initialize?: Effect.Effect<void, BotStoreError>,
      options?: {
        readonly pastBurst?: boolean | undefined;
        readonly image?: StoredBotAvatar | undefined;
      },
    ) => Effect.Effect<void, BotStoreError | BotCreationLimitError>;
    readonly countFactoryCreations: (
      threadId: ThreadId,
      at: string,
    ) => Effect.Effect<FactoryCreationCounts, BotStoreError>;
    readonly getBot: (id: BotId) => Effect.Effect<BotRecord | null, BotStoreError>;
    readonly getAvatarImage: (
      id: BotId,
      hash: string,
    ) => Effect.Effect<string | null, BotStoreError>;
    readonly getBotByHandle: (handle: string) => Effect.Effect<BotRecord | null, BotStoreError>;
    readonly listBots: (input?: {
      readonly includeArchived?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<BotRecord>, BotStoreError>;
    /** False when no row with the record's id exists. */
    readonly updateBot: (
      bot: BotRecord,
      syncIdentity?: Effect.Effect<unknown, BotStoreError>,
      snapshot?: { readonly root: string; readonly fingerprint: string },
      image?: StoredBotAvatar | null,
    ) => Effect.Effect<boolean, BotStoreError>;
    readonly memorySnapshot: (
      botId: BotId,
      root: string,
    ) => Effect.Effect<string | null, BotStoreError>;
    readonly deleteBot: (id: BotId) => Effect.Effect<boolean, BotStoreError>;

    /** Routines early R3 linked to a bot, read once to move them into the bot's main chat. */
    readonly listLegacyScheduleBotLinks: () => Effect.Effect<
      ReadonlyArray<LegacyScheduleBotLink>,
      BotStoreError
    >;
    /** Drops the tables of R3's retired inbox, handoffs and routine links. */
    readonly retireLegacyTables: Effect.Effect<void, BotStoreError>;

    /** Settings shared by every bot; defaults when nothing has been saved yet. */
    readonly getGlobalSettings: Effect.Effect<BotGlobalSettings, BotStoreError>;
    readonly setGlobalSettings: (
      settings: BotGlobalSettings,
    ) => Effect.Effect<BotGlobalSettings, BotStoreError>;

    readonly getRouterCursor: (key: string) => Effect.Effect<number, BotStoreError>;
    /** Advances monotonically; a stale sequence never moves the cursor backwards. */
    readonly advanceRouterCursor: (
      key: string,
      lastSequence: number,
    ) => Effect.Effect<number, BotStoreError>;
    readonly claimHatchCheckupOffer: (id: BotId) => Effect.Effect<boolean, BotStoreError>;
    /** One-time R3 data steps, recorded so each runs once per install. */
    readonly isStepDone: (key: string) => Effect.Effect<boolean, BotStoreError>;
    readonly markStepDone: (key: string) => Effect.Effect<void, BotStoreError>;
    /** Runs the step again on the next start. */
    readonly markStepPending: (key: string) => Effect.Effect<void, BotStoreError>;
    /** What a move-in from the R3 install `sourceEnvironmentId` wrote: source key to target key. */
    readonly listMoveInItems: (
      sourceEnvironmentId: string,
      kind: "thread" | "bot",
    ) => Effect.Effect<ReadonlyMap<string, string>, BotStoreError>;
    /** Routines archiving paused, so restoring the bot resumes only those. */
    readonly recordArchivePausedRoutine: (
      botId: BotId,
      taskId: ScheduledTaskId,
    ) => Effect.Effect<void, BotStoreError>;
    readonly listArchivePausedRoutines: (
      botId: BotId,
    ) => Effect.Effect<ReadonlyArray<ScheduledTaskId>, BotStoreError>;
    readonly forgetArchivePausedRoutine: (
      botId: BotId,
      taskId: ScheduledTaskId,
    ) => Effect.Effect<void, BotStoreError>;
  }
>()("t3/bots/BotStore") {}

const BotRecordJson = Schema.fromJsonString(BotRecordSchema);
const encodeBot = Schema.encodeEffect(BotRecordJson);
const decodeBot = Schema.decodeUnknownEffect(BotRecordJson);

const BotGlobalSettingsJson = Schema.fromJsonString(BotGlobalSettingsSchema);
const encodeGlobalSettings = Schema.encodeEffect(BotGlobalSettingsJson);
const decodeGlobalSettings = Schema.decodeUnknownEffect(BotGlobalSettingsJson);
const GLOBAL_SETTINGS_KEY = "global";
const DEFAULT_BOT_GLOBAL_SETTINGS: BotGlobalSettings = {
  defaultModelSelection: null,
  defaultVaultPath: null,
};

const storeError = (operation: string) => (cause: unknown) =>
  new BotStoreError({ operation, cause });

export const vaultBotRoot = (path: Path.Path, vault: string, id: BotId) =>
  path.join(vault, "SinaBot", id);

const make = Effect.fn("BotStore.make")(function* (botsRoot?: string) {
  const sql = yield* BotDatabase.BotDatabase;
  const path = yield* Path.Path;

  const decodeBotRow = Effect.fnUntraced(function* (row: BotRow) {
    const bot = yield* decodeBot(row.payload_json).pipe(Effect.mapError(storeError("bots.decode")));
    if (botsRoot === undefined) return bot;
    const memoryRoot = path.join(botsRoot, bot.id);
    if (path.dirname(memoryRoot) !== botsRoot || path.basename(memoryRoot) !== bot.id) {
      return yield* new BotStoreError({
        operation: "bots.decode",
        cause: new Error("Bot ID must be a single path component."),
      });
    }
    // Copied state can contain absolute paths from the previous install or host.
    const activeRoot =
      bot.vaultPath == null ? memoryRoot : vaultBotRoot(path, bot.vaultPath, bot.id);
    return bot.memoryRoot === activeRoot ? bot : { ...bot, memoryRoot: activeRoot };
  });
  const creationCounts = Effect.fnUntraced(function* (threadId: ThreadId | null, at: string) {
    const now = DateTime.makeUnsafe(at);
    const hourAgo = DateTime.formatIso(DateTime.subtract(now, { hours: 1 }));
    const dayAgo = DateTime.formatIso(DateTime.subtract(now, { hours: 24 }));
    const [counts] = yield* sql<FactoryCreationCounts>`
      SELECT (SELECT COUNT(*) FROM bots) AS fleet,
        (SELECT COUNT(*) FROM bot_factory_creations
          WHERE thread_id = ${threadId} AND created_at > ${hourAgo}) AS burst,
        (SELECT COUNT(*) FROM bot_factory_creations
          WHERE thread_id = ${threadId} AND created_at > ${dayAgo}) AS daily
    `.pipe(Effect.mapError(storeError("bots.count")));
    return {
      fleet: Number(counts?.fleet ?? 0),
      burst: Number(counts?.burst ?? 0),
      daily: Number(counts?.daily ?? 0),
    };
  });

  const saveAvatarImage = (botId: BotId, image: StoredBotAvatar | null) =>
    (image === null
      ? sql`DELETE FROM bot_avatars WHERE bot_id = ${botId}`
      : sql`
          INSERT INTO bot_avatars (bot_id, hash, base64) VALUES (${botId}, ${image.hash}, ${image.base64})
          ON CONFLICT (bot_id) DO UPDATE SET hash = excluded.hash, base64 = excluded.base64
        `
    ).pipe(Effect.mapError(storeError("bots.avatar")));

  return BotStore.of({
    countFactoryCreations: Effect.fn("BotStore.countFactoryCreations")(creationCounts),

    createBot: Effect.fn("BotStore.createBot")(function* (bot, initialize, options) {
      const payloadJson = yield* encodeBot(bot).pipe(Effect.mapError(storeError("bots.encode")));
      const threadId =
        bot.provenance?.kind === "thread" || bot.provenance?.kind === "bot"
          ? bot.provenance.threadId
          : null;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const counts = yield* creationCounts(threadId, bot.createdAt);
            if (counts.fleet >= BOT_FLEET_LIMIT) {
              return yield* new BotCreationLimitError({ limit: "fleet" });
            }
            if (counts.daily >= FACTORY_DAILY_LIMIT) {
              return yield* new BotCreationLimitError({ limit: "daily" });
            }
            if (counts.burst >= FACTORY_BURST_LIMIT && options?.pastBurst !== true) {
              return yield* new BotCreationLimitError({ limit: "burst" });
            }
            yield* sql`
          INSERT INTO bots (id, handle, payload_json, archived_at, created_at, updated_at)
          VALUES (
            ${bot.id}, ${bot.handle}, ${payloadJson}, ${bot.archivedAt}, ${bot.createdAt}, ${bot.updatedAt}
          )
        `.pipe(Effect.mapError(storeError("bots.insert")));
            if (threadId !== null) {
              yield* sql`
            INSERT INTO bot_factory_creations (bot_id, thread_id, created_at)
            VALUES (${bot.id}, ${threadId}, ${bot.createdAt})
          `.pipe(Effect.mapError(storeError("bots.recordCreation")));
            }
            if (options?.image !== undefined) yield* saveAvatarImage(bot.id, options.image);
            if (initialize !== undefined) yield* initialize;
          }),
        )
        .pipe(
          Effect.catchTags({ SqlError: (error) => Effect.fail(storeError("bots.create")(error)) }),
        );
    }),

    getBot: Effect.fn("BotStore.getBot")(function* (id) {
      const rows = yield* sql<BotRow>`SELECT * FROM bots WHERE id = ${id}`.pipe(
        Effect.mapError(storeError("bots.get")),
      );
      const row = rows[0];
      return row === undefined ? null : yield* decodeBotRow(row);
    }),

    getAvatarImage: Effect.fn("BotStore.getAvatarImage")(function* (id, hash) {
      const [row] = yield* sql<{ readonly base64: string }>`
        SELECT base64 FROM bot_avatars WHERE bot_id = ${id} AND hash = ${hash}
      `.pipe(Effect.mapError(storeError("bots.avatar.get")));
      return row?.base64 ?? null;
    }),

    getBotByHandle: Effect.fn("BotStore.getBotByHandle")(function* (handle) {
      const rows = yield* sql<BotRow>`
        SELECT * FROM bots WHERE handle = ${handle} AND archived_at IS NULL LIMIT 1
      `.pipe(Effect.mapError(storeError("bots.getByHandle")));
      const row = rows[0];
      return row === undefined ? null : yield* decodeBotRow(row);
    }),

    listBots: Effect.fn("BotStore.listBots")(function* (input) {
      const rows = yield* sql<BotRow>`
        SELECT * FROM bots
        WHERE ${sql.and(input?.includeArchived === true ? [] : [sql`archived_at IS NULL`])}
        ORDER BY handle ASC, id ASC
      `.pipe(Effect.mapError(storeError("bots.list")));
      return yield* Effect.forEach(rows, decodeBotRow);
    }),

    updateBot: Effect.fn("BotStore.updateBot")(function* (
      bot: BotRecord,
      syncIdentity?: Effect.Effect<unknown, BotStoreError>,
      snapshot?: { readonly root: string; readonly fingerprint: string },
      image?: StoredBotAvatar | null,
    ) {
      const payloadJson = yield* encodeBot(bot).pipe(Effect.mapError(storeError("bots.encode")));
      const update = sql`
        UPDATE bots SET
          handle = ${bot.handle}, payload_json = ${payloadJson}, archived_at = ${bot.archivedAt},
          created_at = ${bot.createdAt}, updated_at = ${bot.updatedAt}
        WHERE id = ${bot.id}
        RETURNING id
      `.pipe(Effect.mapError(storeError("bots.update")));
      if (syncIdentity === undefined && snapshot === undefined && image === undefined) {
        return (yield* update).length > 0;
      }
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            if ((yield* update).length === 0) return false;
            if (image !== undefined) yield* saveAvatarImage(bot.id, image);
            if (syncIdentity !== undefined) yield* syncIdentity;
            if (snapshot !== undefined) {
              yield* sql`
                INSERT INTO bot_memory_snapshots (bot_id, root, fingerprint)
                VALUES (${bot.id}, ${snapshot.root}, ${snapshot.fingerprint})
                ON CONFLICT (bot_id, root) DO UPDATE SET fingerprint = excluded.fingerprint
              `;
            }
            return true;
          }),
        )
        .pipe(
          Effect.catchTags({ SqlError: (error) => Effect.fail(storeError("bots.update")(error)) }),
        );
    }),

    memorySnapshot: Effect.fn("BotStore.memorySnapshot")(function* (botId, root) {
      const [row] = yield* sql<{ readonly fingerprint: string }>`
        SELECT fingerprint FROM bot_memory_snapshots WHERE bot_id = ${botId} AND root = ${root}
      `.pipe(Effect.mapError(storeError("bots.memorySnapshot")));
      return row?.fingerprint ?? null;
    }),

    claimHatchCheckupOffer: Effect.fn("BotStore.claimHatchCheckupOffer")(function* (id) {
      const at = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql`
        INSERT OR IGNORE INTO bot_router_cursor (key, last_sequence, updated_at)
        VALUES (${`hatch:checkup:${id}`}, 1, ${at})
        RETURNING key
      `.pipe(Effect.mapError(storeError("bots.claimHatchCheckupOffer")));
      return rows.length > 0;
    }),

    isStepDone: Effect.fn("BotStore.isStepDone")(function* (key) {
      const rows = yield* sql`
        SELECT 1 FROM bot_router_cursor WHERE key = ${`step:${key}`}
      `.pipe(Effect.mapError(storeError("bots.isStepDone")));
      return rows.length > 0;
    }),

    markStepDone: Effect.fn("BotStore.markStepDone")(function* (key) {
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT OR IGNORE INTO bot_router_cursor (key, last_sequence, updated_at)
        VALUES (${`step:${key}`}, 1, ${at})
      `.pipe(Effect.mapError(storeError("bots.markStepDone")));
    }),

    markStepPending: Effect.fn("BotStore.markStepPending")(function* (key) {
      yield* sql`
        DELETE FROM bot_router_cursor WHERE key = ${`step:${key}`}
      `.pipe(Effect.mapError(storeError("bots.markStepPending")));
    }),

    listMoveInItems: Effect.fn("BotStore.listMoveInItems")(function* (sourceEnvironmentId, kind) {
      const rows = yield* sql<{ readonly source_key: string; readonly target_key: string }>`
        SELECT source_key, target_key FROM r3_move_in_items
        WHERE source_env_id = ${sourceEnvironmentId} AND kind = ${kind}
      `.pipe(Effect.mapError(storeError("r3_move_in_items.list")));
      return new Map(rows.map((row) => [row.source_key, row.target_key]));
    }),

    recordArchivePausedRoutine: Effect.fn("BotStore.recordArchivePausedRoutine")(
      function* (botId, taskId) {
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT OR IGNORE INTO bot_archive_paused_routines (scheduled_task_id, bot_id, paused_at)
          VALUES (${taskId}, ${botId}, ${at})
        `.pipe(Effect.mapError(storeError("bot_archive_paused_routines.record")));
      },
    ),

    listArchivePausedRoutines: Effect.fn("BotStore.listArchivePausedRoutines")(function* (botId) {
      const rows = yield* sql<{ readonly scheduled_task_id: string }>`
        SELECT scheduled_task_id FROM bot_archive_paused_routines WHERE bot_id = ${botId}
      `.pipe(Effect.mapError(storeError("bot_archive_paused_routines.list")));
      return rows.map((row) => row.scheduled_task_id as ScheduledTaskId).toSorted();
    }),

    forgetArchivePausedRoutine: Effect.fn("BotStore.forgetArchivePausedRoutine")(
      function* (botId, taskId) {
        yield* sql`
          DELETE FROM bot_archive_paused_routines
          WHERE bot_id = ${botId} AND scheduled_task_id = ${taskId}
        `.pipe(Effect.mapError(storeError("bot_archive_paused_routines.forget")));
      },
    ),

    deleteBot: Effect.fn("BotStore.deleteBot")(function* (id) {
      const rows = yield* sql`DELETE FROM bots WHERE id = ${id} RETURNING id`.pipe(
        Effect.mapError(storeError("bots.delete")),
      );
      return rows.length > 0;
    }),

    listLegacyScheduleBotLinks: Effect.fn("BotStore.listLegacyScheduleBotLinks")(function* () {
      const table = yield* sql`
        SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'bot_schedule_links'
      `.pipe(Effect.mapError(storeError("bot_schedule_links.exists")));
      if (table.length === 0) return [];
      const rows = yield* sql<{ readonly scheduled_task_id: string; readonly bot_id: string }>`
        SELECT scheduled_task_id, bot_id FROM bot_schedule_links ORDER BY scheduled_task_id ASC
      `.pipe(Effect.mapError(storeError("bot_schedule_links.list")));
      return rows.map((row) => ({
        scheduledTaskId: row.scheduled_task_id as ScheduledTaskId,
        botId: row.bot_id as BotId,
      }));
    }),

    retireLegacyTables: sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DROP TABLE IF EXISTS bot_inbox_items`;
          yield* sql`DROP TABLE IF EXISTS bot_handoffs`;
          yield* sql`DROP TABLE IF EXISTS bot_schedule_links`;
        }),
      )
      .pipe(Effect.mapError(storeError("legacyTables.drop"))),

    getGlobalSettings: Effect.gen(function* () {
      const rows = yield* sql<{ readonly value_json: string }>`
        SELECT value_json FROM bot_settings WHERE key = ${GLOBAL_SETTINGS_KEY}
      `.pipe(Effect.mapError(storeError("bot_settings.get")));
      const row = rows[0];
      if (row === undefined) return DEFAULT_BOT_GLOBAL_SETTINGS;
      // A row an older or newer build cannot read falls back to defaults rather than failing bots.
      return yield* decodeGlobalSettings(row.value_json).pipe(
        Effect.map((settings) => ({ ...DEFAULT_BOT_GLOBAL_SETTINGS, ...settings })),
        Effect.orElseSucceed(() => DEFAULT_BOT_GLOBAL_SETTINGS),
      );
    }),

    setGlobalSettings: Effect.fn("BotStore.setGlobalSettings")(function* (settings) {
      const valueJson = yield* encodeGlobalSettings(settings).pipe(
        Effect.mapError(storeError("bot_settings.encode")),
      );
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO bot_settings (key, value_json, updated_at)
        VALUES (${GLOBAL_SETTINGS_KEY}, ${valueJson}, ${updatedAt})
        ON CONFLICT (key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError(storeError("bot_settings.set")));
      return settings;
    }),

    getRouterCursor: Effect.fn("BotStore.getRouterCursor")(function* (key) {
      const rows = yield* sql<{ readonly last_sequence: number | bigint }>`
        SELECT last_sequence FROM bot_router_cursor WHERE key = ${key}
      `.pipe(Effect.mapError(storeError("bot_router_cursor.get")));
      return Number(rows[0]?.last_sequence ?? 0);
    }),

    advanceRouterCursor: Effect.fn("BotStore.advanceRouterCursor")(function* (key, lastSequence) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const at = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              INSERT INTO bot_router_cursor (key, last_sequence, updated_at)
              VALUES (${key}, ${lastSequence}, ${at})
              ON CONFLICT (key) DO UPDATE SET
                last_sequence = MAX(bot_router_cursor.last_sequence, excluded.last_sequence),
                updated_at = excluded.updated_at
            `;
            const rows = yield* sql<{ readonly last_sequence: number | bigint }>`
              SELECT last_sequence FROM bot_router_cursor WHERE key = ${key}
            `;
            return Number(rows[0]?.last_sequence ?? lastSequence);
          }),
        )
        .pipe(Effect.mapError(storeError("bot_router_cursor.advance")));
    }),
  });
});

export const layer = Layer.effect(
  BotStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* make(path.join(config.stateDir, "bots"));
  }),
);

export const layerTest = (filename = ":memory:") =>
  Layer.effect(BotStore, make()).pipe(Layer.provideMerge(BotDatabase.layer({ filename })));
