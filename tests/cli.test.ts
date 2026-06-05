import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import { buildTransactionTimeline, formatTimeline } from "../src/cli/commands.ts";
import type { AfrikartConfigInput } from "../src/config.ts";

function routedFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const fn = (async (url: string) => {
    const path = new URL(url).pathname;
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    const r = key ? routes[key]! : { status: 404, body: { success: false, error: "not found" } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return fn;
}

function client(fn: typeof fetch): AfrikartClient {
  const cfg: AfrikartConfigInput = { baseUrl: "https://x", secretKey: "s", publicKey: "p", webhookSecret: "w", fetch: fn };
  return new AfrikartClient(cfg);
}

describe("cli: buildTransactionTimeline", () => {
  test("assembles payout status + related webhooks for a known reference", async () => {
    const fn = routedFetch({
      "/disbursements/payouts/reference/payout_1": {
        body: { success: true, data: { reference: "payout_1", status: "successful", sourceCurrency: "NGN", amountCharged: 10050, recipient: { name: "Ada Lovelace" } } },
      },
      "/checkout/payments/": { status: 404, body: { success: false, error: "Payment not found" } },
      "/events": {
        body: {
          success: true,
          data: [
            { id: "e1", event: "payout.successful", delivered: true, createdAt: "2026-06-05T10:00:01Z", payload: { event: "payout.successful", data: { reference: "payout_1" } } },
            { id: "e2", event: "payout.successful", delivered: true, createdAt: "2026-06-05T10:00:02Z", payload: { event: "payout.successful", data: { reference: "other" } } },
          ],
          meta: {},
        },
      },
    });
    const t = await buildTransactionTimeline(client(fn), "payout_1");
    expect(t.found).toBe(true);
    expect(t.payout?.status).toBe("successful");
    expect(t.payment).toBeUndefined();
    expect(t.events.map((e) => e.event)).toEqual(["payout.successful"]);
    expect(formatTimeline(t)).toContain("Ada Lovelace");
  });

  test("reports not found when nothing references it", async () => {
    const fn = routedFetch({
      "/disbursements/payouts/reference/": { status: 404, body: { success: false, error: "Payout not found" } },
      "/checkout/payments/": { status: 404, body: { success: false, error: "Payment not found" } },
      "/events": { body: { success: true, data: [], meta: {} } },
    });
    const t = await buildTransactionTimeline(client(fn), "missing");
    expect(t.found).toBe(false);
    expect(formatTimeline(t)).toContain("No record found");
  });
});
