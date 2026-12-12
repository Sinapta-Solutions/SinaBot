import { expect, it, vi } from "vite-plus/test";
import { concealSmokeLaunch, concealWindow, launchInBackground } from "./R3SmokeMode.ts";

const fakeWindow = () => {
  const calls: Array<string> = [];
  const window = {
    show: () => calls.push("show"),
    showInactive: () => calls.push("showInactive"),
    focus: () => calls.push("focus"),
    maximize: () => calls.push("maximize"),
    setOpacity: (value: number) => calls.push(`opacity:${value}`),
    setIgnoreMouseEvents: (value: boolean) => calls.push(`ignoreMouse:${value}`),
    setFocusable: (value: boolean) => calls.push(`focusable:${value}`),
  };
  return { window, calls };
};

it("keeps a smoke window from showing or taking focus", () => {
  const { window, calls } = fakeWindow();
  concealWindow(window as never);
  window.show();
  window.showInactive();
  window.focus();
  window.maximize();
  expect(calls).toEqual(["opacity:0", "ignoreMouse:true", "focusable:false"]);
});

it("conceals every window and hides the Dock icon", async () => {
  const listeners = new Map<string, (...args: Array<unknown>) => void>();
  const dockHide = vi.fn();
  const setActivationPolicy = vi.fn();
  const focus = vi.fn();
  const app = {
    on: ((event: string, listener: (...args: Array<unknown>) => void) => {
      listeners.set(event, listener);
    }) as never,
    whenReady: () => Promise.resolve(),
    dock: { hide: dockHide } as never,
    setActivationPolicy,
    focus,
  };
  concealSmokeLaunch(app);
  app.focus({ steal: true });
  expect(focus).not.toHaveBeenCalled();
  const { window, calls } = fakeWindow();
  listeners.get("browser-window-created")?.({}, window);
  window.show();
  expect(calls).not.toContain("show");
  await Promise.resolve();
  expect(setActivationPolicy).toHaveBeenCalledWith("accessory");
  expect(dockHide).toHaveBeenCalledTimes(2);
});

it("shows the first window inactive and leaves focus to the user until R3 is activated", () => {
  const listeners = new Map<string, (...args: Array<unknown>) => void>();
  const focus = vi.fn();
  const app = {
    on: ((event: string, listener: (...args: Array<unknown>) => void) => {
      listeners.set(event, listener);
    }) as never,
    once: ((event: string, listener: (...args: Array<unknown>) => void) => {
      listeners.set(event, listener);
    }) as never,
    focus,
  };
  launchInBackground(app);
  const { window, calls } = fakeWindow();
  listeners.get("browser-window-created")?.({}, window);
  window.show();
  window.show();
  app.focus({ steal: true });
  expect(calls).toEqual(["showInactive", "show"]);
  expect(focus).not.toHaveBeenCalled();
  listeners.get("did-become-active")?.();
  app.focus({ steal: true });
  expect(focus).toHaveBeenCalledOnce();
});
