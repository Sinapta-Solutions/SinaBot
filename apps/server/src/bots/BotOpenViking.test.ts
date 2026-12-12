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
    const claude = ProviderInstanceId.make("claude-fixture");
    const runId = RunId.make("fixture-run");
    const threadId = ThreadId.make("first-thread");
    const apiKey = "inert-fixture-key";
    const endpoint = "http://127.0.0.1:1933";
    const documents = new Map<string, string>();
    let writes = 0;
    let searches = 0;
    let loseReply = true;
    let session: string | undefined;
    let messageCount = 0;
    let commitCount = 0;
    let loseCommitReply = true;
    let batches = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      assert.equal(request.redirect, "error");
      if (request.headers.get("x-api-key") !== apiKey) return new Response(null, { status: 401 });
      const match = /^(\/api\/v1\/sessions\/sinabot-[a-f0-9]{64})(.*)$/.exec(path);
      if (match) {
        session ??= match[1];
        assert.equal(match[1], session);
        switch (match[2]) {
          case "":
            assert.equal(new URL(request.url).searchParams.get("auto_create"), "true");
            return Response.json({
              status: "ok",
              result: { message_count: messageCount, commit_count: commitCount },
            });
          case "/messages/batch":
            assert.deepEqual(await request.json(), {
              messages: [
                { role: "user", content: "Call me Mari and use exponential retry for uploads." },
              ],
            });
            batches++;
            messageCount++;
            return new Response(null, { status: 503 });
          case "/commit":
            assert.deepEqual(await request.json(), { keep_recent_count: 0 });
            messageCount = 0;
            commitCount++;
            if (loseCommitReply) {
              loseCommitReply = false;
              return new Response(null, { status: 503 });
            }
            return Response.json({ status: "ok", result: { archived: true } });
        }
      }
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
            readonly target_uri: readonly string[];
            readonly context_type: readonly string[];
            readonly limit: number;
          };
          assert.include([3, 5], body.limit);
          assert.deepEqual(body.target_uri, [
            "viking://user/fixture_user/resources/sinabot",
            "viking://user/fixture_user/memories",
          ]);
          assert.deepEqual(body.context_type, ["resource", "memory"]);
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
              memories:
                commitCount === 0
                  ? []
                  : [
                      {
                        uri: "viking://user/other/memories/decisions/hidden.md",
                        abstract: "Other user's memory",
                        score: 1,
                      },
                      {
                        uri: "viking://user/fixture_user/memories/../other/hidden.md",
                        abstract: "Outside the memory folder",
                        score: 1,
                      },
                      {
                        uri: "viking://user/fixture_user/memories/preferences/uploads.md",
                        abstract: "Use exponential retry for uploads.",
                        content: "Mari prefers exponential retry for uploads.",
                        score: 0.98,
                      },
                    ],
            },
          });
        }
        case "/api/v1/content/read":
          assert.equal(
            new URL(request.url).searchParams.get("uri"),
            "viking://user/fixture_user/memories/profile.md",
          );
          return commitCount > 0
            ? Response.json({ status: "ok", result: "Call the user Mari." })
            : new Response(null, { status: 404 });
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
      assert.deepEqual(configured.externalCapture, []);
      yield* Effect.flip(service.configure({ endpoint, apiKey: "wrong-key" }));
      assert.isTrue(service.captureEnabled());

      const facts = [
        { kind: "decision" as const, text: "Use exponential retry for uploads." },
        { kind: "preference" as const, text: `API key: ${apiKey}` },
      ];
      const input = { botId: bot, threadId, runId, facts };
      yield* service.begin(input);
      assert.isTrue(yield* service.awaitsCapture(threadId, runId));
      assert.isTrue(yield* service.stage(input));
      assert.isFalse(yield* service.awaitsCapture(threadId, runId));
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

      for (const [id, completed, request] of [
        ["cancelled", false, "Cancelled turn"],
        ["sensitive", true, "Minha senha é abc123"],
      ] as const) {
        const rejectedRun = RunId.make(id);
        yield* service.begin({ ...input, runId: rejectedRun });
        yield* service.finish(threadId, rejectedRun, completed, { request });
        assert.isFalse(yield* service.awaitsCapture(threadId, rejectedRun));
      }
      yield* service.drain;
      assert.isUndefined(session);

      const autoRun = RunId.make("automatic-shared-run");
      yield* service.begin({ ...input, runId: autoRun });
      yield* service.finish(threadId, autoRun, true, {
        request: "Call me Mari and use exponential retry for uploads.",
        reply: `The API key is ${apiKey}`,
      });
      yield* service.drain;
      assert.equal((yield* service.settings).retrying, 1);
      yield* TestClock.adjust("15 seconds");
      yield* service.drain;
      assert.equal((yield* service.settings).retrying, 1);
      yield* TestClock.adjust("30 seconds");
      yield* service.drain;
      assert.equal((yield* service.settings).pending, 0);
      assert.equal(batches, 1);
      assert.equal(commitCount, 1);
      assert.deepEqual(
        (yield* service.recall("upload retry")).map(({ source }) => source),
        ["profile.md", "uploads.md", "run-ee.md", `run-${Buffer.from(runId).toString("hex")}.md`],
      );
      assert.equal(
        (yield* service.recall("upload retry", true))[0]?.text,
        "Mari prefers exponential retry for uploads.",
      );

      const disabled = yield* service.configure({ endpoint: null });
      assert.equal(disabled.status, "disabled");
      assert.isFalse(service.captureEnabled());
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
              Layer.succeed(ServerEnvironment.ServerEnvironment, {
                getEnvironmentId: Effect.succeed(EnvironmentId.make("fixture-env")),
              } satisfies Partial<ServerEnvironment.ServerEnvironment["Service"]> as never),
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
