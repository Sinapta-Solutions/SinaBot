import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { NotificationSettings } from "../components/settings/NotificationSettings";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";

vi.mock(import("~/branding"), async (original) => ({
  ...(await original()),
  APP_BASE_NAME: "SinaBot",
}));

it("names the running app, not T3 Code, in copy that means this app", async () => {
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
        <NotificationSettings />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
  );
  await expect
    .element(screen.getByText(/Applies to this device while SinaBot is open\./))
    .toBeInTheDocument();
});
