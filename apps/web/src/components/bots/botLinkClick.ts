import { BotId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { MouseEvent } from "react";

import { isElectron } from "~/env";

type LinkClick = Pick<
  MouseEvent,
  "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented"
>;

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

/**
 * A modified or middle click on an in-app link asks the browser for a new tab or window. The
 * desktop app has neither and drops those requests, so there the bot opens in place instead.
 */
export function opensBotLinkInPlace(event: LinkClick, desktop: boolean): boolean {
  if (!desktop || event.defaultPrevented) return false;
  if (event.button === 1) return true;
  return event.button === 0 && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
}

/** Spread on a `/bots/$botId` link so every click that would open it on the web opens it on desktop. */
export function useBotLinkClickHandlers(botId: BotId | null) {
  const navigate = useNavigate();
  if (botId === null) return {};
  const openInPlace = (event: MouseEvent) => {
    if (!opensBotLinkInPlace(event, isElectron)) return;
    event.preventDefault();
    void navigate({ to: "/bots/$botId", params: { botId } });
  };
  return {
    onClick: openInPlace,
    onAuxClick: openInPlace,
    // Middle button: keeps autoscroll and Linux primary paste from starting under the click.
    onMouseDown: (event: MouseEvent) => {
      if (isElectron && event.button === 1) event.preventDefault();
    },
  };
}
