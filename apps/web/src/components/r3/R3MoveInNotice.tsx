import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, R3MoveInSkip, R3MoveInView } from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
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
import { Switch } from "~/components/ui/switch";
import { useAtomCommand } from "~/state/use-atom-command";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import {
  isR3MoveInNoticeDue,
  r3MoveInAcknowledge,
  r3MoveInReviewAtom,
  r3MoveInViewAtom,
  switchableT3Autostart,
} from "~/r3/moveIn";

export function refreshR3MoveIn(environmentId: EnvironmentId) {
  appAtomRegistry.refresh(r3MoveInViewAtom({ environmentId, input: {} }));
}

/** Shows each connected server's one-time notice after it moved R3's old data in. */
export function R3MoveInNoticeHost() {
  const environmentIds = useConnectedEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const reviewing = useAtomValue(r3MoveInReviewAtom);
  const identities = useEnvironmentIdentities();
  return environmentIds.map((environmentId) => (
    <R3MoveInNoticeProbe
      key={environmentId}
      environmentId={environmentId}
      machine={
        environmentId === primaryEnvironmentId
          ? null
          : (identities.find((identity) => identity.environmentId === environmentId)?.label ?? null)
      }
      reviewing={reviewing === environmentId}
    />
  ));
}

function R3MoveInNoticeProbe({
  environmentId,
  machine,
  reviewing,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | null;
  readonly reviewing: boolean;
}) {
  const result = useAtomValue(r3MoveInViewAtom({ environmentId, input: {} }));
  const canAcknowledge = useAtomValue(r3MoveInAcknowledge.permissionAtom(environmentId));
  const acknowledge = useAtomCommand(r3MoveInAcknowledge, { reportFailure: false });
  if (result._tag !== "Success" || result.value === null) return null;
  if (!reviewing && !(canAcknowledge && isR3MoveInNoticeDue(result.value))) return null;
  return (
    <R3MoveInDialog
      machine={machine}
      view={result.value}
      reviewing={reviewing}
      onAcknowledge={(input) => acknowledge({ environmentId, input })}
      onClose={() => {
        appAtomRegistry.set(r3MoveInReviewAtom, null);
        refreshR3MoveIn(environmentId);
      }}
    />
  );
}

export function R3MoveInDialog({
  machine,
  view,
  reviewing,
  onAcknowledge,
  onClose,
}: {
  readonly machine: string | null;
  readonly view: R3MoveInView;
  readonly reviewing: boolean;
  readonly onAcknowledge: (input: {
    readonly stopT3Autostart: boolean;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const switchId = useId();
  const { record } = view;
  const switchable = switchableT3Autostart(view);
  const manual = view.t3Autostart.entries.filter((entry) => entry.state === "manual");
  const [stopT3, setStopT3] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const adopted = record.mode === "adopt";
  const summary = record.summary;

  const done = async () => {
    if (reviewing) return onClose();
    setSubmitting(true);
    setError(null);
    const result = await onAcknowledge({ stopT3Autostart: stopT3 && switchable.length > 0 });
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            gt`The notice could not be saved. Try again.`,
        );
      }
      return;
    }
    onClose();
  };

  const counts = summary
    ? [
        gt`${plural(
          { count: summary.projects },
          {
            "=1": "1 project",
            other: part`${{ count: summary.projects }} projects`,
          },
        )}`,
        gt`${plural(
          { count: summary.threads },
          {
            "=1": "1 thread",
            other: part`${{ count: summary.threads }} threads`,
          },
        )}`,
        gt`${plural(
          { count: summary.bots },
          {
            "=1": "1 bot",
            other: part`${{ count: summary.bots }} bots`,
          },
        )}`,
        gt`${plural(
          { count: summary.routines },
          {
            "=1": "1 routine",
            other: part`${{ count: summary.routines }} routines`,
          },
        )}`,
        ...(adopted
          ? []
          : [
              gt`${plural(
                { count: summary.settings },
                {
                  "=1": "1 setting",
                  other: part`${{ count: summary.settings }} settings`,
                },
              )}`,
              gt`${plural(
                { count: summary.secrets },
                {
                  "=1": "1 secret",
                  other: part`${{ count: summary.secrets }} secrets`,
                },
              )}`,
              gt`${plural(
                { count: summary.keybindings },
                {
                  "=1": "1 keybinding",
                  other: part`${{ count: summary.keybindings }} keybindings`,
                },
              )}`,
              gt`${plural(
                { count: summary.themes },
                {
                  "=1": "1 theme",
                  other: part`${{ count: summary.themes }} themes`,
                },
              )}`,
            ]),
      ]
    : [];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) {
          if (reviewing) onClose();
          else void done();
        }
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {machine === null ? (
              <T>SinaBot now uses T3 Code&apos;s data</T>
            ) : (
              <T>
                SinaBot on <Var>{machine}</Var> now uses T3 Code&apos;s data
              </T>
            )}
          </DialogTitle>
          <DialogDescription>
            {adopted ? (
              <T>
                Everything from your SinaBot folder moved over, including its pairings and T3
                Connect identity, so your phone and other devices keep working.
              </T>
            ) : (
              <T>
                T3 Code was already on this computer, so it kept its identity and your SinaBot work
                was added next to its own.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4 text-sm">
            {counts.length > 0 ? (
              <section className="flex flex-col gap-1.5">
                <h3 className="font-medium">
                  <T>What moved</T>
                </h3>
                <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-muted-foreground">
                  {counts.map((label) => (
                    <li key={label}>{label}</li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium">
                <T>What changed</T>
              </h3>
              <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                <li>
                  <T>
                    SinaBot and T3 Code now share one data folder, so only one of them can run at a
                    time.
                  </T>
                </li>
                <li>
                  <T>
                    If T3 Code updates that data to a newer version, SinaBot waits for its own
                    update before opening it.
                  </T>
                </li>
                {adopted ? null : (
                  <li>
                    <T>
                      Your phone may still list this computer twice. Remove the old SinaBot
                      connection and keep the T3 Code one.
                    </T>
                  </li>
                )}
              </ul>
            </section>
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium">
                <T>What stayed where it was</T>
              </h3>
              <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                <li>
                  <T>Provider sign-ins, such as Codex and Claude, are not part of this move.</T>
                </li>
                <li>
                  <T>
                    Worktrees stay in <code>~/.r3-code/worktrees</code>, and threads still use them.
                  </T>
                </li>
                <li>
                  <T>
                    Your old <code>~/.r3-code</code> folder was not changed. To go back, install the
                    previous SinaBot, which still runs from it.
                  </T>
                </li>
              </ul>
            </section>
            {record.skipped.length > 0 ? <SkippedList skipped={record.skipped} /> : null}
            {!reviewing && switchable.length > 0 ? (
              <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
                <div className="flex flex-col gap-0.5">
                  <Label htmlFor={switchId}>
                    <T>Stop T3 Code opening by itself</T>
                  </Label>
                  <p className="text-muted-foreground text-xs">
                    <T>
                      Turns off T3 Code&apos;s startup entries and stops its background service, so
                      it doesn&apos;t take the data from SinaBot. T3 Code stays installed, and you
                      can turn this back on in Settings.
                    </T>
                  </p>
                </div>
                <Switch id={switchId} checked={stopT3} onCheckedChange={setStopT3} />
              </div>
            ) : null}
            {manual.length > 0 ? (
              <p className="text-muted-foreground text-xs">
                <T>
                  T3 Code may also open at login from your system settings (
                  <Var>{manual.map((entry) => entry.label).join(", ")}</Var>). SinaBot can&apos;t
                  check or change that there; remove it if you don&apos;t want T3 Code to start.
                </T>
              </p>
            ) : null}
            {error ? (
              <Alert variant="error">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => void done()} disabled={submitting}>
            <T>Got it</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function SkippedList({ skipped }: { readonly skipped: ReadonlyArray<R3MoveInSkip> }) {
  const gt = useGT();
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">
        {gt`${plural(
          { count: skipped.length },
          {
            "=1": "1 item not moved",
            other: part`${{ count: skipped.length }} items not moved`,
          },
        )}`}
      </summary>
      <ul className="mt-2 space-y-1 text-muted-foreground text-xs">
        {skipped.map((item) => (
          <li key={`${item.kind}:${item.name}`}>
            <span className="font-mono">{item.name}</span> · {item.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}
