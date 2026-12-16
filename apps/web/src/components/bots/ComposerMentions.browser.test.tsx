import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BotWithLiveState,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { detectComposerTrigger } from "~/composer-logic";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import {
  ComposerCommandMenu,
  composerSuggestionOptionId,
  type ComposerCommandItem,
} from "../chat/ComposerCommandMenu";
import { moveInComposerMentionStrip } from "../chat/composerMentionProviders";
import type { BotActivity } from "./botActivity";
import { forkMentionProviders } from "./composerMentions";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("app");
const activeThreadId = ThreadId.make("current");
const now = Date.parse("2026-01-02T00:00:00.000Z");
const projects = [{ id: projectId, title: "App", environmentId }] as EnvironmentProject[];

function shell(id: string, title: string, updatedAt: string): EnvironmentThreadShell {
  return {
    id: ThreadId.make(id),
    title,
    updatedAt,
    createdAt: updatedAt,
    projectId,
    environmentId,
    archivedAt: null,
    lineage: {},
    latestUserMessageAt: updatedAt,
  } as EnvironmentThreadShell;
}

function bot(id: string, name: string, handle: string): BotWithLiveState & BotActivity {
  return {
    ...({
      id: BotId.make(id),
      name,
      handle,
      archivedAt: null,
      mainThreadId: null,
      avatar: { kind: "monogram", color: "accent", value: name[0] },
    } as BotWithLiveState),
    activity: "idle",
    pendingApprovalsCount: 0,
    pendingQuestionsCount: 0,
  };
}

const bots = [
  bot("ship", "Ship Bot", "release"),
  bot("relay", "Relay Bot", "relay"),
  bot("review", "Review Bot", "review"),
].map((summary) => ({ ...summary, environmentId }));
const shells = [
  shell("old", "Release notes", "2026-01-01T21:00:00.000Z"),
  shell("recent", "Release checks", "2026-01-01T23:59:00.000Z"),
  shell("current", "Release planning", "2026-01-01T23:59:30.000Z"),
];
const file: ComposerCommandItem = {
  type: "path",
  id: "path:file:src/release.ts",
  path: "src/release.ts",
  pathKind: "file",
  searchTarget: { environmentId, cwd: "/repo", query: "rel" },
  label: "release.ts",
  description: "src",
};

function MentionComposer({ onSelect }: { onSelect: (item: ComposerCommandItem) => void }) {
  const m = useMessages();
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [draft, setDraft] = useState({ text: "", cursor: 0, expanded: 0 });
  const [highlight, setHighlight] = useState<string | null>(null);
  const trigger = detectComposerTrigger(draft.text, draft.expanded);
  const sections = forkMentionProviders.flatMap(
    (provider) =>
      provider.menu?.({
        activeThreadId,
        environmentId,
        query: trigger?.kind === "path" ? trigger.query : null,
        shells,
        now,
        projects,
        bots,
        m,
      }) ?? [],
  );
  const items = sections.flatMap((section) => section.items).concat(file);
  const active = items.find(({ id }) => id === highlight) ?? items[0] ?? file;
  return (
    <>
      <ComposerPromptEditorTiptap
        editorRef={editorRef}
        value={draft.text}
        cursor={draft.cursor}
        onChange={(text, cursor, expanded) => setDraft({ text, cursor, expanded })}
        onPaste={() => {}}
        placeholder=""
        ariaLabel="Composer"
        activeSuggestionId={trigger ? composerSuggestionOptionId("mentions", active.id) : undefined}
        suggestionListId={trigger ? "mentions" : undefined}
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        onCommandKeyDown={(key) => {
          if (!trigger) return false;
          if (key === "Enter") {
            onSelect(active);
            return true;
          }
          if (
            key !== "ArrowDown" &&
            key !== "ArrowUp" &&
            key !== "ArrowLeft" &&
            key !== "ArrowRight"
          ) {
            return false;
          }
          const next = moveInComposerMentionStrip(sections, items, active.id, key);
          if (next === undefined) return false;
          setHighlight(next);
          return true;
        }}
      />
      {trigger ? (
        <ComposerCommandMenu
          listId="mentions"
          items={items}
          mentionSections={sections}
          resolvedTheme="dark"
          isLoading={false}
          triggerKind={trigger.kind}
          activeItemId={active.id}
          onHighlightedItemChange={setHighlight}
          onSelect={onSelect}
        />
      ) : null}
    </>
  );
}

it("filters the bot strip and recent threads and moves between them from the editor", async () => {
  const onSelect = vi.fn();
  await using screen = await render(<MentionComposer onSelect={onSelect} />);
  await screen.getByRole("textbox", { name: "Composer" }).click();
  await userEvent.keyboard("@");
  await expect.element(screen.getByRole("option", { name: "Review Bot (@review)" })).toBeVisible();
  await expect
    .element(screen.getByRole("option", { name: "Release checks App · 1m ago" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("option", { name: /Release planning/ }))
    .not.toBeInTheDocument();

  await userEvent.keyboard("rel");
  await expect
    .element(screen.getByRole("option", { name: "Review Bot (@review)" }))
    .not.toBeInTheDocument();
  const ship = screen.getByRole("option", { name: "Ship Bot (@release)" });
  const relay = screen.getByRole("option", { name: "Relay Bot (@relay)" });
  const rows = screen.getByRole("option", { name: /Release checks/ });
  await expect.element(ship).toHaveAttribute("aria-selected", "true");

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(relay).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(rows).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(ship).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(relay).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: "bot:relay" }));
  await expect.element(screen.getByRole("option", { name: "release.ts src" })).toBeVisible();
});
