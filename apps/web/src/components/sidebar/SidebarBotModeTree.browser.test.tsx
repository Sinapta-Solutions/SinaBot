import appCss from "../../index.css?inline";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  BotId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  type AuthEnvironmentScope,
  type BotWithLiveState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { readEnvironmentServerConfigLoaded } from "~/state/entities";
import { environmentSummaries } from "~/state/presentation";
import { readEnvironmentScope } from "~/state/session";

import { act, render } from "../../../test/render";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { installFakeConnectionRuntime } from "../../../test/fakeConnectionRuntime";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

const BOT_ID = BotId.make("bot-owner");
const MAIN_THREAD_ID = ThreadId.make("thread-bot-main");
const BOT_MODE_KEY = "r3code:sidebar-bot-mode-enabled";
const COLLAPSED_KEY = "r3code:sidebar-bot-mode-collapsed-groups";

const owner: BotWithLiveState = {
  id: BOT_ID,
  name: "Repo Engineer",
  handle: "repo-engineer",
  title: "Repository engineer",
  description: "Maintains the repository.",
  rolePrompt: "Maintain the repository.",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "RE", color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: "full-access",
  assignedProjectIds: [PROJECT_ID],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: MAIN_THREAD_ID,
  memoryRoot: "/tmp/repo-engineer",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  identityDrift: false,
};

function shell(id: string, minute: number, overrides: Partial<FakeThread> = {}): FakeThread {
  return {
    id: ThreadId.make(id),
    title: id,
    runs: [],
    items: [],
    latestUserMessageAt: `2026-04-25T10:${String(minute).padStart(2, "0")}:00.000Z`,
    ...overrides,
  };
}

const forkOf = (parent: string) => ({ forkOf: ThreadId.make(parent) });
const subagentOf = (parent: string) => ({ providerSubagentOf: ThreadId.make(parent) });
const delegatedFrom = (parent: string) => ({
  delegatedFrom: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make(parent), title: parent },
});

const botThreads = Array.from({ length: 10 }, (_, index) =>
  shell(`bot-thread-${index}`, index, subagentOf("thread-bot-main")),
);
const threads = [
  ...botThreads,
  shell("bot-settled", 20, {
    ...delegatedFrom("thread-bot-main"),
    olderSettled: true,
  }),
  // Upstream auto-settle (thread.auto-settle) dispatches thread.settle: the same flag, no click.
  shell("bot-auto-settled", 23, {
    ...delegatedFrom("thread-bot-main"),
    olderSettled: true,
  }),
  shell("thread-bot-main", 21),
  shell("user-thread", 22),
];

type SidebarFixtureOptions = {
  readonly authScopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly acceptCommands?: boolean;
};

async function renderSidebar(
  shells: ReadonlyArray<FakeThread> = threads,
  options: SidebarFixtureOptions = {},
) {
  localStorage.setItem(BOT_MODE_KEY, "true");
  localStorage.removeItem(COLLAPSED_KEY);
  const connection = await installFakeConnectionRuntime();
  const environment = installFakeEnvironment(shells, {
    ...options,
    bots: { list: { bots: [owner] } },
  });
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  let styles: HTMLStyleElement | null = null;
  let viewportChanged = false;
  try {
    await page.viewport(1280, 800);
    viewportChanged = true;
    styles = document.createElement("style");
    styles.textContent = appCss;
    document.head.append(styles);
    const container = document.createElement("div");
    container.style.height = "800px";
    const screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
      { container },
    );
    return {
      ...screen,
      rpcCalls: environment.rpcCalls,
      async [Symbol.asyncDispose]() {
        try {
          await screen[Symbol.asyncDispose]();
        } finally {
          try {
            environment[Symbol.dispose]();
          } finally {
            try {
              connection[Symbol.dispose]();
            } finally {
              styles?.remove();
              if (viewportChanged) await page.viewport(viewport.width, viewport.height);
            }
          }
        }
      },
    };
  } catch (error) {
    try {
      environment[Symbol.dispose]();
    } finally {
      try {
        connection[Symbol.dispose]();
      } finally {
        styles?.remove();
        if (viewportChanged) await page.viewport(viewport.width, viewport.height);
      }
    }
    throw error;
  }
}

function botRowTitles(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(`[data-sidebar-parent="bot-group:${BOT_ID}"]`),
  ).flatMap((row) => (row.dataset.sidebarRow?.endsWith(":more") ? [] : [row.textContent ?? ""]));
}

it("previews a bot's newest active threads and leaves settled and auto-settled ones to the Settled shelf", async () => {
  await using screen = await renderSidebar();
  await expect.element(screen.getByText("Repo Engineer")).toBeInTheDocument();

  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(6));
  // The bot's own row stands for its main chat; its delegated work follows, newest first.
  expect(botRowTitles(screen.container)[0]).toContain("bot-thread-9");
  expect(screen.getByText("thread-bot-main").query()).toBeNull();
  expect(screen.getByText("bot-settled").query()).toBeNull();
  expect(screen.getByText("bot-auto-settled").query()).toBeNull();
  await expect.element(screen.getByText("user-thread")).toBeInTheDocument();
  const shelf = screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
  expect(shelf?.textContent).toBe("Settled2");

  await userEvent.click(screen.getByRole("button", { name: "Show 4 more", exact: true }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(10));
  await userEvent.click(screen.getByRole("button", { name: "Show less", exact: true }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(6));

  await userEvent.click(screen.getByRole("button", { name: "Collapse all bots" }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(0));
  expect(screen.getByText("user-thread").query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Expand all bots" }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(6));
});

it("gives bot rows the list's own thread menu, with Settle and Un-settle", async () => {
  await using screen = await renderSidebar();
  await expect
    .element(screen.getByRole("button", { name: "Settle thread" }).first())
    .not.toHaveAttribute("aria-disabled", "true");
  const botThread = screen.getByText("bot-thread-9");
  await expect.element(botThread).toBeInTheDocument();
  const botThreadRow = botThread.element().closest<HTMLElement>("[data-sidebar-row]")!;
  await userEvent.click(botThreadRow, { button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "Settle" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(page.getByRole("menu").query()).toBeNull());
  await userEvent.unhover(screen.getByText("bot-thread-9"));

  const shelf = screen.getByTestId("sidebar-settled-shelf-toggle");
  if (shelf.element().getAttribute("aria-expanded") === "false") await userEvent.click(shelf);
  await userEvent.unhover(shelf);
  const settledTitle = screen.getByText("bot-settled");
  await expect.element(settledTitle).toBeInTheDocument();
  const settledRow = settledTitle.element().closest<HTMLElement>("[data-sidebar-row]")!;
  await userEvent.click(settledRow, { button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "Un-settle" })).toBeVisible();
});

it("groups the work a bot's main chat delegated under the bot, and leaves forks to the user", async () => {
  await using screen = await renderSidebar([
    shell("thread-bot-main", 21),
    shell("fork-of-bot-chat", 30, forkOf("thread-bot-main")),
    shell("bot-chat-subagent", 32, subagentOf("thread-bot-main")),
    shell("subagent-of-subagent", 34, subagentOf("bot-chat-subagent")),
    shell("delegated-from-linked", 33, delegatedFrom("thread-bot-main")),
    shell("user-thread", 22),
    shell("fork-of-user-thread", 31, forkOf("user-thread")),
    shell("user-subagent", 35, subagentOf("user-thread")),
  ]);

  await vi.waitFor(() =>
    expect(botRowTitles(screen.container)).toEqual([
      expect.stringContaining("subagent-of-subagent"),
      expect.stringContaining("delegated-from-linked"),
      expect.stringContaining("bot-chat-subagent"),
    ]),
  );
  await expect.element(screen.getByText("user-thread", { exact: true })).toBeInTheDocument();
  await expect.element(screen.getByText("fork-of-user-thread")).toBeInTheDocument();
  await expect.element(screen.getByText("fork-of-bot-chat")).toBeInTheDocument();
  // The user's own subagents live in their parent's view, as in the regular list.
  expect(screen.getByText("user-subagent").query()).toBeNull();

  const botMode = screen.getByRole("button", { name: "Bot mode" });
  botMode.element().focus();
  expect(document.activeElement).toBe(botMode.element());
  await userEvent.keyboard(" ");
  await expect.element(botMode).toHaveAttribute("aria-pressed", "false");
  await vi.waitFor(() => expect(localStorage.getItem(BOT_MODE_KEY)).toBe("false"));
  await vi.waitFor(() => {
    expect(screen.getByText("delegated-from-linked").query()).toBeNull();
    expect(screen.getByText("bot-chat-subagent").query()).toBeNull();
  });
});

it("never draws the bot count under the header's actions, even with a mouse-focused action", async () => {
  await using screen = await renderSidebar();
  const header = screen.getByTestId("sidebar-bots-toggle");
  const botMode = screen.getByRole("button", { name: "Bot mode" });
  // Off, then on again: a mouse click leaves focus on the toggle without :focus-visible.
  await userEvent.click(botMode);
  await expect.element(header).toHaveTextContent("Bots1");
  await userEvent.click(botMode);
  await userEvent.click(botMode);
  await userEvent.unhover(header);
  expect(document.activeElement).toBe(botMode.element());
  const count = Array.from(header.element().querySelectorAll("span")).find(
    (span) => span.textContent === "1",
  )!;
  const actions = botMode.element().closest<HTMLElement>("[data-bots-header-actions]")!;
  expect(getComputedStyle(actions).opacity).toBe("1");
  expect(getComputedStyle(count).visibility).toBe("hidden");

  // Bot mode keeps one header row: no count, the actions shown, the chevron collapsing every bot.
  await userEvent.click(botMode);
  await expect.element(header).toHaveAccessibleName("Collapse all bots");
  expect(header.element().textContent).toBe("Bots");
  expect(screen.getByText("All threads").query()).toBeNull();
  expect(getComputedStyle(actions).opacity).toBe("1");
});

const pinnedAt = "2026-04-25T08:00:00.000Z";

/** Thread ids of the rows in the Pinned section, between its header and divider, in list order. */
function pinnedRowIds(container: HTMLElement): string[] {
  const header = container.querySelector('[data-testid="sidebar-pinned-header"]');
  const divider = container.querySelector('[data-testid="sidebar-pinned-divider"]');
  if (header === null || divider === null) return [];
  return Array.from(container.querySelectorAll<HTMLElement>("li[data-thread-item]"))
    .filter(
      (row) =>
        row.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_PRECEDING &&
        row.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    .map((row) => row.dataset.threadItem!.split(":").at(-1)!);
}

it("lists a bot's main chat only as the bot's own row, in bot mode and in the regular list", async () => {
  await using screen = await renderSidebar([
    shell("thread-bot-main", 21, { pinnedAt }),
    shell("pinned-user-thread", 23, { pinnedAt }),
    shell("user-thread", 22),
  ]);
  const botMode = screen.getByRole("button", { name: "Bot mode" });
  await expect.element(botMode).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Repo Engineer")).toBeInTheDocument();
  await vi.waitFor(() => expect(pinnedRowIds(screen.container)).toEqual(["pinned-user-thread"]));
  expect(botRowTitles(screen.container)).toEqual([]);
  expect(screen.getByText("thread-bot-main").query()).toBeNull();

  await userEvent.click(botMode);
  await expect.element(botMode).toHaveAttribute("aria-pressed", "false");
  await expect.element(screen.getByTestId("sidebar-bot-avatar")).toBeInTheDocument();
  await vi.waitFor(() => expect(pinnedRowIds(screen.container)).toEqual(["pinned-user-thread"]));
  expect(screen.getByText("thread-bot-main").query()).toBeNull();
});

it("draws the bot groups right under the Bots header, above Pinned", async () => {
  await using screen = await renderSidebar([
    shell("thread-bot-main", 21, { pinnedAt }),
    shell("bot-work", 24, subagentOf("thread-bot-main")),
    shell("pinned-user-thread", 23, { pinnedAt }),
    shell("user-thread", 22),
  ]);
  await vi.waitFor(() => expect(pinnedRowIds(screen.container)).toEqual(["pinned-user-thread"]));
  const pinnedHeader = screen.container.querySelector('[data-testid="sidebar-pinned-header"]')!;
  const above = (element: Element | null) =>
    element !== null &&
    (element.compareDocumentPosition(pinnedHeader) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const bots = screen.getByTestId("sidebar-bots-toggle").element();
  const botGroup = screen.getByTestId("sidebar-bot-mode-bot-group").element();
  expect(bots.compareDocumentPosition(botGroup) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  expect(above(botGroup)).toBe(true);
  expect(above(screen.getByText("bot-work").element())).toBe(true);
  expect(above(screen.getByTestId("sidebar-bot-mode-other-group").element())).toBe(true);
  expect(above(screen.getByText("user-thread", { exact: true }).element())).toBe(true);
});

/** Drags one sidebar row down past another with Playwright's real pointer. */
async function dragRowBelow(container: HTMLElement, from: string, past: string) {
  const row = (id: string) =>
    container.querySelector<HTMLElement>(`li[data-thread-item$="${id}"] [data-sidebar-row]`)!;
  const source = row(from);
  const target = row(past);
  const list = source.closest("ul")!;
  const pointOnRow = (element: HTMLElement) => {
    const bounds = element.getBoundingClientRect();
    const point = {
      x: Math.min(bounds.left + 24, bounds.right - 1),
      y: bounds.top + bounds.height / 2,
    };
    const hit = document.elementFromPoint(point.x, point.y);
    expect(list.contains(hit)).toBe(true);
    expect(element.contains(hit)).toBe(true);
    expect(hit?.closest("button")).toBeNull();
    const listBounds = list.getBoundingClientRect();
    expect(point.x).toBeGreaterThanOrEqual(listBounds.left);
    expect(point.x).toBeLessThanOrEqual(listBounds.right);
    expect(point.y).toBeGreaterThanOrEqual(listBounds.top);
    expect(point.y).toBeLessThanOrEqual(listBounds.bottom);
    return point;
  };
  const sourcePoint = pointOnRow(source);
  const targetPoint = pointOnRow(target);
  await commands.pointerMove(sourcePoint.x, sourcePoint.y);
  let pressed = false;
  try {
    await commands.pointerDown();
    pressed = true;
    await commands.pointerMove(targetPoint.x, targetPoint.y);
    await vi.waitFor(() => expect(row(from).closest("li")?.className).toContain("z-20"));
  } finally {
    if (pressed) await commands.pointerUp();
  }
}

it("reorders pinned threads by dragging in bot mode", async () => {
  await using screen = await renderSidebar(
    [
      shell("pinned-first", 21, { pinnedAt, pinOrderKey: "a0" }),
      shell("pinned-second", 22, { pinnedAt, pinOrderKey: "a1" }),
      shell("user-thread", 23),
    ],
    {
      acceptCommands: true,
      authScopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    },
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot mode" }))
    .toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() =>
    expect(pinnedRowIds(screen.container)).toEqual(["pinned-first", "pinned-second"]),
  );
  await vi.waitFor(() => {
    expect(readEnvironmentScope(ENVIRONMENT_ID, AuthOrchestrationOperateScope)).toBe(true);
    expect(appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom)).toContain(
      ENVIRONMENT_ID,
    );
    expect(readEnvironmentServerConfigLoaded(ENVIRONMENT_ID)).toBe(true);
  });
  await expect
    .element(screen.getByRole("button", { name: "Settle thread" }).first())
    .not.toHaveAttribute("aria-disabled", "true");
  await dragRowBelow(screen.container, "pinned-first", "pinned-second");
  await vi.waitFor(() =>
    expect(screen.rpcCalls).toContainEqual(
      expect.objectContaining({
        method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
        input: expect.objectContaining({
          type: "thread.pin.reorder",
          threadId: "pinned-first",
          orderKey: expect.stringMatching(/^[A-Za-z0-9]+$/),
        }),
      }),
    ),
  );
});

it("shows a read-only connection's pin and settle actions disabled, with the reason", async () => {
  await using screen = await renderSidebar(
    [shell("pinned-user-thread", 21, { pinnedAt }), shell("user-thread", 22)],
    { authScopes: [AuthOrchestrationReadScope] },
  );

  await vi.waitFor(() => {
    expect(readEnvironmentScope(ENVIRONMENT_ID, AuthOrchestrationReadScope)).toBe(true);
    expect(readEnvironmentScope(ENVIRONMENT_ID, AuthOrchestrationOperateScope)).toBe(false);
  });
  const settle = screen.getByRole("button", { name: "Settle thread" }).first();
  await expect.element(settle).toHaveAttribute("aria-disabled", "true");
  await expect
    .element(screen.getByRole("img", { name: /Read-only connection/ }))
    .toBeInTheDocument();
  await userEvent.unhover(settle);
  const userThread = screen.getByText("user-thread", { exact: true });
  await expect.element(userThread).toBeInTheDocument();
  const userThreadRow = userThread.element().closest<HTMLElement>("[data-sidebar-row]")!;
  const rowBounds = userThreadRow.getBoundingClientRect();
  await act(() =>
    userThreadRow.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: rowBounds.left + 8,
        clientY: rowBounds.top + 8,
      }),
    ),
  );
  await expect.element(page.getByRole("menu")).toBeVisible();
  for (const label of ["Pin", "Settle"]) {
    const item = page.getByRole("menuitem", { name: new RegExp(`^${label}`) });
    await expect.element(item).toHaveAttribute("aria-disabled", "true");
    expect(item.element().getAttribute("aria-label")).toContain("Read-only");
  }

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(page.getByRole("menu").query()).toBeNull());
  settle.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(
    screen.rpcCalls.filter(({ method }) => method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand),
  ).toEqual([]);
  await expect
    .element(screen.getByRole("img", { name: /^Pinned\. Read-only connection/ }))
    .toBeInTheDocument();
});
