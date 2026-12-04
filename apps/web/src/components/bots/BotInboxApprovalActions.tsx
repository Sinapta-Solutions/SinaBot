import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  PUSH_HOOKS_APPROVAL_QUESTION,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type BotInboxItem,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ApprovalText } from "../chat/ApprovalText";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { Badge } from "../ui/badge";

const APPROVAL_KIND_LABEL = {
  command: msg("Command approval"),
  "file-change": msg("File change approval"),
  "file-read": msg("File read approval"),
  permission: msg("App permission approval"),
  "mcp-elicitation": msg("App access approval"),
} satisfies Record<ThreadPendingApproval["requestKind"], string>;

/**
 * Answers a bot inbox approval with the same command the thread's composer sends. The live
 * request comes from the thread itself, so its options and whether it can still be answered
 * match what the thread shows; an inbox item the thread no longer holds offers no controls.
 */
export function BotInboxApprovalActions({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: BotInboxItem;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const requests = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(scopeThreadRef(environmentId, item.threadId)),
  );
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approval = requests?.approvals.find(
    (candidate) => candidate.requestId === item.runtimeRequestId,
  );
  if (approval === undefined) return null;
  const live = approval.responseCapability === "live";
  return (
    <div className="mt-1.5 space-y-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Badge size="sm" variant="outline">
          {messages(APPROVAL_KIND_LABEL[approval.requestKind])}
        </Badge>
        {approval.appName ? <span className="truncate">{approval.appName}</span> : null}
      </div>
      <div className="max-h-24 overflow-y-auto text-xs">
        {approval.pushHooks ? (
          <p>{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
        ) : (
          <ApprovalText
            text={approval.detail || messages(APPROVAL_KIND_LABEL[approval.requestKind])}
          />
        )}
      </div>
      {live ? null : (
        <p className="text-xs text-warning">
          <T>Provider process is gone. Open the thread to interrupt or restart it.</T>
        </p>
      )}
      <div className="flex flex-wrap gap-2 text-xs">
        <ComposerPendingApprovalActions
          presentation="inline"
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={live}
          disabled={!canOperate}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canOperate || responding) return;
            setResponding(true);
            setError(null);
            const result = await respond({
              environmentId,
              input: { threadId: item.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error
                  ? failure.message
                  : gt`Failed to submit approval decision.`,
              );
            }
            setResponding(false);
            return result;
          }}
        />
      </div>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
