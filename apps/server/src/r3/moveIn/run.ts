import * as NodeOS from "node:os";

import { R3_HOME_NAME } from "@t3tools/shared/r3StateHome";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { GlobalFlag } from "effect/cli";

import { resolveCliAuthConfig } from "../../cli/config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ServerOwnership from "../../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../../serverRuntimeState.ts";
import { parseEnvMapFlags } from "./envIds.ts";
import { moveInToTarget, planTarget } from "./pipeline.ts";
import { formatPlan, formatResult, planSummary } from "./report.ts";
import { MoveInError, readR3Source } from "./source.ts";

export interface MoveInFlags {
  readonly baseDir: Option.Option<string>;
  readonly from: Option.Option<string>;
  readonly r3Home: Option.Option<string>;
  readonly envMap: ReadonlyArray<string>;
  readonly fullAccess: ReadonlyArray<string>;
  readonly apply: boolean;
  readonly json: boolean;
}

export const runMoveIn = Effect.fn("R3MoveIn.run")(function* (flags: MoveInFlags) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig({ baseDir: flags.baseDir }, logLevel, {
    quietLogs: true,
    prepareDirectories: flags.apply,
  });
  const from = path.resolve(
    Option.getOrElse(flags.from, () => path.join(NodeOS.homedir(), R3_HOME_NAME, "userdata")),
  );
  if (from === path.resolve(config.stateDir)) {
    return yield* new MoveInError({
      message: `The R3 data at ${from} is this server's own data. Point --base-dir at the data dir to move into.`,
    });
  }
  const envMap = parseEnvMapFlags(flags.envMap);
  if ("error" in envMap) return yield* new MoveInError({ message: envMap.error });

  const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "r3-move-in-" });
  const source = yield* readR3Source({
    userdataDir: from,
    home: Option.getOrUndefined(flags.r3Home),
    workDir,
  });
  const pipelineInput = {
    config,
    source,
    envMap: envMap.map,
    fullAccess: new Set(flags.fullAccess.map((id) => id.trim())),
  };
  const print = (text: string, data: unknown) =>
    Console.log(flags.json ? JSON.stringify(data, null, 2) : text);
  const header = (target: { readonly migrationHead: number | null }, verb: string) =>
    `${verb} ${from} -> ${config.stateDir} (target schema ${target.migrationHead ?? "new"}, source schema ${source.migrationHead})`;

  if (!flags.apply) {
    const { target, plan: moveIn } = yield* planTarget(pipelineInput);
    return yield* print(
      `${formatPlan(moveIn, header(target, "Dry run: nothing written."))}\n\nRun again with --apply to move in.`,
      { dryRun: true, ...planSummary(moveIn) },
    );
  }

  const r3Server = yield* readLiveServerRuntimeState(path.join(from, "server-runtime.json"));
  if (Option.isSome(r3Server)) {
    return yield* new MoveInError({
      message: `R3 is still running from ${from} (pid ${r3Server.value.pid}). Stop it first, so its threads stop changing.`,
    });
  }
  yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.catchTags({
      ServerAlreadyRunningError: () =>
        new MoveInError({
          message: `A server is running on ${config.stateDir}. Stop it, move in, then start it again.`,
        }),
    }),
  );
  const { target, plan: moveIn, result } = yield* moveInToTarget(pipelineInput);
  yield* print(`${formatPlan(moveIn, header(target, "Moved in"))}\n${formatResult(result)}`, {
    dryRun: false,
    ...planSummary(moveIn),
    result,
  });
  if (result.failed.length > 0) process.exitCode = 1;
});
