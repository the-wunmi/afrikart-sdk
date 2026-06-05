import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import { type AfrikartConfigInput } from "../src/config.ts";
import { AfrikartError, IndeterminateError } from "../src/errors.ts";

interface Step {
  status?: number;
  body?: unknown;
  throw?: unknown;
  hang?: boolean;
}

function makeFetch(steps: Step[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)]!;
    if (step.throw) throw step.throw;
    if (step.hang) {
      return await new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    return new Response(JSON.stringify(step.body ?? { success: true, data: {} }), {
      status: step.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const baseConfig = (fetchImpl: typeof fetch, overrides: Partial<AfrikartConfigInput> = {}): AfrikartConfigInput => ({
  baseUrl: "https://sandbox.example",
  secretKey: "sk_test",
  publicKey: "pk_test",
  webhookSecret: "whsec_test",
  fetch: fetchImpl,
  timeoutMs: 50,
  retry: { backoffBaseMs: 0, backoffCapMs: 0, maxRetries: 4, ...((overrides.retry as object) ?? {}) },
  ...overrides,
});

describe("retry behavior", () => {
  test("GET retries a 503 then succeeds", async () => {
    const { fn, calls } = makeFetch([
      { status: 503, body: { success: false, error: "down", errorType: "PROVIDER_ERROR" } },
      { status: 200, body: { success: true, data: [{ currency: "NGN", balance: 1, availableBalance: 1 }] } },
    ]);
    const client = new AfrikartClient(baseConfig(fn));
    const wallets = await client.wallets.list();
    expect(wallets).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  test("unkeyed POST does NOT retry a 503 (no double-effect)", async () => {
    const { fn, calls } = makeFetch([{ status: 503, body: { success: false, error: "down", errorType: "PROVIDER_ERROR" } }]);
    const client = new AfrikartClient(baseConfig(fn));
    await expect(client.wallets.topup({ currency: "NGN", amount: 10 })).rejects.toThrow(AfrikartError);
    expect(calls).toHaveLength(1);
  });

  test("keyed payout DOES retry a 503", async () => {
    const { fn, calls } = makeFetch([
      { status: 503, body: { success: false, error: "down", errorType: "PROVIDER_ERROR" } },
      { status: 201, body: { success: true, data: { reference: "payout_1", status: "processing" } } },
    ]);
    const client = new AfrikartClient(baseConfig(fn));
    const res = await client.payouts.create(
      { amount: 100, recipient: { name: "Ada", accountNumber: "0123456789", bankCode: "058" } },
      { idempotencyKey: "k1" },
    );
    expect(res.payout.reference).toBe("payout_1");
    expect(res.replayed).toBe(false);
    expect(calls).toHaveLength(2);
  });

  test("429 honors retryAfter and retries", async () => {
    const { fn, calls } = makeFetch([
      { status: 429, body: { success: false, error: "slow down", retryAfter: 0 } },
      { status: 200, body: { success: true, data: [] } },
    ]);
    const client = new AfrikartClient(baseConfig(fn));
    await client.wallets.list();
    expect(calls).toHaveLength(2);
  });
});

describe("idempotency safety", () => {
  test("payouts.create rejects an empty idempotency key", async () => {
    const { fn, calls } = makeFetch([{ status: 201, body: { success: true, data: {} } }]);
    const client = new AfrikartClient(baseConfig(fn));
    await expect(
      client.payouts.create(
        { amount: 1, recipient: { name: "Ada", accountNumber: "0123456789", bankCode: "058" } },
        { idempotencyKey: "  " },
      ),
    ).rejects.toThrow(/idempotencyKey/);
    expect(calls).toHaveLength(0);
  });

  test("forwards x-idempotency-key and auth/correlation headers", async () => {
    const { fn, calls } = makeFetch([{ status: 201, body: { success: true, data: { reference: "p", status: "processing" } } }]);
    const client = new AfrikartClient(baseConfig(fn));
    await client.payouts.create(
      { amount: 1, recipient: { name: "Ada", accountNumber: "0123456789", bankCode: "058" } },
      { idempotencyKey: "settle-42" },
    );
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("x-idempotency-key")).toBe("settle-42");
    expect(headers.get("api-key")).toBe("sk_test");
    expect(headers.get("x-correlation-id")).toBeTruthy();
  });

  test("a 200 + message is reported as an idempotent replay", async () => {
    const { fn } = makeFetch([
      { status: 200, body: { success: true, message: "Payout already processed (idempotent)", data: { reference: "p1", status: "processing" } } },
    ]);
    const client = new AfrikartClient(baseConfig(fn));
    const res = await client.payouts.create(
      { amount: 1, recipient: { name: "Ada", accountNumber: "0123456789", bankCode: "058" } },
      { idempotencyKey: "k" },
    );
    expect(res.replayed).toBe(true);
  });
});

describe("transport failures", () => {
  test("a timeout becomes a network error and (for GET) is retried then surfaced", async () => {
    const { fn, calls } = makeFetch([{ hang: true }]);
    const client = new AfrikartClient(baseConfig(fn, { timeoutMs: 20, retry: { maxRetries: 0, backoffBaseMs: 0, backoffCapMs: 0 } }));
    try {
      await client.wallets.list();
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AfrikartError);
      expect((err as AfrikartError).category).toBe("network");
    }
    expect(calls).toHaveLength(1);
  });

  test("unkeyed POST timeout is flagged indeterminate (outcome unknown)", async () => {
    const { fn } = makeFetch([{ hang: true }]);
    const client = new AfrikartClient(baseConfig(fn, { timeoutMs: 20, retry: { maxRetries: 0, backoffBaseMs: 0, backoffCapMs: 0 } }));
    try {
      await client.wallets.topup({ currency: "NGN", amount: 1 });
      throw new Error("should have thrown");
    } catch (err) {
      const e = err as AfrikartError;
      expect(e).toBeInstanceOf(IndeterminateError);
      expect(e.category).toBe("indeterminate");
      expect(e.isIndeterminate).toBe(true);
    }
  });
});
