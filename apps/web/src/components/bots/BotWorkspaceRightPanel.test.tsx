import {
  BotHandoffId,
  BotId,
  BotInboxItemId,
  BotPlaybookId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type BotHandoff,
  type BotInboxItem,
  type BotMemoryFile,
  type BotPlaybook,
  type BotSummary,
  type ScheduledTask,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { botWorkflowStepTarget } from "./BotBrowserTab";
import {
  BotConnectedAppQuickConnectForm,
  BotConnectedAppSetupActions,
  botConnectedAppQuickConnectAction,
  buildConnectedAppSetupSnippet,
} from "./BotEcosystemTab";
import { botMemoryTopicPath } from "./BotMemoryTab";
import { botPlaybookFreeSlug, botPlaybookSlugFromTitle } from "./BotPlaybooksTab";
import { botScheduleLabel, formatTimeOfDay } from "./BotSchedulesTab";
import { formatBotThreadTime } from "./BotThreadsTab";
import {
  BotWorkspaceRightPanel,
  botWorkspaceTabForKey,
  type BotConnectedAppItem,
  type BotManagedThread,
  type BotShowMeRecordingState,
} from "./BotWorkspaceRightPanel";

vi.mock(import("gt-react"), async (importOriginal) => {
  const actual = await importOriginal();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return {
    ...actual,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: () => sourceGT,
    useLocale: (() => "en-US") as never,
    useMessages: () => actual.mFallback,
  };
});

const at = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project:a");
const threadId = ThreadId.make("thread:a");
const sha = "a".repeat(64);

const bot: BotSummary = {
  id: BotId.make("bot:a"),
  name: "Ada",
  handle: "ada",
  title: "Repository operator",
  rolePrompt: "You are Ada.",
  identityHash: sha,
  avatar: { kind: "monogram", value: "AD", color: "blue" },
  preferredModelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
  defaultRuntimeMode: null,
  assignedProjectIds: [projectId],
  skillNames: ["code-review"],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: "/tmp/ada",
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  activity: "idle",
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  activeThreadsCount: 1,
  unreadCount: 0,
  identityDrift: true,
};

const managedThread: BotManagedThread = {
  threadId,
  title: "Fix flaky tests",
  projectTitle: "t3code",
  status: null,
  updatedAt: at,
};

const handoff: BotHandoff = {
  id: BotHandoffId.make("handoff:a"),
  fromBotId: bot.id,
  toBotId: BotId.make("bot:b"),
  sourceThreadId: threadId,
  targetThreadId: threadId,
  prompt: "Continue the fix",
  summary: null,
  status: "pending",
  depth: 1,
  createdAt: at,
  updatedAt: at,
  completedAt: null,
};

const activityItem: BotInboxItem = {
  id: BotInboxItemId.make("inbox:run-complete"),
  botId: bot.id,
  kind: "run_completed",
  status: "pending",
  threadId,
  projectId,
  runtimeRequestId: null,
  runId: null,
  turnItemId: null,
  handoffId: null,
  title: "Run completed",
  summary: "The repository audit finished cleanly.",
  payloadJson: null,
  createdAt: at,
  updatedAt: at,
  resolvedAt: null,
};

const memoryFile: BotMemoryFile = {
  relativePath: "IDENTITY.md",
  kind: "identity",
  content: "# Ada",
  sha256: sha,
  updatedAt: at,
};

const playbook: BotPlaybook = {
  id: BotPlaybookId.make("playbook:a"),
  slug: "weekly-review",
  title: "Weekly review",
  description: null,
  relativePath: "playbooks/weekly-review.md",
  content: "Review the repo.",
  updatedAt: at,
};

const schedule: ScheduledTask = {
  id: ScheduledTaskId.make("schedule:a"),
  title: "Morning triage",
  prompt: "Triage issues.",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId,
  threadId: null,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: at,
  updatedAt: at,
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

const connectedAppSetup = {
  appId: "composio",
  name: "Composio",
  authKind: "composio",
  summary: "Connect the Composio MCP hub.",
  steps: ["Add the MCP server."],
  envVars: [
    {
      name: "COMPOSIO_CONSUMER_API_KEY",
      description: "Composio Connect consumer API key.",
      required: true,
      secret: true,
    },
  ],
  settingsPath: "mcpServers.composio",
  mcpServer: {
    name: "composio",
    transport: "streamable-http",
    url: "https://connect.composio.dev/mcp",
    headers: [{ name: "x-consumer-api-key", valueFromEnvVar: "COMPOSIO_CONSUMER_API_KEY" }],
  },
  docsUrl: "https://docs.example.test/composio",
} as const;

function connectedApp(
  overrides: Pick<BotConnectedAppItem, "id" | "name" | "description">,
): BotConnectedAppItem {
  return {
    ...overrides,
    category: "developer",
    icon: "github",
    authKind: "composio",
    setupHint: "Connect through Composio.",
    defaultScope: "read",
    status: "connected",
    setup: connectedAppSetup,
  };
}

function panelMarkup(
  activeTab?: Parameters<typeof BotWorkspaceRightPanel>[0]["activeTab"],
  recording: BotShowMeRecordingState = { status: "idle" },
) {
  return renderToStaticMarkup(
    <BotWorkspaceRightPanel
      activeTab={activeTab}
      bot={bot}
      environmentId={EnvironmentId.make("environment:a")}
      browserProfiles={[{ id: "default", name: "Default", kind: "persistent" }]}
      connectedApps={[
        connectedApp({ id: "github", name: "GitHub", description: "Read repositories." }),
      ]}
      activityItems={[activityItem]}
      activityThreadContextByThreadId={() => ({ title: "Fix flaky tests" })}
      handoffs={[handoff]}
      managedThreads={[managedThread]}
      memoryFiles={[memoryFile]}
      onConfigureApp={vi.fn()}
      onDismissActivityItem={vi.fn()}
      onLaunchThread={vi.fn()}
      onOpenThread={vi.fn()}
      playbooks={[playbook]}
      projects={[{ id: projectId, title: "t3code" }]}
      recording={recording}
      schedules={[schedule]}
    />,
  );
}

describe("bot workspace helpers", () => {
  it("creates safe memory topic paths and playbook slugs", () => {
    expect(botMemoryTopicPath(" Research Notes! ")).toBe("topics/research-notes.md");
    expect(botMemoryTopicPath("---")).toBeNull();
    expect(botPlaybookSlugFromTitle("Weekly Repo Review")).toBe("weekly-repo-review");
    expect(botPlaybookSlugFromTitle("!!!")).toBeNull();
  });

  it("numbers a recorded playbook's slug instead of overwriting one", () => {
    expect(botPlaybookFreeSlug("Recorded workflow", [])).toBe("recorded-workflow");
    expect(
      botPlaybookFreeSlug("Recorded workflow", ["recorded-workflow", "recorded-workflow-2"]),
    ).toBe("recorded-workflow-3");
    expect(botPlaybookFreeSlug("!!!", [])).toBeNull();
  });

  it("formats schedules and thread status presentation", () => {
    expect(botScheduleLabel({ type: "interval", everyMs: 3_600_000 }, "en-US")).toBe(
      "Every 60 min",
    );
    expect(botScheduleLabel({ type: "webhook", signature: null }, "en-US")).toBe("On webhook");
    expect(formatBotThreadTime("not-a-date", "en-US")).toBe("not-a-date");
  });

  it("shows a schedule's time of day as written, whatever the viewer's time zone", () => {
    // 09:00 is a wall-clock time; shifting it by the viewer's UTC offset would show the wrong hour.
    expect(formatTimeOfDay("09:00", "en-US")).toBe("9:00 AM");
    expect(formatTimeOfDay("23:30", "en-GB")).toBe("23:30");
    expect(botScheduleLabel({ type: "fixed_time", timeOfDay: "09:00" }, "en-US")).toBe(
      "Daily at 9:00 AM",
    );
  });

  it("moves between manage tabs with arrow, Home and End keys", () => {
    expect(botWorkspaceTabForKey("threads", "ArrowRight")).toBe("memory");
    expect(botWorkspaceTabForKey("threads", "ArrowLeft")).toBe("ecosystem");
    expect(botWorkspaceTabForKey("schedules", "End")).toBe("ecosystem");
    expect(botWorkspaceTabForKey("schedules", "Home")).toBe("threads");
    expect(botWorkspaceTabForKey("threads", "Enter")).toBeNull();
  });

  it("prefers accessible workflow step targets", () => {
    expect(
      botWorkflowStepTarget({
        action: "click",
        url: "https://example.com",
        timestamp: at,
        ariaLabel: "Save",
        selector: "button:nth-child(2)",
      }),
    ).toBe("Save");
  });

  it("builds a secretless MCP and environment setup snippet", () => {
    const snippet = buildConnectedAppSetupSnippet(connectedAppSetup);

    expect(snippet).toContain('"url": "https://connect.composio.dev/mcp"');
    expect(snippet).toContain('"x-consumer-api-key": "${COMPOSIO_CONSUMER_API_KEY}"');
    expect(snippet).toContain("COMPOSIO_CONSUMER_API_KEY=");
    expect(snippet).toContain("# required secret: Composio Connect consumer API key.");
    expect(snippet).not.toContain("secret-token");
  });

  it("renders copy and integrations settings setup actions", () => {
    const html = renderToStaticMarkup(
      <BotConnectedAppSetupActions
        onOpenIntegrationsSettings={vi.fn()}
        setup={connectedAppSetup}
      />,
    );

    expect(html).toContain("Copy setup snippet");
    expect(html).toContain("Open settings");
  });
});

describe("BotWorkspaceRightPanel", () => {
  it("renders the manage tabs and the bot's threads", () => {
    const html = panelMarkup();
    expect(html).toContain("Manage Ada");
    for (const label of ["Threads", "Memory", "Browser", "Playbooks", "Schedules", "Apps"]) {
      expect(html).toContain(`>${label}<`);
    }
    // Only the selected tab is a tab stop.
    expect(html.match(/role="tab"[^>]*tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain("Fix flaky tests");
    expect(html).toContain("Continue the fix");
    expect(html).toContain("Start thread");
  });

  it("renders informational inbox updates in the Threads tab", () => {
    const html = panelMarkup();
    expect(html).toContain("Updates");
    expect(html).toContain("Run completed");
    expect(html).toContain("The repository audit finished cleanly.");
    expect(html).toContain("Open thread");
    expect(html).toContain("Dismiss");
  });

  it("renders identity drift and memory editing state", () => {
    const html = panelMarkup("memory");
    expect(html).toContain("IDENTITY.md was changed outside R3 Code");
    expect(html).toContain("Use file");
    expect(html).toContain("Restore");
    expect(html).toContain('role="alert"');
    expect(html).toContain("IDENTITY.md");
    expect(html).toContain("Version");
  });

  it("renders browser profile actions and Show Me review steps", () => {
    const idleHtml = panelMarkup("browser");
    expect(idleHtml).toContain("Browser profile");
    // No profile is assigned, so the select says so instead of pre-selecting the first one.
    expect(idleHtml).toContain("None");
    expect(idleHtml).toContain("New profile for this bot");
    expect(idleHtml).not.toContain("Open browser tab");
    expect(idleHtml).toContain("Open private tab");
    expect(idleHtml).toContain("Start recording");

    const reviewHtml = panelMarkup("browser", {
      status: "review",
      markdown: "# Recorded workflow",
      steps: [
        {
          action: "click",
          url: "https://example.com",
          timestamp: at,
          ariaLabel: "Save",
          selector: "button",
        },
      ],
    });
    expect(reviewHtml).toContain("Playbook title");
    expect(reviewHtml).toContain("Save as playbook");
    expect(reviewHtml).toContain(">Click<");
  });

  it("renders playbook editing, run, and scheduling actions", () => {
    const html = panelMarkup("playbooks");
    expect(html).toContain("Saved playbooks");
    expect(html).toContain("Weekly review");
    expect(html).toContain("Steps");
    expect(html).toContain("Run now");
    expect(html).toContain("Schedule");
    expect(html).toContain("New playbook");
  });

  it("renders schedules and the inline schedule creator", () => {
    const html = panelMarkup("schedules");
    expect(html).toContain("Morning triage");
    expect(html).toContain("Every 60 min");
    expect(html).toContain("Runs in: Full access");
    expect(html).toContain("Run now");
    expect(html).toContain("New schedule");
    // The selects show labels, not the raw project id or trigger value.
    expect(html).toContain(">t3code<");
    expect(html).toContain(">Interval<");
    expect(html).not.toContain(">project:a<");
  });

  it("keeps the runtime mode control out of Apps", () => {
    const html = panelMarkup("ecosystem");
    expect(html).not.toContain("bot-runtime-mode");
  });

  it("renders connected app grants as off by default", () => {
    const html = panelMarkup("ecosystem");
    expect(html).toContain("Connected apps");
    expect(html).toContain("GitHub");
    expect(html).toContain("Not granted");
    expect(html).toContain("Read-only");
    expect(html).toContain("Setup");
  });

  it("renders Quick Connect for a connected app and submits clean payloads", async () => {
    const html = renderToStaticMarkup(
      <BotConnectedAppQuickConnectForm
        app={connectedApp({
          id: "composio",
          name: "Composio",
          description: "Connect the app catalog.",
        })}
        onConfigureApp={vi.fn()}
      />,
    );

    expect(html).toContain("Connect");
    expect(html).toContain("MCP endpoint URL");
    expect(html).toContain("API key or token");
    expect(html).toContain('type="password"');
    expect(html).toContain("Save connection");
    expect(html).toContain("Disconnect");
    expect(html).toContain("https://connect.composio.dev/mcp");
    const onConfigureApp = vi.fn().mockResolvedValue(undefined);
    await botConnectedAppQuickConnectAction({
      action: "save",
      appId: "composio",
      mcpUrl: " https://connect.composio.dev/mcp ",
      apiKey: " secret-token ",
      onConfigureApp,
    });
    expect(onConfigureApp).toHaveBeenCalledWith({
      appId: "composio",
      mcpUrl: "https://connect.composio.dev/mcp",
      apiKey: "secret-token",
    });
    await botConnectedAppQuickConnectAction({
      action: "disconnect",
      appId: "composio",
      mcpUrl: "",
      apiKey: "",
      onConfigureApp,
    });
    expect(onConfigureApp).toHaveBeenLastCalledWith({ appId: "composio", clear: true });
  });
});
