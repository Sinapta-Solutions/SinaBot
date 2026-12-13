import {
  type BotCreateInput,
  BotId,
  type BotRecord,
  type BotUpdateInput,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { BotEditorDialog } from "./BotEditorDialog";

const at = "2026-01-01T00:00:00.000Z";
const bot: BotRecord = {
  id: BotId.make("bot:scout"),
  handle: "scout",
  name: "Scout",
  rolePrompt: "Read mentions.",
  identityHash: "1".repeat(64),
  avatar: { kind: "monogram", value: "SC", color: "accent" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [],
  connectedAppIds: [],
  skillNames: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: "/tmp/scout",
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
};

it("selects Hatch as a built-in bot template", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="create"
      onClose={vi.fn()}
      onSubmit={onSubmit}
      projects={[]}
      browserProfiles={[]}
      connectedApps={[]}
    />,
  );
  await userEvent.click(page.getByLabelText("Template"));
  await userEvent.click(page.getByRole("option", { name: "Hatch" }));
  await expect
    .element(page.getByRole("textbox", { name: "Name", exact: true }))
    .toHaveValue("Hatch");
  await expect.element(page.getByRole("textbox", { name: "Handle" })).toHaveValue("hatch");
  await userEvent.click(page.getByRole("button", { name: "Create bot" }));
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      template: "hatch",
      handle: "hatch",
      preferredModelSelection: null,
    }),
  );
});

it("saves an explicit factory grant on a bot", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  await using _screen = await render(
    <BotEditorDialog
      open
      mode="edit"
      initialBot={bot}
      onClose={vi.fn()}
      onSubmit={onSubmit}
      projects={[]}
      browserProfiles={[]}
      connectedApps={[]}
    />,
  );
  await userEvent.click(page.getByRole("checkbox", { name: /Can create bots/ }));
  await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({ id: bot.id, canCreateBots: true }),
  );
});

it("omits unchanged rolePrompt on edit and sends it when edited", async () => {
  {
    const onSubmit = vi.fn<(input: BotCreateInput | BotUpdateInput) => Promise<void>>(() =>
      Promise.resolve(),
    );
    await using _screen = await render(
      <BotEditorDialog
        open
        mode="edit"
        initialBot={bot}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        projects={[]}
        browserProfiles={[]}
        connectedApps={[]}
      />,
    );
    const nameInput = page.getByRole("textbox", { name: "Name", exact: true });
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Scout Renamed");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0]?.[0];
    expect(submitted).toEqual(expect.objectContaining({ id: bot.id, name: "Scout Renamed" }));
    expect(submitted).not.toHaveProperty("rolePrompt");
  }

  {
    const onSubmit = vi.fn<(input: BotCreateInput | BotUpdateInput) => Promise<void>>(() =>
      Promise.resolve(),
    );
    await using _screen = await render(
      <BotEditorDialog
        open
        mode="edit"
        initialBot={bot}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        projects={[]}
        browserProfiles={[]}
        connectedApps={[]}
      />,
    );
    const roleInput = page.getByRole("textbox", { name: "Role", exact: true });
    await userEvent.clear(roleInput);
    await userEvent.type(roleInput, "Read and triage mentions.");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ id: bot.id, rolePrompt: "Read and triage mentions." }),
    );
  }
});
