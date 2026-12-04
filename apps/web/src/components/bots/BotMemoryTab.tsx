import type { BotMemoryFile, BotMemoryFileKind } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { CircleAlert, FileText, Plus, Save } from "lucide-react";
import { useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type { BotMemoryFileSaveInput, BotWorkspaceActionResult } from "./BotWorkspaceRightPanel";

export interface BotMemoryTabProps {
  readonly files: readonly BotMemoryFile[];
  readonly identityDrift: boolean;
  readonly loading?: boolean | undefined;
  readonly onSaveFile?: ((input: BotMemoryFileSaveInput) => BotWorkspaceActionResult) | undefined;
  /** Makes the IDENTITY.md on disk the bot's role. */
  readonly onSyncIdentity?: (() => BotWorkspaceActionResult) | undefined;
  /** Rewrites IDENTITY.md from the bot's saved role. */
  readonly onRestoreIdentity?: (() => BotWorkspaceActionResult) | undefined;
}

const FILE_KIND_LABELS: Record<BotMemoryFileKind, string | Msg> = {
  identity: msg({ context: "bot memory file kind" })`Role`,
  memory: msg({ context: "bot memory file kind" })`Memory`,
  topic: msg({ context: "bot memory file kind" })`Topic`,
  playbook: msg({ context: "bot memory file kind" })`Playbook`,
};

function fileSortRank(file: BotMemoryFile): number {
  if (file.relativePath === "IDENTITY.md") return 0;
  if (file.relativePath === "MEMORY.md") return 1;
  if (file.kind === "topic") return 2;
  return 3;
}

export function botMemoryTopicPath(input: string): string | null {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "")
    .slice(0, 64);
  return slug.length > 0 ? `topics/${slug}.md` : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function MemorySkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-52 w-full" shape="card" />
    </div>
  );
}

export function BotMemoryTab(props: BotMemoryTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [topicName, setTopicName] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [savingPath, setSavingPath] = useState<string | null>(null);

  const files = props.files
    .filter((file) => file.kind !== "playbook")
    .toSorted((left, right) => {
      const rank = fileSortRank(left) - fileSortRank(right);
      return rank !== 0 ? rank : left.relativePath.localeCompare(right.relativePath);
    });
  const selectedFile = files.find((file) => file.relativePath === selectedPath);
  const selectedIsLocalDraft =
    selectedPath !== null &&
    selectedFile === undefined &&
    Object.hasOwn(drafts, selectedPath) &&
    selectedPath.startsWith("topics/");
  const activePath = selectedFile?.relativePath ?? (selectedIsLocalDraft ? selectedPath : null);
  const activeFile =
    activePath === null ? undefined : files.find((file) => file.relativePath === activePath);
  const fallbackFile = activeFile ?? files[0];
  const editorPath = activePath ?? fallbackFile?.relativePath ?? null;
  const editorFile =
    editorPath === null ? undefined : files.find((file) => file.relativePath === editorPath);
  const editorContent =
    editorPath === null ? "" : (drafts[editorPath] ?? editorFile?.content ?? "");
  const baseContent = editorFile?.content ?? "";
  const dirty = editorPath !== null && (editorFile === undefined || editorContent !== baseContent);
  const identityFile = files.find((file) => file.relativePath === "IDENTITY.md");
  const shownError = localError;

  const saveFile = (input: BotMemoryFileSaveInput) => {
    const save = props.onSaveFile;
    if (!save) return;
    setLocalError(null);
    setSavingPath(input.relativePath);
    void Promise.resolve()
      .then(() => save(input))
      .then(
        () => {
          setSavingPath((current) => (current === input.relativePath ? null : current));
          setDrafts((current) => {
            if (input.expectedSha256 === null || current[input.relativePath] !== input.content)
              return current;
            const next = { ...current };
            delete next[input.relativePath];
            return next;
          });
        },
        (error: unknown) => {
          setSavingPath((current) => (current === input.relativePath ? null : current));
          setLocalError(errorMessage(error));
        },
      );
  };

  const saveCurrent = () => {
    if (editorPath === null) return;
    saveFile({
      relativePath: editorPath,
      content: editorContent,
      expectedSha256: editorFile?.sha256 ?? null,
    });
  };

  const createTopic = () => {
    const path = botMemoryTopicPath(topicName);
    if (path === null) return;
    setDrafts((current) => ({ ...current, [path]: current[path] ?? "" }));
    setSelectedPath(path);
    setTopicName("");
  };

  const selectFile = (path: string) => {
    setSelectedPath(path);
    setLocalError(null);
  };

  if (props.loading) return <MemorySkeleton />;

  return (
    <div className="space-y-5">
      {props.identityDrift ? (
        <Alert variant="warning">
          <CircleAlert aria-hidden />
          <AlertTitle>
            <T>IDENTITY.md was changed outside R3 Code</T>
          </AlertTitle>
          <AlertDescription>
            <T>Use the file as this bot's role, or restore the role it had.</T>
          </AlertDescription>
          <AlertAction>
            <Button
              disabled={!identityFile || !props.onSyncIdentity}
              onClick={() => void props.onSyncIdentity?.()}
              size="xs"
              variant="outline"
            >
              <T>Use file</T>
            </Button>
            <Button
              disabled={!props.onRestoreIdentity}
              onClick={() => void props.onRestoreIdentity?.()}
              size="xs"
              variant="ghost"
            >
              <T>Restore</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {shownError ? (
        <Alert variant="error">
          <AlertTitle>
            <T>Could not save</T>
          </AlertTitle>
          <AlertDescription>{shownError}</AlertDescription>
        </Alert>
      ) : null}

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Memory files</T>
          </h3>
          <Badge size="sm" variant="outline">
            {files.length}
          </Badge>
        </div>
        {files.length === 0 ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <FileText aria-hidden className="size-3.5 shrink-0" />
            <T>What this bot remembers between threads shows up here.</T>
          </p>
        ) : (
          <div className="grid gap-1.5">
            {files.map((file) => {
              const selected = file.relativePath === editorPath;
              const fileDirty = (drafts[file.relativePath] ?? file.content) !== file.content;
              return (
                <button
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    selected
                      ? "border-border bg-accent text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                  key={file.relativePath}
                  onClick={() => selectFile(file.relativePath)}
                  type="button"
                >
                  <FileText aria-hidden className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-sm">{file.relativePath}</span>
                  {fileDirty ? (
                    <Badge size="sm" variant="warning">
                      <T>Unsaved</T>
                    </Badge>
                  ) : null}
                  <Badge size="sm" variant="outline">
                    {messages(FILE_KIND_LABELS[file.kind])}
                  </Badge>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-foreground">
              {editorPath ?? gt`No file selected`}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Markdown in this bot's memory folder.</T>
            </p>
          </div>
          {dirty ? (
            <Badge size="sm" variant="warning">
              <T>Unsaved</T>
            </Badge>
          ) : null}
        </div>
        {editorPath === null ? (
          <p className="mt-3 text-sm text-muted-foreground">
            <T>Choose a file above, or add a note below.</T>
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            <Textarea
              aria-label={gt`Memory file editor`}
              onChange={(event) =>
                setDrafts((current) => ({ ...current, [editorPath]: event.target.value }))
              }
              rows={16}
              value={editorContent}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 text-xs text-muted-foreground">
                {editorFile
                  ? gt`Version ${{ hash: editorFile.sha256.slice(0, 8) }}`
                  : gt`Not saved yet`}
              </p>
              <Button
                disabled={!dirty || savingPath === editorPath || !props.onSaveFile}
                onClick={saveCurrent}
                size="sm"
              >
                <Save aria-hidden />
                {savingPath === editorPath ? <T>Saving…</T> : <T>Save</T>}
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <div className="space-y-2">
          <Label htmlFor="bot-memory-topic-name">
            <T>New note</T>
          </Label>
          <div className="flex gap-2">
            <Input
              aria-label={gt`Note name`}
              id="bot-memory-topic-name"
              onChange={(event) => setTopicName(event.target.value)}
              placeholder={gt`research-notes`}
              value={topicName}
            />
            <Button
              disabled={botMemoryTopicPath(topicName) === null}
              onClick={createTopic}
              size="sm"
              variant="outline"
            >
              <Plus aria-hidden />
              <T>Add</T>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>Saved as topics/name.md.</T>
          </p>
        </div>
      </section>
    </div>
  );
}
