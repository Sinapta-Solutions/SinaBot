import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type BotOpenVikingSettings,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { botOpenVikingAtom, configureBotOpenVikingCommand } from "~/state/bots";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export function OpenVikingSettings() {
  const { environments } = useEnvironments();
  return environments
    .filter(
      (environment) => environment.serverConfig?.environment.capabilities.botOpenViking === true,
    )
    .map(({ environmentId, label }) => (
      <OpenVikingEnvironment key={environmentId} environmentId={environmentId} label={label} />
    ));
}

function OpenVikingEnvironment({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const manage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const settings = useEnvironmentQuery(
    write ? botOpenVikingAtom({ environmentId, input: {} }) : null,
  );
  const configure = useAtomCommand(configureBotOpenVikingCommand, { reportFailure: false });
  const [saved, setSaved] = useState<BotOpenVikingSettings | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [externalCapture, setExternalCapture] = useState<readonly ProviderInstanceId[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!write) return null;
  const current = settings.isPending ? (saved ?? settings.data) : (settings.data ?? saved);
  const url = endpoint ?? current?.endpoint ?? "";
  const external = externalCapture ?? current?.externalCapture ?? [];
  const disabled = busy || !manage || current === null;

  const save = async (address: string | null) => {
    setBusy(true);
    setError(null);
    const result = await configure({
      environmentId,
      input: {
        endpoint: address,
        externalCapture: address === null ? [] : external,
        ...(apiKey === "" || address === null ? {} : { apiKey }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`OpenViking settings could not be saved.`,
      );
      return;
    }
    setSaved(result.value);
    setEndpoint(null);
    setApiKey("");
    setExternalCapture(null);
  };

  return (
    <form
      className="grid gap-3 border-t px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && url.trim() !== "") void save(url.trim());
      }}
    >
      <div>
        <h3 className="text-sm font-medium">
          OpenViking <span className="text-muted-foreground">· {label}</span>
        </h3>
        <p className="text-sm text-muted-foreground">
          <T>Connect an existing OpenViking service for the bots on this environment.</T>
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor={`${id}-address`}>
            <T>Service address</T>
          </Label>
          <Input
            id={`${id}-address`}
            required
            value={url}
            placeholder="http://127.0.0.1:1933"
            disabled={disabled}
            onChange={(event) => setEndpoint(event.currentTarget.value)}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${id}-key`}>
            <T>OpenViking API key</T>
          </Label>
          <Input
            id={`${id}-key`}
            type="password"
            autoComplete="new-password"
            placeholder={current?.hasApiKey ? gt`Key saved` : undefined}
            disabled={disabled}
            value={apiKey}
            onChange={(event) => setApiKey(event.currentTarget.value)}
          />
        </div>
      </div>
      {providers.length > 0 ? (
        <fieldset className="grid gap-1" disabled={disabled}>
          <legend className="text-sm font-medium">
            <T>Providers that already capture memory</T>
          </legend>
          <p className="text-xs text-muted-foreground">
            <T>
              Select each provider with automatic OpenViking capture. Leave the others to SinaBot.
            </T>
          </p>
          <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {providers.map((provider) => (
              <label key={provider.instanceId} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={external.includes(provider.instanceId)}
                  onCheckedChange={(checked) =>
                    setExternalCapture(
                      checked
                        ? [...external, provider.instanceId]
                        : external.filter((value) => value !== provider.instanceId),
                    )
                  }
                />
                {provider.displayName ?? provider.instanceId}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={disabled || !url.trim()}>
          <T>Test and save</T>
        </Button>
        {current?.endpoint ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void save(null)}
          >
            <T>Disconnect OpenViking</T>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={settings.isPending}
          onClick={settings.refresh}
        >
          <T>Refresh status</T>
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {error ??
          settings.error ??
          (current === null
            ? gt`Loading OpenViking settings…`
            : current.status === "connected"
              ? gt`OpenViking connected`
              : current.status === "unavailable"
                ? gt`OpenViking unavailable`
                : gt`OpenViking disconnected`)}
      </p>
      {current && current.pending > 0 ? (
        <p className="text-xs text-muted-foreground">{gt`${{ pending: current.pending }} pending captures, ${{ retrying: current.retrying }} waiting to retry`}</p>
      ) : null}
    </form>
  );
}
