import type { RuntimeMode } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

export const BOT_RUNTIME_MODE_LABELS: Record<RuntimeMode, string | Msg> = {
  "approval-required": msg("Approval required"),
  "auto-accept-edits": msg("Auto-accept edits"),
  auto: msg({ context: "runtime mode" })`Auto`,
  "full-access": msg("Full access"),
};

export const BOT_RUNTIME_MODES = Object.keys(BOT_RUNTIME_MODE_LABELS) as RuntimeMode[];
