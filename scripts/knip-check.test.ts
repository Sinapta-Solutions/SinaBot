// @effect-diagnostics nodeBuiltinImport:off - Runs the real Knip CLI against a disposable on-disk project.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { expect, it } from "vite-plus/test";

const plainShape = `export type Shape = { id: number };`;

it.each([
  {
    change: "a new file takes over an unchanged import",
    initialShape: undefined,
    updatedShape: plainShape,
    initialStatus: 0,
    updatedStatus: 1,
  },
  {
    change: "an imported type changes",
    initialShape: plainShape,
    updatedShape: `import { schema } from "./schema"; export type Shape = typeof schema;`,
    initialStatus: 1,
    updatedStatus: 0,
  },
])("agrees with an uncached run when $change", (scenario) => {
  // Keep the cache test's type graph small. knip-schemas.test.ts checks real Effect schemas.
  const cwd = NodeFS.mkdtempSync(NodePath.join(import.meta.dirname, ".knip-test-"));
  const write = (file: string, content: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(cwd, file), content);
  };
  const run = () => {
    const result = NodeChildProcess.spawnSync(
      NodeProcess.execPath,
      [NodePath.join(import.meta.dirname, "knip-check.ts"), "--cwd", cwd],
      { encoding: "utf8" },
    );
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const uncached = () => {
    NodeFS.rmSync(NodePath.join(cwd, "node_modules"), { recursive: true, force: true });
    return run();
  };
  try {
    write("package.json", JSON.stringify({ private: true, workspaces: ["apps/*"] }));
    write(
      "knip.json",
      JSON.stringify({
        // As in knip.jsonc.
        rules: { types: "off", nsTypes: "off" },
        workspaces: { "apps/web": { entry: ["main.ts"], project: ["**/*.ts"] } },
      }),
    );
    write("apps/web/package.json", JSON.stringify({ name: "web", type: "module" }));
    write(
      "apps/web/tsconfig.json",
      JSON.stringify({
        compilerOptions: { module: "ESNext", moduleResolution: "Bundler", types: [] },
      }),
    );
    write(
      "apps/web/main.ts",
      `
      import "./entry";
      const kept: import("./shape/index").Shape | undefined = undefined;
      void kept;
    `,
    );
    write("apps/web/entry.ts", `export const Value = null as unknown as import("./shape").Shape;`);
    write(
      "apps/web/schema.ts",
      `export const schema = { "~effect/Schema/Schema": "~effect/Schema/Schema" } as const;`,
    );
    write(
      "apps/web/shape/index.ts",
      `import { schema } from "../schema"; export type Shape = typeof schema;`,
    );
    if (scenario.initialShape !== undefined) write("apps/web/shape.ts", scenario.initialShape);
    const first = run();
    expect(first.status, first.output).toBe(scenario.initialStatus);
    expect(run()).toEqual(first);

    write("apps/web/shape.ts", scenario.updatedShape);
    const updated = run();
    expect(updated.status, updated.output).toBe(scenario.updatedStatus);
    if (scenario.updatedStatus === 1) {
      expect(updated.output).toContain("Value");
      expect(updated.output).not.toContain("shape.ts");
    }
    expect(updated).toEqual(uncached());
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
