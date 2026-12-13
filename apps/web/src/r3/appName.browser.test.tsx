import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { APP_BASE_NAME } from "~/branding";
import { render } from "../../test/render";
import { NotificationSettings } from "../components/settings/NotificationSettings";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";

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
    .element(
      screen.getByText(new RegExp(`Applies to this device while ${APP_BASE_NAME} is open\\.`)),
    )
    .toBeInTheDocument();
});
