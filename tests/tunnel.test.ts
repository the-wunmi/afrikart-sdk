import { describe, expect, test } from "bun:test";

import { parseTunnelUrl } from "../src/cli/tunnel.ts";

describe("parseTunnelUrl", () => {
  test("extracts the address from the tcpip-forward event", () => {
    const line = '{"event": "tcpip-forward", "address": "31a4affeb4dba0.lhr.life", "type": "opened", "status": "success"}';
    expect(parseTunnelUrl(line)).toBe("https://31a4affeb4dba0.lhr.life");
  });

  test("is domain-agnostic — works for any future tunnel host", () => {
    expect(parseTunnelUrl('{"type": "opened", "address": "abc.some-new-domain.dev"}')).toBe("https://abc.some-new-domain.dev");
  });

  test("ignores non-forward lines (banner text, authn events)", () => {
    expect(parseTunnelUrl("To set up custom domains go to https://admin.localhost.run/")).toBeUndefined();
    expect(parseTunnelUrl('{"event": "authn", "address": "example.com"}')).toBeUndefined();
  });
});
