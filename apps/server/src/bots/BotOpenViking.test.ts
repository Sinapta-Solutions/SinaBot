import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId, EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotOpenViking from "./BotOpenViking.ts";

it.effect(
  "shares topical memory within the account and retries a lost write to the original bot document",
  () => {
    const bot = BotId.make("fixture-bot");
    const codex = ProviderInstanceId.make("codex-fixture");
    const claude = ProviderInstanceId.make("claude-fixture");
    const runId = RunId.make("fixture-run");
    const threadId = ThreadId.make("first-thread");
    const apiKey = "inert-fixture-key";
    const endpoint = "http://127.0.0.1:1933";
    const documents = new Map<string, string>();
    let writes = 0;
    let searches = 0;
    let loseReply = true;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      assert.equal(request.redirect, "error");
      if (request.headers.get("x-api-key") !== apiKey) return new Response(null, { status: 401 });
      switch (path) {
        case "/api/v1/system/status":
          return Response.json({
            status: "ok",
            result: { initialized: true, user: "fixture_user" },
          });
        case "/api/v1/content/write": {
          const body = (await request.json()) as {
            readonly uri: string;
            readonly content: string;
            readonly mode: string;
          };
          assert.equal(body.mode, "replace");
          const origin = ["fixture-env", bot, runId].map((id) => Buffer.from(id).toString("hex"));
          assert.equal(
            body.uri,
            `viking://user/fixture_user/resources/sinabot/${origin[0]}/${origin[1]}/run-${origin[2]}.md`,
          );
          writes++;
          documents.set(body.uri, body.content);
          if (loseReply) {
            loseReply = false;
            return new Response(null, { status: 503 });
          }
          return Response.json({ status: "ok", result: { uri: body.uri } });
        }
        case "/api/v1/search/find": {
          searches++;
          const body = (await request.json()) as {
            readonly query: string;
            readonly target_uri: string;
            readonly limit: number;
          };
          assert.include([3, 5], body.limit);
          assert.equal(body.target_uri, "viking://user/fixture_user/resources/sinabot");
          const resources = [...documents].map(([uri, abstract]) => ({
            uri,
            abstract,
            score: body.query.includes("retry") ? 0.9 : 0.1,
          }));
          return Response.json({
            status: "ok",
            result: {
              resources: [
                {
                  uri: "viking://user/other/resources/sinabot/aa/bb/run-cc.md",
                  abstract: "Decision from another user.",
                  score: 1,
                },
                {
                  uri: "viking://user/fixture_user/resources/sinabot-other/aa/bb/run-cc.md",
                  abstract: "Decision from another collection.",
                  score: 1,
                },
                {
                  uri: "viking://user/fixture_user/resources/sinabot/cc/dd/run-ee.md",
                  abstract: "Another bot chose a retry limit of four.",
                  score: body.query.includes("retry") ? 0.95 : 0.1,
                },
                ...resources,
              ],
            },
          });
        }
        default:
          return new Response(null, { status: 404 });
      }
    };

    return Effect.gen(function* () {
      const sql = yield* BotDatabase.BotDatabase;
      const service = yield* BotOpenViking.BotOpenViking;
      yield* sql`INSERT INTO bots (id, handle, payload_json, created_at, updated_at) VALUES (${bot}, 'fixture', '{}', '', '')`;
      assert.equal((yield* service.settings).status, "disabled");
      yield* Effect.flip(
        service.configure({ endpoint: "http://example.invalid", apiKey, externalCapture: [] }),
      );
      const configured = yield* service.configure({ endpoint, apiKey, externalCapture: [claude] });
      assert.isTrue(configured.hasApiKey);
      assert.notInclude(JSON.stringify(configured), apiKey);
      assert.equal(configured.status, "connected");
      yield* Effect.flip(service.configure({ endpoint, apiKey: "wrong-key", externalCapture: [] }));
      assert.isTrue(service.captureEnabled(codex));
      assert.isFalse(service.captureEnabled(claude));

      const facts = [
        { kind: "decision" as const, text: "Use exponential retry for uploads." },
        { kind: "preference" as const, text: `API key: ${apiKey}` },
      ];
      const input = { botId: bot, threadId, runId, provider: codex, facts };
      assert.isFalse(yield* service.stage({ ...input, provider: claude }));
      assert.isTrue(yield* service.stage(input));
      assert.isFalse(yield* service.stage(input));
      yield* service.drain;
      assert.equal(writes, 0);
      assert.isTrue(yield* service.finish(threadId, runId, true));
      assert.isFalse(yield* service.finish(threadId, runId, true));
      yield* service.drain;
      assert.equal((yield* service.settings).retrying, 1);
      assert.equal(writes, 1);
      yield* TestClock.adjust("15 seconds");
      yield* service.drain;
      assert.equal(writes, 2);
      assert.equal(documents.size, 1);
      assert.equal((yield* service.settings).pending, 0);
      assert.deepEqual([...documents.values()], ["- decision: Use exponential retry for uploads."]);

      assert.deepEqual(
        (yield* service.recall("upload retry")).map(({ text }) => text),
        [
          "Another bot chose a retry limit of four.",
          "- decision: Use exponential retry for uploads.",
        ],
      );
      assert.equal((yield* service.recall("upload retry", true)).length, 2);
      assert.deepEqual(yield* service.recall("garden"), []);
      const searchesBefore = searches;
      assert.deepEqual(yield* service.recall(`password: ${apiKey}`), []);
      assert.equal(searches, searchesBefore);

      const disabled = yield* service.configure({ endpoint: null, externalCapture: [] });
      assert.equal(disabled.status, "disabled");
      assert.isFalse(service.captureEnabled(codex));
      assert.equal(documents.size, 1);
    }).pipe(
      Effect.provide(
        BotOpenViking.layer.pipe(
          Layer.provideMerge(BotDatabase.layer({ filename: ":memory:" })),
          Layer.provide(
            Layer.mergeAll(
              ServerSecretStore.layer.pipe(
                Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "sinabot-viking-" })),
              ),
              Layer.mock(ServerEnvironment.ServerEnvironment)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("fixture-env")),
              }),
              FetchHttpClient.layer,
            ),
          ),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  },
);
