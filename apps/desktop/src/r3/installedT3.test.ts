// oxlint-disable effecttsgo/node-builtin-import -- builds fake app installs on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";

import { findInstalledT3, parseDesktopEntry, parseDesktopExec } from "./installedT3.ts";

const roots: Array<string> = [];
const tempHome = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-installed-t3-"));
  roots.push(root);
  return root;
};
const write = (file: string, text = "") => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text);
};

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

describe("findInstalledT3", () => {
  it("parses a desktop entry's Exec without its field codes", () => {
    expect(parseDesktopExec('"/opt/T3 Code/t3code" --flag %U')).toEqual([
      "/opt/T3 Code/t3code",
      "--flag",
    ]);
    expect(
      parseDesktopEntry(
        "[Desktop Entry]\nName=T3 Code\nExec=t3code\n[Desktop Action New]\nName=x",
      ).get("Name"),
    ).toBe("T3 Code");
  });

  it("finds T3 Code's Linux launcher and skips R3's and hidden URL handlers", () => {
    const home = tempHome();
    const apps = NodePath.join(home, ".local", "share", "applications");
    write(
      NodePath.join(apps, "a-r3code.desktop"),
      "[Desktop Entry]\nName=T3 Code\nExec=/opt/r3code/r3 %U",
    );
    write(
      NodePath.join(apps, "b-handler.desktop"),
      "[Desktop Entry]\nName=T3 Code (Alpha)\nExec=/opt/t3/t3code %U\nNoDisplay=true",
    );
    write(
      NodePath.join(apps, "c-t3.desktop"),
      '[Desktop Entry]\nName=T3 Code (Nightly)\nExec="/home/me/.local/opt/t3-code/app/t3code" %U',
    );
    expect(
      findInstalledT3({ platform: "linux", home, env: { XDG_DATA_DIRS: "/nonexistent" } }),
    ).toEqual({
      label: "T3 Code (Nightly)",
      argv: ["/home/me/.local/opt/t3-code/app/t3code"],
    });
  });

  it("finds T3 Code's app bundle on macOS, in the user's Applications too", () => {
    const home = tempHome();
    NodeFS.mkdirSync(NodePath.join(home, "Applications", "T3 Code (Beta).app"), {
      recursive: true,
    });
    NodeFS.mkdirSync(NodePath.join(home, "Applications", "R3 Code.app"), { recursive: true });
    const found = findInstalledT3({ platform: "darwin", home, env: {} });
    // A real /Applications/T3 Code.app on the test machine wins; either way it is T3 Code.
    expect(found?.argv.slice(0, 2)).toEqual(["/usr/bin/open", "-a"]);
    expect(found?.label).toMatch(/^T3 Code/);
  });

  it("finds T3 Code's per-user install on Windows", () => {
    const root = tempHome();
    write(NodePath.join(root, "Programs", "t3code", "T3 Code.exe"));
    write(NodePath.join(root, "Programs", "r3code", "R3 Code.exe"));
    expect(findInstalledT3({ platform: "win32", home: root, env: { LOCALAPPDATA: root } })).toEqual(
      { label: "T3 Code", argv: [NodePath.join(root, "Programs", "t3code", "T3 Code.exe")] },
    );
  });

  it("reports nothing when T3 Code isn't installed", () => {
    const home = tempHome();
    expect(
      findInstalledT3({ platform: "linux", home, env: { XDG_DATA_DIRS: "/nonexistent" } }),
    ).toBeNull();
    expect(findInstalledT3({ platform: "win32", home, env: {} })).toBeNull();
  });
});
