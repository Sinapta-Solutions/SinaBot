import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import { ensureBrowseDirectoryPath } from "@t3tools/client-runtime/state/projects";
import {
  AuthFilesystemWriteScope,
  BOT_NOTESMD_TEST_CONTENT,
  BOT_NOTESMD_TEST_NOTE,
  type EnvironmentId,
  type BotNotesMdCheckResult,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useId, useState } from "react";

import { botNotesMdCheckAtom } from "~/state/bots";
import { useEnvironments } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { getEnvironmentBrowsePlatform } from "../CommandPalette.logic";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

const notesMdMessages = {
  missing: msg("NotesMD CLI was not found on the bot's machine."),
  unregistered: msg("NotesMD CLI is installed. Register this vault to verify it."),
  registered: msg("The vault is registered. Create the test note and check again."),
  verified: msg("NotesMD CLI read the test note successfully."),
  failed: msg("The NotesMD CLI check failed. Check the installation and vault registration."),
} satisfies Record<BotNotesMdCheckResult["status"], string | Msg>;

export function BotStorageSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly activePath?: string;
  readonly unavailable?: boolean;
  readonly environmentLabel?: string;
  readonly enabled: boolean;
  readonly path: string;
  readonly busy: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onPathChange: (path: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === props.environmentId);
  const platform = getEnvironmentBrowsePlatform(environment?.serverConfig?.environment.platform.os);
  const canEdit = useEnvironmentScope(props.environmentId, AuthFilesystemWriteScope);
  const { canReadFiles } = useFilesystemReadAccess(props.environmentId);
  const [browsing, setBrowsing] = useState(false);
  const [checkedPath, setCheckedPath] = useState<string | null>(null);
  const path = props.path.trim();
  const browsePath = getFilesystemBrowsePath(path || "~/", platform, browsing && canReadFiles);
  const folderQuery = useEnvironmentQuery(
    props.enabled && browsePath.isBrowsing && browsePath.directoryPath
      ? filesystemEnvironment.browse({
          environmentId: props.environmentId,
          input: { partialPath: browsePath.directoryPath },
        })
      : null,
  );
  const { visibleEntries, exactEntry } = filterFilesystemBrowseEntries(
    folderQuery.data?.entries ?? [],
    browsePath.filterQuery,
  );
  const selectedFolder =
    browsePath.filterQuery === "" ? folderQuery.data?.parentPath : exactEntry?.fullPath;
  const notesMd = useEnvironmentQuery(
    props.enabled && canReadFiles && checkedPath === path
      ? botNotesMdCheckAtom({ environmentId: props.environmentId, input: { vaultPath: path } })
      : null,
  );
  const checkNotes = () => {
    if (checkedPath === path) notesMd.refresh();
    else setCheckedPath(path);
  };
  const changePath = (value: string) => {
    props.onPathChange(value);
    setCheckedPath(null);
  };

  return (
    <section className="space-y-2" aria-labelledby={`${id}-heading`}>
      <h3 className="text-sm font-medium" id={`${id}-heading`}>
        {props.environmentLabel === undefined ? (
          <T>Bot files</T>
        ) : (
          <>
            <T>Default vault for new bots</T>{" "}
            <span className="text-muted-foreground">· {props.environmentLabel}</span>
          </>
        )}
      </h3>
      {props.activePath === undefined ? (
        <p className="text-sm text-muted-foreground">
          <T>New bots use this vault on their machine. Existing bots keep their folders.</T>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>Active folder</T> <span className="font-mono break-all">{props.activePath}</span>
        </p>
      )}
      {props.unavailable ? (
        <p className="text-sm text-destructive" role="status">
          <T>The active vault is unavailable.</T>
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-enabled`}
          checked={props.enabled}
          disabled={!canEdit || props.busy}
          onCheckedChange={(value) => {
            props.onEnabledChange(value === true);
            setCheckedPath(null);
            setBrowsing(false);
          }}
        />
        <Label htmlFor={`${id}-enabled`}>
          <T>Use an Obsidian vault</T>
        </Label>
      </div>
      {props.enabled ? (
        <div className="space-y-2">
          <Label htmlFor={`${id}-path`}>
            <T>Vault folder</T>
          </Label>
          <div className="flex gap-2">
            <Input
              id={`${id}-path`}
              value={props.path}
              autoComplete="off"
              spellCheck={false}
              required
              disabled={!canEdit || props.busy}
              onChange={(event) => changePath(event.currentTarget.value)}
            />
            <Button
              type="button"
              variant="outline"
              disabled={!canEdit || !canReadFiles || props.busy}
              aria-expanded={browsing}
              onClick={() => setBrowsing(!browsing)}
            >
              <T>Browse folders</T>
            </Button>
          </div>
          {props.activePath !== undefined ? (
            <p className="text-xs text-muted-foreground">
              <T>Choose an existing vault on the machine that runs this bot.</T>
            </p>
          ) : null}
          {browsing ? (
            <div className="space-y-1 rounded-md border p-2">
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={browsePath.parentPath === null}
                  onClick={() => changePath(browsePath.parentPath ?? "")}
                >
                  <T>Parent folder</T>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={selectedFolder === undefined || folderQuery.isPending}
                  onClick={() => {
                    if (selectedFolder === undefined) return;
                    changePath(selectedFolder);
                    setBrowsing(false);
                  }}
                >
                  <T>Use this folder</T>
                </Button>
              </div>
              <div className="grid max-h-40 overflow-auto">
                {visibleEntries.slice(0, 50).map((entry) => (
                  <Button
                    key={entry.fullPath}
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => changePath(ensureBrowseDirectoryPath(entry.fullPath))}
                  >
                    {entry.name}
                  </Button>
                ))}
              </div>
              {folderQuery.error ? (
                <p role="status" className="text-sm text-destructive">
                  {folderQuery.error}
                </p>
              ) : null}
            </div>
          ) : null}
          <details className="space-y-2 rounded-md border p-2 text-sm">
            <summary className="cursor-pointer font-medium">
              <T>NotesMD CLI setup</T>
            </summary>
            <p>
              <T>
                Use the existing installation or follow the official instructions for this machine.
              </T>
            </p>
            <a
              className="underline underline-offset-2"
              href={`https://github.com/Yakitrak/notesmd-cli#${platform === "Win32" ? "windows" : "mac-and-linux"}`}
              target="_blank"
              rel="noreferrer"
            >
              <T>Official NotesMD CLI installation guide</T>
            </a>
            <p>
              <T>
                Fully quit Obsidian. In a terminal on the bot's machine, replace the example vault
                path and vault name with yours.
              </T>
            </p>
            <ol className="list-decimal space-y-1 ps-5">
              <li>
                <T>Register the vault if needed.</T>
                <code className="block break-words">{'notesmd-cli add-vault "<vault-path>"'}</code>
              </li>
              <li>
                <T>Create a disposable note.</T>
                <code className="block break-words">{`notesmd-cli create "${BOT_NOTESMD_TEST_NOTE}" --vault "<vault-name>" --content "${BOT_NOTESMD_TEST_CONTENT}"`}</code>
              </li>
              <li>
                <T>Check that NotesMD can read it.</T>
                <code className="block break-words">{`notesmd-cli print "${BOT_NOTESMD_TEST_NOTE}" --vault "<vault-name>"`}</code>
              </li>
            </ol>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canReadFiles || !path || (checkedPath === path && notesMd.isPending)}
              onClick={checkNotes}
            >{gt`Check NotesMD`}</Button>
            {checkedPath === path ? (
              <p className="text-xs text-muted-foreground" role="status">
                {notesMd.error ??
                  (notesMd.data ? m(notesMdMessages[notesMd.data.status]) : gt`Checking NotesMD…`)}
              </p>
            ) : null}
          </details>
        </div>
      ) : null}
    </section>
  );
}
