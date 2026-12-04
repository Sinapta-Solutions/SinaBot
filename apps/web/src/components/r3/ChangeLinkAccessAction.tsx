import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { peerLinkEnvironment } from "~/state/peerLinks";
import { LinkEnvironmentDialog } from "../settings/LinkedEnvironmentsSettings";
import { Button } from "../ui/button";
import { DialogTrigger } from "../ui/dialog";

/**
 * Where a link's access changes: linking the same machine again renews the link with the
 * access picked, which is what a link below full access is told to do when it is refused.
 */
export function ChangeLinkAccessAction({
  environmentId,
  link,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  if (!canLink) return null;
  return (
    <LinkEnvironmentDialog
      environmentId={environmentId}
      open={open}
      onOpenChange={setOpen}
      // Opens at the link's own access, so linking without a look never lowers it.
      prefill={{ choice: link.environmentId, address: link.urls[0] ?? "", access: link.access }}
      trigger={
        <DialogTrigger
          render={
            <Button size="xs" variant="outline" disabled={disabled}>
              {gt`Change access`}
            </Button>
          }
        />
      }
    />
  );
}
