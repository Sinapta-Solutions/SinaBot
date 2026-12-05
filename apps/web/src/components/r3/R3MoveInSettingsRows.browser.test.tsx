import appCss from "../../index.css?inline";
import { EnvironmentId, type R3MoveInView } from "@t3tools/contracts";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const environmentId = EnvironmentId.make("environment:mac");

const { state, setAutostart } = vi.hoisted(() => ({
  // T3's startup was turned off outside R3, as a switch script does.
  state: { stoppedByR3: false, offByHand: true, servesT3Home: false },
  setAutostart: vi.fn<(input: unknown) => void>(),
}));

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [environmentId],
  usePrimaryEnvironmentId: () => environmentId,
  useEnvironmentIdentities: () => [],
}));
// Stubs only the server: the read answers from `state`, and the switch's command records its input.
vi.mock(import("~/r3/moveIn"), async (original) => {
  const actual = await original();
  const Effects = await import("effect/Effect");
  const view = (): R3MoveInView => ({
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
  const viewAtom = Atom.make(AsyncResult.success(view())).pipe(Atom.keepAlive);
  const servesT3HomeAtom = Atom.make(
    AsyncResult.success({
      ...view(),
      t3Autostart: { ...view().t3Autostart, stoppedByR3: true },
      servesT3Home: true,
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...actual,
    r3MoveInViewAtom: (() => (state.servesT3Home ? servesT3HomeAtom : viewAtom)) as never,
    r3T3AutostartSet: {
      label: "environment-data:r3:t3-autostart",
      permissionAtom: () => Atom.make(true),
      run: (
        registry: AtomRegistry.AtomRegistry,
        value: { readonly input: { readonly enabled: boolean } },
      ) =>
        Effects.sync(() => {
          setAutostart(value.input);
          state.stoppedByR3 = !value.input.enabled;
          if (value.input.enabled) state.offByHand = false;
          registry.set(viewAtom, AsyncResult.success(view()));
          return view().t3Autostart;
        }),
    } as never,
  };
});

import { R3MoveInSettingsRows } from "./R3MoveInSettingsRows";

/** The app's CSS layers dialogs above Base UI's backdrop; without it the backdrop takes the clicks. */
function appStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

it("reads T3's startup from the machine, lets it open by itself again, and turns that back off", async () => {
  using _styles = appStyles();
  await using _screen = await render(<R3MoveInSettingsRows />);
  await expect.element(page.getByText("Moved in from SinaBot")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Details" })).toBeVisible();
  const toggle = page.getByRole("switch", { name: "T3 Code opens by itself" });
  await expect.element(toggle).not.toBeChecked();
  await expect.element(page.getByText(/T3 Code's startup entries are turned off/)).toBeVisible();

  await userEvent.click(toggle);
  await vi.waitFor(() => expect(setAutostart).toHaveBeenLastCalledWith({ enabled: true }));
  await expect.element(toggle).toBeChecked();
  await expect.element(page.getByText(/T3 Code starts at login/)).toBeVisible();

  await userEvent.click(toggle);
  await vi.waitFor(() => expect(setAutostart).toHaveBeenLastCalledWith({ enabled: false }));
  await expect.element(toggle).not.toBeChecked();
  await expect
    .element(page.getByText(/SinaBot turned off T3 Code's startup entries/))
    .toBeVisible();
});

it("keeps T3 Code from opening at login while R3 runs on T3 Code's data", async () => {
  state.servesT3Home = true;
  using _styles = appStyles();
  await using _screen = await render(<R3MoveInSettingsRows />);
  const toggle = page.getByRole("switch", { name: "T3 Code opens by itself" });
  await expect.element(toggle).not.toBeChecked();
  await expect.element(toggle).toBeDisabled();
  await expect
    .element(
      page.getByText("SinaBot now runs on T3 Code's data, so T3 Code can't also open at login."),
    )
    .toBeVisible();
});
