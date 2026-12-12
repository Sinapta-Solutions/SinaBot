// oxlint-disable effecttsgo/node-builtin-import -- symlink and manifest cases need a real directory tree.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { normalizeAppFlavor, readPackagedR3AppFlavor } from "./stateHome.ts";

describe("r3 stateHome", () => {
  it("normalizes R3 and standard app flavors", () => {
    assert.equal(normalizeAppFlavor("r3"), "r3");
    assert.equal(normalizeAppFlavor(" R3 "), "r3");
    assert.equal(normalizeAppFlavor("bots"), "r3");
    assert.equal(normalizeAppFlavor("standard"), "standard");
    assert.equal(normalizeAppFlavor(undefined), "standard");
  });

  it("reads t3codeAppFlavor from app.asar and Windows sibling app.asar manifests", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-packaged-flavor-"));
    try {
      // macOS / Linux layout: app.asar/apps/server/dist + app.asar/package.json
      const posixDist = NodePath.join(root, "posix", "app.asar", "apps", "server", "dist");
      NodeFS.mkdirSync(posixDist, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(root, "posix", "app.asar", "package.json"),
        JSON.stringify({ name: "t3code", t3codeAppFlavor: "r3" }),
      );
      assert.equal(readPackagedR3AppFlavor(posixDist), "r3");

      // Windows layout: resources/server.asar/apps/server/dist + sibling resources/app.asar/package.json
      const winDist = NodePath.join(
        root,
        "win",
        "resources",
        "server.asar",
        "apps",
        "server",
        "dist",
      );
      NodeFS.mkdirSync(winDist, { recursive: true });
      NodeFS.mkdirSync(NodePath.join(root, "win", "resources", "app.asar"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(root, "win", "resources", "server.asar", "package.json"),
        JSON.stringify({ name: "t3code-server" }),
      );
      NodeFS.writeFileSync(
        NodePath.join(root, "win", "resources", "app.asar", "package.json"),
        JSON.stringify({ name: "t3code", t3codeAppFlavor: "bots" }),
      );
      assert.equal(readPackagedR3AppFlavor(winDist), "r3");

      // Standard / unpacked layout: no t3codeAppFlavor field.
      const standardDist = NodePath.join(root, "standard", "app.asar", "apps", "server", "dist");
      NodeFS.mkdirSync(standardDist, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(root, "standard", "app.asar", "package.json"),
        JSON.stringify({ name: "t3code" }),
      );
      assert.isUndefined(readPackagedR3AppFlavor(standardDist));
      assert.isUndefined(readPackagedR3AppFlavor(undefined));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
