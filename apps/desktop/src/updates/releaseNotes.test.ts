import { describe, expect, it } from "vite-plus/test";

import { normalizeDesktopUpdateReleaseNotes } from "./releaseNotes.ts";

describe("normalizeDesktopUpdateReleaseNotes", () => {
  it("shows the newest changes and counts all real changes", () => {
    const result = normalizeDesktopUpdateReleaseNotes(
      [
        "- feat: first change",
        "- fix: second change",
        "- fix: third change",
        "- fix: fourth change",
        "- fix: fifth change",
        "- fix: sixth change",
        "- fix: seventh change",
        "- fix: eighth change",
        "- fix(web): keep long task drawers usable on small screens by @human in #8313",
        "- fix(opencode): handle child approvals, stops, and model catalogs by @human in #8480",
        "## New Contributors",
        "- @human made their first contribution in #8435",
        "**Full Changelog**: https://github.com/pingdotgg/t3code/compare/old...new",
      ].join("\n"),
      "0.0.36-nightly.20260828.1213",
      "nightly",
    );

    expect(result).toEqual({
      releaseNotes: [
        {
          version: "0.0.36-nightly.20260828.1213",
          releasedAt: "2026-08-28",
          items: [
            "fix(opencode): handle child approvals, stops, and model catalogs by @human in #8480",
            "fix(web): keep long task drawers usable on small screens by @human in #8313",
            "fix: eighth change",
            "fix: seventh change",
            "fix: sixth change",
            "fix: fifth change",
            "fix: fourth change",
            "fix: third change",
          ],
          totalItems: 10,
        },
      ],
      omittedReleaseCount: 0,
    });
  });

  it("excludes a GitHub HTML contributor section", () => {
    const result = normalizeDesktopUpdateReleaseNotes(
      "<h2>What's Changed</h2><ul><li>Older fix</li><li>Newer fix</li></ul>" +
        "<h2>New Contributors</h2><ul><li>@human made their first contribution</li></ul>" +
        "<h2>Full Changelog</h2>",
      "1.2.3",
      "latest",
    );

    expect(result).toEqual({
      releaseNotes: [{ version: "1.2.3", items: ["Newer fix", "Older fix"], totalItems: 2 }],
      omittedReleaseCount: 0,
    });
  });

  it("reads a generated summary as a note and skips the folded full list", () => {
    const fixes = Array.from({ length: 9 }, (_, index) => `- Fix ${index + 1} (#${index + 1})`);
    const result = normalizeDesktopUpdateReleaseNotes(
      [
        "**v1.2.4** · 12 changes from 3 contributors",
        "## Highlights",
        "Link machines (beta).",
        "## Fixes",
        ...fixes,
        "<details>",
        "<summary>Full changelog</summary>",
        "* fix: raw entry by @human in https://github.com/pingdotgg/t3code/pull/1",
        "</details>",
      ].join("\n"),
      "1.2.4",
      "latest",
      "2026-10-29T10:00:00.000Z",
    );

    expect(result.releaseNotes).toEqual([
      {
        version: "1.2.4",
        releasedAt: "2026-10-29T10:00:00.000Z",
        stats: "12 changes from 3 contributors",
        intro: "Link machines (beta).",
        items: fixes.map((_, index) => `Fix ${index + 1}`),
        totalItems: 10,
      },
    ]);
  });

  it("shows the changes and highlights without the R3 release source links", () => {
    const provenance = [
      `<!-- r3-source: ${"f".repeat(40)} -->`,
      `Source: https://github.com/Sinapta-Solutions/r3-code/commit/${"f".repeat(40)}`,
      "Upstream: https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261204.5719",
    ].join("\n\n");
    const summary = [
      "**v0.1.14-nightly.20261204.5719** · 3 changes from 2 contributors",
      "- **Terminal.** Opens more quickly.",
      "### Plus 2 more bug fixes.",
      "<details><summary>Full changelog</summary>- Raw change</details>",
    ].join("\n");
    const version = "0.1.14-nightly.20261204.5719.r3.2";
    const { releaseNotes } = normalizeDesktopUpdateReleaseNotes(
      [
        { version, note: `${provenance}\n\n- Show the download icon immediately.` },
        { version: "0.1.14-nightly.20261204.5719.r3.1", note: `${provenance}\n\n${summary}` },
      ],
      version,
      "nightly",
    );

    expect(releaseNotes).toMatchObject([
      { items: ["Show the download icon immediately."], totalItems: 1 },
      {
        stats: "3 changes from 2 contributors",
        items: ["**Terminal.** Opens more quickly."],
        totalItems: 1,
        footer: "Plus 2 more bug fixes.",
      },
    ]);
    expect(releaseNotes[1]?.intro).toBeUndefined();
  });

  it("dates R3 nightlies by the upstream build day they are based on", () => {
    const result = normalizeDesktopUpdateReleaseNotes(
      [
        { version: "0.1.14-nightly.20261128.5385.r3.1", note: "- R3 change 2" },
        { version: "0.1.14-nightly.20261127.5359.r3.2", note: "- R3 change 1" },
      ],
      "0.1.14-nightly.20261128.5385.r3.1",
      "nightly",
    );

    expect(result.releaseNotes.map(({ releasedAt }) => releasedAt)).toEqual([
      "2026-11-28",
      "2026-11-27",
    ]);
  });
});
