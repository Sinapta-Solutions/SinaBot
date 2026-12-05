import {
  type BotId,
  type BotMemoryFact,
  type BotOpenVikingSettings,
  type BotOpenVikingUpdateInput,
  BotOperationError,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import * as BotDatabase from "./BotDatabase.ts";

const CONFIG_SECRET = "sinabot-openviking";
const MAX_RESPONSE = 128 * 1024;
// OpenViking's local dense index returns about 0.5 for orthogonal vectors.
const MIN_SCORE = 0.68;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const StoredConnection = Schema.Struct({
  endpoint: Schema.String,
  apiKey: Schema.NullOr(Schema.String),
  user: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/)),
  fingerprint: Schema.String,
});
type StoredConnection = typeof StoredConnection.Type;
const storedJson = Schema.fromJsonString(StoredConnection);
const decodeStored = Schema.decodeUnknownEffect(storedJson);
const encodeStored = Schema.encodeEffect(storedJson);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeIdentity = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Literal("ok"),
    result: Schema.Struct({
      initialized: Schema.Literal(true),
      user: StoredConnection.fields.user,
    }),
  }),
);
const SearchHits = Schema.Array(
  Schema.Struct({
    uri: Schema.String,
    score: Schema.Number,
    abstract: Schema.String,
    content: Schema.optional(Schema.String),
  }),
);
const decodeSearch = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Literal("ok"),
    result: Schema.Struct({
      resources: SearchHits,
      memories: Schema.optional(SearchHits),
    }),
  }),
);
const decodeWrite = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Literal("ok"),
    result: Schema.Struct({ uri: Schema.String }),
  }),
);
const decodeProfile = Schema.decodeUnknownEffect(
  Schema.Struct({ status: Schema.Literal("ok"), result: Schema.String }),
);
const decodeSession = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Literal("ok"),
    result: Schema.Struct({ message_count: Schema.Number, commit_count: Schema.Number }),
  }),
);
const decodeAccepted = Schema.decodeUnknownEffect(Schema.Struct({ status: Schema.Literal("ok") }));
const decodeCommit = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Literal("ok"),
    result: Schema.Struct({ archived: Schema.Literal(true) }),
  }),
);
const captureMessagesJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({ role: Schema.Literals(["user", "assistant"]), content: Schema.String }),
  ),
);
const decodeCaptureMessages = Schema.decodeUnknownEffect(captureMessagesJson);
const encodeCaptureMessages = Schema.encodeEffect(captureMessagesJson);
interface CaptureOrigin {
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}
interface TurnCapture {
  readonly request: string;
  readonly reply?: string | undefined;
}

interface CaptureRow {
  readonly run_id: string;
  readonly bot_id: string;
  readonly content: string;
  readonly attempts: number;
}

const unsafeContent =
  /(?:```|-----BEGIN |\b(?:bearer\s+\S+|(?:api[-_ ]?key|password|passphrase|senha|credential|credencial|secret|segredo|access[-_ ]?token|pin)\s*(?:[:=]|\bis\b|é)\s*\S+)|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA)[A-Za-z0-9_-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|https?:\/\/[^\s]+[?@]|\b[A-Za-z0-9_-]{36,}\b)/iu;
const safeText = (text: string, max: number) => {
  const value = text.trim();
  return value === "" || unsafeContent.test(value) ? "" : value.replace(/\s+/g, " ").slice(0, max);
};

const failure = (message: string) => new BotOperationError({ message });
const unavailable = () => failure("OpenViking is unavailable or rejected the request.");
const persistence = () => failure("Could not save or read OpenViking state on this environment.");

export class BotOpenViking extends Context.Service<
  BotOpenViking,
  {
    readonly settings: Effect.Effect<BotOpenVikingSettings, BotOperationError>;
    readonly configure: (
      input: BotOpenVikingUpdateInput,
    ) => Effect.Effect<BotOpenVikingSettings, BotOperationError>;
    readonly captureEnabled: () => boolean;
    readonly recall: (
      subject: string,
      detailed?: boolean,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly source: string; readonly text: string }>,
      BotOperationError
    >;
    readonly begin: (input: CaptureOrigin) => Effect.Effect<void, BotOperationError>;
    readonly awaitsCapture: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<boolean, BotOperationError>;
    readonly stage: (
      input: CaptureOrigin & {
        readonly facts: readonly BotMemoryFact[];
      },
    ) => Effect.Effect<boolean, BotOperationError>;
    readonly finish: (
      threadId: ThreadId,
      runId: RunId,
      completed: boolean,
      turn?: TurnCapture,
    ) => Effect.Effect<boolean, BotOperationError>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void, BotOperationError>;
  }
>()("t3/bots/BotOpenViking") {}

const segment = (value: string) => Hex.encode(encoder.encode(value));

const make = Effect.gen(function* () {
  const sql = yield* BotDatabase.BotDatabase;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const exclusive = (yield* Semaphore.make(1)).withPermits(1);
  const ready = yield* Queue.sliding<void>(1);
  let connection = yield* secrets.get(CONFIG_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(null),
        onSome: (value) => decodeStored(decoder.decode(value)),
      }),
    ),
    Effect.catch(() =>
      Effect.logWarning("Could not load OpenViking settings").pipe(Effect.as(null)),
    ),
  );
  let status: BotOpenVikingSettings["status"] = connection === null ? "disabled" : "unavailable";

  const memoryRoot = (stored: StoredConnection) => `viking://user/${stored.user}/resources/sinabot`;
  const extractedRoot = (stored: StoredConnection) => `viking://user/${stored.user}/memories`;

  const request = Effect.fn("BotOpenViking.request")(function* (
    target: Pick<StoredConnection, "endpoint" | "apiKey">,
    path: string,
    body?: object,
  ) {
    const base =
      body === undefined
        ? HttpClientRequest.get(`${target.endpoint}${path}`)
        : HttpClientRequest.bodyJsonUnsafe(
            HttpClientRequest.post(`${target.endpoint}${path}`),
            body,
          );
    const authenticated =
      target.apiKey === null ? base : HttpClientRequest.setHeader(base, "x-api-key", target.apiKey);
    const response = yield* http
      .execute(authenticated)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.mapError(unavailable),
      );
    if (response.status < 200 || response.status >= 300) return yield* unavailable();
    const text = yield* response.stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (current, chunk) =>
          current.length > MAX_RESPONSE ? current : (current + chunk).slice(0, MAX_RESPONSE + 1),
      ),
      Effect.mapError(unavailable),
    );
    if (text.length > MAX_RESPONSE) return yield* unavailable();
    return yield* decodeJson(text).pipe(Effect.mapError(unavailable));
  }, Effect.scoped);

  const identify = (target: Pick<StoredConnection, "endpoint" | "apiKey">) =>
    request(target, "/api/v1/system/status").pipe(
      Effect.flatMap(decodeIdentity),
      Effect.timeout("5 seconds"),
      Effect.map((identity) => identity.result.user),
      Effect.mapError(unavailable),
    );

  const settings = Effect.gen(function* () {
    const current = connection;
    if (current === null)
      return {
        endpoint: null,
        hasApiKey: false,
        externalCapture: [],
        status: "disabled",
        pending: 0,
        retrying: 0,
      } satisfies BotOpenVikingSettings;
    const [counts] = yield* sql<{ readonly pending: number; readonly retrying: number | null }>`
      SELECT COUNT(*) AS pending, SUM(attempts > 0) AS retrying FROM bot_viking_capture
      WHERE connection = ${current.fingerprint} AND state = 'pending'
    `.pipe(Effect.mapError(persistence));
    return {
      endpoint: current.endpoint,
      hasApiKey: current.apiKey !== null,
      externalCapture: [],
      status,
      pending: counts?.pending ?? 0,
      retrying: counts?.retrying ?? 0,
    } satisfies BotOpenVikingSettings;
  });

  const configure: BotOpenViking["Service"]["configure"] = Effect.fn("BotOpenViking.configure")(
    function* (input) {
      if (input.endpoint === null) {
        yield* secrets.remove(CONFIG_SECRET).pipe(Effect.mapError(persistence));
        connection = null;
        status = "disabled";
        return yield* settings;
      }
      const endpointError = failure(
        "Enter an HTTPS OpenViking address or an HTTP address on this machine.",
      );
      const address = input.endpoint;
      const url = yield* Effect.try({ try: () => new URL(address), catch: () => endpointError });
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.protocol !== "https:" &&
          (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
      )
        return yield* endpointError;
      const endpoint = url.href.replace(/\/+$/, "");
      const apiKey =
        input.apiKey === undefined
          ? connection?.endpoint === endpoint
            ? connection.apiKey
            : null
          : input.apiKey.trim() || null;
      if (apiKey !== null && /[^\x21-\x7E]/.test(apiKey))
        return yield* failure("Enter a valid OpenViking API key.");
      const user = yield* identify({ endpoint, apiKey });
      const fingerprint = Hex.encode(
        yield* digest
          .digest(Digest.sha256, encoder.encode(`${endpoint}\n${user}`))
          .pipe(Effect.mapError(persistence)),
      );
      const next = {
        endpoint,
        apiKey,
        user,
        fingerprint,
      };
      const encoded = yield* encodeStored(next).pipe(Effect.mapError(persistence));
      yield* secrets.set(CONFIG_SECRET, encoder.encode(encoded)).pipe(Effect.mapError(persistence));
      connection = next;
      status = "connected";
      yield* Queue.offer(ready, undefined);
      return yield* settings;
    },
    exclusive,
  );

  const captureEnabled = () => connection !== null;

  const captureSession = Effect.fnUntraced(function* (current: StoredConnection, row: CaptureRow) {
    const messages = yield* decodeCaptureMessages(row.content).pipe(Effect.mapError(persistence));
    const sessionId = Hex.encode(
      yield* digest
        .digest(Digest.sha256, encoder.encode(`${environmentId}\n${row.run_id}`))
        .pipe(Effect.mapError(persistence)),
    );
    const sessionPath = `/api/v1/sessions/sinabot-${sessionId}`;
    const { result } = yield* request(current, `${sessionPath}?auto_create=true`).pipe(
      Effect.flatMap(decodeSession),
      Effect.mapError(unavailable),
    );
    // The session belongs to one run. Counters let a retry recover a lost append or commit reply.
    if (result.commit_count > 0 && result.message_count === 0) return;
    if (result.message_count === 0) {
      yield* request(current, `${sessionPath}/messages/batch`, { messages }).pipe(
        Effect.flatMap(decodeAccepted),
        Effect.mapError(unavailable),
      );
    } else if (result.message_count !== messages.length) {
      return yield* unavailable();
    }
    yield* request(current, `${sessionPath}/commit`, { keep_recent_count: 0 }).pipe(
      Effect.flatMap(decodeCommit),
      Effect.mapError(unavailable),
    );
  });

  const drain = Effect.gen(function* () {
    const current = connection;
    if (current === null) return;
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<CaptureRow>`
      SELECT run_id, bot_id, content, attempts FROM bot_viking_capture
      WHERE connection = ${current.fingerprint} AND state = 'pending' AND retry_at <= ${now}
      ORDER BY retry_at, rowid LIMIT 8
    `.pipe(Effect.mapError(persistence));
    for (const row of rows) {
      const uri = `${memoryRoot(current)}/${segment(environmentId)}/${segment(row.bot_id)}/run-${segment(row.run_id)}.md`;
      const send = row.content.startsWith("[")
        ? captureSession(current, row)
        : request(current, "/api/v1/content/write", {
            uri,
            content: row.content,
            mode: "replace",
            wait: true,
          }).pipe(
            Effect.flatMap(decodeWrite),
            Effect.flatMap(({ result }) =>
              result.uri === uri ? Effect.void : Effect.fail(unavailable()),
            ),
          );
      const outcome = yield* send.pipe(Effect.timeout("15 seconds"), Effect.result);
      if (outcome._tag === "Success") {
        yield* sql`UPDATE bot_viking_capture SET state = 'done', content = '' WHERE run_id = ${row.run_id}`.pipe(
          Effect.mapError(persistence),
        );
        status = "connected";
      } else {
        const delay = Math.min(300_000, 15_000 * 2 ** Math.min(row.attempts, 5));
        yield* sql`UPDATE bot_viking_capture SET attempts = attempts + 1, retry_at = ${now + delay} WHERE run_id = ${row.run_id}`.pipe(
          Effect.mapError(persistence),
        );
        status = "unavailable";
        yield* Effect.logWarning("OpenViking capture will retry", {
          runId: row.run_id,
          botId: row.bot_id,
          attempt: row.attempts + 1,
        });
        return;
      }
    }
  }).pipe(exclusive, Effect.withSpan("BotOpenViking.drain"));

  return BotOpenViking.of({
    settings,
    configure,
    captureEnabled,
    recall: Effect.fn("BotOpenViking.recall")(function* (subject, detailed = false) {
      const current = connection;
      if (current === null) return [];
      const query = safeText(subject, 480);
      if (query === "" || (current.apiKey !== null && subject.includes(current.apiKey))) return [];
      const target = memoryRoot(current);
      const extracted = extractedRoot(current);
      const limit = detailed ? 5 : 3;
      const search = request(current, "/api/v1/search/find", {
        query,
        target_uri: [target, extracted],
        context_type: ["resource", "memory"],
        limit,
        level: [2],
        score_threshold: MIN_SCORE,
        ...(detailed ? { read_content: true } : {}),
      }).pipe(
        Effect.flatMap(decodeSearch),
        Effect.timeout(detailed ? "5 seconds" : "1500 millis"),
        Effect.result,
      );
      const profile = detailed
        ? Effect.succeed("")
        : request(
            current,
            `/api/v1/content/read?uri=${encodeURIComponent(`${extracted}/profile.md`)}`,
          ).pipe(
            Effect.flatMap(decodeProfile),
            Effect.timeout("1500 millis"),
            Effect.map(({ result }) =>
              current.apiKey !== null && result.includes(current.apiKey)
                ? ""
                : safeText(result, 900),
            ),
            Effect.orElseSucceed(() => ""),
          );
      const [result, profileText] = yield* Effect.all([search, profile], { concurrency: 2 });
      if (connection !== current) return [];
      const profileNotes = profileText === "" ? [] : [{ source: "profile.md", text: profileText }];
      if (result._tag === "Failure") {
        status = "unavailable";
        if (profileNotes.length > 0) return profileNotes;
        return yield* unavailable();
      }
      status = "connected";
      const notes = [...result.success.result.resources, ...(result.success.result.memories ?? [])]
        .sort((a, b) => b.score - a.score)
        .flatMap((hit) => {
          if (hit.score < MIN_SCORE) return [];
          const file = hit.uri.startsWith(`${target}/`)
            ? /^[a-f0-9]+\/[a-f0-9]+\/(run-[a-f0-9]+\.md)$/.exec(
                hit.uri.slice(target.length + 1),
              )?.[1]
            : hit.uri.startsWith(`${extracted}/`)
              ? /^(?:(?!\.{1,2}\/)[^/%?#]+\/)*([^/%?#]+\.md)$/.exec(
                  hit.uri.slice(extracted.length + 1),
                )?.[1]
              : undefined;
          if (file === undefined) return [];
          if (hit.uri === `${extracted}/profile.md` && profileNotes.length > 0) return [];
          const raw = detailed ? (hit.content ?? hit.abstract) : hit.abstract;
          const text =
            current.apiKey !== null && raw.includes(current.apiKey)
              ? ""
              : safeText(raw, detailed ? 650 : 450);
          return text === "" ? [] : [{ source: file, text }];
        })
        .slice(0, limit);
      return [...profileNotes, ...notes];
    }),
    begin: Effect.fn("BotOpenViking.begin")(function* (input) {
      const current = connection;
      if (current === null) return;
      yield* sql`INSERT INTO bot_viking_capture (run_id, thread_id, bot_id, connection, content, state)
        VALUES (${input.runId}, ${input.threadId}, ${input.botId}, ${current.fingerprint}, '', 'armed')
        ON CONFLICT (run_id) DO NOTHING`.pipe(Effect.mapError(persistence));
    }),
    awaitsCapture: Effect.fn("BotOpenViking.awaitsCapture")(function* (threadId, runId) {
      const current = connection;
      if (current === null) return false;
      const rows = yield* sql`SELECT 1 FROM bot_viking_capture WHERE run_id = ${runId}
        AND thread_id = ${threadId} AND connection = ${current.fingerprint} AND state = 'armed'`.pipe(
        Effect.mapError(persistence),
      );
      return rows.length > 0;
    }),
    stage: Effect.fn("BotOpenViking.stage")(function* (input) {
      const current = connection;
      if (current === null) return false;
      const entries = [
        ...new Set(
          input.facts.slice(0, 4).flatMap(({ kind, text }) => {
            if (/[\r\n]/.test(text)) return [];
            const fact =
              current.apiKey !== null && text.includes(current.apiKey) ? "" : safeText(text, 360);
            return fact === "" ? [] : [`- ${kind}: ${fact}`];
          }),
        ),
      ];
      if (entries.length === 0) return false;
      const content = entries.join("\n");
      const rows =
        yield* sql`INSERT INTO bot_viking_capture (run_id, thread_id, bot_id, connection, content)
        VALUES (${input.runId}, ${input.threadId}, ${input.botId}, ${current.fingerprint}, ${content})
        ON CONFLICT (run_id) DO UPDATE SET state = 'staged', content = excluded.content
        WHERE state = 'armed' AND thread_id = excluded.thread_id AND bot_id = excluded.bot_id
          AND connection = excluded.connection RETURNING run_id`.pipe(Effect.mapError(persistence));
      return rows.length > 0;
    }),
    finish: Effect.fn("BotOpenViking.finish")(function* (threadId, runId, completed, turn) {
      const current = connection;
      const clean = (text: string) =>
        current?.apiKey && text.includes(current.apiKey) ? "" : safeText(text, 480);
      const prompt = completed && current !== null && turn !== undefined ? clean(turn.request) : "";
      const reply = prompt === "" ? "" : clean(turn?.reply ?? "");
      const capture =
        prompt === ""
          ? null
          : yield* encodeCaptureMessages([
              { role: "user", content: prompt },
              ...(reply === "" ? [] : [{ role: "assistant" as const, content: reply }]),
            ]).pipe(Effect.mapError(persistence));
      const queued = completed
        ? yield* sql`
        UPDATE bot_viking_capture
        SET state = 'pending', content = CASE WHEN state = 'armed' THEN ${capture} ELSE content END
        WHERE thread_id = ${threadId} AND run_id = ${runId} AND (
          state = 'staged' OR (state = 'armed' AND connection = ${current?.fingerprint ?? null} AND ${capture} IS NOT NULL)
        ) RETURNING run_id
      `.pipe(Effect.mapError(persistence))
        : [];
      if (queued.length > 0) {
        yield* Queue.offer(ready, undefined);
        return true;
      }
      const discarded = yield* sql`DELETE FROM bot_viking_capture
        WHERE thread_id = ${threadId} AND run_id = ${runId}
          AND state IN ('armed', ${completed ? "armed" : "staged"}) RETURNING run_id`.pipe(
        Effect.mapError(persistence),
      );
      return discarded.length > 0;
    }),
    drain,
    start: Effect.fn("BotOpenViking.start")(function* () {
      yield* forkParked(
        Effect.gen(function* () {
          const current = connection;
          if (current !== null) {
            const identity = yield* identify(current).pipe(Effect.option);
            if (connection === current && Option.getOrNull(identity) === current.user)
              status = "connected";
          }
          return yield* Effect.forever(
            drain.pipe(
              Effect.catch(() => Effect.logWarning("Could not process OpenViking capture queue")),
              Effect.andThen(Queue.take(ready).pipe(Effect.timeoutOption("15 seconds"))),
            ),
          );
        }),
      );
    }),
  });
});

export const layer = Layer.effect(BotOpenViking, make);
