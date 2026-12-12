import type { R3UpdateView } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";

const release = {
  tag: "v0.1.15",
  name: "Nightly 0.1.15",
  changes: 2,
  highlights: ["Faster worktree setup"],
  url: "https://github.com/pingdotgg/t3code/releases/tag/v0.1.15",
};
const fakeUpdater = (view: typeof R3UpdateView.Type) =>
  vi.fn((_url: string, options?: RequestInit) =>
    Promise.resolve(
      options?.method === "POST" ? new Response(null, { status: 202 }) : Response.json(view),
    ),
  );

async function renderBanner() {
  const stack = new AsyncDisposableStack();
  try {
    stack.use(
      stubGlobal("desktopBridge", {
        getAppBranding: () => ({ baseName: "SinaBot" }),
        getSystemLocale: () => "en-US",
        getLocalEnvironmentEnabled: () => true,
        getLocalEnvironmentBearerToken: async () => "test-bearer",
        getLocalEnvironmentBootstraps: () => [],
      }),
    );
    vi.resetModules();
    const [{ R3UpdateBanner }, { __resetDesktopPrimaryAuthForTests }] = await Promise.all([
      import("./R3UpdateBanner"),
      import("../../environments/primary/desktopAuth"),
    ]);
    __resetDesktopPrimaryAuthForTests();
    stack.use(
      await render(
        <SidebarProvider>
          <R3UpdateBanner />
        </SidebarProvider>,
      ),
    );
    return stack.move();
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

describe("SinaBot update banner", () => {
  it("shows no local updater when the server disables the maintainer route", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    using _fetch = stubGlobal("fetch", fetch);
    await using _screen = await renderBanner();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await expect
      .element(page.getByRole("button", { name: /SinaBot update|^Install$/ }))
      .not.toBeInTheDocument();
  });

  it("shows official release notes and sends the local desktop install request", async () => {
    const fetch = fakeUpdater({ configured: true, release, status: null });
    using _fetch = stubGlobal("fetch", fetch);
    await using _screen = await renderBanner();
    await page.getByRole("button", { name: /SinaBot update available/ }).click();
    await expect.element(page.getByText("Faster worktree setup")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "Install", exact: true }).click();
    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/api/r3-update"), {
        method: "POST",
        body: JSON.stringify({ action: "install" }),
        headers: { Authorization: "Bearer test-bearer", "Content-Type": "application/json" },
      }),
    );
    await expect.element(page.getByRole("button", { name: /Updating SinaBot/ })).toBeVisible();
  });

  it("offers restore after a failed installation", async () => {
    const fetch = fakeUpdater({
      configured: true,
      release: null,
      status: {
        phase: "failed",
        targetTag: release.tag,
        startedAt: "2026-11-28T00:00:00Z",
        updatedAt: "2026-11-28T00:00:01Z",
        backupPath: "/test/backup",
        error: "Server did not start",
        rolledBack: false,
        dryRun: false,
      },
    });
    using _fetch = stubGlobal("fetch", fetch);
    await using _screen = await renderBanner();
    await page.getByRole("button", { name: "SinaBot update failed" }).click();
    await expect.element(page.getByText("Server did not start")).toBeVisible();
    await page.getByRole("button", { name: "Restore previous version" }).click();
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([, init]) => init?.body === '{"action":"rollback"}')).toBe(
        true,
      ),
    );
  });
});
