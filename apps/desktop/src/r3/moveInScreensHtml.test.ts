import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import { isNewerDataRefusal, newerDataWrittenBy, t3ServiceStopCommand } from "./moveInScreens.ts";
import {
  buildR3ScreenHtml,
  describeR3UpdateResult,
  R3_SCREEN_ACTION_ORIGIN,
  r3ScreenAction,
} from "./moveInScreensHtml.ts";

const update = (patch: Partial<DesktopUpdateState>): DesktopUpdateState => ({
  ...createInitialDesktopUpdateState(
    "0.1.13",
    { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
    "nightly",
  ),
  enabled: true,
  ...patch,
});

const links = (html: string) =>
  [...html.matchAll(new RegExp(`href="${R3_SCREEN_ACTION_ORIGIN}/([a-z0-9-]+)"`, "g"))].map(
    (match) => match[1],
  );

describe("R3 startup screens", () => {
  it("shows the import's step and never offers to leave mid-import", () => {
    const html = buildR3ScreenHtml({ _tag: "Importing", progress: { current: 2, total: 8 } });
    expect(html).toContain("Bringing your SinaBot data over");
    expect(html).toContain("Step 2 of 8");
    expect(html).toContain('style="width:25%"');
    expect(links(html)).toEqual([]);
  });

  it("asks to quit T3 Code, with the service command when its service holds the data", () => {
    const desktop = buildR3ScreenHtml({ _tag: "T3Open", serviceCommand: null, stillOpen: false });
    expect(desktop).toContain("T3 Code is open on this machine");
    expect(desktop).toContain("Quit T3 Code to continue.");
    expect(links(desktop)).toEqual(["retry", "quit"]);

    const service = buildR3ScreenHtml({
      _tag: "T3Open",
      serviceCommand: t3ServiceStopCommand("linux"),
      stillOpen: true,
    });
    expect(service).toContain("systemctl --user stop t3code.service");
    expect(service).toContain("T3 Code is still open.");
  });

  it("offers an update for newer data, and T3 Code only where it is installed", () => {
    const installed = buildR3ScreenHtml({
      _tag: "NewerData",
      update: update({}),
      updateRequested: false,
      writtenBy: "t3",
      canOpenT3: true,
    });
    expect(installed).toContain(
      "T3 Code updated your data to a newer version than this SinaBot. Nothing is lost.",
    );
    expect(links(installed)).toEqual(["update", "open-t3", "quit"]);

    const absent = buildR3ScreenHtml({
      _tag: "NewerData",
      update: update({}),
      updateRequested: false,
      writtenBy: "t3",
      canOpenT3: false,
    });
    expect(links(absent)).toEqual(["update", "quit"]);

    // Opening T3 Code would make the home its own, and R3's identity could no longer move in.
    const source = buildR3ScreenHtml({
      _tag: "NewerData",
      update: update({}),
      updateRequested: false,
      writtenBy: "r3",
      canOpenT3: true,
    });
    expect(source).toContain("A newer SinaBot wrote your old SinaBot data");
    expect(source).not.toContain("T3 Code updated your data");
    expect(links(source)).toEqual(["update", "quit"]);
  });

  it("shows what the update check found once asked, and hides the button while it works", () => {
    const checking = buildR3ScreenHtml({
      _tag: "NewerData",
      update: update({ status: "checking" }),
      updateRequested: true,
      writtenBy: "t3",
      canOpenT3: true,
    });
    expect(checking).toContain("Checking for a newer SinaBot…");
    expect(links(checking)).toEqual(["open-t3", "quit"]);

    const newest = buildR3ScreenHtml({
      _tag: "NewerData",
      update: update({ status: "up-to-date" }),
      updateRequested: true,
      writtenBy: "t3",
      canOpenT3: true,
    });
    expect(newest).toContain("This is the newest SinaBot.");
    expect(links(newest)).toEqual(["update", "open-t3", "quit"]);
  });

  it("describes each update result", () => {
    expect(
      describeR3UpdateResult(
        update({ status: "downloading", availableVersion: "0.1.14", downloadPercent: 42.7 }),
      ),
    ).toBe("Downloading SinaBot 0.1.14 (42%)…");
    expect(
      describeR3UpdateResult(update({ status: "downloaded", downloadedVersion: "0.1.14" })),
    ).toBe("Installing SinaBot 0.1.14. SinaBot restarts by itself.");
    expect(describeR3UpdateResult(update({ status: "error", message: "offline" }))).toBe(
      "Could not update SinaBot: offline",
    );
    expect(describeR3UpdateResult(update({ status: "manual", availableVersion: "0.1.14" }))).toBe(
      "Manual update required",
    );
  });

  it("reads only its own action links", () => {
    expect(r3ScreenAction(`${R3_SCREEN_ACTION_ORIGIN}/retry`)).toBe("retry");
    expect(r3ScreenAction(`${R3_SCREEN_ACTION_ORIGIN}/retry?x`)).toBeUndefined();
    expect(r3ScreenAction("https://example.com/quit")).toBeUndefined();
  });

  it("recognizes the server's refusal of newer data", () => {
    const output =
      "This data was written by a newer T3 Code or R3 Code (migrations: 99_Future). Update R3 Code first.";
    expect(isNewerDataRefusal({ reason: "exited", kind: "generic", output })).toBe(true);
    expect(isNewerDataRefusal({ reason: "exited", kind: "generic", output: "EADDRINUSE" })).toBe(
      false,
    );
    expect(newerDataWrittenBy({ reason: "exited", kind: "generic", output })).toBe("t3");
    const source = `R3 Code's old data was written by a newer R3 Code (/home/me/.r3-code/userdata). ${output}`;
    expect(isNewerDataRefusal({ reason: "exited", kind: "generic", output: source })).toBe(true);
    expect(newerDataWrittenBy({ reason: "exited", kind: "generic", output: source })).toBe("r3");
  });
});
