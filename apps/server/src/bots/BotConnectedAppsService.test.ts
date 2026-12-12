import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { afterEach, vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as BotConnectedAppsService from "./BotConnectedAppsService.ts";

afterEach(() => vi.unstubAllEnvs());

const CONNECTOR_ENV_VARS = [
  "GMAIL_MCP_URL",
  "GMAIL_MCP_COMMAND",
  "SLACK_MCP_URL",
  "SLACK_MCP_COMMAND",
  "GITHUB_MCP_URL",
  "GITHUB_MCP_COMMAND",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "NOTION_MCP_URL",
  "NOTION_MCP_COMMAND",
  "LINEAR_MCP_URL",
  "LINEAR_MCP_COMMAND",
  "LINEAR_API_KEY",
  "GOOGLE_CALENDAR_MCP_URL",
  "GOOGLE_CALENDAR_MCP_COMMAND",
  "COMPOSIO_MCP_URL",
  "COMPOSIO_API_KEY",
  "COMPOSIO_CONSUMER_API_KEY",
] as const;

const clearConnectorEnvironment = () => {
  for (const name of CONNECTOR_ENV_VARS) vi.stubEnv(name, "");
};

const layerForSettings = (settings: ServerSettings) =>
  BotConnectedAppsService.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ServerSettingsService.ServerSettingsService.layerTest(settings)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-connected-apps-test-",
        }),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

it.effect("lists the built-in app connector catalog with safe default statuses", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const catalog = yield* service.listCatalog();

    expect(catalog.map((entry) => entry.id).slice(0, 7)).toEqual([
      "gmail",
      "slack",
      "github",
      "notion",
      "linear",
      "google_calendar",
      "composio",
    ]);
    expect(catalog.find((entry) => entry.id === "gmail")).toMatchObject({
      name: "Gmail",
      authKind: "composio",
      status: "needs_config",
      defaultScope: "read",
    });
    expect(catalog.find((entry) => entry.id === "github")).toMatchObject({
      authKind: "builtin",
      status: "available",
    });
    expect(catalog.find((entry) => entry.id === "composio")).toMatchObject({
      authKind: "composio",
      status: "needs_config",
    });
    expect(catalog.find((entry) => entry.id === "gmail")?.setup).toMatchObject({
      appId: "gmail",
      authKind: "composio",
      settingsPath: "mcpServers.composio",
      mcpServer: {
        transport: "streamable-http",
        url: "https://connect.composio.dev/mcp",
      },
    });
    expect(JSON.stringify(catalog)).not.toContain("x-consumer-api-key: ");
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

const DISCOVERED_MCP_SETTINGS = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    gmail: {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.example.test/gmail?token=secret-token",
        headers: [],
      },
    },
    "custom-tool": {
      enabled: true,
      transport: { type: "stdio", command: "custom-mcp", args: [], env: [] },
    },
    "disabled-tool": {
      enabled: false,
      transport: { type: "stdio", command: "disabled-mcp", args: [], env: [] },
    },
  },
  providerInstances: {
    [ProviderInstanceId.make("customProvider")]: {
      driver: ProviderDriverKind.make("custom"),
      config: {
        mcpApps: {
          custom_tool: { command: "other-custom-mcp" },
          "another-tool": { url: "https://mcp.example.test/another" },
        },
      },
    },
  },
} satisfies ServerSettings;

it.effect("merges discovered MCP servers without duplicates or endpoint disclosure", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const catalog = yield* service.listCatalog();

    const ids = catalog.map((entry) => entry.id);
    expect(ids.filter((id) => id === "gmail")).toHaveLength(1);
    expect(ids.filter((id) => id === "custom-tool")).toHaveLength(1);
    expect(ids).toContain("another-tool");
    expect(catalog.find((entry) => entry.id === "gmail")?.status).toBe("connected");
    expect(catalog.find((entry) => entry.id === "custom-tool")).toMatchObject({
      name: "Custom Tool",
      authKind: "mcp",
      status: "connected",
      defaultScope: "read",
    });
    expect(catalog.find((entry) => entry.id === "disabled-tool")?.status).toBe("needs_config");
    expect(JSON.stringify(catalog)).not.toContain("secret-token");
  }).pipe(Effect.provide(layerForSettings(DISCOVERED_MCP_SETTINGS))),
);

it.effect("denies every connected app by default", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const resolution = yield* service.resolveForBot([]);

    expect(resolution.apps).toEqual([]);
    expect(resolution.unknownAppIds).toEqual([]);
    expect(resolution.inactiveAppIds).toEqual([]);
    expect(resolution.promptInstructions).toContain("deny-by-default");
    expect(resolution.promptInstructions).toContain("You have no connected apps.");
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

it.effect("generates read and write scope instructions with an outbound confirmation guard", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    vi.stubEnv("GMAIL_MCP_URL", "https://mcp.example.test/gmail");
    vi.stubEnv("SLACK_MCP_URL", "https://mcp.example.test/slack");
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const resolution = yield* service.resolveForBot(["slack", "gmail", "missing-app"], {
      slack: "write",
    });

    expect(resolution.apps.map((app) => [app.id, app.scope])).toEqual([
      ["slack", "write"],
      ["gmail", "read"],
    ]);
    expect(resolution.unknownAppIds).toEqual(["missing-app"]);
    expect(resolution.inactiveAppIds).toEqual([]);
    expect(resolution.promptInstructions).toContain("slack");
    expect(resolution.promptInstructions).toContain("externally visible or outbound action");
    expect(resolution.promptInstructions).toContain("read-only: read/search/list only");
    expect(resolution.promptInstructions).toContain("use bot_app_tools and then bot_app_call");
    expect(resolution.promptInstructions).not.toContain("missing-app");
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

it.effect("ignores unknown app ids without failing resolution", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const resolution = yield* service.resolveForBot(["unknown", "also-unknown"]);

    expect(resolution.apps).toEqual([]);
    expect(resolution.unknownAppIds).toEqual(["unknown", "also-unknown"]);
    expect(resolution.promptInstructions).toContain("You have no connected apps.");
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

it.effect("returns composio setup metadata without secrets and null for unknown apps", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const recipe = yield* service.getSetupRecipe("composio");
    const unknown = yield* service.getSetupRecipe("unknown-app");

    expect(recipe).toMatchObject({
      appId: "composio",
      authKind: "composio",
      settingsPath: "mcpServers.composio",
      mcpServer: {
        transport: "streamable-http",
        url: "https://connect.composio.dev/mcp",
        headers: [{ name: "x-consumer-api-key", valueFromEnvVar: "COMPOSIO_CONSUMER_API_KEY" }],
      },
    });
    expect(JSON.stringify(recipe)).not.toContain("secret-token");
    expect(unknown).toBeNull();
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

it.effect("configures and clears a connected app without persisting the raw secret", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;
    const serverConfig = yield* ServerConfig.ServerConfig;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const secret = "wave-10c-test-secret";
    const connectedAppsPath = path.join(serverConfig.stateDir, "bots", "connected-apps.json");

    expect((yield* service.listCatalog()).find((entry) => entry.id === "composio")?.status).toBe(
      "needs_config",
    );

    const configured = yield* service.configureApp({
      appId: "composio",
      mcpUrl: "https://connect.composio.dev/mcp",
      apiKey: secret,
    });

    expect(configured).toMatchObject({ id: "composio", status: "connected" });
    const contents = yield* fileSystem.readFileString(connectedAppsPath);
    expect(contents).toContain("https://connect.composio.dev/mcp");
    expect(contents).toContain('"hasSecret": true');
    expect(contents).not.toContain(secret);
    const stored = yield* secretStore.get("bot-connected-app:composio:api-key");
    expect(Option.isSome(stored)).toBe(true);
    if (Option.isSome(stored)) {
      expect(new TextDecoder().decode(stored.value)).toBe(secret);
    }
    const connectedCatalog = yield* service.listCatalog();
    expect(connectedCatalog.find((entry) => entry.id === "gmail")?.status).toBe("connected");
    expect(JSON.stringify(connectedCatalog)).not.toContain(secret);

    const disconnected = yield* service.configureApp({ appId: "composio", clear: true });

    expect(disconnected).toMatchObject({ id: "composio", status: "needs_config" });
    expect(Option.isNone(yield* secretStore.get("bot-connected-app:composio:api-key"))).toBe(true);
    const clearedContents = yield* fileSystem.readFileString(connectedAppsPath);
    expect(clearedContents).not.toContain(secret);
    expect(clearedContents).not.toContain("https://connect.composio.dev/mcp");
    expect((yield* service.listCatalog()).find((entry) => entry.id === "gmail")?.status).toBe(
      "needs_config",
    );
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

it.effect("configures and clears a custom MCP app id", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    const configured = yield* service.configureApp({
      appId: "custom-tool",
      mcpUrl: "http://127.0.0.1:8787/mcp",
    });

    expect(configured).toMatchObject({ id: "custom_tool", status: "connected" });
    const disconnected = yield* service.configureApp({ appId: "custom-tool", clear: true });
    expect(disconnected).toMatchObject({ id: "custom_tool", status: "needs_config" });
  }).pipe(Effect.provide(layerForSettings(DEFAULT_SERVER_SETTINGS))),
);

it.effect("uses the active app flavor name in connected app hints and setup recipes", () =>
  Effect.gen(function* () {
    clearConnectorEnvironment();
    const service = yield* BotConnectedAppsService.BotConnectedAppsService;

    vi.stubEnv("T3CODE_APP_FLAVOR", "r3");
    const r3Catalog = yield* service.listCatalog();
    const r3Serialized = JSON.stringify(r3Catalog);
    expect(r3Serialized).toContain("SinaBot");
    expect(r3Serialized).not.toContain("T3 Code");
    const r3Disconnected = yield* service.configureApp({
      appId: "custom-flavor-tool",
      mcpUrl: "http://127.0.0.1:8787/mcp",
    });
    expect(r3Disconnected.description).toContain("SinaBot");
    expect(r3Disconnected.setup?.summary).toContain("SinaBot");
    const r3Cleared = yield* service.configureApp({ appId: "custom-flavor-tool", clear: true });
    expect(r3Cleared.description).toContain("SinaBot");
    expect(r3Cleared.setup?.summary).toContain("SinaBot");

    vi.stubEnv("T3CODE_APP_FLAVOR", "standard");
    const standardCatalog = yield* service.listCatalog();
    expect(JSON.stringify(standardCatalog)).toContain("T3 Code");
    expect(JSON.stringify(standardCatalog)).not.toContain("SinaBot");
  }).pipe(Effect.provide(layerForSettings(DISCOVERED_MCP_SETTINGS))),
);
