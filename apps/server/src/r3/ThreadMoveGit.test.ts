// oxlint-disable effecttsgo/node-builtin-import -- real git repositories in a temp directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { R3ThreadMoveError, type VcsCreateWorktreeInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  checkoutOnTarget,
  matchingRemote,
  prepareSourceRepository,
  type Git,
} from "./ThreadMoveGit.ts";

const run = (cwd: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...env,
    },
  }).trim();

const git: Git = (cwd, args, env) =>
  Effect.try({
    try: () => run(cwd, args, env),
    catch: (cause) =>
      new R3ThreadMoveError({
        message: String((cause as { stderr?: unknown }).stderr ?? cause).trim(),
      }),
  });

const write = (file: string, text: string) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text);
};

/** A shared remote, the source clone on `feature` with an unpushed commit, and a target clone. */
const repositories = () => {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-move-")));
  const remote = NodePath.join(root, "remote.git");
  const source = NodePath.join(root, "source");
  const target = NodePath.join(root, "target");
  run(root, ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  run(root, ["clone", "--quiet", remote, source]);
  write(NodePath.join(source, "app.txt"), "one\n");
  run(source, ["add", "."]);
  run(source, ["commit", "--quiet", "-m", "first"]);
  run(source, ["push", "--quiet", "origin", "HEAD:main"]);
  run(source, ["checkout", "--quiet", "-b", "feature"]);
  write(NodePath.join(source, "app.txt"), "two\n");
  run(source, ["commit", "--quiet", "-am", "second"]);
  run(root, ["clone", "--quiet", remote, target]);
  return {
    root,
    remote,
    source,
    target,
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
};

const prepare = (cwd: string, includeUncommitted: boolean) =>
  prepareSourceRepository(git, {
    cwd,
    threadId: "thread:project:1",
    targetLabel: "Box",
    includeUncommitted,
    removeFile: (file) => Effect.sync(() => NodeFS.rmSync(file, { force: true })),
  });

const createWorktree = (root: string) => (input: VcsCreateWorktreeInput) =>
  Effect.gen(function* () {
    const path = NodePath.join(
      root,
      `worktree-${(input.newRefName ?? input.refName).replace(/\W/g, "-")}`,
    );
    yield* git(
      input.cwd,
      input.newRefName === undefined
        ? ["worktree", "add", "--quiet", path, input.refName]
        : ["worktree", "add", "--quiet", "-b", input.newRefName, path, input.refName],
    );
    return path;
  });

it.effect("a clean branch is pushed as it is and checked out on the target", () =>
  Effect.gen(function* () {
    using repos = repositories();
    const head = run(repos.source, ["rev-parse", "HEAD"]);
    const repository = yield* prepare(repos.source, false);

    expect(repository).toEqual({
      remoteUrl: repos.remote,
      branch: "feature",
      commit: head,
      uncommitted: null,
    });
    expect(run(repos.remote, ["rev-parse", "refs/heads/feature"])).toBe(head);

    const remote = yield* matchingRemote(git, repos.target, repository!.remoteUrl);
    expect(remote).toBe("origin");
    const checkout = yield* checkoutOnTarget(git, createWorktree(repos.root), {
      projectRoot: repos.target,
      remote: remote!,
      repository: repository!,
    });
    expect(checkout.branch).toBe("feature");
    expect(checkout.worktreePath).not.toBeNull();
    expect(run(checkout.worktreePath!, ["rev-parse", "HEAD"])).toBe(head);
    expect(run(checkout.worktreePath!, ["symbolic-ref", "--short", "HEAD"])).toBe("feature");
  }),
);

it.effect("uncommitted changes refuse the move and push nothing", () =>
  Effect.gen(function* () {
    using repos = repositories();
    write(NodePath.join(repos.source, "app.txt"), "three\n");
    const error = yield* prepare(repos.source, false).pipe(Effect.flip);

    expect(error.message).toContain("uncommitted changes");
    expect(error.message).toContain("transfer/thread-project-1");
    expect(run(repos.remote, ["branch", "--list"])).not.toContain("feature");
  }),
);

it.effect(
  "includeUncommitted carries them in a WIP commit without touching the person's branch or index",
  () =>
    Effect.gen(function* () {
      using repos = repositories();
      const head = run(repos.source, ["rev-parse", "HEAD"]);
      write(NodePath.join(repos.source, "app.txt"), "three\n");
      write(NodePath.join(repos.source, "staged.txt"), "staged\n");
      run(repos.source, ["add", "staged.txt"]);
      write(NodePath.join(repos.source, "notes/untracked.txt"), "new\n");
      const statusBefore = run(repos.source, ["status", "--porcelain", "--untracked-files=all"]);

      const repository = yield* prepare(repos.source, true);
      const uncommitted = repository!.uncommitted!;

      expect(repository!.commit).toBe(head);
      expect(uncommitted.branch).toBe("transfer/thread-project-1");
      expect(run(repos.remote, ["rev-parse", "refs/heads/feature"])).toBe(head);
      expect(run(repos.remote, ["rev-parse", `refs/heads/${uncommitted.branch}`])).toBe(
        uncommitted.commit,
      );
      expect(run(repos.remote, ["rev-parse", `${uncommitted.commit}^`])).toBe(head);
      // Nothing here moved: same HEAD, same staged and unstaged changes, no leftover index.
      expect(run(repos.source, ["rev-parse", "HEAD"])).toBe(head);
      expect(run(repos.source, ["status", "--porcelain", "--untracked-files=all"])).toBe(
        statusBefore,
      );
      expect(NodeFS.existsSync(NodePath.join(repos.source, ".git", "r3-move-index"))).toBe(false);
      expect(run(repos.source, ["stash", "list"])).toBe("");

      // A retry with the same changes makes the same commit, so its push is a no-op.
      expect((yield* prepare(repos.source, true))!.uncommitted!.commit).toBe(uncommitted.commit);

      const checkout = yield* checkoutOnTarget(git, createWorktree(repos.root), {
        projectRoot: repos.target,
        remote: "origin",
        repository: repository!,
      });
      const moved = checkout.worktreePath!;
      expect(run(moved, ["rev-parse", "HEAD"])).toBe(head);
      expect(NodeFS.readFileSync(NodePath.join(moved, "app.txt"), "utf8")).toBe("three\n");
      expect(NodeFS.readFileSync(NodePath.join(moved, "staged.txt"), "utf8")).toBe("staged\n");
      expect(NodeFS.readFileSync(NodePath.join(moved, "notes/untracked.txt"), "utf8")).toBe(
        "new\n",
      );
      // They arrive uncommitted again.
      expect(run(moved, ["status", "--porcelain", "--untracked-files=all"])).not.toBe("");
    }),
);

it.effect("a target branch with commits of its own is refused, not overwritten", () =>
  Effect.gen(function* () {
    using repos = repositories();
    const repository = yield* prepare(repos.source, false);
    run(repos.target, ["checkout", "--quiet", "-b", "feature"]);
    write(NodePath.join(repos.target, "other.txt"), "theirs\n");
    run(repos.target, ["add", "."]);
    run(repos.target, ["commit", "--quiet", "-m", "theirs"]);
    run(repos.target, ["checkout", "--quiet", "main"]);
    const theirs = run(repos.target, ["rev-parse", "refs/heads/feature"]);

    const error = yield* checkoutOnTarget(git, createWorktree(repos.root), {
      projectRoot: repos.target,
      remote: "origin",
      repository: repository!,
    }).pipe(Effect.flip);

    expect(error.message).toContain("has commits the moved thread does not");
    expect(run(repos.target, ["rev-parse", "refs/heads/feature"])).toBe(theirs);
  }),
);
