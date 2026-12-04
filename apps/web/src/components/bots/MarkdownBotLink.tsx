import { useAtomValue } from "@effect/atom-react";
import { BotId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon } from "lucide-react";

import { botsListAtom } from "~/state/bots";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { useBotLinkClickHandlers } from "./botLinkClick";

/** The bot a `/bots/<id>` link names. The bot tools hand these links to the agent for chat. */
export function parseBotLinkHref(href: string): BotId | null {
  const match = /^\/bots\/([^/?#]+)\/?$/u.exec(href);
  if (match?.[1] === undefined) return null;
  try {
    return BotId.make(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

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
