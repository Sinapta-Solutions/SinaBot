#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  forkMigrations,
  isAppSource,
  isolationViolations,
  persistenceSeamViolations,
  seamBudget,
} from "./r3-update/compat.ts";
import { migrationIds } from "./r3-update/model.ts";

export type CompatCheckStatus = "pass" | "fail" | "warn" | "skip";

export interface CompatCheckResult {
  readonly id: string;
  readonly label: string;
  readonly status: CompatCheckStatus;
  readonly detail: string;
  readonly command?: string;
  readonly output?: string;
}

export const COMPATIBILITY_TEST_FILES = [
  "packages/contracts/src/rpc.test.ts",
  "packages/contracts/src/environment.test.ts",
  "packages/contracts/src/scheduledTask.test.ts",
  "packages/contracts/src/orchestrationV2.test.ts",
  "packages/client-runtime/src/state/bots.test.ts",
  "apps/server/src/ws/botsRpcHandlers.test.ts",
  "apps/server/src/provider/AgentContextBudget.test.ts",
  "apps/server/src/orchestration-v2/runtimeLayer.test.ts",
  "apps/server/src/scheduledTasks/ScheduledTaskService.test.ts",
  "apps/server/src/mcp/toolkits/preview/tools.test.ts",
  "apps/server/src/mcp/toolkits/preview/handlers.test.ts",
  "apps/desktop/src/app/DesktopAppIdentity.test.ts",
  "apps/desktop/src/app/DesktopStatePaths.test.ts",
  "apps/desktop/src/app/DesktopUserData.test.ts",
  "apps/desktop/src/updates/DesktopUpdates.test.ts",
  "scripts/build-desktop-artifact.test.ts",
  "scripts/r3-update.test.ts",
  "apps/server/src/r3/UpdateDrain.test.ts",
  "apps/server/src/r3/ServerBrowser.test.ts",
  "apps/web/src/r3/i18n/loadTranslations.browser.test.tsx",
  "apps/desktop/src/app/R3SmokeMode.test.ts",
  "scripts/r3-release.test.ts",
  "scripts/r3-release/github.test.ts",
  "scripts/r3-update/linux.test.ts",
  "apps/desktop/src/r3/backendPort.test.ts",
  "scripts/bots-compat.test.ts",
] as const;

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("..", import.meta.url))),
);

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const collectBytes = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runCollect(stream).pipe(Effect.map((chunks) => Buffer.concat(chunks)));

const runProcess = Effect.fn("botsCompat.runProcess")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(input.command, input.args, {
          cwd: input.cwd,
          stdin: "ignore",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collectBytes(child.stdout), collectBytes(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      return {
        exitCode: Number(exitCode),
        stdout: stdout.toString(),
        stderr: stderr.toString(),
      } satisfies ProcessResult;
    }),
  );
});

const runGit = (root: string, args: ReadonlyArray<string>) =>
  runProcess({ command: "git", args: ["-c", "core.quotePath=false", ...args], cwd: root });

const runVp = Effect.fn("botsCompat.runVp")(function* (root: string, args: ReadonlyArray<string>) {
  const path = yield* Path.Path;
  const executablePath = yield* HostProcess.ExecutablePath;
  const vitePlusBin = yield* path.fromFileUrl(new URL(import.meta.resolve("vite-plus/bin")));
  return yield* runProcess({
    command: executablePath,
    args: [vitePlusBin, ...args],
    cwd: root,
  });
});

const combineOutput = (result: ProcessResult) =>
  [result.stdout.trimEnd(), result.stderr.trimEnd()].filter(Boolean).join("\n");

const outputTail = (output: string, maxLength = 5000) =>
  output.length <= maxLength ? output : `…\n${output.slice(-maxLength)}`;

const makeCheck = (check: CompatCheckResult) => check;

export function parseProtocolVersion(source: string): number | undefined {
  const match = /export\s+const\s+ORCHESTRATION_PROTOCOL_VERSION\s*=\s*(\d+)\s*;/.exec(source);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export function summarizeCompatChecks(checks: ReadonlyArray<CompatCheckResult>) {
  const passed = checks.filter((check) => check.status === "pass").length;
  const failed = checks.filter((check) => check.status === "fail").length;
  const warnings = checks.filter((check) => check.status === "warn").length;
  const skipped = checks.filter((check) => check.status === "skip").length;
  return {
    total: checks.length,
    passed,
    failed,
    warnings,
    skipped,
    ok: failed === 0,
  };
}

const cell = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");

export function formatCompatCheckTable(checks: ReadonlyArray<CompatCheckResult>): string {
  const statusText = {
    pass: "PASS",
    fail: "FAIL",
    warn: "WARN",
    skip: "SKIP",
  } as const;
  const labelWidth = Math.max("Check".length, ...checks.map((check) => check.label.length));
  const rows = checks.map((check) => {
    const status = statusText[check.status];
    return `| ${status.padEnd(4)} | ${check.label.padEnd(labelWidth)} | ${cell(check.detail)} |`;
  });
  const summary = summarizeCompatChecks(checks);
  return [
    `| Status | ${"Check".padEnd(labelWidth)} | Detail |`,
    `| ------ | ${"-".repeat(labelWidth)} | ------ |`,
    ...rows,
    "",
    `Result: ${summary.ok ? "PASS" : "FAIL"} — ${summary.passed}/${summary.total} passed, ${summary.failed} failed, ${summary.warnings} warnings, ${summary.skipped} skipped.`,
  ].join("\n");
}

const protocolVersionCheck = Effect.fn("botsCompat.protocolVersionCheck")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* fs.readFileString(path.join(root, "packages/contracts/src/environment.ts"));
  const version = parseProtocolVersion(source);
  return makeCheck({
    id: "protocol-version",
    label: "Protocol version",
    status: version === 2 ? "pass" : "fail",
    detail:
      version === 2
        ? "ORCHESTRATION_PROTOCOL_VERSION is 2."
        : version === undefined
          ? "ORCHESTRATION_PROTOCOL_VERSION was not found in packages/contracts/src/environment.ts."
          : `ORCHESTRATION_PROTOCOL_VERSION is ${version}; R3 Bots requires 2.`,
  });
});

const refExists = Effect.fn("botsCompat.refExists")(function* (root: string, ref: string) {
  const result = yield* runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.exitCode === 0;
});

const diffPaths = (stdout: string) => stdout.split("\0").filter(Boolean);

const relayIsolationCheck = Effect.fn("botsCompat.relayIsolationCheck")(function* (root: string) {
  const ref = (yield* refExists(root, "upstream/main"))
    ? "upstream/main"
    : (yield* refExists(root, "main"))
      ? "main"
      : undefined;
  if (ref === undefined) {
    return makeCheck({
      id: "relay-isolation",
      label: "Relay isolation",
      status: "fail",
      detail: "Neither upstream/main nor main is available for the infra/relay comparison.",
    });
  }

  const mergeHeads = (yield* refExists(root, "MERGE_HEAD")) ? ["MERGE_HEAD"] : [];
  // The sync workflow runs this before committing the upstream merge.
  const base = yield* runGit(root, ["merge-base", ref, "HEAD", ...mergeHeads]);
  if (base.exitCode !== 0) {
    return makeCheck({
      id: "relay-isolation",
      label: "Relay isolation",
      status: "fail",
      detail: `Could not find a common base with ${ref}: ${outputTail(base.stderr || base.stdout)}`,
    });
  }

  const result = yield* runGit(root, [
    "diff",
    "--name-only",
    "-z",
    base.stdout.trim(),
    "--",
    "infra/relay",
  ]);
  if (result.exitCode !== 0) {
    return makeCheck({
      id: "relay-isolation",
      label: "Relay isolation",
      status: "fail",
      detail: `git diff against the common base with ${ref} failed: ${outputTail(result.stderr || result.stdout)}`,
    });
  }

  const files = diffPaths(result.stdout);
  return makeCheck({
    id: "relay-isolation",
    label: "Relay isolation",
    status: files.length === 0 ? "pass" : "fail",
    detail:
      files.length === 0
        ? `No infra/relay changes since the common base with ${ref}.`
        : `${files.length} infra/relay file(s) differ from the common base with ${ref}: ${files.slice(0, 8).join(", ")}${files.length > 8 ? ", …" : ""}`,
  });
});

const persistenceIsolationCheck = Effect.fn("botsCompat.persistenceIsolationCheck")(function* (
  root: string,
) {
  const ref = "upstream/main";
  const fail = (status: CompatCheckStatus, detail: string) =>
    makeCheck({ id: "persistence-isolation", label: "Persistence isolation", status, detail });
  if (!(yield* refExists(root, ref)))
    return fail("warn", `${ref} is unavailable, so apps/server/src/persistence was not compared.`);
  const mergeHeads = (yield* refExists(root, "MERGE_HEAD")) ? ["MERGE_HEAD"] : [];
  const base = yield* runGit(root, ["merge-base", ref, "HEAD", ...mergeHeads]);
  if (base.exitCode !== 0)
    return fail("fail", `git merge-base failed: ${outputTail(base.stderr || base.stdout)}`);
  const result = yield* runGit(root, [
    "diff",
    "--unified=0",
    "--no-color",
    "--no-renames",
    base.stdout.trim(),
    "--",
    "apps/server/src/persistence/",
  ]);
  if (result.exitCode !== 0)
    return fail("fail", `git diff failed: ${outputTail(result.stderr || result.stdout)}`);
  const unexpected = persistenceSeamViolations(result.stdout);
  return fail(
    unexpected.length === 0 ? "pass" : "fail",
    unexpected.length === 0
      ? "apps/server/src/persistence matches upstream apart from the legacy-ledger hook."
      : `R3 changes upstream persistence; keep R3 data in bots.sqlite: ${unexpected.slice(0, 8).join(", ")}${unexpected.length > 8 ? ", …" : ""}`,
  );
});

const upstreamSeams = Effect.fn("botsCompat.upstreamSeams")(function* (root: string) {
  const ref = "upstream/main";
  const checks = [
    { id: "app-isolation", label: "R3 paths and scheme" },
    { id: "migration-isolation", label: "Upstream migrations" },
    { id: "seam-budget", label: "Seam budget" },
  ] as const;
  if (!(yield* refExists(root, ref))) {
    return checks.map((check) =>
      makeCheck({ ...check, status: "warn", detail: "upstream/main is unavailable." }),
    );
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const checkedGit = (args: ReadonlyArray<string>) =>
    runGit(root, args).pipe(
      Effect.flatMap(({ exitCode, stdout, stderr }) =>
        exitCode === 0 ? Effect.succeed(stdout) : Effect.fail(`git ${args.join(" ")}: ${stderr}`),
      ),
    );
  const mergeHeads = (yield* refExists(root, "MERGE_HEAD")) ? ["MERGE_HEAD"] : [];
  const base = (yield* checkedGit(["merge-base", ref, "HEAD", ...mergeHeads])).trim();
  const [changed, untracked, numstat, upstreamFiles] = yield* Effect.all(
    [
      checkedGit([
        "diff",
        "--name-only",
        "--diff-filter=ACMR",
        "--no-renames",
        "-z",
        base,
        "--",
        "apps",
        "packages",
      ]),
      checkedGit(["ls-files", "--others", "--exclude-standard", "-z", "--", "apps", "packages"]),
      checkedGit(["diff", "--numstat", "--no-renames", "-z", base]),
      checkedGit(["ls-tree", "-r", "--name-only", "-z", ref]),
    ],
    { concurrency: "unbounded" },
  );
  const upstreamPaths = new Set(diffPaths(upstreamFiles));
  const violations = yield* Effect.forEach(
    [...new Set([...diffPaths(changed), ...diffPaths(untracked)])].filter(isAppSource),
    Effect.fnUntraced(function* (file) {
      const source = yield* fs.readFileString(path.join(root, file));
      const baseSource = (yield* runGit(root, ["show", `${base}:${file}`])).stdout;
      const official = upstreamPaths.has(file) ? yield* checkedGit(["show", `${ref}:${file}`]) : "";
      return isolationViolations(source, baseSource, official).map(
        ({ line, literal }) => `${file}:${line} (${literal})`,
      );
    }),
    { concurrency: 8 },
  );
  const migrationFile = "apps/server/src/persistence/Migrations.ts";
  const [current, official] = yield* Effect.all(
    [
      fs.readFileString(path.join(root, migrationFile)),
      checkedGit(["show", `${ref}:${migrationFile}`]),
    ],
    { concurrency: "unbounded" },
  );
  const addedMigrations = forkMigrations(current, official);
  const migrationSchemaUnknown =
    migrationIds(current).length === 0 || migrationIds(official).length === 0;
  const matched = violations.flat();
  const budget = seamBudget(numstat, upstreamPaths);
  return [
    makeCheck({
      ...checks[0],
      status: matched.length === 0 ? "pass" : "fail",
      detail:
        matched.length === 0
          ? "No added app sources bypass flavor-aware paths or schemes."
          : matched.join(", "),
    }),
    makeCheck({
      ...checks[1],
      status: migrationSchemaUnknown || addedMigrations.length > 0 ? "fail" : "pass",
      detail: migrationSchemaUnknown
        ? "Could not parse the statev2 migration registry."
        : addedMigrations.length === 0
          ? "The statev2 registry has no fork-only migrations."
          : addedMigrations.join(", "),
    }),
    makeCheck({
      ...checks[2],
      status: "pass",
      detail: `Informational: +${budget.added} -${budget.removed} across ${budget.files} upstream-owned files since ${base.slice(0, 12)}.`,
    }),
  ];
});

const vpCheck = Effect.fn("botsCompat.vpCheck")(function* (input: {
  readonly root: string;
  readonly id: string;
  readonly label: string;
  readonly args: ReadonlyArray<string>;
  readonly passDetail: string;
}) {
  yield* Console.log(`bots:compat: starting ${input.label}`);
  const result = yield* runVp(input.root, input.args);
  yield* Console.log(
    `bots:compat: finished ${input.label} (${result.exitCode === 0 ? "pass" : "fail"})`,
  );
  const output = combineOutput(result);
  return makeCheck({
    id: input.id,
    label: input.label,
    status: result.exitCode === 0 ? "pass" : "fail",
    detail:
      result.exitCode === 0
        ? input.passDetail
        : `vp ${input.args.join(" ")} exited with code ${result.exitCode}.`,
    command: `vp ${input.args.join(" ")}`,
    output,
  });
});

const directoryTestFiles = Effect.fn("botsCompat.directoryTestFiles")(function* (
  root: string,
  directory: string,
  extension: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(path.join(root, directory));
  return entries
    .filter((entry) => entry.endsWith(extension))
    .sort()
    .map((entry) => `${directory}/${entry}`);
});

const compatibilityTestFiles = Effect.fn("botsCompat.compatibilityTestFiles")(function* (
  root: string,
) {
  const [serverR3, serverBots, toolkitBots, webBots] = yield* Effect.all(
    [
      directoryTestFiles(root, "apps/server/src/r3", ".test.ts"),
      directoryTestFiles(root, "apps/server/src/bots", ".test.ts"),
      directoryTestFiles(root, "apps/server/src/mcp/toolkits/bots", ".test.ts"),
      directoryTestFiles(root, "apps/web/src/components/bots", ".test.tsx"),
    ],
    { concurrency: "unbounded" },
  );
  return [
    ...new Set([
      ...COMPATIBILITY_TEST_FILES,
      ...serverR3,
      ...serverBots,
      ...toolkitBots,
      ...webBots,
    ]),
  ];
});

const compatibilityTestsCheck = Effect.fn("botsCompat.compatibilityTestsCheck")(function* (
  root: string,
) {
  const files = yield* compatibilityTestFiles(root);
  yield* Console.log(
    `bots:compat: starting compatibility tests (${files.length} files; includes apps/server/src/provider/AgentContextBudget.test.ts)`,
  );
  const result = yield* runVp(root, ["test", "run", ...files]);
  yield* Console.log(
    `bots:compat: finished compatibility tests (${result.exitCode === 0 ? "pass" : "fail"})`,
  );
  const output = combineOutput(result);
  return makeCheck({
    id: "compatibility-tests",
    label: "Compatibility tests",
    status: result.exitCode === 0 ? "pass" : "fail",
    detail:
      result.exitCode === 0
        ? `${files.length} Bots, preview, desktop flavor, protocol, and context-budget test files passed.`
        : `vp test run exited with code ${result.exitCode} across ${files.length} test files.`,
    command: "vp test run <compatibility test files>",
    output,
  });
});

const runBotsCompat = Effect.fn("botsCompat.run")(function* (options: { readonly fast: boolean }) {
  const root = yield* RepoRoot;
  const checks: Array<CompatCheckResult> = [];

  checks.push(yield* protocolVersionCheck(root));
  checks.push(yield* relayIsolationCheck(root));
  checks.push(yield* persistenceIsolationCheck(root));
  checks.push(...(yield* upstreamSeams(root)));

  if (options.fast) {
    checks.push(
      makeCheck({
        id: "typecheck",
        label: "Typecheck",
        status: "skip",
        detail: "--fast skipped the full workspace typecheck.",
        command: "vp run check --no-lint --no-fmt",
      }),
    );
  } else {
    checks.push(
      yield* vpCheck({
        root,
        id: "typecheck",
        label: "Typecheck",
        args: ["run", "check", "--no-lint", "--no-fmt"],
        passDetail: "vp run check --no-lint --no-fmt passed.",
      }),
    );
  }

  checks.push(
    yield* vpCheck({
      root,
      id: "knip",
      label: "Knip",
      args: ["run", "knip:check"],
      passDetail: "vp run knip:check passed.",
    }),
  );
  checks.push(
    yield* vpCheck({
      root,
      id: "i18n",
      label: "i18n catalogs",
      args: ["run", "i18n:check"],
      passDetail: "vp run i18n:check passed.",
    }),
  );
  checks.push(yield* compatibilityTestsCheck(root));

  const summary = summarizeCompatChecks(checks);
  return {
    version: 1 as const,
    mode: options.fast ? ("fast" as const) : ("full" as const),
    ok: summary.ok,
    summary,
    checks,
  };
});

type CompatReport = Effect.Success<ReturnType<typeof runBotsCompat>>;

const reportJson = (report: CompatReport) =>
  JSON.stringify(
    {
      ...report,
      checks: report.checks.map(({ output, ...check }) => ({
        ...check,
        outputTail: output === undefined || output.trim() === "" ? "" : outputTail(output),
      })),
    },
    null,
    2,
  );

const printHumanReport = Effect.fn("botsCompat.printHumanReport")(function* (report: CompatReport) {
  yield* Console.log(`R3 Bots compatibility gate (${report.mode})`);
  yield* Console.log(formatCompatCheckTable(report.checks));
  for (const check of report.checks) {
    if (check.status !== "fail" || check.output === undefined || check.output.trim() === "") {
      continue;
    }
    yield* Console.log(`\n--- ${check.label} output tail ---\n${outputTail(check.output)}`);
  }
});

const command = Command.make(
  "bots-compat",
  {
    fast: Flag.Boolean("fast").pipe(
      Flag.withDescription("Skip the full workspace typecheck."),
      Flag.withDefault(false),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print a machine-readable JSON report."),
      Flag.withDefault(false),
    ),
  },
  ({ fast, json }) =>
    Effect.gen(function* () {
      const report = yield* runBotsCompat({ fast });
      if (json) {
        yield* Console.log(reportJson(report));
      } else {
        yield* printHumanReport(report);
      }
      if (!report.ok) {
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
      }
    }),
).pipe(Command.withDescription("Verify the R3 Bots compatibility surface."));

if (import.meta.main) {
  Effect.gen(function* () {
    const argv = yield* HostProcess.Arguments;
    const args = argv.slice(2);
    yield* Command.runWith(command, { version: "0.0.0" })(args[0] === "--" ? args.slice(1) : args);
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
