import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";

const BASE_URL = process.env.AFRIKART_BASE_URL ?? "http://localhost:4000";

async function reachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(750) });
    return res.ok;
  } catch {
    return false;
  }
}

const live = await reachable();
if (!live) console.log(`[e2e] no sandbox at ${BASE_URL} — skipping live tests`);

const client = new AfrikartClient({
  baseUrl: BASE_URL,
  secretKey: process.env.AFRIKART_SECRET_KEY ?? "sk_test_afrikart_secret",
  publicKey: process.env.AFRIKART_PUBLIC_KEY ?? "pk_test_afrikart_public",
  webhookSecret: process.env.AFRIKART_WEBHOOK_SECRET ?? "whsec_afrikart_secret",
});

const uniq = () => `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const gate = () => (live ? test : test.skip);

describe("e2e: collection -> verify -> payout", () => {
  let reference = "";

  gate()("tops up, collects, and settles a payment", async () => {
    await client.wallets.topup({ currency: "NGN", amount: 2_000_000 });
    reference = `order_${uniq()}`;
    const checkout = await client.checkout.initiate({
      amount: 250_000,
      currency: "NGN",
      reference,
      customer: { name: "Maya Okafor", email: "maya@example.com" },
    });
    expect(checkout.reference).toBe(reference);
    await client.simulate.settleCollection({ reference, status: "successful" });
    const payment = await client.checkout.get(reference);
    expect(payment.status).toBe("successful");
  });

  gate()("a reused idempotency key returns the same payout", async () => {
    const key = `e2e-payout:${uniq()}`;
    const input = {
      amount: 50_000,
      sourceCurrency: "NGN" as const,
      recipient: { name: "Ada Lovelace", accountNumber: "0123456789", bankCode: "058" },
    };
    const first = await client.payouts.create(input, { idempotencyKey: key });
    const second = await client.payouts.create(input, { idempotencyKey: key });
    expect(second.payout.reference).toBe(first.payout.reference);
    expect(second.replayed).toBe(true);
  });

  gate()("verify-before-payout blocks a name mismatch", async () => {
    const res = await client.payouts.createVerified(
      {
        amount: 10_000,
        sourceCurrency: "NGN",
        recipient: { name: "Wrong Name Entirely", accountNumber: "0123456789", bankCode: "058" },
      },
      { idempotencyKey: `e2e-mismatch:${uniq()}` },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("name_mismatch");
  });

  gate()("an account ending in 9 resolves to failed and restores funds", async () => {
    const before = (await client.wallets.list()).find((w) => w.currency === "NGN")!;
    const created = await client.payouts.create(
      { amount: 30_000, sourceCurrency: "NGN", recipient: { name: "Fatima Invalid", accountNumber: "0000000009", bankCode: "058" } },
      { idempotencyKey: `e2e-fail:${uniq()}` },
    );
    expect(created.payout.status).toBe("processing");

    let status = created.payout.status;
    for (let i = 0; i < 20 && status === "processing"; i++) {
      await new Promise((r) => setTimeout(r, 400));
      status = (await client.payouts.getByReference(created.payout.reference)).status;
    }
    expect(status).toBe("failed");

    const after = (await client.wallets.list()).find((w) => w.currency === "NGN")!;
    expect(after.availableBalance).toBeGreaterThanOrEqual(before.availableBalance - 1);
  });

  gate()("replaying an event is reported and doesn't error", async () => {
    const { events } = await client.events.list({ limit: 5 });
    expect(events.length).toBeGreaterThan(0);
    const result = await client.events.replay(events[0]!.id);
    expect(result).toBeTruthy();
  });
});
