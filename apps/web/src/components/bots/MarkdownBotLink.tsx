import { useAtomValue } from "@effect/atom-react";
import { BotId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon } from "lucide-react";

import { botsListAtom } from "~/state/bots";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { parseBotLinkHref, useBotLinkClickHandlers } from "./botLinkClick";

export { parseBotLinkHref } from "./botLinkClick";

/** A bot link in chat opens the bot in this window, like a thread link. */
export function MarkdownBotLink({ botId, written }: { botId: BotId; written: string }) {
  const gt = useGT();
  const bot = useAtomValue(botsListAtom).find((candidate) => candidate.id === botId);
  // An autolink's text is its own URL, which is no label.
  const label = written && parseBotLinkHref(written) === null ? written : null;
  const name = bot?.name ?? label ?? gt`Bot`;
  const clickHandlers = useBotLinkClickHandlers(botId);
  return (
    <ContextChip
      kind="mention"
      render={
        <Link
          {...clickHandlers}
          aria-label={gt`Bot, ${{ name }}`}
          params={{ botId }}
          to="/bots/$botId"
        />
      }
    >
      <BotIcon aria-hidden />
      <ContextChipLabel>{name}</ContextChipLabel>
    </ContextChip>
  );
}
