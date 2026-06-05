import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import type { AfrikartConfigInput } from "../src/config.ts";
import { AfrikartError } from "../src/errors.ts";
import { parseWebhookEvent } from "../src/webhooks/events.ts";

function makeFetch(steps: Array<{ status?: number; body?: unknown }>) {
  const calls: unknown[] = [];
  const fn = (async (_url: string, init: RequestInit = {}) => {
    calls.push(init);
    const step = steps[Math.min(calls.length - 1, steps.length - 1)] ?? { status: 200, body: { success: true, data: {} } };
    return new Response(JSON.stringify(step.body ?? { success: true, data: {} }), {
      status: step.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function client(fetchImpl: typeof fetch, overrides: Partial<AfrikartConfigInput> = {}): AfrikartClient {
  return new AfrikartClient({
    baseUrl: "https://sandbox.example",
    secretKey: "sk",
    publicKey: "pk",
    webhookSecret: "wh",
    fetch: fetchImpl,
    retry: { backoffBaseMs: 0, backoffCapMs: 0, maxRetries: 0 },
    ...overrides,
  });
}

const validRecipient = { name: "Ada Lovelace", accountNumber: "0123456789", bankCode: "058" };

describe("input validation (runtime, before any network call)", () => {
  test("rejects a non-positive payout amount and never hits the network", async () => {
    const { fn, calls } = makeFetch([{ status: 201, body: { success: true, data: { reference: "p", status: "processing" } } }]);
    const c = client(fn);
    await expect(
      c.payouts.create({ amount: 0, recipient: validRecipient }, { idempotencyKey: "k1" }),
    ).rejects.toMatchObject({ category: "validation" });
    expect(calls).toHaveLength(0);
  });

  test("rejects a payout with a missing recipient field", async () => {
    const { fn, calls } = makeFetch([{}]);
    const c = client(fn);
    await expect(
      // @ts-expect-error
      c.payouts.create({ amount: 100, recipient: { name: "Ada", accountNumber: "0123456789" } }, { idempotencyKey: "k" }),
    ).rejects.toThrow(AfrikartError);
    expect(calls).toHaveLength(0);
  });

  test("rejects checkout with an invalid email", async () => {
    const { fn, calls } = makeFetch([{}]);
    const c = client(fn);
    await expect(
      c.checkout.initiate({ amount: 100, customer: { name: "Maya", email: "not-an-email" } }),
    ).rejects.toMatchObject({ category: "validation" });
    expect(calls).toHaveLength(0);
  });

  test("rejects a negative wallet topup", async () => {
    const { fn } = makeFetch([{}]);
    const c = client(fn);
    await expect(c.wallets.topup({ currency: "NGN", amount: -5 })).rejects.toMatchObject({ category: "validation" });
  });

  test("a JS caller passing a string amount is caught (types are erased at runtime)", async () => {
    const { fn, calls } = makeFetch([{}]);
    const c = client(fn);
    await expect(
      // @ts-expect-error
      c.payouts.create({ amount: "100", recipient: validRecipient }, { idempotencyKey: "k" }),
    ).rejects.toMatchObject({ category: "validation" });
    expect(calls).toHaveLength(0);
  });
});

describe("response validation (contract-drift guard)", () => {
  test("a payout response missing `status` is rejected as invalid_response", async () => {
    const { fn } = makeFetch([{ status: 201, body: { success: true, data: { reference: "p1" } } }]);
    const c = client(fn);
    await expect(
      c.payouts.create({ amount: 100, recipient: validRecipient }, { idempotencyKey: "k" }),
    ).rejects.toMatchObject({ category: "invalid_response" });
  });

  test("a well-formed payout response passes", async () => {
    const { fn } = makeFetch([{ status: 201, body: { success: true, data: { reference: "p1", status: "processing" } } }]);
    const c = client(fn);
    const res = await c.payouts.create({ amount: 100, recipient: validRecipient }, { idempotencyKey: "k" });
    expect(res.payout.reference).toBe("p1");
  });
});

describe("webhook envelope parsing", () => {
  test("accepts a valid envelope", () => {
    const r = parseWebhookEvent(JSON.stringify({ event: "payout.successful", data: { reference: "p1" } }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.event.event).toBe("payout.successful");
  });

  test("rejects malformed JSON", () => {
    const r = parseWebhookEvent("{not json");
    expect(r.ok).toBe(false);
  });

  test("rejects an envelope without a string event", () => {
    expect(parseWebhookEvent(JSON.stringify({ data: {} })).ok).toBe(false);
    expect(parseWebhookEvent(JSON.stringify({ event: 123, data: {} })).ok).toBe(false);
  });
});
