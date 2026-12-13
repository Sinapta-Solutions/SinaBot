import appCss from "../../index.css?inline";
import type { R3MoveInView } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AsyncResult } from "effect/reactivity";

import { render } from "../../../test/render";
import { R3MoveInSettingsRow } from "./R3MoveInSettingsRows";

const view = (state: {
  readonly stoppedByR3: boolean;
  readonly offByHand: boolean;
  readonly servesT3Home: boolean;
}): R3MoveInView => ({
  record: {
    version: 1,
    status: "done",
    mode: "adopt",
    sourceDir: "/Users/me/.r3-code/userdata",
    sourceEnvironmentId: "environment:r3",
    startedAt: "2026-12-03T10:00:00.000Z",
    finishedAt: "2026-12-03T10:00:41.000Z",
    attempts: 1,
    summary: null,
    skipped: [],
    error: null,
    acknowledgedAt: "2026-12-03T10:01:00.000Z",
    t3AutostartDisabled: state.stoppedByR3 ? ["launchd:com.t3tools.t3code.service"] : [],
  },
  t3Autostart: {
    entries: [
      {
        id: "launchd:com.t3tools.t3code.service",
        kind: "launchd",
        label: "com.t3tools.t3code.service",
        state: state.stoppedByR3 || state.offByHand ? "off" : "on",
      },
    ],
    stoppedByR3: state.stoppedByR3,
  },
  servesT3Home: state.servesT3Home,
});

/** The app's CSS layers dialogs above Base UI's backdrop; without it the backdrop takes the clicks. */
function appStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

it("reads T3's startup from the machine, lets it open by itself again, and turns that back off", async () => {
  const state = { stoppedByR3: false, offByHand: true, servesT3Home: false };
  const setAutostart = vi.fn(async (enabled: boolean) => {
    state.stoppedByR3 = !enabled;
    if (enabled) state.offByHand = false;
    return AsyncResult.success(undefined);
  });
  const row = () => (
    <R3MoveInSettingsRow
      machine={null}
      view={view(state)}
      canSwitch
      onSetAutostart={setAutostart}
      onReview={() => {}}
    />
  );
  using _styles = appStyles();
  await using screen = await render(row());
  await expect.element(page.getByText("Moved in from SinaBot")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Details" })).toBeVisible();
  const toggle = page.getByRole("switch", { name: "T3 Code opens by itself" });
  await expect.element(toggle).not.toBeChecked();
  await expect.element(page.getByText(/T3 Code's startup entries are turned off/)).toBeVisible();

  await userEvent.click(toggle);
  await vi.waitFor(() => expect(setAutostart).toHaveBeenLastCalledWith(true));
  await screen.rerender(row());
  await expect.element(toggle).toBeChecked();
  await expect.element(page.getByText(/T3 Code starts at login/)).toBeVisible();

  await userEvent.click(toggle);
  await vi.waitFor(() => expect(setAutostart).toHaveBeenLastCalledWith(false));
  await screen.rerender(row());
  await expect.element(toggle).not.toBeChecked();
  await expect
    .element(page.getByText(/SinaBot turned off T3 Code's startup entries/))
    .toBeVisible();
});

it("keeps T3 Code from opening at login while SinaBot runs on T3 Code's data", async () => {
  const state = { stoppedByR3: false, offByHand: true, servesT3Home: true };
  using _styles = appStyles();
  await using _screen = await render(
    <R3MoveInSettingsRow
      machine={null}
      view={view(state)}
      canSwitch
      onSetAutostart={async () => AsyncResult.success(undefined)}
      onReview={() => {}}
    />,
  );
  const toggle = page.getByRole("switch", { name: "T3 Code opens by itself" });
  await expect.element(toggle).not.toBeChecked();
  await expect.element(toggle).toBeDisabled();
  await expect
    .element(
      page.getByText("SinaBot now runs on T3 Code's data, so T3 Code can't also open at login."),
    )
    .toBeVisible();
});
