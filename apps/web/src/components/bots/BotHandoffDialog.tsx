import type { BotId, BotSummary, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowRightLeft, Check } from "lucide-react";
import { useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotStatusDot } from "./BotStatusDot";
import { rovingIndexForKey } from "./rovingIndex";

export interface BotHandoffSubmitInput {
  readonly toBotId: BotId;
  readonly prompt: string;
}

export interface BotHandoffDialogProps {
  readonly open: boolean;
  readonly sourceBot: BotSummary;
  readonly targetBots: readonly BotSummary[];
  readonly initialTargetBotId?: BotId | null | undefined;
  readonly sourceThreadId: ThreadId | null;
  readonly onClose: () => void;
  readonly onSubmit: (input: BotHandoffSubmitInput) => Promise<void>;
}

export function botHandoffTargetBots(
  bots: readonly BotSummary[],
  sourceBotId: BotId,
): readonly BotSummary[] {
  return bots.filter((bot) => bot.id !== sourceBotId && bot.archivedAt === null);
}

export function filterBotHandoffTargets(
  targets: readonly BotSummary[],
  query: string,
): readonly BotSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return targets;
  return targets.filter((bot) =>
    [bot.name, bot.handle, bot.title ?? ""].some((value) => value.toLowerCase().includes(needle)),
  );
}

export function botHandoffInitialTargetId(
  targetBots: readonly BotSummary[],
  initialTargetBotId: BotId | null | undefined,
): BotId | null {
  if (initialTargetBotId != null && targetBots.some((bot) => bot.id === initialTargetBotId)) {
    return initialTargetBotId;
  }
  return targetBots[0]?.id ?? null;
}

export function BotHandoffDialogContent({
  sourceBot,
  targetBots,
  initialTargetBotId,
  sourceThreadId,
  onClose,
  onSubmit,
  promptRef,
}: Omit<BotHandoffDialogProps, "open"> & {
  readonly promptRef?: Ref<HTMLTextAreaElement>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [selectedTargetId, setSelectedTargetId] = useState<BotId | null>(() =>
    botHandoffInitialTargetId(targetBots, initialTargetBotId),
  );
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleTargets = filterBotHandoffTargets(targetBots, query);
  const selectedTarget = targetBots.find((bot) => bot.id === selectedTargetId) ?? null;
  // The selected option is the list's one tab stop, or the first one when the search hides it.
  const focusTargetId = visibleTargets.some((bot) => bot.id === selectedTarget?.id)
    ? selectedTarget?.id
    : visibleTargets[0]?.id;
  const moveSelection = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = visibleTargets.findIndex((bot) => bot.id === focusTargetId);
    const next = visibleTargets[rovingIndexForKey(index, visibleTargets.length, event.key) ?? -1];
    if (next === undefined) return;
    event.preventDefault();
    setSelectedTargetId(next.id);
    document.getElementById(`bot-handoff-target-${next.id}`)?.focus();
  };
  const trimmedPrompt = prompt.trim();
  const canSubmit =
    !submitting && selectedTarget !== null && trimmedPrompt.length > 0 && sourceThreadId !== null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || selectedTarget === null) return;
    setSubmitting(true);
    setError(null);
    void onSubmit({ toBotId: selectedTarget.id, prompt: trimmedPrompt }).then(
      () => {
        setSubmitting(false);
        setQuery("");
        setPrompt("");
        onClose();
      },
      (cause: unknown) => {
        setSubmitting(false);
        setError(
          cause instanceof Error && cause.message.trim().length > 0
            ? cause.message
            : gt`The handoff could not be sent.`,
        );
      },
    );
  };

  return (
    <form className="flex min-h-0 flex-col" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>
          <T>Hand off to another bot</T>
        </DialogTitle>
        <DialogDescription>
          {gt`Give a task to another bot. It reports back to ${{ botName: sourceBot.name }} when it's done.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="bot-handoff-search">
              <T>Bot</T>
            </Label>
            <Input
              aria-label={gt`Search bots`}
              autoComplete="off"
              disabled={submitting}
              id="bot-handoff-search"
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={gt`Search bots`}
              role="searchbox"
              type="search"
              value={query}
            />
            <div
              aria-label={gt`Bots`}
              className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border p-1"
              onKeyDown={moveSelection}
              role="listbox"
            >
              {visibleTargets.length === 0 ? (
                <p className="px-2 py-4 text-center text-sm text-muted-foreground">
                  <T>No bots match your search.</T>
                </p>
              ) : (
                visibleTargets.map((target) => {
                  const selected = target.id === selectedTarget?.id;
                  return (
                    <button
                      aria-selected={selected}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-3 rounded-md border border-transparent px-2.5 py-2 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-64",
                        selected && "border-border bg-accent/60",
                      )}
                      disabled={submitting}
                      id={`bot-handoff-target-${target.id}`}
                      key={target.id}
                      onClick={() => setSelectedTargetId(target.id)}
                      role="option"
                      tabIndex={target.id === focusTargetId ? 0 : -1}
                      type="button"
                    >
                      <BotAvatarBadge avatar={target.avatar} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate text-sm font-medium text-foreground">
                            {target.name}
                          </span>
                          <BotStatusDot status={target.activity} />
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          @{target.handle}
                          {target.title ? ` · ${target.title}` : ""}
                        </span>
                      </span>
                      {selected ? <Check aria-hidden className="size-4 text-primary" /> : null}
                    </button>
                  );
                })
              )}
            </div>
            <p className="text-xs text-muted-foreground" id="bot-handoff-target-help">
              {selectedTarget
                ? gt`@${{ handle: selectedTarget.handle }} gets this task.`
                : gt`Choose the bot that gets this task.`}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="bot-handoff-prompt">
              <T>Task</T>
            </Label>
            <Textarea
              ref={promptRef}
              aria-describedby="bot-handoff-target-help"
              disabled={submitting}
              id="bot-handoff-prompt"
              onChange={(event) => setPrompt(event.currentTarget.value)}
              placeholder={gt`What you need done, and what to report back.`}
              rows={5}
              value={prompt}
            />
          </div>

          {sourceThreadId === null ? (
            <Alert variant="warning">
              <AlertDescription>
                <T>This bot's chat is still opening. Try again in a moment.</T>
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button disabled={submitting} onClick={onClose} variant="outline">
          <T>Cancel</T>
        </Button>
        <DialogAction disabled={!canSubmit} type="submit">
          {submitting ? <Spinner /> : <ArrowRightLeft aria-hidden />}
          {submitting ? gt`Sending…` : gt`Hand off`}
        </DialogAction>
      </DialogFooter>
    </form>
  );
}

export function BotHandoffDialog(props: BotHandoffDialogProps) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) props.onClose();
      }}
      open={props.open}
    >
      <DialogPopup
        className="w-full sm:max-w-xl"
        {...(props.initialTargetBotId == null ? {} : { initialFocus: promptRef })}
      >
        <BotHandoffDialogContent
          initialTargetBotId={props.initialTargetBotId}
          onClose={props.onClose}
          onSubmit={props.onSubmit}
          promptRef={promptRef}
          sourceBot={props.sourceBot}
          sourceThreadId={props.sourceThreadId}
          targetBots={props.targetBots}
        />
      </DialogPopup>
    </Dialog>
  );
}
