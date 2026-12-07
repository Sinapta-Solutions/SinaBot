import appCss from "../../index.css?inline";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { type BotId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useConnectedEnvironmentIds } from "../../state/environments";
import {
  readEnvironmentScope,
  readEnvironmentScopeDenied,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
  useEnvironmentsWithScope,
} from "../../state/session";
import { readLocalApi } from "../../localApi";
import type { EnvironmentBot } from "../../state/bots";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

const ENVIRONMENT_ID = EnvironmentId.make("local");
const PROJECT_ID = ProjectId.make("project");
const BOT_ID = "bot-owner" as BotId;
const BOT_MODE_KEY = "r3code:sidebar-bot-mode-enabled";
const COLLAPSED_KEY = "r3code:sidebar-bot-mode-collapsed-groups";

const owner = vi.hoisted(
  () =>
    ({
      id: "bot-owner",
      name: "Repo Engineer",
      handle: "repo-engineer",
      avatar: { kind: "monogram", value: "RE", color: "info" },
      mainThreadId: "thread-bot-main",
      archivedAt: null,
      environmentId: "local",
    }) as unknown as EnvironmentBot,
);

vi.mock(import("../../state/bots"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    botsListAtom: Atom.make([owner]),
    useBotsSupported: () => true,
    usePrimaryBotsSupported: () => true,
  };
});
vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../hooks/useThreadActions", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../localApi", { spy: true });
vi.mock("./SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const project: Project = {
  id: PROJECT_ID,
  environmentId: ENVIRONMENT_ID,
  title: "project",
  workspaceRoot: "/projects/project",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function shell(id: string, minute: number, overrides: Partial<EnvironmentThreadShell> = {}) {
  return {
    ...makeThreadFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make(id),
      projectId: PROJECT_ID,
      title: id,
      latestUserMessageAt: `2026-04-25T10:${String(minute).padStart(2, "0")}:00.000Z`,
    }),
    ...overrides,
  } as EnvironmentThreadShell;
}

/** A thread forked from `parent`: listed, and the user's own even when the parent is a bot's. */
const forkOf = (parent: string) => ({
  parentThreadId: ThreadId.make(parent),
  relationshipToParent: "fork" as const,
  rootThreadId: ThreadId.make(parent),
});
/** A thread `parent` delegated here: kept inside its parent's view in the regular list. */
const subagentOf = (parent: string) => ({
  ...forkOf(parent),
  relationshipToParent: "subagent" as const,
});
/** A task `parent` delegated from a linked server: a listed thread of its own. */
const delegatedFrom = (parent: string) => ({
  delegatedFrom: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make(parent), title: parent },
});

const settledAt = "2026-04-25T09:00:00.000Z";
const botThreads = Array.from({ length: 10 }, (_, index) =>
  shell(`bot-thread-${index}`, index, { lineage: subagentOf("thread-bot-main") }),
);
const threads = [
  ...botThreads,
  shell("bot-settled", 20, {
    ...delegatedFrom("thread-bot-main"),
    settledOverride: "settled",
    settledAt,
  }),
  // Upstream auto-settle (thread.auto-settle) dispatches thread.settle: the same flag, no click.
  shell("bot-auto-settled", 23, {
    ...delegatedFrom("thread-bot-main"),
    settledOverride: "settled",
    settledAt: "2026-04-25T10:23:00.000Z",
  }),
  shell("thread-bot-main", 21),
  shell("user-thread", 22),
];

const contextMenu = vi.fn();

function seedSidebar(shells: readonly EnvironmentThreadShell[], grant: () => void) {
  for (const spy of [
    useThreadActions,
    useEnvironmentScope,
    readEnvironmentScope,
    useEnvironmentScopeDenied,
    readEnvironmentScopeDenied,
    useEnvironmentsWithScope,
    useConnectedEnvironmentIds,
  ])
    vi.mocked(spy).mockReset();
  grant();
  localStorage.setItem(BOT_MODE_KEY, "true");
  localStorage.removeItem(COLLAPSED_KEY);
  contextMenu.mockReset().mockResolvedValue(null);
  vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show: contextMenu } } as never);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue(shells);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        ENVIRONMENT_ID,
        {
          scratchWorkspaceRoot: null,
          shellThreadFamilies: false,
          environment: { capabilities: {} },
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  vi.mocked(useThreadRouteTarget).mockReturnValue(null as never);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
}

async function renderSidebar(
  shells: readonly EnvironmentThreadShell[] = threads,
  grant: () => void = () => {},
) {
  seedSidebar(shells, grant);
  return render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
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
  await userEvent.click(screen.getByText("bot-thread-9"), { button: "right" });
  await vi.waitFor(() => expect(contextMenu).toHaveBeenCalledTimes(1));
  const ids = (call: unknown[] | undefined) =>
    (call![0] as ReadonlyArray<{ id: string }>).map((item) => item.id);
  expect(ids(contextMenu.mock.lastCall)).toContain("settle");

  const shelf = screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]')!;
  if (shelf.getAttribute("aria-expanded") === "false") await userEvent.click(shelf);
  await userEvent.click(screen.getByText("bot-settled"), { button: "right" });
  await vi.waitFor(() => expect(contextMenu).toHaveBeenCalledTimes(2));
  expect(ids(contextMenu.mock.lastCall)).toContain("unsettle");
});

it("groups the work a bot's main chat delegated under the bot, and leaves forks to the user", async () => {
  await using screen = await renderSidebar([
    shell("thread-bot-main", 21),
    shell("fork-of-bot-chat", 30, { lineage: forkOf("thread-bot-main") }),
    shell("bot-chat-subagent", 32, { lineage: subagentOf("thread-bot-main") }),
    shell("subagent-of-subagent", 34, { lineage: subagentOf("bot-chat-subagent") }),
    shell("delegated-from-linked", 33, delegatedFrom("thread-bot-main")),
    shell("user-thread", 22),
    shell("fork-of-user-thread", 31, { lineage: forkOf("user-thread") }),
    shell("user-subagent", 35, { lineage: subagentOf("user-thread") }),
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

  await userEvent.click(screen.getByRole("button", { name: "Bot mode" }));
  await expect.element(screen.getByText("delegated-from-linked")).toBeInTheDocument();
  expect(screen.getByText("bot-chat-subagent").query()).toBeNull();
});

it("never draws the bot count under the header's actions, even with a mouse-focused action", async () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  try {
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
  } finally {
    style.remove();
  }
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
    shell("bot-work", 24, { lineage: subagentOf("thread-bot-main") }),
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

/** Drags one row down past another's middle with the pointer events the sidebar's sensor reads. */
async function dragRowBelow(container: HTMLElement, from: string, past: string) {
  const row = (id: string) =>
    container.querySelector<HTMLElement>(`li[data-thread-item$="${id}"] [data-sidebar-row]`)!;
  const source = row(from).getBoundingClientRect();
  const target = row(past).getBoundingClientRect();
  const start = { x: source.left + 20, y: source.top + source.height / 2 };
  const end = { x: start.x, y: target.top + target.height * 0.7 };
  const pointer = (type: string, point: { x: number; y: number }, buttons: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons,
      clientX: point.x,
      clientY: point.y,
    });
  row(from).dispatchEvent(pointer("pointerdown", start, 1));
  // Past the sensor's activation distance, then wait for the row to lift before moving on.
  document.dispatchEvent(pointer("pointermove", { x: start.x, y: start.y + 10 }, 1));
  await vi.waitFor(() => expect(row(from).closest("li")?.className).toContain("z-20"));
  const liftedY = () =>
    Number(
      /translate3d\([^,]+,\s*(-?[\d.]+)px/.exec(row(from).closest("li")!.style.transform)?.[1],
    );
  // Step down, letting the lifted row follow each step before the next.
  for (let step = 1; step <= 4; step += 1) {
    const y = start.y + ((end.y - start.y) * step) / 4;
    const before = liftedY();
    document.dispatchEvent(pointer("pointermove", { x: end.x, y }, 1));
    await vi.waitFor(() => expect(liftedY()).toBeGreaterThan(before));
  }
  document.dispatchEvent(pointer("pointerup", end, 0));
}

it("reorders pinned threads by dragging in bot mode", async () => {
  const { useThreadActions: actual } = await vi.importActual<
    typeof import("../../hooks/useThreadActions")
  >("../../hooks/useThreadActions");
  const reorderPinnedThread = vi.fn().mockResolvedValue({ _tag: "Success", value: undefined });
  await using screen = await renderSidebar(
    [
      shell("pinned-first", 21, { pinnedAt, pinOrderKey: "a0" }),
      shell("pinned-second", 22, { pinnedAt, pinOrderKey: "a1" }),
      shell("user-thread", 23),
    ],
    () => {
      vi.mocked(useThreadActions).mockImplementation(() => ({ ...actual(), reorderPinnedThread }));
      // Rows drag only on a connected server whose session may operate on the thread.
      vi.mocked(useEnvironmentScope).mockReturnValue(true);
      vi.mocked(readEnvironmentScope).mockReturnValue(true);
      vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set([ENVIRONMENT_ID]));
      vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENVIRONMENT_ID]);
    },
  );
  await expect
    .element(screen.getByRole("button", { name: "Bot mode" }))
    .toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() =>
    expect(pinnedRowIds(screen.container)).toEqual(["pinned-first", "pinned-second"]),
  );
  await dragRowBelow(screen.container, "pinned-first", "pinned-second");
  await vi.waitFor(() =>
    expect(reorderPinnedThread).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "pinned-first" }),
      expect.stringMatching(/^[A-Za-z0-9]+$/),
    ),
  );
});

it("shows a read-only connection's pin and settle actions disabled, with the reason", async () => {
  const { useThreadActions: actual } = await vi.importActual<
    typeof import("../../hooks/useThreadActions")
  >("../../hooks/useThreadActions");
  const settleThread = vi.fn().mockResolvedValue({ _tag: "Success", value: undefined });
  await using screen = await renderSidebar(
    [shell("pinned-user-thread", 21, { pinnedAt }), shell("user-thread", 22)],
    () => {
      vi.mocked(useThreadActions).mockImplementation(() => ({ ...actual(), settleThread }));
      vi.mocked(useEnvironmentScope).mockReturnValue(false);
      vi.mocked(readEnvironmentScope).mockReturnValue(false);
      vi.mocked(useEnvironmentScopeDenied).mockReturnValue(true);
      vi.mocked(readEnvironmentScopeDenied).mockReturnValue(true);
    },
  );

  await userEvent.click(screen.getByText("user-thread"), { button: "right" });
  await vi.waitFor(() => expect(contextMenu).toHaveBeenCalledTimes(1));
  const items = contextMenu.mock.lastCall![0] as ReadonlyArray<{
    id: string;
    disabled?: boolean;
    detail?: string;
  }>;
  for (const id of ["pin", "settle"]) {
    expect(items.find((item) => item.id === id)).toMatchObject({
      disabled: true,
      detail: "Read-only",
    });
  }

  const settle = screen.getByRole("button", { name: "Settle thread" }).first();
  await expect.element(settle).toHaveAttribute("aria-disabled", "true");
  settle.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(settleThread).not.toHaveBeenCalled();
  await expect
    .element(screen.getByRole("img", { name: /^Pinned\. Read-only connection/ }))
    .toBeInTheDocument();
});
