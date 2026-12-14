import type { DatabaseMigrationProgress, DesktopUpdateState } from "@t3tools/contracts";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

// Buttons are plain links to this host; will-navigate cancels them and runs the action.
export const R3_SCREEN_ACTION_ORIGIN = "https://r3-startup.invalid";
const R3_SCREEN_ACTIONS = ["retry", "update", "open-t3", "quit"] as const;
export type R3ScreenAction = (typeof R3_SCREEN_ACTIONS)[number];

export const r3ScreenAction = (url: string): R3ScreenAction | undefined =>
  R3_SCREEN_ACTIONS.find((name) => url === `${R3_SCREEN_ACTION_ORIGIN}/${name}`);

export type R3Screen =
  | { readonly _tag: "Importing"; readonly progress: DatabaseMigrationProgress | null }
  | {
      readonly _tag: "T3Open";
      /** The command that stops T3 Code's background service, when that is what holds the data. */
      readonly serviceCommand: string | null;
      readonly stillOpen: boolean;
    }
  | {
      readonly _tag: "NewerData";
      readonly update: DesktopUpdateState;
      /** Set once the user asked to update, so the result of that check shows. */
      readonly updateRequested: boolean;
      /** Whose newer data it is: T3 Code's shared data, or R3's own old folder it can't move in. */
      readonly writtenBy: "t3" | "r3";
      readonly canOpenT3: boolean;
    };

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

const actionLink = (action: R3ScreenAction, label: string, primary = false) =>
  `<a class="button${primary ? " primary" : ""}" href="${R3_SCREEN_ACTION_ORIGIN}/${action}">${escapeHtml(label)}</a>`;

const quitLink = () => actionLink("quit", m(msg({ context: "button, quits the app" })`Quit`));

export function r3ScreenTitle(screen: R3Screen): string {
  switch (screen._tag) {
    case "Importing":
      return m(msg`Bringing your SinaBot data over`);
    case "T3Open":
      return m(msg`T3 Code is open on this machine`);
    case "NewerData":
      return m(msg`SinaBot needs an update`);
  }
}

/** What the update check found, once the user asked for it. */
export function describeR3UpdateResult(update: DesktopUpdateState): string {
  switch (update.status) {
    case "idle":
    case "checking":
      return m(msg`Checking for a newer SinaBot…`);
    case "available":
    case "downloading":
      return update.downloadPercent === null
        ? m(msg`Downloading SinaBot ${{ version: update.availableVersion ?? "" }}…`)
        : m(
            msg`Downloading SinaBot ${{ version: update.availableVersion ?? "" }} (${{ percent: String(Math.floor(update.downloadPercent)) }}%)…`,
          );
    case "downloaded":
      return m(
        msg`Installing SinaBot ${{ version: update.downloadedVersion ?? "" }}. SinaBot restarts by itself.`,
      );
    case "up-to-date":
      return m(msg`This is the newest SinaBot. A newer one isn't out yet, so try again later.`);
    case "manual":
      return m(msg("Manual update required"));
    case "disabled":
      return update.message ?? m(msg`SinaBot can't update itself on this computer.`);
    case "error":
      return m(msg`Could not update SinaBot: ${{ message: update.message ?? "" }}`);
  }
}

function body(screen: R3Screen): string {
  switch (screen._tag) {
    case "Importing": {
      const percent =
        screen.progress === null
          ? 0
          : Math.round((screen.progress.current / screen.progress.total) * 100);
      const step =
        screen.progress === null
          ? m(msg`Getting started…`)
          : m(
              msg`Step ${{ current: String(screen.progress.current) }} of ${{ total: String(screen.progress.total) }}`,
            );
      return `<p>${escapeHtml(m(msg`SinaBot now keeps its data in T3 Code's folder, so this computer has one identity for your phone and other devices. This happens once and can take a few minutes.`))}</p>
<div class="bar" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div style="width:${percent}%"></div></div>
<p class="muted">${escapeHtml(step)}</p>
<p class="muted">${escapeHtml(m(msg`Keep SinaBot open. Your old SinaBot folder is not changed.`))}</p>`;
    }
    case "T3Open": {
      const explain = escapeHtml(
        m(
          msg`SinaBot and T3 Code now share their data, so only one of them can run at a time. Quit T3 Code to continue.`,
        ),
      );
      const service =
        screen.serviceCommand === null
          ? ""
          : `<p>${escapeHtml(m(msg`T3 Code's background service is running. Stop it with this command:`))}</p><pre>${escapeHtml(screen.serviceCommand)}</pre>`;
      const still = screen.stillOpen
        ? `<p class="muted">${escapeHtml(m(msg`T3 Code is still open.`))}</p>`
        : "";
      return `<p>${explain}</p>${service}${still}
<div class="actions">${actionLink("retry", m(msg({ context: "button, checks again" })`Retry`), true)}${quitLink()}</div>`;
    }
    case "NewerData": {
      const result = screen.updateRequested
        ? `<p class="status">${escapeHtml(describeR3UpdateResult(screen.update))}</p>`
        : "";
      const busy =
        screen.updateRequested &&
        ["idle", "checking", "available", "downloading", "downloaded"].includes(
          screen.update.status,
        );
      const update = busy ? "" : actionLink("update", m(msg`Update SinaBot now`), true);
      // Opening T3 Code would give the home a new identity, so a later move-in can't adopt R3's.
      const openT3 =
        screen.canOpenT3 && screen.writtenBy === "t3"
          ? actionLink("open-t3", m(msg`Open T3 Code for now`), !update)
          : "";
      const explain =
        screen.writtenBy === "t3"
          ? m(msg`T3 Code updated your data to a newer version than this SinaBot. Nothing is lost.`)
          : m(
              msg`A newer SinaBot wrote your old SinaBot data, so this one can't bring it over yet. Nothing is lost.`,
            );
      return `<p>${escapeHtml(explain)}</p>
<p class="muted">${escapeHtml(m(msg`SinaBot doesn't open data from a newer version, so it can't damage it. Update SinaBot to keep going.`))}</p>
${result}<div class="actions">${update}${openT3}${quitLink()}</div>`;
    }
  }
}

export function buildR3ScreenHtml(screen: R3Screen): string {
  const title = escapeHtml(r3ScreenTitle(screen));
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#111;--muted:#666;--line:#ddd;--code:#f4f4f4;--track:#e5e5e5}
@media (prefers-color-scheme:dark){:root{--bg:#000;--fg:#fff;--muted:#999;--line:#333;--code:#111;--track:#262626}}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg)}
body{font:13px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;padding:28px;box-sizing:border-box;display:flex;flex-direction:column;gap:14px;-webkit-user-select:none;user-select:none}
h1{font-size:18px;margin:0}p{margin:0}.muted{color:var(--muted)}.status{font-weight:600}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.button{color:var(--fg);text-decoration:none;border:1px solid var(--line);border-radius:6px;padding:6px 12px}
.button.primary{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.bar{height:6px;border-radius:3px;background:var(--track);overflow:hidden}.bar>div{height:100%;background:var(--fg)}
pre{margin:0;background:var(--code);border:1px solid var(--line);border-radius:6px;padding:8px 10px;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all;-webkit-user-select:text;user-select:text}
</style></head><body>
<h1>${title}</h1>
${body(screen)}
</body></html>`;
}
