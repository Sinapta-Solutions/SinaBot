import {
  BotId,
  ProviderInstanceId,
  ThreadId,
  WS_METHODS,
  type BotWithLiveState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import appCss from "~/index.css?inline";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";

import { render } from "../../../test/render";
import {
  CODEX_PROVIDER,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { installFakeConnectionRuntime } from "../../../test/fakeConnectionRuntime";
import { BotWorkspaceView } from "./BotWorkspaceView";

const botId = BotId.make("bot:a");
const mainThreadId = ThreadId.make("thread:a");
const bot: BotWithLiveState = {
  id: botId,
  name: "Ada",
  handle: "ada",
  title: "Repository operator",
  description: "Repository operator",
  rolePrompt: "You are Ada.",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "AD", color: "blue" },
  preferredModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  defaultRuntimeMode: "full-access",
  assignedProjectIds: [PROJECT_ID],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId,
  memoryRoot: "/tmp/ada",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  identityDrift: false,
};

const fixture = {
  subscribedKinds: new Set<string>(),
  lastRenderKinds: new Set<string>(),
  lastRenderAtoms: new Set<string>(),
  refreshedKinds: [] as string[],
};

async function installBotEnvironment(runtimeStatus: "idle" | "running" = "idle") {
  fixture.subscribedKinds.clear();
  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  fixture.refreshedKinds.length = 0;
  const kinds = new Map<string, string>([
    [WS_METHODS.botsMemoryList, "memory"],
    [WS_METHODS.botsPlaybooksList, "playbooks"],
    [WS_METHODS.botsConnectedAppsCatalog, "connected-apps"],
    [WS_METHODS.scheduledTasksSubscribe, "scheduled-tasks"],
  ]);
  const connection = await installFakeConnectionRuntime();
  try {
    const completedRun = threadWithHistory(mainThreadId, 1, bot.preferredModelSelection!).runs[0]!;
    const run = { ...completedRun, status: "running" as const, completedAt: null };
    const environment = installFakeEnvironment(
      [
        {
          id: mainThreadId,
          title: "Ada main thread",
          ...(bot.preferredModelSelection == null
            ? {}
            : { modelSelection: bot.preferredModelSelection }),
          runs: runtimeStatus === "running" ? [run] : [],
          items: [],
          runtimeStatus,
          ...(runtimeStatus === "running" ? { activeRunId: run.id } : {}),
        },
      ],
      {
        providers: [CODEX_PROVIDER],
        bots: { list: { bots: [bot] } },
        scheduledTasks: { tasks: [] },
        onRpcCall: ({ method }) => {
          const kind = kinds.get(method);
          if (kind !== undefined) {
            fixture.subscribedKinds.add(kind);
            fixture.lastRenderKinds.add(kind);
            fixture.refreshedKinds.push(kind);
          }
          if (method === WS_METHODS.botsSettingsGet) {
            fixture.lastRenderAtoms.add("bots-default-model");
          }
        },
      },
    );
    return {
      rpcCalls: environment.rpcCalls,
      [Symbol.dispose]() {
        try {
          environment[Symbol.dispose]();
        } finally {
          connection[Symbol.dispose]();
        }
      },
    };
  } catch (error) {
    connection[Symbol.dispose]();
    throw error;
  }
}

async function renderBotWorkspace() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  const styles = document.createElement("style");
  styles.textContent = appCss;
  document.head.append(styles);
  const container = document.createElement("div");
  container.style.height = "800px";
  try {
    const screen = await render(
      <AppAtomRegistryProvider>
        <BotWorkspaceView botId={botId} />
      </AppAtomRegistryProvider>,
      { container },
    );
    return {
      ...screen,
      async [Symbol.asyncDispose]() {
        try {
          await screen[Symbol.asyncDispose]();
        } finally {
          styles.remove();
          await page.viewport(viewport.width, viewport.height);
        }
      },
    };
  } catch (error) {
    styles.remove();
    await page.viewport(viewport.width, viewport.height);
    throw error;
  }
}

it("renders the bot header and leaves Manage closed by default", async () => {
  using _environment = await installBotEnvironment();
  await using _screen = await renderBotWorkspace();

  await expect.element(page.getByText("Ada")).toBeVisible();
  await expect.element(page.getByText("@ada")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Manage" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Bot actions" })).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect([...fixture.subscribedKinds]).toEqual([]);
});

it("shows the bot as idle when its main thread is idle", async () => {
  using _environment = await installBotEnvironment();
  await using _screen = await renderBotWorkspace();
  await expect.element(page.getByText("Idle")).toBeVisible();
});

it("shows the bot as working when its main thread is running", async () => {
  using _environment = await installBotEnvironment("running");
  await using _screen = await renderBotWorkspace();
  await expect.element(page.getByText("Working")).toBeVisible();
});

it("keeps the default model cached while Manage loads its queries on demand", async () => {
  using _environment = await installBotEnvironment();
  await using _screen = await renderBotWorkspace();

  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect([...fixture.subscribedKinds]).toEqual([]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(true);

  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("button", { name: "Manage" }));
  await expect.element(page.getByRole("tab", { name: "Threads" })).toBeVisible();
  // The Threads tab reads the client's own thread list, so it needs no query.
  expect([...fixture.lastRenderKinds]).toEqual([]);
  // Switching tabs keeps the initial default-model read cached instead of fetching it again.
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);
  expect(fixture.subscribedKinds.has("memory")).toBe(false);
  expect(fixture.subscribedKinds.has("playbooks")).toBe(false);
  expect(fixture.subscribedKinds.has("scheduled-tasks")).toBe(false);
  expect(fixture.subscribedKinds.has("connected-apps")).toBe(false);

  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("tab", { name: "Memory" }));
  await expect.element(page.getByRole("tab", { name: "Memory", selected: true })).toBeVisible();
  expect([...fixture.lastRenderKinds].toSorted()).toEqual(["memory"]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);

  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("tab", { name: "Browser" }));
  await expect.element(page.getByRole("tab", { name: "Browser", selected: true })).toBeVisible();
  expect([...fixture.lastRenderKinds].toSorted()).toEqual(["playbooks"]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);

  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("tab", { name: "Playbooks" }));
  await expect.element(page.getByRole("tab", { name: "Playbooks", selected: true })).toBeVisible();
  // Browser already keeps Playbooks live, so only Memory needs a refresh here.
  await vi.waitFor(() => expect([...fixture.lastRenderKinds].toSorted()).toEqual(["memory"]));
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);

  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("tab", { name: "Schedules" }));
  await expect.element(page.getByRole("tab", { name: "Schedules", selected: true })).toBeVisible();
  expect([...fixture.lastRenderKinds].toSorted()).toEqual(["scheduled-tasks"]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);

  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("tab", { name: "Apps" }));
  await expect.element(page.getByRole("tab", { name: "Apps", selected: true })).toBeVisible();
  expect([...fixture.lastRenderKinds].toSorted()).toEqual(["connected-apps"]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);

  // Closing Manage tears down all Manage queries.
  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("button", { name: "Manage" }))
    .toHaveAttribute("aria-expanded", "false");
  expect([...fixture.lastRenderKinds]).toEqual([]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);
});

it("loads connected apps only when Edit Bot opens", async () => {
  using _environment = await installBotEnvironment();
  await using _screen = await renderBotWorkspace();

  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  fixture.lastRenderKinds.clear();
  fixture.lastRenderAtoms.clear();
  await userEvent.click(page.getByRole("button", { name: "Bot actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Edit bot/ }));
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Bot files" })).toBeVisible();
  await vi.waitFor(() => expect(fixture.lastRenderKinds.has("connected-apps")).toBe(true));
  expect([...fixture.lastRenderKinds]).toEqual(["connected-apps"]);
  expect(fixture.lastRenderAtoms.has("bots-default-model")).toBe(false);
});

it("re-reads a Manage tab's cached lists when the tab is shown again", async () => {
  using _environment = await installBotEnvironment();
  await using _screen = await renderBotWorkspace();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(fixture.refreshedKinds).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: "Manage" }));
  await expect.element(page.getByRole("tab", { name: "Threads" })).toBeVisible();
  expect(fixture.refreshedKinds).toEqual([]);

  fixture.refreshedKinds.length = 0;
  await userEvent.click(page.getByRole("tab", { name: "Playbooks" }));
  await expect.element(page.getByRole("tab", { name: "Playbooks", selected: true })).toBeVisible();
  await vi.waitFor(() =>
    expect(new Set(fixture.refreshedKinds)).toEqual(new Set(["memory", "playbooks"])),
  );

  // Browser reads the playbooks Playbooks already keeps live, so nothing is re-read.
  fixture.refreshedKinds.length = 0;
  await userEvent.click(page.getByRole("tab", { name: "Browser" }));
  await expect.element(page.getByRole("tab", { name: "Browser", selected: true })).toBeVisible();
  expect(fixture.refreshedKinds).toEqual([]);
  await userEvent.click(page.getByRole("tab", { name: "Playbooks" }));
  await expect.element(page.getByRole("tab", { name: "Playbooks", selected: true })).toBeVisible();
  await vi.waitFor(() => expect(new Set(fixture.refreshedKinds)).toEqual(new Set(["memory"])));

  fixture.refreshedKinds.length = 0;
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("button", { name: "Manage" }))
    .toHaveAttribute("aria-expanded", "false");
  expect(fixture.refreshedKinds).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "Manage" }));
  await expect.element(page.getByRole("tab", { name: "Playbooks", selected: true })).toBeVisible();
  await vi.waitFor(() =>
    expect(new Set(fixture.refreshedKinds)).toEqual(new Set(["memory", "playbooks"])),
  );
});
