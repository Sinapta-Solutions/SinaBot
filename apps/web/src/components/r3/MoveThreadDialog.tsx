import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MonitorUpIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { linkedThreadRouteParams } from "~/linkedThreadSurface";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useMoveThreadToMachine } from "~/state/bots";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "~/state/environments";
import { useLinkedEnvironments } from "~/state/peerLinks";

import { moveTargetMachines } from "./threadMove.logic";
import { moveThreadDialogThreadAtom } from "./threadMoveState";

export function MoveThreadDialogHost() {
  const threadRef = useAtomValue(moveThreadDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <MoveThreadDialog
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
      onClose={() => appAtomRegistry.set(moveThreadDialogThreadAtom, null)}
    />
  );
}

function MoveThreadDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const navigate = useNavigate();
  const moveThread = useMoveThreadToMachine();
  const targets = moveTargetMachines(useLinkedEnvironments(threadRef.environmentId));
  const saved = useEnvironmentIdentities();
  const connected = useConnectedEnvironmentIds();
  const [targetId, setTargetId] = useState<EnvironmentId | null>(null);
  const target = targets.find((t) => t.environmentId === targetId) ?? targets[0] ?? null;
  const [includeUncommitted, setIncludeUncommitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The move keeps going on the server, so the dialog stays until it answers.
  const close = () => {
    if (!submitting) onClose();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (target === null || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await moveThread({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        targetEnvironmentId: target.environmentId,
        ...(includeUncommitted ? { includeUncommitted: true } : {}),
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            gt`The thread could not be moved.`,
        );
      }
      return;
    }
    const moved = {
      environmentId: result.value.targetEnvironmentId,
      threadId: result.value.targetThreadId,
    };
    onClose();
    const open = resolveLinkedThreadOpen({
      environmentId: moved.environmentId,
      viaEnvironmentId: threadRef.environmentId,
      own: saved.some((environment) => environment.environmentId === moved.environmentId)
        ? { connected: connected.includes(moved.environmentId) }
        : undefined,
      linked: true,
    });
    if (open === "linked") {
      void navigate({
        to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
        params: linkedThreadRouteParams({ viaEnvironmentId: threadRef.environmentId, ...moved }),
      });
    } else {
      void navigate({ to: "/$environmentId/$threadId", params: moved });
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form className="flex min-h-0 flex-col" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>
              <T>Move to another machine</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                The thread continues there with its history and branch. Here it becomes read-only.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              <div className="flex flex-col gap-1.5">
                <Label id={`${id}-machine`}>
                  <T>Machine</T>
                </Label>
                {targets.length > 0 ? (
                  <Select
                    value={target?.environmentId ?? null}
                    onValueChange={(value) => {
                      if (value) setTargetId(value);
                    }}
                    items={targets.map((t) => ({ value: t.environmentId, label: t.label }))}
                    disabled={submitting}
                  >
                    <SelectTrigger aria-labelledby={`${id}-machine`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {targets.map((t) => (
                        <SelectItem key={t.environmentId} value={t.environmentId}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <p className="text-muted-foreground text-sm">
                    <T>This machine does not link to another machine.</T>
                  </p>
                )}
              </div>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={includeUncommitted}
                  disabled={submitting}
                  onCheckedChange={setIncludeUncommitted}
                />
                <span>
                  <span className="block font-medium">
                    <T>Include uncommitted changes</T>
                  </span>
                  <span className="block text-muted-foreground text-xs">
                    <T>They go into a WIP commit, pushed to a transfer/ branch.</T>
                  </span>
                </span>
              </label>
              {error ? (
                <Alert variant="error">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={target === null || submitting}>
              {submitting ? <Spinner /> : <MonitorUpIcon aria-hidden />}
              {submitting
                ? gt`Moving…`
                : gt({ context: "move the thread to another machine" })`Move`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
