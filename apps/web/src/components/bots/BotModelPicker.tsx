import type { ModelSelection } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryBotsDefaultModelSelectionAtom, useUpdateBotSettings } from "../../state/bots";
import { primaryServerProvidersAtom } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  describeBotModelSelection,
  resolveBotInheritedModelSelection,
} from "./BotModelPicker.logic";

interface BotModelPickerProps {
  /** The chosen model, or null to inherit `inheritedSelection`. */
  readonly value: ModelSelection | null;
  /** What a null value runs on, shown so inheriting is never a guess. */
  readonly inheritedSelection: ModelSelection | null;
  /** Names where the inherited model comes from, e.g. "Bots default". */
  readonly inheritedLabel: string;
  /** Text of the button that clears the override. */
  readonly resetLabel: string;
  readonly onChange: (value: ModelSelection | null) => void;
  readonly disabled?: boolean;
}

/**
 * Picks a bot model and its effort with the same controls as the composer and Settings,
 * on the primary environment's providers. A null value inherits a default.
 */
function BotModelPicker({
  value,
  inheritedSelection,
  inheritedLabel,
  resetLabel,
  onChange,
  disabled = false,
}: BotModelPickerProps) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const settings = usePrimarySettings();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const shown: ModelSelection | null =
    value ??
    inheritedSelection ??
    (() => {
      const entry = entries.find((candidate) => candidate.enabled && candidate.models.length > 0);
      const model = entry?.models.find((candidate) => candidate.isDefault) ?? entry?.models[0];
      return entry && model ? { instanceId: entry.instanceId, model: model.slug } : null;
    })();

  if (shown === null) {
    return <span className="text-sm text-muted-foreground">{gt`No providers available`}</span>;
  }

  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shown.instanceId,
    shown.model,
  );
  const activeEntry = entries.find((entry) => entry.instanceId === shown.instanceId);
  const inheritedDescription = describeBotModelSelection(inheritedSelection, entries);

  return (
    <div className="space-y-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={shown.instanceId}
          model={shown.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={modelOptionsByInstance}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          disabled={disabled}
          popupAlign="start"
          onInstanceModelChange={(instanceId, model) =>
            onChange(pickModelSelection(value, instanceId, model))
          }
        />
        {activeEntry ? (
          <TraitsPicker
            provider={activeEntry.driverKind}
            instanceId={shown.instanceId}
            models={activeEntry.models}
            model={shown.model}
            modelOptions={shown.options ?? []}
            allowPromptInjectedEffort={false}
            disabled={disabled}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(options) =>
              onChange(createModelSelection(shown.instanceId, shown.model, options))
            }
          />
        ) : null}
        {value === null ? (
          <Badge variant="outline" size="sm">
            {inheritedLabel}
          </Badge>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            {resetLabel}
          </Button>
        )}
      </div>
      {inheritedDescription !== null ? (
        <p className="text-xs text-muted-foreground">
          {value === null
            ? gt`Using ${{ source: inheritedLabel }}: ${{ model: inheritedDescription }}`
            : gt`${{ source: inheritedLabel }} is ${{ model: inheritedDescription }}`}
        </p>
      ) : null}
    </div>
  );
}

/** The environment's own default, or the first ready provider's: what bots fall back to. */
function useWorkspaceModelSelection(): ModelSelection | null {
  const settings = usePrimarySettings();
  const providers = useAtomValue(primaryServerProvidersAtom);
  return resolveBotInheritedModelSelection({
    botsDefault: null,
    environmentDefault: settings.defaultModelSelection,
    providers,
  });
}

/** A bot's own model; unset, it follows the default for all bots, then the workspace's. */
export function BotPreferredModelPicker({
  value,
  onChange,
  disabled,
}: {
  readonly value: ModelSelection | null;
  readonly onChange: (value: ModelSelection | null) => void;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const botsDefault = useAtomValue(primaryBotsDefaultModelSelectionAtom);
  const workspaceDefault = useWorkspaceModelSelection();
  return (
    <BotModelPicker
      value={value}
      inheritedSelection={botsDefault ?? workspaceDefault}
      inheritedLabel={botsDefault === null ? gt`Workspace default` : gt`Bots default`}
      resetLabel={gt({ context: "bot model" })`Use default`}
      onChange={onChange}
      {...(disabled === undefined ? {} : { disabled })}
    />
  );
}

/** The model every bot without its own runs on, saved on the primary environment. */
export function BotsDefaultModelPicker() {
  const gt = useGT();
  const botsDefault = useAtomValue(primaryBotsDefaultModelSelectionAtom);
  const workspaceDefault = useWorkspaceModelSelection();
  const updateSettings = useUpdateBotSettings();
  const save = (defaultModelSelection: ModelSelection | null) => {
    void updateSettings({ defaultModelSelection }).then((result) => {
      if (result._tag === "Success") return;
      toastManager.add({
        type: "error",
        title: gt`Default bot model not saved`,
        description: gt`Check the connection to this environment and try again.`,
      });
    });
  };
  return (
    <BotModelPicker
      value={botsDefault}
      inheritedSelection={workspaceDefault}
      inheritedLabel={gt`Workspace default`}
      resetLabel={gt`Use workspace default`}
      onChange={save}
    />
  );
}
