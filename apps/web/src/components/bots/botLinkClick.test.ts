import { describe, expect, it } from "vite-plus/test";

import { opensBotLinkInPlace } from "./botLinkClick";

const click = (
  overrides: Partial<Parameters<typeof opensBotLinkInPlace>[0]> = {},
): Parameters<typeof opensBotLinkInPlace>[0] => ({
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  ...overrides,
});

describe("opensBotLinkInPlace", () => {
  it("opens modified and middle clicks in place on desktop", () => {
    expect(opensBotLinkInPlace(click({ metaKey: true }), true)).toBe(true);
    expect(opensBotLinkInPlace(click({ ctrlKey: true }), true)).toBe(true);
    expect(opensBotLinkInPlace(click({ shiftKey: true }), true)).toBe(true);
    expect(opensBotLinkInPlace(click({ button: 1 }), true)).toBe(true);
  });

  it("leaves plain clicks to the router link", () => {
    expect(opensBotLinkInPlace(click(), true)).toBe(false);
  });

  it("leaves the right button and handled clicks alone", () => {
    expect(opensBotLinkInPlace(click({ button: 2 }), true)).toBe(false);
    expect(opensBotLinkInPlace(click({ metaKey: true, defaultPrevented: true }), true)).toBe(false);
  });

  it("keeps the browser's new tab on the web", () => {
    expect(opensBotLinkInPlace(click({ metaKey: true }), false)).toBe(false);
    expect(opensBotLinkInPlace(click({ button: 1 }), false)).toBe(false);
  });
});
