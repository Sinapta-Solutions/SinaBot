import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  r3MoveInReviewAtom,
  r3MoveInViewAtom,
  r3T3AutostartSet,
  switchableT3Autostart,
} from "~/r3/moveIn";

import { refreshR3MoveIn } from "./R3MoveInNotice";

/** Settings' way back: reopen the move-in notice, and let T3 Code open by itself again. */
export function R3MoveInSettingsRows() {
  const environmentIds = useConnectedEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const identities = useEnvironmentIdentities();
  return environmentIds.map((environmentId) => (
    <R3MoveInSettingsRow
      key={environmentId}
      environmentId={environmentId}
      machine={
        environmentId === primaryEnvironmentId
          ? null
          : (identities.find((identity) => identity.environmentId === environmentId)?.label ?? null)
      }
    />
  ));
}

function R3MoveInSettingsRow({
  environmentId,
  machine,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | null;
}) {
  const gt = useGT();
  const result = useAtomValue(r3MoveInViewAtom({ environmentId, input: {} }));
  const canSwitch = useAtomValue(r3T3AutostartSet.permissionAtom(environmentId));
  const setAutostart = useAtomCommand(r3T3AutostartSet, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (result._tag !== "Success" || result.value === null) return null;
  const view = result.value;
  const switchable = switchableT3Autostart(view);
  // The OS's own state: an entry turned off by hand or by a script reads as off too.
  const t3StartsAtLogin = switchable.some((entry) => entry.state === "on");
  // Both servers would start on T3's home at login; only turning it off stays open.
  const cannotTurnOn = view.servesT3Home === true && !t3StartsAtLogin;

  const toggle = async (enabled: boolean) => {
    setPending(true);
    setError(null);
    const outcome = await setAutostart({ environmentId, input: { enabled } });
    setPending(false);
    if (outcome._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(outcome), m) ??
          gt`T3 Code's startup could not be changed.`,
      );
    }
    refreshR3MoveIn(environmentId);
  };

  return (
    <>
      <SettingsRow
        title={
          machine === null ? gt`Moved in from SinaBot` : gt`Moved in from SinaBot on ${{ machine }}`
        }
        description={
          view.record.status === "done"
            ? gt`SinaBot's old data now lives in T3 Code's data folder.`
            : view.record.status === "failed"
              ? gt`The last move-in stopped early. SinaBot tries again when it next starts.`
              : gt`SinaBot is moving its old data in.`
        }
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() => appAtomRegistry.set(r3MoveInReviewAtom, environmentId)}
          >
            <T>Details</T>
          </Button>
        }
      />
      {switchable.length > 0 ? (
        <SettingsRow
          title={gt`T3 Code opens by itself`}
          description={
            error ??
            (t3StartsAtLogin
              ? gt`T3 Code starts at login and can take the shared data from SinaBot.`
              : cannotTurnOn
                ? gt`SinaBot now runs on T3 Code's data, so T3 Code can't also open at login.`
                : view.t3Autostart.stoppedByR3
                  ? gt`Off. SinaBot turned off T3 Code's startup entries so it keeps the shared data. Turning this on lets T3 Code start at login again.`
                  : gt`Off. T3 Code's startup entries are turned off. Turning this on lets T3 Code start at login again.`)
          }
          control={
            <Switch
              checked={t3StartsAtLogin}
              disabled={!canSwitch || pending || cannotTurnOn}
              onCheckedChange={(checked) => void toggle(checked)}
              aria-label={gt`T3 Code opens by itself`}
            />
          }
        />
      ) : null}
    </>
  );
}
