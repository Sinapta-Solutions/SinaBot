import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BotPlaybookId,
  type BotMemoryFile,
  type BotMemoryFileKind,
  type BotPlaybook,
  type BotPlaybookSaveInput,
  type BotRecord,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

const BOT_MEMORY_CONTEXT_MEMORY_BYTES = 12_000;
const BOT_MEMORY_FILE_PATH_PATTERN =
  /^(?:IDENTITY\.md|MEMORY\.md|(?:topics|playbooks)\/[a-z0-9][a-z0-9-_]{0,63}\.md)$/;
const MEMORY_FILE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}\.md$/;
const TRUNCATED_MEMORY_NOTICE = "\n\n[Memory truncated]";

export class BotMemoryPathError extends Schema.TaggedError<
  BotMemoryPathError,
  { readonly brand: unique symbol }
>()("BotMemoryPathError", { relativePath: Schema.String }) {
  override get message(): string {
    return "That bot memory path is not allowed.";
  }
}

export class BotMemoryConflictError extends Schema.TaggedError<
  BotMemoryConflictError,
  { readonly brand: unique symbol }
>()("BotMemoryConflictError", {
  relativePath: Schema.String,
  expectedSha256: Schema.NullOr(Schema.String),
  actualSha256: Schema.NullOr(Schema.String),
}) {
  override get message(): string {
    return "The bot memory file changed since it was read.";
  }
}

export class BotMemoryIoError extends Schema.TaggedError<
  BotMemoryIoError,
  { readonly brand: unique symbol }
>()("BotMemoryIoError", {
  operation: Schema.String,
  relativePath: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A bot memory file operation failed.";
  }
}

type BotMemoryError = BotMemoryPathError | BotMemoryConflictError | BotMemoryIoError;

type MemoryBot = Pick<BotRecord, "id" | "memoryRoot" | "identityHash" | "rolePrompt" | "vaultPath">;

export class BotMemoryDestinationError extends Schema.TaggedError<
  BotMemoryDestinationError,
  { readonly brand: unique symbol }
>()("BotMemoryDestinationError", {
  reason: Schema.Literals(["unavailable", "conflict"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "conflict"
      ? "Bot files changed independently. Compare the two folders and reconcile the edits before trying again."
      : "The bot files could not be moved. Check that both folders are available on the bot's machine.";
  }
}

export class BotMemoryService extends Context.Service<
  BotMemoryService,
  {
    readonly createFolder: (
      bot: MemoryBot,
    ) => Effect.Effect<void, BotMemoryPathError | BotMemoryIoError>;
    readonly readFile: (
      bot: MemoryBot,
      relativePath: string,
    ) => Effect.Effect<BotMemoryFile | null, BotMemoryPathError | BotMemoryIoError>;
    readonly writeFile: (
      bot: MemoryBot,
      input: {
        readonly relativePath: string;
        readonly content: string;
        readonly expectedSha256?: string | null | undefined;
      },
    ) => Effect.Effect<BotMemoryFile, BotMemoryError>;
    readonly deleteFile: (
      bot: MemoryBot,
      relativePath: string,
    ) => Effect.Effect<boolean, BotMemoryPathError | BotMemoryIoError>;
    readonly listFiles: (
      bot: MemoryBot,
    ) => Effect.Effect<ReadonlyArray<BotMemoryFile>, BotMemoryPathError | BotMemoryIoError>;
    /** Writes the record's role prompt as IDENTITY.md, replacing the previous standing identity. */
    readonly syncIdentity: (bot: MemoryBot) => Effect.Effect<BotMemoryFile, BotMemoryError>;
    readonly relocate: <A, E>(
      source: MemoryBot,
      destination: MemoryBot,
      previousFingerprint: string | null,
      identity: { readonly expected: string | null; readonly required: boolean } | undefined,
      commit: (sourceFingerprint: string) => Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | BotMemoryDestinationError>;
    /** True when IDENTITY.md is absent or no longer hashes to the record's identity hash. */
    readonly identityDrift: (
      bot: MemoryBot,
    ) => Effect.Effect<boolean, BotMemoryPathError | BotMemoryIoError>;
    readonly savePlaybook: (
      bot: MemoryBot,
      input: Omit<BotPlaybookSaveInput, "botId"> & {
        readonly botId?: BotRecord["id"] | undefined;
      },
    ) => Effect.Effect<BotPlaybook, BotMemoryError>;
    readonly listPlaybooks: (
      bot: MemoryBot,
    ) => Effect.Effect<ReadonlyArray<BotPlaybook>, BotMemoryPathError | BotMemoryIoError>;
    /** Concise identity and durable memory context for a turn involving this bot. */
    readonly buildBotPromptContext: (
      bot: MemoryBot,
    ) => Effect.Effect<string, BotMemoryPathError | BotMemoryIoError>;
  }
>()("t3/bots/BotMemoryService") {}

const memoryKind = (relativePath: string): BotMemoryFileKind | null => {
  if (relativePath === "IDENTITY.md") return "identity";
  if (relativePath === "MEMORY.md") return "memory";
  if (relativePath.startsWith("topics/")) return "topic";
  if (relativePath.startsWith("playbooks/")) return "playbook";
  return null;
};

const ioError = (operation: string, relativePath?: string) => (cause: unknown) =>
  new BotMemoryIoError({
    operation,
    ...(relativePath === undefined ? {} : { relativePath }),
    cause,
  });

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const truncateUtf8 = (content: string, byteBudget: number) => {
  const bytes = textEncoder.encode(content);
  if (bytes.length <= byteBudget) return content;
  const noticeBytes = textEncoder.encode(TRUNCATED_MEMORY_NOTICE);
  const contentBudget = Math.max(0, byteBudget - noticeBytes.length);
  return `${textDecoder.decode(bytes.slice(0, contentBudget))}${TRUNCATED_MEMORY_NOTICE}`;
};

const playbookSlugFromPath = (relativePath: string) =>
  relativePath.slice("playbooks/".length, -".md".length);

const serializePlaybook = (input: {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly content: string;
}) =>
  [
    "---",
    `title: ${JSON.stringify(input.title)}`,
    `description: ${JSON.stringify(input.description ?? null)}`,
    "---",
    "",
    input.content,
  ].join("\n");

const parsePlaybook = (
  bot: MemoryBot,
  slug: string,
  relativePath: string,
  raw: string,
  updatedAt: string,
): BotPlaybook => {
  const frontmatter = raw.match(/^---\ntitle: (.*)\ndescription: (.*)\n---\n\n([\s\S]*)$/);
  if (frontmatter !== null) {
    try {
      const title = JSON.parse(frontmatter[1]!) as unknown;
      const description = JSON.parse(frontmatter[2]!) as unknown;
      if (typeof title === "string" && (typeof description === "string" || description === null)) {
        return {
          id: BotPlaybookId.make(`bot-playbook:${bot.id}:${slug}`),
          slug,
          title,
          description,
          relativePath,
          content: frontmatter[3]!,
          updatedAt,
        };
      }
    } catch {
      // A hand-edited playbook is still usable as plain markdown.
    }
  }
  return {
    id: BotPlaybookId.make(`bot-playbook:${bot.id}:${slug}`),
    slug,
    title: slug,
    description: null,
    relativePath,
    content: raw,
    updatedAt,
  };
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const writeLock = yield* Semaphore.make(1);
  const relocatedRoots = new Map<MemoryBot["id"], string>();
  const identityHashCache = new Map<
    string,
    { readonly statKey: string; readonly sha256: string }
  >();

  const IDENTITY_STAT_CACHE_GRACE_MS = 2_000;
  const identityStatKey = (info: FileSystem.File.Info, observedAtMs: number): string | null => {
    if (Option.isNone(info.mtime)) return null;
    const mtimeMs = info.mtime.value.getTime();
    // Skip caching until mtime is past coarse kernel timer and filesystem granularity (up to 2s).
    if (observedAtMs - mtimeMs < IDENTITY_STAT_CACHE_GRACE_MS) return null;
    const ino = Option.getOrElse(info.ino, () => -1n);
    return `${info.dev}:${ino}:${info.size}:${mtimeMs}`;
  };

  const cacheIdentityHash = (target: string, statKey: string | null, hash: string) => {
    if (statKey === null) {
      identityHashCache.delete(target);
      return;
    }
    if (identityHashCache.size >= 256 && !identityHashCache.has(target)) {
      identityHashCache.clear();
    }
    identityHashCache.set(target, { statKey, sha256: hash });
  };

  const appName =
    (yield* HostProcess.Environment).T3CODE_APP_FLAVOR === "r3" ? "SinaBot" : "T3 Code";

  const sha256 = Effect.fnUntraced(function* (content: string) {
    return yield* digest
      .digest(Digest.sha256, textEncoder.encode(content))
      .pipe(Effect.map(Hex.encode), Effect.mapError(ioError("hash")));
  });

  const validateRelativePath = (relativePath: string) =>
    BOT_MEMORY_FILE_PATH_PATTERN.test(relativePath)
      ? Effect.void
      : Effect.fail(new BotMemoryPathError({ relativePath }));

  const targetPath = (bot: MemoryBot, relativePath: string) =>
    path.resolve(bot.memoryRoot, ...relativePath.split("/"));

  const symlinkStatus = (target: string) =>
    fs.lstat(target).pipe(
      Effect.map((info) => info.type === "SymbolicLink"),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    );

  const directoryStatus = (target: string) =>
    fs.lstat(target).pipe(
      Effect.map((info) =>
        info.type === "Directory" ? ("directory" as const) : ("other" as const),
      ),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed("missing" as const),
      ),
    );

  const verifyVault = Effect.fnUntraced(function* (bot: MemoryBot, requireBotFolder: boolean) {
    if (bot.vaultPath == null) return;
    const realVault = yield* fs
      .realPath(bot.vaultPath)
      .pipe(Effect.mapError(ioError("verifyVault")));
    if (realVault !== bot.vaultPath) return yield* new BotMemoryPathError({ relativePath: "." });
    for (const directory of [path.dirname(bot.memoryRoot), bot.memoryRoot]) {
      const status = yield* directoryStatus(directory).pipe(
        Effect.mapError(ioError("verifyVault")),
      );
      if (status === "other" || (requireBotFolder && status === "missing")) {
        return yield* new BotMemoryPathError({ relativePath: "." });
      }
    }
  });

  const verifyWriteRoot = (bot: MemoryBot, relativePath: string) => {
    const current = relocatedRoots.get(bot.id);
    return current === undefined || current === bot.memoryRoot
      ? Effect.void
      : Effect.fail(new BotMemoryPathError({ relativePath }));
  };

  const resolveTarget = Effect.fnUntraced(function* (bot: MemoryBot, relativePath: string) {
    yield* validateRelativePath(relativePath);
    yield* verifyVault(bot, true);
    const target = targetPath(bot, relativePath);
    const root = path.resolve(bot.memoryRoot);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      return yield* new BotMemoryPathError({ relativePath });
    }
    if (yield* symlinkStatus(target).pipe(Effect.mapError(ioError("stat", relativePath)))) {
      return yield* new BotMemoryPathError({ relativePath });
    }
    const parent = path.dirname(target);
    if (
      parent !== root &&
      (yield* symlinkStatus(parent).pipe(Effect.mapError(ioError("stat", relativePath))))
    ) {
      return yield* new BotMemoryPathError({ relativePath });
    }
    return target;
  });

  const fileTime = (mtime: Option.Option<Date>) =>
    Option.match(mtime, {
      onNone: () => "1970-01-01T00:00:00.000Z",
      onSome: (value) => value.toISOString(),
    });

  const atomicWrite = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const readFileAt = Effect.fnUntraced(function* (
    bot: MemoryBot,
    relativePath: string,
    target: string,
  ) {
    const stat = yield* fs.stat(target).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError(ioError("read", relativePath)),
    );
    if (Option.isNone(stat)) return null;
    if (stat.value.type !== "File") return yield* new BotMemoryPathError({ relativePath });
    const content = yield* fs
      .readFileString(target)
      .pipe(Effect.mapError(ioError("read", relativePath)));
    const kind = memoryKind(relativePath);
    if (kind === null)
      return yield* Effect.die(new Error("Validated bot memory path had no kind."));
    return {
      relativePath,
      kind,
      content,
      sha256: yield* sha256(content),
      updatedAt: fileTime(stat.value.mtime),
    } satisfies BotMemoryFile;
  });

  const readFile: BotMemoryService["Service"]["readFile"] = Effect.fn("BotMemoryService.readFile")(
    function* (bot, relativePath) {
      const target = yield* resolveTarget(bot, relativePath);
      return yield* readFileAt(bot, relativePath, target);
    },
  );

  const listExistingFiles = Effect.fnUntraced(
    function* (bot: MemoryBot) {
      const root = path.resolve(bot.memoryRoot);
      yield* verifyVault(bot, true).pipe(
        Effect.catchTags({ BotMemoryPathError: (error) => Effect.fail(ioError("list")(error)) }),
      );
      const rootExists = yield* fs.exists(root);
      if (!rootExists) return [];
      const entries: Array<{ readonly relativePath: string }> = [];
      for (const name of ["IDENTITY.md", "MEMORY.md"]) {
        if (yield* fs.exists(path.join(root, name))) {
          entries.push({ relativePath: name });
        }
      }
      for (const directory of ["topics", "playbooks"]) {
        const directoryPath = path.join(root, directory);
        const stat = yield* fs.lstat(directoryPath).pipe(
          Effect.asSome,
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.succeedNone,
          ),
        );
        if (Option.isNone(stat) || stat.value.type !== "Directory") continue;
        const names = yield* fs.readDirectory(directoryPath);
        for (const name of names.sort()) {
          if (!MEMORY_FILE_SLUG_PATTERN.test(name)) continue;
          entries.push({ relativePath: `${directory}/${name}` });
        }
      }
      return entries;
    },
    (effect) => effect.pipe(Effect.mapError(ioError("list"))),
  );

  const listFiles: BotMemoryService["Service"]["listFiles"] = Effect.fn(
    "BotMemoryService.listFiles",
  )(function* (bot) {
    const entries = yield* listExistingFiles(bot);
    const files = yield* Effect.forEach(entries, (entry) => readFile(bot, entry.relativePath));
    return files.flatMap((file) => (file === null ? [] : [file]));
  });
  const fingerprint = (files: ReadonlyArray<BotMemoryFile>) =>
    sha256(JSON.stringify(files.map(({ relativePath, sha256 }) => [relativePath, sha256])));

  const unavailable = (cause: unknown) =>
    new BotMemoryDestinationError({ reason: "unavailable", cause });
  const conflict = new BotMemoryDestinationError({ reason: "conflict" });

  const destinationFingerprint = Effect.fnUntraced(function* (bot: MemoryBot) {
    const status = yield* directoryStatus(bot.memoryRoot).pipe(Effect.mapError(unavailable));
    if (status === "missing") return null;
    if (status !== "directory") return yield* conflict;
    const entries = yield* fs
      .readDirectory(bot.memoryRoot, { recursive: true })
      .pipe(Effect.mapError(unavailable));
    for (const entry of entries) {
      const relative = entry.split(path.sep).join("/");
      const info = yield* fs
        .lstat(path.join(bot.memoryRoot, entry))
        .pipe(Effect.mapError(unavailable));
      if (
        !(info.type === "Directory" && (relative === "topics" || relative === "playbooks")) &&
        !(info.type === "File" && BOT_MEMORY_FILE_PATH_PATTERN.test(relative))
      )
        return yield* conflict;
    }
    const files = yield* listFiles(bot).pipe(Effect.mapError(unavailable));
    return yield* fingerprint(files).pipe(Effect.mapError(unavailable));
  });

  const relocate: BotMemoryService["Service"]["relocate"] = Effect.fn("BotMemoryService.relocate")(
    function* (source, destination, previousFingerprint, identity, commit) {
      return yield* writeLock.withPermits(1)(
        Effect.scoped(
          Effect.gen(function* () {
            const sourceRoot = source.memoryRoot;
            const target = destination.memoryRoot;
            if (
              target.startsWith(`${sourceRoot}${path.sep}`) ||
              sourceRoot.startsWith(`${target}${path.sep}`)
            ) {
              return yield* conflict;
            }
            yield* verifyVault(destination, false).pipe(Effect.mapError(unavailable));
            const before = yield* destinationFingerprint({ ...destination, vaultPath: null });
            if (
              (yield* directoryStatus(sourceRoot).pipe(Effect.mapError(unavailable))) !==
              "directory"
            ) {
              return yield* unavailable(new Error("The active bot folder is missing."));
            }
            const files = yield* listFiles(source).pipe(Effect.mapError(unavailable));
            const sourceFingerprint = yield* fingerprint(files).pipe(Effect.mapError(unavailable));
            const activeIdentity = files.find((file) => file.relativePath === "IDENTITY.md");
            const syncIdentity =
              identity !== undefined && (activeIdentity?.sha256 ?? null) === identity.expected;
            if (identity?.required === true && !syncIdentity) return yield* conflict;

            const parent = path.dirname(target);
            yield* fs.makeDirectory(parent, { recursive: true }).pipe(Effect.mapError(unavailable));
            const temporary = yield* fs
              .makeTempDirectoryScoped({ directory: parent, prefix: ".sinabot-copy-" })
              .pipe(Effect.mapError(unavailable));
            const staging = {
              ...destination,
              vaultPath: null,
              memoryRoot: path.join(temporary, "files"),
            };
            yield* fs.makeDirectory(staging.memoryRoot).pipe(Effect.mapError(unavailable));
            const contents = new Map(files.map((file) => [file.relativePath, file.content]));
            if (syncIdentity) contents.set("IDENTITY.md", destination.rolePrompt);
            for (const [relativePath, content] of contents) {
              yield* atomicWrite(targetPath(staging, relativePath), content).pipe(
                Effect.mapError(unavailable),
              );
              const copied = yield* readFile(staging, relativePath).pipe(
                Effect.mapError(unavailable),
              );
              if (copied?.content !== content)
                return yield* unavailable(new Error("Copy verification failed."));
            }
            const expected = yield* destinationFingerprint(staging);
            if (before !== null && before !== previousFingerprint && before !== expected)
              return yield* conflict;
            return yield* Effect.uninterruptible(
              Effect.gen(function* () {
                yield* verifyVault(destination, false).pipe(Effect.mapError(unavailable));
                if ((yield* destinationFingerprint({ ...destination, vaultPath: null })) !== before)
                  return yield* conflict;
                if (before !== null && before !== expected) {
                  const recovery = yield* fs
                    .makeTempDirectory({ directory: parent, prefix: ".sinabot-previous-" })
                    .pipe(Effect.mapError(unavailable));
                  const previous = {
                    ...staging,
                    memoryRoot: path.join(recovery, path.basename(target)),
                  };
                  // Displace the verified copy intact, then check it again before publishing.
                  yield* fs.rename(target, previous.memoryRoot).pipe(Effect.mapError(unavailable));
                  yield* Effect.gen(function* () {
                    if ((yield* destinationFingerprint(previous)) !== before)
                      return yield* conflict;
                    yield* fs.rename(staging.memoryRoot, target).pipe(Effect.mapError(unavailable));
                  }).pipe(
                    Effect.tapError(() =>
                      Effect.gen(function* () {
                        if ((yield* directoryStatus(target)) === "missing")
                          yield* fs.rename(previous.memoryRoot, target);
                      }).pipe(Effect.ignore({ log: true })),
                    ),
                  );
                } else if (before === null) {
                  yield* fs.rename(staging.memoryRoot, target).pipe(Effect.mapError(unavailable));
                }
                if ((yield* destinationFingerprint(destination)) !== expected)
                  return yield* conflict;
                const latest = yield* listFiles(source).pipe(Effect.mapError(unavailable));
                if (
                  (yield* fingerprint(latest).pipe(Effect.mapError(unavailable))) !==
                  sourceFingerprint
                )
                  return yield* conflict;
                const result = yield* commit(sourceFingerprint);
                relocatedRoots.set(source.id, target);
                return result;
              }),
            );
          }),
        ),
      );
    },
  );

  const readPlaybookFile = Effect.fnUntraced(function* (
    bot: MemoryBot,
    file: { readonly relativePath: string },
  ) {
    const memoryFile = yield* readFile(bot, file.relativePath);
    if (memoryFile === null) return null;
    return parsePlaybook(
      bot,
      playbookSlugFromPath(file.relativePath),
      file.relativePath,
      memoryFile.content,
      memoryFile.updatedAt,
    );
  });

  return BotMemoryService.of({
    createFolder: Effect.fn("BotMemoryService.createFolder")(function* (bot) {
      yield* verifyVault(bot, false);
      yield* fs
        .makeDirectory(path.dirname(bot.memoryRoot), { recursive: true })
        .pipe(Effect.mapError(ioError("createFolder")));
      yield* verifyVault(bot, false);
      yield* fs.makeDirectory(bot.memoryRoot).pipe(Effect.mapError(ioError("createFolder")));
    }),
    readFile,
    listFiles,
    relocate,

    writeFile: Effect.fn("BotMemoryService.writeFile")(function* (bot, input) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          yield* verifyWriteRoot(bot, input.relativePath);
          const target = yield* resolveTarget(bot, input.relativePath);
          const current = yield* readFileAt(bot, input.relativePath, target);
          if (
            input.expectedSha256 !== undefined &&
            input.expectedSha256 !== (current?.sha256 ?? null)
          ) {
            return yield* new BotMemoryConflictError({
              relativePath: input.relativePath,
              expectedSha256: input.expectedSha256,
              actualSha256: current?.sha256 ?? null,
            });
          }
          yield* atomicWrite(target, input.content).pipe(
            Effect.mapError(ioError("write", input.relativePath)),
          );
          if (input.relativePath === "IDENTITY.md") identityHashCache.delete(target);
          const written = yield* readFileAt(bot, input.relativePath, target);
          if (written === null) {
            return yield* new BotMemoryIoError({
              operation: "write",
              relativePath: input.relativePath,
              cause: new Error("The memory file was missing after its write."),
            });
          }
          return written;
        }),
      );
    }),

    deleteFile: Effect.fn("BotMemoryService.deleteFile")(function* (bot, relativePath) {
      yield* verifyWriteRoot(bot, relativePath);
      const target = yield* resolveTarget(bot, relativePath);
      if (relativePath === "IDENTITY.md") identityHashCache.delete(target);
      return yield* fs.remove(target).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(false),
        ),
        Effect.mapError(ioError("delete", relativePath)),
      );
    }, writeLock.withPermits(1)),

    syncIdentity: Effect.fn("BotMemoryService.syncIdentity")(function* (bot) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const relativePath = "IDENTITY.md";
          yield* verifyWriteRoot(bot, relativePath);
          const target = yield* resolveTarget(bot, relativePath);
          yield* atomicWrite(target, bot.rolePrompt).pipe(
            Effect.mapError(ioError("write", relativePath)),
          );
          identityHashCache.delete(target);
          const written = yield* readFileAt(bot, relativePath, target);
          if (written === null) {
            return yield* new BotMemoryIoError({
              operation: "write",
              relativePath,
              cause: new Error("The identity file was missing after its write."),
            });
          }
          return written;
        }),
      );
    }),

    identityDrift: Effect.fn("BotMemoryService.identityDrift")(function* (bot) {
      const relativePath = "IDENTITY.md";
      yield* verifyVault(bot, true);
      const target = targetPath(bot, relativePath);
      const root = path.resolve(bot.memoryRoot);
      if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
        return yield* new BotMemoryPathError({ relativePath });
      }
      const observedAtMs = yield* Clock.currentTimeMillis;
      const info = yield* fs.lstat(target).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.mapError(ioError("stat", relativePath)),
      );
      if (Option.isNone(info)) {
        identityHashCache.delete(target);
        return true;
      }
      if (info.value.type !== "File") {
        return yield* new BotMemoryPathError({ relativePath });
      }
      const statKey = identityStatKey(info.value, observedAtMs);
      if (statKey !== null) {
        const cached = identityHashCache.get(target);
        if (cached !== undefined && cached.statKey === statKey) {
          return cached.sha256 !== bot.identityHash;
        }
      }
      const content = yield* fs.readFileString(target).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.mapError(ioError("read", relativePath)),
      );
      if (Option.isNone(content)) {
        identityHashCache.delete(target);
        return true;
      }
      const hash = yield* sha256(content.value);
      cacheIdentityHash(target, statKey, hash);
      return hash !== bot.identityHash;
    }),

    savePlaybook: Effect.fn("BotMemoryService.savePlaybook")(function* (bot, input) {
      const relativePath = `playbooks/${input.slug}.md`;
      const file = yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          yield* verifyWriteRoot(bot, relativePath);
          const target = yield* resolveTarget(bot, relativePath);
          const current = yield* readFileAt(bot, relativePath, target);
          if (
            input.expectedSha256 !== undefined &&
            input.expectedSha256 !== (current?.sha256 ?? null)
          ) {
            return yield* new BotMemoryConflictError({
              relativePath,
              expectedSha256: input.expectedSha256,
              actualSha256: current?.sha256 ?? null,
            });
          }
          const raw = serializePlaybook(input);
          yield* atomicWrite(target, raw).pipe(Effect.mapError(ioError("write", relativePath)));
          const written = yield* readFileAt(bot, relativePath, target);
          if (written === null) {
            return yield* new BotMemoryIoError({
              operation: "write",
              relativePath,
              cause: new Error("The playbook was missing after its write."),
            });
          }
          return written;
        }),
      );
      const playbook = parsePlaybook(bot, input.slug, relativePath, file.content, file.updatedAt);
      return playbook;
    }),

    listPlaybooks: Effect.fn("BotMemoryService.listPlaybooks")(function* (bot) {
      const entries = (yield* listExistingFiles(bot)).filter((entry) =>
        entry.relativePath.startsWith("playbooks/"),
      );
      const playbooks = yield* Effect.forEach(entries, (entry) => readPlaybookFile(bot, entry));
      return playbooks.flatMap((playbook) => (playbook === null ? [] : [playbook]));
    }),

    buildBotPromptContext: Effect.fn("BotMemoryService.buildBotPromptContext")(function* (bot) {
      const memoryRoot = path.resolve(bot.memoryRoot);
      const identity = yield* readFile(bot, "IDENTITY.md");
      const memory = yield* readFile(bot, "MEMORY.md");
      const entries = yield* listExistingFiles(bot);
      const topics = entries
        .map((entry) => entry.relativePath)
        .filter((relativePath) => relativePath.startsWith("topics/"));
      const playbooks = entries
        .map((entry) => entry.relativePath)
        .filter((relativePath) => relativePath.startsWith("playbooks/"));
      const sections = [
        "## Agent identity",
        `You work in ${appName}.`,
        identity?.content ?? bot.rolePrompt,
        "",
        "## Memory and playbook paths",
        `Memory root: ${memoryRoot}`,
        `Playbooks directory: ${path.join(memoryRoot, "playbooks")}`,
        "Use `bot_memory_read` and `bot_playbook_list` or read directly from the paths above.",
        "Never search `~` or `$HOME` for bot memory or playbooks. If a file is missing, report it.",
        "",
        "## Always-loaded memory",
        memory === null ? "(none)" : truncateUtf8(memory.content, BOT_MEMORY_CONTEXT_MEMORY_BYTES),
        "",
        "## Memory upkeep",
        "`MEMORY.md` is auto-loaded every turn; `topics/recent-activity.md` tracks recent managed runs.",
        "Use `bot_memory_write` for durable local working notes. When only local memory is configured, keep brief user preferences and key decisions in `MEMORY.md`. Save each preference in one memory store.",
        "",
        "## Available memory files",
        topics.length === 0 ? "Topics: none" : `Topics: ${topics.join(", ")}`,
        playbooks.length === 0 ? "Playbooks: none" : `Playbooks: ${playbooks.join(", ")}`,
      ];
      return sections.join("\n");
    }),
  });
});

export const layer = Layer.effect(BotMemoryService, make);
