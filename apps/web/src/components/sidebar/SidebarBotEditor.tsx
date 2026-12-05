import {
  resolveBrowserProfiles,
  type BotCreateInput,
  type BotUpdateInput,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";

import { useClientSettings } from "../../hooks/useSettings";
import {
  botConnectedAppsCatalogAtom,
  useCreateBot,
  useCreateBrowserProfileForBot,
} from "../../state/bots";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { BotEditorDialog } from "../bots/BotEditorDialog";
import { botProjectChoices } from "../bots/botProjectChoices";

export function SidebarBotEditor({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const router = useRouter();
  const createBot = useCreateBot();
  const createBrowserProfileForBot = useCreateBrowserProfileForBot();
  const browserProfiles = useClientSettings((settings) =>
    resolveBrowserProfiles(settings.browserProfiles),
  );
  const botConnectedAppsQuery = useEnvironmentQuery(
    primaryEnvironmentId === null ? null : botConnectedAppsCatalogAtom(primaryEnvironmentId),
  );
  const botConnectedApps = botConnectedAppsQuery.data?.apps ?? [];
  return (
    <BotEditorDialog
      browserProfiles={browserProfiles}
      connectedApps={botConnectedApps.map((app) => ({
        id: app.id,
        name: app.name,
        description: app.description,
        status: app.status,
      }))}
      mode="create"
      environmentId={primaryEnvironmentId ?? undefined}
      onClose={onClose}
      onCreateBrowserProfile={createBrowserProfileForBot}
      onSubmit={async (input: BotCreateInput | BotUpdateInput) => {
        if ("id" in input) return;
        const result = await createBot(input);
        if (result._tag === "Failure") {
          throw squashAtomCommandFailure(result);
        }
        if (result._tag !== "Success") return;
        const created = (result.value as { bot?: { id?: string } } | undefined)?.bot;
        if (created?.id !== undefined) {
          void router.navigate({ to: "/bots/$botId", params: { botId: created.id } });
        }
      }}
      open={open}
      projects={botProjectChoices(projects, primaryEnvironmentId)}
    />
  );
}
