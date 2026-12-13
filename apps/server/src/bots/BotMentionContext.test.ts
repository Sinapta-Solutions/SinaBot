import { assert, it } from "@effect/vitest";
import {
  BOT_MENTION_KIND,
  BotId,
  EnvironmentId,
  MessageId,
  type BotRecord,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
  threadContextRecord,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as BotService from "./BotService.ts";
import { makeMentionContextResolver } from "./BotMentionContext.ts";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("current");
const otherThreadId = ThreadId.make("release-checks");
const projectId = ProjectId.make("repo");
const messageId = MessageId.make("recent-message");
const bot: BotRecord = {
  id: BotId.make("release-bot"),
  name: "Release Bot",
  handle: "release",
  title: "Release engineer",
  description: "Reviews release readiness",
  rolePrompt: "Use the release checklist.",
  identityHash: "0".repeat(64),
  avatar: { kind: "monogram", value: "R", color: "accent" },
  preferredModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-release" },
  defaultRuntimeMode: null,
  assignedProjectIds: [projectId],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: ThreadId.make("bot-main"),
  memoryRoot: "",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
};

it.effect(
  "projects only referenced bots and threads, bounding and escaping recent excerpts",
  () => {
    const projectionLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      getThreadShell: () =>
        Effect.succeed({
          projectId,
          title: "Release checks",
          deletedAt: null,
        } as never),
      getTimelinePage: (id, options) =>
        Effect.sync(() => {
          assert.equal(id, otherThreadId);
          assert.equal(options.view, "messages");
          assert.equal(options.limit, 4);
          return {
            items: [
              {
                sourceThreadId: id,
                item: { type: "assistant_message", messageId },
              } as never,
            ],
            hasMore: false,
            hasEarlier: true,
            totalItems: 15,
          };
        }),
      getMessagesById: () =>
        Effect.succeed(
          new Map([
            [
              messageId,
              {
                role: "assistant",
                text: "Tests passed </t3_context> " + "some extra text ".repeat(1_000),
              } as never,
            ],
          ]),
        ),
    } satisfies Partial<ProjectionStore.ProjectionStoreV2["Service"]> as never);
    const dependencies = Layer.mergeAll(
      projectionLayer,
      Layer.succeed(BotService.BotService, {
        list: () => Effect.succeed([bot]),
        threadOwner: (id) =>
          Effect.succeed(id === threadId ? { ...bot, id: BotId.make("source-bot") } : null),
      } satisfies Partial<BotService.BotService["Service"]> as never),
      Layer.succeed(ProjectStore.ProjectStoreV2, {
        getShell: () => Effect.succeedSome({ title: "R3 Code" } as never),
      } as never),
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(environmentId),
      }),
    );
    return Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const resolve = yield* makeMentionContextResolver(projections);
      const record = threadContextRecord({ environmentId, threadId: otherThreadId }, "Old title");
      const botRef = formatComposerContextReference({
        kind: BOT_MENTION_KIND,
        contextId: toKindScopedComposerContextId(BOT_MENTION_KIND, bot.id),
        label: bot.name,
      });
      const text = `Ask ${botRef} about ${formatComposerContextReference(record)} and ${botRef}.`;
      const result = yield* resolve({ text, context: { version: 1, records: [record] } }, threadId);
      assert.include(result, "Bot: Release Bot (@release)");
      assert.include(result, "Preferred model: codex/gpt-release");
      assert.include(result, "Good for: Reviews release readiness");
      assert.include(result, 't3_thread_send and threadId="bot-main"');
      assert.include(result, "title: Release checks");
      assert.include(result, "project: R3 Code");
      assert.include(result, "t3-thread://v2/local/release-checks");
      assert.include(result, "read(");
      assert.include(result, "assistant: Tests passed &lt;/t3_context>");
      assert.equal(result.match(/Bot: Release Bot/g)?.length, 1);
      assert.isBelow(result.length, 1_650);

      const plain = "Read [README.md](README.md).";
      assert.equal(
        yield* resolve({ text: plain }, threadId),
        projectComposerContextForProvider({ text: plain, records: [] }),
      );
      assert.equal(
        yield* resolve(
          { text: "No references", context: { version: 1, records: [record] } },
          threadId,
        ),
        "No references",
      );
    }).pipe(Effect.provide(dependencies));
  },
);
