// oxlint-disable effecttsgo/node-builtin-import -- Tags the builder image by its Dockerfile's hash.
import * as NodeCrypto from "node:crypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { command, failure, run, start } from "../r3-update/io.ts";

const dockerfileName = "linux-builder.Dockerfile";

/** Host directory holding the builder's pnpm store, Cargo registry and Electron downloads. */
export const linuxBuilderCache = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const path = yield* Path.Path;
  if (env.R3_LINUX_BUILD_CACHE?.startsWith("/")) return env.R3_LINUX_BUILD_CACHE;
  const cache = env.XDG_CACHE_HOME?.startsWith("/")
    ? env.XDG_CACHE_HOME
    : path.join(yield* HostProcess.HomeDirectory, ".cache");
  return path.join(cache, "r3code-linux-builder");
});

/** Builds the pinned image once per Dockerfile revision and returns its tag. */
export const linuxBuilderImage = Effect.fn("r3Release.linuxBuilderImage")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* path.fromFileUrl(new URL(".", import.meta.url));
  const dockerfile = path.join(dir, dockerfileName);
  const digest = NodeCrypto.createHash("sha256")
    .update(yield* fs.readFileString(dockerfile))
    .digest("hex")
    .slice(0, 16);
  const image = `r3code-linux-builder:${digest}`;
  const present = yield* run("docker", ["image", "inspect", "--format", "{{.Id}}", image]);
  if (present.code !== 0) {
    yield* Effect.logInfo(`Building ${image}`);
    yield* command("docker", ["build", "--pull", "-t", image, "-f", dockerfile, dir]);
  }
  return image;
});

export interface LinuxBuilderRun {
  /** Working directory, mounted at the same path. */
  readonly cwd: string;
  /** Further directories the command writes, also mounted at their own paths. */
  readonly mounts: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
  readonly argv: ReadonlyArray<string>;
}

/** `docker run` arguments; same-path mounts keep Git worktree links and output paths valid. */
export function linuxBuilderArgs(
  input: LinuxBuilderRun & {
    readonly image: string;
    readonly cache: string;
    readonly uid: number;
    readonly gid: number;
  },
) {
  const env = {
    HOME: "/cache/home",
    USER: "r3-builder",
    XDG_CACHE_HOME: "/cache/xdg",
    CARGO_HOME: "/cache/cargo",
    pnpm_config_store_dir: "/cache/pnpm-store",
    // A worktree's directory is owned by the caller, whom the container user matches.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: "*",
    ...input.env,
  };
  const mounts = [...new Set([input.cwd, ...input.mounts])];
  return [
    "run",
    "--rm",
    "--init",
    `--user=${input.uid}:${input.gid}`,
    `--volume=${input.cache}:/cache`,
    ...mounts.map((dir) => `--volume=${dir}:${dir}`),
    `--workdir=${input.cwd}`,
    ...Object.entries(env).map(([name, value]) => `--env=${name}=${value}`),
    input.image,
    ...input.argv,
  ];
}

export const runInLinuxBuilder = Effect.fn("r3Release.runInLinuxBuilder")(function* (
  input: LinuxBuilderRun,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if ([input.cwd, ...input.mounts].some((dir) => !path.isAbsolute(dir) || /[:,\n]/.test(dir))) {
    return yield* failure("mount Linux build directories", "use absolute paths without : or ,");
  }
  const cache = yield* linuxBuilderCache;
  yield* Effect.forEach(
    ["home", "xdg", "cargo", "pnpm-store"],
    (name) => fs.makeDirectory(path.join(cache, name), { recursive: true }),
    { discard: true },
  );
  const image = yield* linuxBuilderImage();
  const args = linuxBuilderArgs({
    ...input,
    image,
    cache,
    uid: process.getuid?.() ?? 1000,
    gid: process.getgid?.() ?? 1000,
  });
  // Builds take many minutes; their output streams to this process's log as it happens.
  const code = yield* Effect.scoped(
    start("docker", args, { inherit: true }).pipe(Effect.flatMap((child) => child.exitCode)),
  );
  if (Number(code) !== 0) {
    return yield* failure(`run ${input.argv.join(" ")} in the Linux builder`, `exit ${code}`);
  }
});

/** The common Git directory a worktree's `.git` file points into; the container needs it too. */
export const gitCommonDir = (worktree: string) =>
  command("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: worktree });
