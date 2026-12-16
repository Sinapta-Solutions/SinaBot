import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  ENVIRONMENT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { environmentCatalog } from "~/connection/catalog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { stackedThreadToast, toastManager } from "../ui/toast";

interface RenameEnvironmentTarget {
  readonly environmentId: EnvironmentId;
  /** The name this device shows, which may be a local alias. */
  readonly label: string;
  /** The server name retained while this device shows a local alias. */
  readonly machineLabel?: string;
  /** Null while this device is not connected to the environment. */
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
}

// The popup unmounts when closed, so each open starts from the current name.
function RenameEnvironmentForm({
  target,
  onSaveStart,
}: {
  readonly target: RenameEnvironmentTarget;
  readonly onSaveStart: () => () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, serverConfig } = target;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const localOnly =
    serverConfig === null || serverConfig.environment.capabilities.environmentName !== true;
  const blocked =
    !localOnly && !canWriteSettings
      ? gt`Your session on this environment cannot change its settings.`
      : null;
  const serverName = target.machineLabel ?? target.label;
  const initialName = localOnly ? target.label : serverName;
  // Follows the live name until edited, so a rename from another device is not undone here.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? initialName;
  const [saving, setSaving] = useState(false);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const setEnvironmentLabel = useAtomCommand(environmentCatalog.setLabel);
  const trimmed = name.trim();
  const canSaveLocal = localOnly && !saving && trimmed !== "";
  const canSaveServer =
    !localOnly &&
    !saving &&
    blocked === null &&
    trimmed !== serverName &&
    trimmed.length <= ENVIRONMENT_NAME_MAX_LENGTH;

  const reportLocalFailure = (result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not rename environment`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`The label was not saved.`,
      }),
    );
  };

  const saveLocal = async (nextLabel: string | null) => {
    if (saving) return;
    const onDone = onSaveStart();
    setSaving(true);
    const result = await setEnvironmentLabel({ environmentId, label: nextLabel });
    setSaving(false);
    if (result._tag === "Success") {
      onDone();
      return;
    }
    reportLocalFailure(result);
  };

  const saveServer = async () => {
    if (!canSaveServer) return;
    const onDone = onSaveStart();
    setSaving(true);
    // An empty name gives the environment its machine's name. A failure shows its own toast.
    const saved = await new Promise<boolean>((resolve) =>
      updateSettings(
        { environmentName: trimmed },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
    if (saved && target.machineLabel !== undefined) {
      const result = await setEnvironmentLabel({ environmentId, label: null });
      if (result._tag !== "Success") {
        setSaving(false);
        reportLocalFailure(result);
        return;
      }
    }
    setSaving(false);
    if (saved) onDone();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSaveLocal) void saveLocal(name);
        else void saveServer();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Rename environment</T>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor="environment-label">{localOnly ? <T>Label</T> : <T>Name</T>}</Label>
          <Input
            id="environment-label"
            dir="auto"
            value={name}
            onChange={(event) =>
              setDraft(event.target.value === initialName ? null : event.target.value)
            }
            placeholder={localOnly ? undefined : gt`Machine name`}
            maxLength={localOnly ? undefined : ENVIRONMENT_NAME_MAX_LENGTH}
            disabled={saving || (!localOnly && blocked !== null)}
            required
            autoFocus
          />
          {blocked !== null ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        {target.machineLabel !== undefined ? (
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => void saveLocal(null)}
          >
            <T>Reset to the machine’s name</T>
          </Button>
        ) : null}
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={canSaveLocal ? !canSaveLocal : !canSaveServer}>
          {saving ? gt`Saving…` : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Renames an environment on its server when supported, and keeps local aliases visible. */
export function RenameEnvironmentDialog({
  open,
  onOpenChange,
  target,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: RenameEnvironmentTarget;
}) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <RenameEnvironmentForm
          target={target}
          onSaveStart={() => {
            const opening = openingRef.current;
            return () => {
              if (openingRef.current === opening) handleOpenChange(false);
            };
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}
