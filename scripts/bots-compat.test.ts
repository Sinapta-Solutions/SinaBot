import { assert, describe, it } from "@effect/vitest";

import {
  COMPATIBILITY_TEST_FILES,
  formatCompatCheckTable,
  parseProtocolVersion,
  summarizeCompatChecks,
} from "./bots-compat.ts";
import { classifyUpstreamConflicts, isGeneratedUpstreamFile } from "./r3-update/upstream.ts";

describe("bots-compat protocol parser", () => {
  it("parses the orchestration protocol version", () => {
    assert.strictEqual(parseProtocolVersion("export const ORCHESTRATION_PROTOCOL_VERSION = 2;"), 2);
    assert.strictEqual(
      parseProtocolVersion("export  const   ORCHESTRATION_PROTOCOL_VERSION   =   12;"),
      12,
    );
    assert.strictEqual(parseProtocolVersion("export const OTHER_VERSION = 2;"), undefined);
  });
});

describe("bots-compat summary formatting", () => {
  it("summarizes statuses and formats a readable gate table", () => {
    const checks = [
      {
        id: "protocol",
        label: "Protocol version",
        status: "pass" as const,
        detail: "ORCHESTRATION_PROTOCOL_VERSION is 2.",
      },
      {
        id: "typecheck",
        label: "Typecheck",
        status: "fail" as const,
        detail: "vp run check --no-lint --no-fmt exited with code 1.",
      },
      {
        id: "persistence",
        label: "Persistence isolation",
        status: "warn" as const,
        detail: "transitional persistence diff",
      },
      {
        id: "fast-typecheck",
        label: "Fast typecheck",
        status: "skip" as const,
        detail: "skipped by --fast",
      },
    ];

    assert.deepStrictEqual(summarizeCompatChecks(checks), {
      total: 4,
      passed: 1,
      failed: 1,
      warnings: 1,
      skipped: 1,
      ok: false,
    });

    const table = formatCompatCheckTable(checks);
    assert.ok(table.includes("| Status | Check"));
    assert.ok(table.includes("| PASS | Protocol version"));
    assert.ok(table.includes("| FAIL | Typecheck"));
    assert.ok(table.includes("| WARN | Persistence isolation"));
    assert.ok(table.includes("| SKIP | Fast typecheck"));
    assert.ok(table.includes("Result: FAIL — 1/4 passed, 1 failed, 1 warnings, 1 skipped."));
  });

  it("keeps the authoritative compatibility test surface explicit", () => {
    for (const file of [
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
      "scripts/r3-release.test.ts",
      "apps/desktop/src/app/R3SmokeMode.test.ts",
    ]) {
      assert.ok(
        (COMPATIBILITY_TEST_FILES as ReadonlyArray<string>).includes(file),
        `${file} is missing`,
      );
    }
  });
});

describe("r3-update upstream conflict classification", () => {
  it("separates regenerable web artifacts from real seam conflicts", () => {
    const classification = classifyUpstreamConflicts([
      "apps/web/src/routeTree.gen.ts",
      "apps/web/src/components/Sidebar.tsx",
      "apps/web/src/i18n/translations/en.json",
      "apps/server/src/ws/ws.ts",
      "apps/web/src/i18n/translations/nested/en.json",
    ]);

    assert.deepStrictEqual(classification.generated, [
      "apps/web/src/i18n/translations/en.json",
      "apps/web/src/routeTree.gen.ts",
    ]);
    assert.deepStrictEqual(classification.seam, [
      "apps/server/src/ws/ws.ts",
      "apps/web/src/components/Sidebar.tsx",
      "apps/web/src/i18n/translations/nested/en.json",
    ]);
    assert.isTrue(isGeneratedUpstreamFile("apps/web/src/i18n/translations/pt-BR.json"));
    assert.isTrue(isGeneratedUpstreamFile("apps/web/src/routeTree.gen.ts"));
    assert.isFalse(isGeneratedUpstreamFile("apps/web/src/i18n/translations/en.json5"));
  });
});
