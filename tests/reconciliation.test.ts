import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import { buildTransactionTimeline } from "../src/cli/commands.ts";
import type { AfrikartConfigInput } from "../src/config.ts";
import { IndeterminateError } from "../src/errors.ts";

function routedFetch(routes: Record<string, { status?: number; body: unknown }>) {
  return (async (url: string) => {
    const path = new URL(url).pathname;
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    const r = key ? routes[key]! : { status: 404, body: { success: false, error: "not found" } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

function client(fn: typeof fetch): AfrikartClient {
  const cfg: AfrikartConfigInput = { baseUrl: "https://x", secretKey: "s", publicKey: "p", webhookSecret: "w", fetch: fn };
  return new AfrikartClient(cfg);
}

describe("reconciling an indeterminate outcome", () => {
  test("an indeterminate error must not be concluded failed", () => {
    const err = new IndeterminateError("Request timed out: POST /disbursements/payouts/bank", { retryable: false });
    expect(err.isIndeterminate).toBe(true);
    expect(err.retryable).toBe(false);
  });

  test("querying the transaction reveals it actually succeeded", async () => {
    const fn = routedFetch({
      "/disbursements/payouts/reference/payout_1": {
        body: { success: true, data: { reference: "payout_1", status: "successful", sourceCurrency: "NGN", amountCharged: 10050, recipient: { name: "Ada Lovelace" } } },
      },
      "/checkout/payments/": { status: 404, body: { success: false, error: "Payment not found" } },
      "/events": {
        body: { success: true, data: [{ id: "e1", event: "payout.successful", delivered: true, createdAt: "2026-06-05T10:00:01Z", payload: { event: "payout.successful", data: { reference: "payout_1" } } }], meta: {} },
      },
    });
    const t = await buildTransactionTimeline(client(fn), "payout_1");
    expect(t.found).toBe(true);
    expect(t.payout?.status).toBe("successful");
    expect(t.events.map((e) => e.event)).toContain("payout.successful");
  });

  test("querying reveals a genuine failure to reconcile to", async () => {
    const fn = routedFetch({
      "/disbursements/payouts/reference/payout_2": {
        body: { success: true, data: { reference: "payout_2", status: "failed", recipient: { name: "Fatima Invalid" } } },
      },
      "/checkout/payments/": { status: 404, body: { success: false, error: "Payment not found" } },
      "/events": { body: { success: true, data: [], meta: {} } },
    });
    const t = await buildTransactionTimeline(client(fn), "payout_2");
    expect(t.payout?.status).toBe("failed");
  });
});
