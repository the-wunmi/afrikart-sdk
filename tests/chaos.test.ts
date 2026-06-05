import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import { ProviderError } from "../src/errors.ts";

function chaosFetch(mode: { fail: boolean }) {
  const calls = { total: 0 };
  const fn = (async () => {
    calls.total += 1;
    return mode.fail
      ? new Response(JSON.stringify({ success: false, error: "down", errorType: "PROVIDER_ERROR" }), { status: 503, headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe("circuit breaker under provider chaos", () => {
  test("opens after the threshold, fast-fails without calling the provider, then recovers", async () => {
    let clock = 0;
    const mode = { fail: true };
    const { fn, calls } = chaosFetch(mode);
    const client = new AfrikartClient({
      baseUrl: "https://sandbox.example",
      secretKey: "s",
      publicKey: "p",
      webhookSecret: "w",
      fetch: fn,
      now: () => clock,
      retry: { maxRetries: 0, backoffBaseMs: 0, backoffCapMs: 0, circuitFailureThreshold: 3, circuitResetMs: 10_000 },
    });

    const transitions: string[] = [];
    client.on("circuit", (e) => transitions.push(`${e.from}->${e.to}`));

    for (let i = 0; i < 3; i++) {
      await expect(client.wallets.list()).rejects.toBeInstanceOf(ProviderError);
    }
    expect(transitions).toContain("closed->open");
    const callsAtTrip = calls.total;

    await expect(client.wallets.list()).rejects.toThrow(/Circuit breaker open/);
    expect(calls.total).toBe(callsAtTrip);

    clock += 10_001;
    mode.fail = false;
    await expect(client.wallets.list()).resolves.toEqual([]);
    expect(calls.total).toBe(callsAtTrip + 1);
    expect(transitions.some((t) => t.endsWith("->closed"))).toBe(true);
  });
});
