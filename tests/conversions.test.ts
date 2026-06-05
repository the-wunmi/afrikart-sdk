import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import type { AfrikartConfigInput } from "../src/config.ts";
import { QuoteExpiredError } from "../src/errors.ts";
import type { Quote } from "../src/types.ts";

function makeFetch(body: unknown) {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ success: true, data: body }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function client(fetchImpl: typeof fetch): AfrikartClient {
  const cfg: AfrikartConfigInput = { baseUrl: "https://x", secretKey: "s", publicKey: "p", webhookSecret: "w", fetch: fetchImpl };
  return new AfrikartClient(cfg);
}

const quote = (expireAt: string): Quote =>
  ({ reference: "q1", rate: 0.0005, expireAt }) as Quote;

const future = () => new Date(Date.now() + 60_000).toISOString();
const past = () => new Date(Date.now() - 1_000).toISOString();

describe("conversions.execute quote-freshness guard", () => {
  test("refuses an expired quote and never hits the network", async () => {
    const { fn, calls } = makeFetch({ id: "conv_1", status: "successful" });
    await expect(client(fn).conversions.execute({ quoteReference: "q1" }, { quote: quote(past()) })).rejects.toBeInstanceOf(QuoteExpiredError);
    expect(calls).toHaveLength(0);
  });

  test("treats an unparseable expiry as expired", async () => {
    const { fn } = makeFetch({ id: "conv_1", status: "successful" });
    await expect(client(fn).conversions.execute({ quoteReference: "q1" }, { quote: quote("not-a-date") })).rejects.toBeInstanceOf(QuoteExpiredError);
  });

  test("executes a fresh quote", async () => {
    const { fn, calls } = makeFetch({ id: "conv_1", status: "successful" });
    const conv = await client(fn).conversions.execute({ quoteReference: "q1" }, { quote: quote(future()) });
    expect(conv.id).toBe("conv_1");
    expect(calls).toHaveLength(1);
  });

  test("executes without a quote (no client-side guard)", async () => {
    const { fn, calls } = makeFetch({ id: "conv_1", status: "successful" });
    await client(fn).conversions.execute({ quoteReference: "q1" });
    expect(calls).toHaveLength(1);
  });
});
