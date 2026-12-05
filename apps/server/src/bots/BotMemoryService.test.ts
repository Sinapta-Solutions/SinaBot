import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type BotRecord, BotId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as BotMemoryService from "./BotMemoryService.ts";

const rolePrompt = "You are Ada.";
const identityHash = "f066db485bfcec9d216487d5d3f04ba34a4fd5299d15ecdc7f62af67b47b6105";
const at = "2026-01-01T00:00:00.000Z";

const bot = (memoryRoot: string): BotRecord => ({
  id: BotId.make("bot:a"),
  name: "Ada",
  handle: "ada",
  rolePrompt,
  identityHash,
  avatar: { kind: "monogram", value: "AD", color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

const memoryLayer = BotMemoryService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const withMemory = <A, E, R>(use: Effect.Effect<A, E, BotMemoryService.BotMemoryService | R>) =>
  use.pipe(Effect.provide(memoryLayer), Effect.scoped);

it.effect("writes, reads, lists and deletes memory files with optimistic hash checks", () =>
  withMemory(
    Effect.gen(function* () {
      const memory = yield* BotMemoryService.BotMemoryService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const memoryRoot = path.join(yield* fs.makeTempDirectoryScoped({ prefix: "outer-" }), "bot");
      const subject = bot(memoryRoot);
      const written = yield* memory.writeFile(subject, {
        relativePath: "topics/project.md",
        content: "project facts",
        expectedSha256: null,
      });
      assert.equal(written.kind, "topic");
      assert.equal(
        (yield* memory.readFile(subject, "topics/project.md"))?.content,
        "project facts",
      );
      assert.deepStrictEqual(
        (yield* memory.listFiles(subject)).map((file) => file.relativePath),
        ["topics/project.md"],
      );

      yield* memory.writeFile(subject, {
        relativePath: "topics/project.md",
        content: "updated facts",
        expectedSha256: written.sha256,
      });
      const conflict = yield* Effect.flip(
        memory.writeFile(subject, {
          relativePath: "topics/project.md",
          content: "stale write",
          expectedSha256: written.sha256,
        }),
      );
      assert.equal(conflict._tag, "BotMemoryConflictError");
      assert.equal(
        (yield* memory.readFile(subject, "topics/project.md"))?.content,
        "updated facts",
      );
      assert.isTrue(yield* memory.deleteFile(subject, "topics/project.md"));
      assert.isFalse(yield* memory.deleteFile(subject, "topics/project.md"));
    }),
  ),
);

it.effect("strictly rejects traversal, absolute paths, unsupported files and symlink escapes", () =>
  withMemory(
    Effect.gen(function* () {
      const memory = yield* BotMemoryService.BotMemoryService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-memory-links-" });
      const memoryRoot = path.join(directory, "bot");
      const subject = bot(memoryRoot);
      for (const relativePath of [
        "../MEMORY.md",
        "topics/../MEMORY.md",
        "/tmp/MEMORY.md",
        "notes/project.md",
        "topics/project.txt",
      ]) {
        const failure = yield* Effect.flip(
          memory.writeFile(subject, { relativePath, content: "escape" }),
        );
        assert.equal(failure._tag, "BotMemoryPathError");
      }

      yield* fs.makeDirectory(memoryRoot, { recursive: true });
      const outside = path.join(directory, "outside.md");
      yield* fs.writeFileString(outside, "secret");
      yield* fs.symlink(outside, path.join(memoryRoot, "MEMORY.md"));
      const symlinkFailure = yield* Effect.flip(memory.readFile(subject, "MEMORY.md"));
      assert.equal(symlinkFailure._tag, "BotMemoryPathError");
      const listFailure = yield* Effect.flip(memory.listFiles(subject));
      assert.equal(listFailure._tag, "BotMemoryPathError");

      const topicMemoryRoot = path.join(directory, "topic-bot");
      yield* fs.makeDirectory(path.join(topicMemoryRoot, "topics"), { recursive: true });
      yield* fs.symlink(outside, path.join(topicMemoryRoot, "topics", "project.md"));
      const topicListFailure = yield* Effect.flip(memory.listFiles(bot(topicMemoryRoot)));
      assert.equal(topicListFailure._tag, "BotMemoryPathError");
    }),
  ),
);

it.effect("syncs identity, detects drift, parses playbooks and bounds prompt memory", () =>
  withMemory(
    Effect.gen(function* () {
      const memory = yield* BotMemoryService.BotMemoryService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const memoryRoot = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-memory-context-" }),
        "bot",
      );
      const subject = bot(memoryRoot);
      const identity = yield* memory.syncIdentity(subject);
      assert.equal(identity.content, rolePrompt);
      assert.isFalse(yield* memory.identityDrift(subject));

      yield* memory.writeFile(subject, {
        relativePath: "MEMORY.md",
        content: `${"x".repeat(12100)}TAIL`,
      });
      yield* memory.writeFile(subject, {
        relativePath: "topics/project.md",
        content: "project facts",
      });
      const playbook = yield* memory.savePlaybook(subject, {
        botId: subject.id,
        slug: "weekly-review",
        title: "Weekly review",
        description: "Review the week",
        content: "1. Inspect\n2. Report",
      });
      assert.equal(playbook.title, "Weekly review");
      assert.equal(playbook.content, "1. Inspect\n2. Report");
      assert.equal((yield* memory.listPlaybooks(subject))[0]?.slug, "weekly-review");
      const playbookFile = yield* memory.readFile(subject, "playbooks/weekly-review.md");
      assert.equal(playbookFile?.kind, "playbook");
      assert.include(playbookFile?.content ?? "", "1. Inspect\n2. Report");

      const context = yield* memory.buildBotPromptContext(subject);
      assert.include(context, "You work in SinaBot.");
      assert.include(context, rolePrompt);
      assert.include(context, `Memory root: ${memoryRoot}`);
      assert.include(context, `Playbooks directory: ${path.join(memoryRoot, "playbooks")}`);
      assert.include(context, "`bot_memory_read` and `bot_playbook_list`");
      assert.include(context, "Never search `~` or `$HOME`");
      assert.include(context, "topics/project.md");
      assert.include(context, "playbooks/weekly-review.md");
      assert.include(
        context,
        "`MEMORY.md` is auto-loaded every turn; `topics/recent-activity.md` tracks recent managed runs.",
      );
      assert.include(
        context,
        "When only local memory is configured, keep brief user preferences and key decisions in `MEMORY.md`.",
      );
      assert.notInclude(context, "TAIL");

      yield* memory.writeFile(subject, {
        relativePath: "IDENTITY.md",
        content: "manually changed",
        expectedSha256: identity.sha256,
      });
      assert.isTrue(yield* memory.identityDrift(subject));
      yield* memory.syncIdentity(subject);
      assert.isFalse(yield* memory.identityDrift(subject));
      yield* memory.deleteFile(subject, "IDENTITY.md");
      assert.isTrue(yield* memory.identityDrift(subject));
    }),
  ).pipe(Effect.provideService(HostProcess.Environment, { T3CODE_APP_FLAVOR: "r3" })),
);
