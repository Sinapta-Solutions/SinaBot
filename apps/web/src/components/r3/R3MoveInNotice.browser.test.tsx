import appCss from "../../index.css?inline";
import { EnvironmentId, type R3MoveInView } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const { acknowledged } = vi.hoisted(() => ({ acknowledged: vi.fn<(input: unknown) => void>() }));
// Stubs only the transport; the dialog's own command handling runs.
vi.mock(import("~/r3/moveIn"), async (original) => {
  const actual = await original();
  const Effects = await import("effect/Effect");
  return {
    ...actual,
    r3MoveInAcknowledge: {
      label: "environment-data:r3:move-in-acknowledge",
      run: (_registry: unknown, value: { readonly input: unknown }) =>
        Effects.sync(() => acknowledged(value.input)),
    } as never,
  };
});

import { R3MoveInDialog } from "./R3MoveInNotice";

const environmentId = EnvironmentId.make("environment:rog");

/** The app's CSS layers dialogs above Base UI's backdrop; without it the backdrop takes the clicks. */
function appStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

const view = (patch: Partial<R3MoveInView["record"]> = {}): R3MoveInView => ({
  record: {
    version: 1,
    status: "done",
    mode: "adopt",
    sourceDir: "/home/me/.r3-code/userdata",
    sourceEnvironmentId: "environment:r3",
    startedAt: "2026-12-03T10:00:00.000Z",
    finishedAt: "2026-12-03T10:00:41.000Z",
    attempts: 1,
    summary: {
      projects: 12,
      threads: 1,
      bots: 4,
      routines: 9,
      settings: 0,
      secrets: 0,
      keybindings: 0,
      themes: 0,
    },
    skipped: [],
    error: null,
    acknowledgedAt: null,
    t3AutostartDisabled: [],
    ...patch,
  },
  t3Autostart: {
    entries: [
      {
        id: "systemd-user:t3code.service",
        kind: "systemd-user",
        label: "t3code.service",
        state: "on",
      },
    ],
    stoppedByR3: false,
  },
});

it("tells an R3-only machine everything moved, and stops T3 Code opening by itself by default", async () => {
  acknowledged.mockClear();
  const onClose = vi.fn();
  using _styles = appStyles();
  await using _screen = await render(
    <R3MoveInDialog
      environmentId={environmentId}
      machine={null}
      view={view()}
      reviewing={false}
      onClose={onClose}
    />,
  );
  await expect.element(page.getByText("SinaBot now uses T3 Code's data")).toBeVisible();
  await expect
    .element(page.getByText(/including its pairings and T3 Connect identity/))
    .toBeVisible();
  await expect.element(page.getByText("1 thread", { exact: true })).toBeVisible();
  await expect.element(page.getByText("12 projects")).toBeVisible();
  await expect.element(page.getByText(/only one of them can run at a time/)).toBeVisible();
  await expect.element(page.getByText(/Provider sign-ins/)).toBeVisible();
  await expect.element(page.getByText(/Remove the entry marked/)).not.toBeInTheDocument();
  const stop = page.getByRole("switch", { name: "Stop T3 Code opening by itself" });
  await expect.element(stop).toBeChecked();
  await userEvent.click(page.getByRole("button", { name: "Got it" }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(acknowledged).toHaveBeenCalledWith({ stopT3Autostart: true });
});

it("tells a machine that had T3 Code what it kept, and leaves T3's startup alone when asked", async () => {
  acknowledged.mockClear();
  const onClose = vi.fn();
  using _styles = appStyles();
  await using _screen = await render(
    <R3MoveInDialog
      environmentId={environmentId}
      machine="rog-workstation"
      view={{
        ...view({
          mode: "merge",
          skipped: [
            { kind: "identity", name: "relay-clients", reason: "T3 Code keeps its own identity" },
            { kind: "setting", name: "theme", reason: "T3 Code has its own value" },
          ],
        }),
        t3Autostart: {
          entries: [
            {
              id: "systemd-user:t3code.service",
              kind: "systemd-user",
              label: "t3code.service",
              state: "on",
            },
            {
              id: "macos-login-item:T3 Code",
              kind: "macos-login-item",
              label: "Login Items",
              state: "manual",
            },
          ],
          stoppedByR3: false,
        },
      }}
      reviewing={false}
      onClose={onClose}
    />,
  );
  await expect
    .element(page.getByText("SinaBot on rog-workstation now uses T3 Code's data"))
    .toBeVisible();
  await expect.element(page.getByText(/Remove the old SinaBot connection/)).toBeVisible();
  await expect.element(page.getByText("2 items not moved")).toBeVisible();
  await expect.element(page.getByText(/SinaBot can't check or change that there/)).toBeVisible();
  await userEvent.click(page.getByRole("switch", { name: "Stop T3 Code opening by itself" }));
  await userEvent.click(page.getByRole("button", { name: "Got it" }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(acknowledged).toHaveBeenCalledWith({ stopT3Autostart: false });
});

it("reopens from Settings without acknowledging again or offering the switch", async () => {
  acknowledged.mockClear();
  const onClose = vi.fn();
  using _styles = appStyles();
  await using _screen = await render(
    <R3MoveInDialog
      environmentId={environmentId}
      machine={null}
      view={view({ acknowledgedAt: "2026-12-03T10:01:00.000Z" })}
      reviewing
      onClose={onClose}
    />,
  );
  await expect.element(page.getByText("What moved")).toBeVisible();
  await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Got it" }));
  expect(onClose).toHaveBeenCalled();
  expect(acknowledged).not.toHaveBeenCalled();
});
