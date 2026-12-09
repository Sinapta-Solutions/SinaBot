import { MessageId, type OrchestrationV2Run, type RunId } from "@t3tools/contracts";

export const PROVIDER_STREAM_CONTINUATION_PROMPT =
  "The provider disconnected during your last turn. First reconcile the state you can observe, any pending side effects, and prior approvals. Check whether actions already took effect or are still running before repeating them, and request any approval still required. Then continue the original objective.";

export const providerStreamContinuationEffectId = (runId: RunId) =>
  `effect:provider-stream-continuation:${runId}`;

export const providerStreamContinuationMessageId = (runId: RunId) =>
  MessageId.make(`message:provider-stream-continuation:${runId}`);

export const isProviderStreamContinuation = (
  run: Pick<OrchestrationV2Run, "restartContinuationOfRunId" | "userMessageId">,
) =>
  run.restartContinuationOfRunId !== undefined &&
  run.userMessageId === providerStreamContinuationMessageId(run.restartContinuationOfRunId);
