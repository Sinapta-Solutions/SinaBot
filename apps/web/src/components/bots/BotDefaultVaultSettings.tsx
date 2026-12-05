import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemWriteScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { botSettingsAtom, useUpdateBotSettings } from "~/state/bots";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import { BotStorageSettings } from "./BotStorageSettings";

export function BotDefaultVaultSettings() {
  const { environments } = useEnvironments();
  return environments
    .filter((environment) => environment.serverConfig?.environment.capabilities.bots === true)
    .map(({ environmentId, label }) => (
      <BotDefaultVaultEnvironment key={environmentId} environmentId={environmentId} label={label} />
    ));
}

function BotDefaultVaultEnvironment({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const settings = useEnvironmentQuery(botSettingsAtom(environmentId));
  const updateSettings = useUpdateBotSettings(environmentId);
  const [draft, setDraft] = useState<{ enabled: boolean; path: string } | null>(null);
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const current =
    settings.isPending && saved !== undefined ? saved : settings.data?.settings.defaultVaultPath;
  if (current === undefined) return null;

  const enabled = draft?.enabled ?? current !== null;
  const path = draft?.path ?? current ?? "";
  const destination = enabled ? path.trim() : null;
  const disabled = saving || !canWriteSettings || !canWriteFiles || settings.isPending;
  const canSave = !disabled && destination !== "" && destination !== current;

  const save = async () => {
    setSaving(true);
    setError(null);
    const result = await updateSettings({ defaultVaultPath: destination });
    setSaving(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`The default vault could not be saved.`,
      );
    } else if (result._tag === "Success") {
      setSaved(result.value.settings.defaultVaultPath);
      setDraft(null);
    }
  };

  return (
    <form
      className="grid gap-3 border-t px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) void save();
      }}
    >
      <BotStorageSettings
        environmentId={environmentId}
        environmentLabel={label}
        enabled={enabled}
        path={path}
        busy={disabled}
        onEnabledChange={(next) => setDraft({ enabled: next, path })}
        onPathChange={(next) => setDraft({ enabled, path: next })}
      />
      <div>
        <Button type="submit" size="sm" disabled={!canSave}>
          <T>Save vault settings</T>
        </Button>
      </div>
      {error ? (
        <p role="status" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
