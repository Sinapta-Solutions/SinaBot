// oxlint-disable effecttsgo/node-builtin-import -- finds and launches another app's install synchronously; no Effect service covers either.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** How to start the T3 Code desktop app installed beside R3 Code. */
export interface InstalledT3 {
  readonly label: string;
  readonly argv: ReadonlyArray<string>;
}

const T3_NAME = /^T3 Code( \((Beta|Nightly|Alpha)\))?$/;

const isDirectory = (path: string) => {
  try {
    return NodeFS.statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const readDir = (path: string) => {
  try {
    return NodeFS.readdirSync(path);
  } catch {
    return [];
  }
};

/** Splits a desktop entry's `Exec` and drops its field codes (`%U`, `%f`, …). */
export function parseDesktopExec(exec: string): ReadonlyArray<string> {
  const args: Array<string> = [];
  for (const match of exec.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) {
    const quoted = match[1];
    const arg = quoted !== undefined ? quoted.replace(/\\(.)/g, "$1") : (match[2] ?? "");
    if (/^%[a-zA-Z]$/.test(arg)) continue;
    args.push(arg.replaceAll("%%", "%"));
  }
  return args;
}

/** The keys of a desktop entry's `[Desktop Entry]` group. */
export function parseDesktopEntry(text: string): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  let inEntry = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inEntry = line === "[Desktop Entry]";
      continue;
    }
    const separator = line.indexOf("=");
    if (!inEntry || separator <= 0) continue;
    entries.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  return entries;
}

function findLinux(home: string, env: NodeJS.ProcessEnv): InstalledT3 | null {
  const dataHome = env.XDG_DATA_HOME || NodePath.join(home, ".local", "share");
  const dirs = [
    NodePath.join(dataHome, "applications"),
    ...(env.XDG_DATA_DIRS || "/usr/local/share:/usr/share")
      .split(":")
      .filter((dir) => dir.length > 0)
      .map((dir) => NodePath.join(dir, "applications")),
  ];
  for (const dir of dirs) {
    for (const file of readDir(dir)
      .filter((name) => name.endsWith(".desktop"))
      .toSorted()) {
      let text: string;
      try {
        text = NodeFS.readFileSync(NodePath.join(dir, file), "utf8");
      } catch {
        continue;
      }
      const entry = parseDesktopEntry(text);
      const name = entry.get("Name") ?? "";
      const exec = entry.get("Exec") ?? "";
      if (!T3_NAME.test(name) || entry.get("NoDisplay") === "true" || /r3/i.test(exec)) continue;
      const argv = parseDesktopExec(exec);
      if (argv.length > 0) return { label: name, argv };
    }
  }
  return null;
}

function findMac(home: string): InstalledT3 | null {
  for (const dir of ["/Applications", NodePath.join(home, "Applications")]) {
    for (const name of readDir(dir).toSorted()) {
      const label = name.replace(/\.app$/, "");
      if (name.endsWith(".app") && T3_NAME.test(label) && isDirectory(NodePath.join(dir, name))) {
        return { label, argv: ["/usr/bin/open", "-a", NodePath.join(dir, name)] };
      }
    }
  }
  return null;
}

function findWindows(env: NodeJS.ProcessEnv): InstalledT3 | null {
  if (!env.LOCALAPPDATA) return null;
  const programs = NodePath.join(env.LOCALAPPDATA, "Programs");
  for (const dir of readDir(programs).toSorted()) {
    for (const file of readDir(NodePath.join(programs, dir))) {
      const label = file.replace(/\.exe$/i, "");
      if (/\.exe$/i.test(file) && T3_NAME.test(label)) {
        return { label, argv: [NodePath.join(programs, dir, file)] };
      }
    }
  }
  return null;
}

export function findInstalledT3(input: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}): InstalledT3 | null {
  switch (input.platform) {
    case "darwin":
      return findMac(input.home);
    case "win32":
      return findWindows(input.env);
    case "linux":
      return findLinux(input.home, input.env);
    default:
      return null;
  }
}

/** Starts T3 Code on its own, without R3's environment telling it which app or home it is. */
export function launchInstalledT3(app: InstalledT3, env: NodeJS.ProcessEnv): boolean {
  const [command, ...args] = app.argv;
  if (!command) return false;
  const cleanEnv = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !key.startsWith("T3CODE_") && !key.startsWith("R3_") && key !== "ELECTRON_RUN_AS_NODE",
    ),
  );
  try {
    const child = NodeChildProcess.spawn(command, args, {
      detached: true,
      stdio: "ignore",
      env: cleanEnv,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
