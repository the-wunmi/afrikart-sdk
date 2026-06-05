// End-to-end demo against a sandbox. `bun run demo` / `bun run demo:failures`.
// Reads AFRIKART_BASE_URL + credentials from the env (see .env.example).

import { createClient } from "../src/index.ts";

const withFailures = process.argv.includes("--with-failures");
const client = createClient();
const uniq = () => `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

// A real app bridges these into metrics/tracing; the demo just prints them.
client
  .on("retry", (e) => console.log(`  ↻ retry ${e.method} ${e.path} (attempt ${e.attempt}, ${e.category}, +${e.delayMs}ms)`))
  .on("error", (e) => console.log(`  ✗ failed ${e.method} ${e.path} [${e.category}]`))
  .on("circuit", (e) => console.log(`  ⚡ circuit ${e.from} -> ${e.to}`));

function h(title: string) {
  console.log(`\n=== ${title} ===`);
}

async function main() {
  h("Top up NGN wallet");
  const wallet = await client.wallets.topup({ currency: "NGN", amount: 5_000_000 });
  console.log("available:", wallet.availableBalance);

  h("1. Collect payment (checkout)");
  const reference = `order_${uniq()}`;
  const checkout = await client.checkout.initiate({
    amount: 250_000,
    currency: "NGN",
    reference,
    customer: { name: "Maya Okafor", email: "maya@example.com" },
    metadata: { orderId: reference },
  });
  console.log("checkout reference:", checkout.reference, "status:", checkout.payment.status);

  h("2. Settle collection (emits webhook)");
  await client.simulate.settleCollection({ reference, status: "successful" });
  const settled = await client.checkout.get(reference);
  console.log("payment status:", settled.status, "amountReceived:", settled.amountReceived ?? settled.amount);

  h("3. Verify destination account");
  const resolution = await client.identity.verifyAccount({ accountNumber: "0123456789", bankCode: "058" });
  console.log("resolved:", resolution.resolved, "name:", resolution.accountName);

  h("4. Verified payout (happy path)");
  const idemKey = `vendor-settlement:${reference}`;
  const payoutResult = await client.payouts.createVerified(
    {
      amount: 100_000,
      sourceCurrency: "NGN",
      customerReference: reference,
      recipient: { name: "Ada Lovelace", accountNumber: "0123456789", bankCode: "058", email: "ada@example.com" },
    },
    { idempotencyKey: idemKey },
  );
  if (!payoutResult.ok) {
    console.log("payout BLOCKED:", payoutResult.reason);
  } else {
    console.log("payout ref:", payoutResult.payout.reference, "status:", payoutResult.payout.status, "replayed:", payoutResult.replayed);

    h("4b. Idempotent replay (same key)");
    const replay = await client.payouts.create(
      {
        amount: 100_000,
        sourceCurrency: "NGN",
        recipient: { name: "Ada Lovelace", accountNumber: "0123456789", bankCode: "058" },
      },
      { idempotencyKey: idemKey },
    );
    console.log("same reference?", replay.payout.reference === payoutResult.payout.reference, "replayed:", replay.replayed);
  }

  h("5. Name mismatch is blocked (safe outcome)");
  const mismatch = await client.payouts.createVerified(
    {
      amount: 10_000,
      sourceCurrency: "NGN",
      recipient: { name: "Totally Different Person", accountNumber: "0123456789", bankCode: "058" },
    },
    { idempotencyKey: `mismatch:${uniq()}` },
  );
  console.log("ok:", mismatch.ok, "reason:", mismatch.ok ? "-" : mismatch.reason);

  h("6. FX quote + freshness");
  const quote = await client.conversions.quote({ sourceCurrency: "NGN", destinationCurrency: "GBP", amount: 500_000 });
  console.log("quote:", quote.reference, "rate:", quote.rate, "ttl(ms):", Math.max(0, Date.parse(quote.expireAt) - Date.now()));

  if (withFailures) {
    h("7. Async payout failure (account ends in 9)");
    const failKey = `fail:${uniq()}`;
    const failing = await client.payouts.create(
      {
        amount: 20_000,
        sourceCurrency: "NGN",
        recipient: { name: "Fatima Invalid", accountNumber: "0000000009", bankCode: "058" },
      },
      { idempotencyKey: failKey },
    );
    console.log("initial status:", failing.payout.status, "— polling for resolution…");
    const resolved = await pollPayout(failing.payout.reference, (p) => p.status !== "processing", 8000);
    console.log("final status:", resolved?.status, "reason:", resolved?.reason);

    h("8. Chargeback");
    const cb = await client.simulate.chargeback({ paymentReference: reference });
    console.log("chargeback:", cb.id, "status:", cb.status, "deadline:", cb.deadline);
  }

  h("9. Webhook event log");
  const events = await client.events.list({ limit: 10 });
  console.log("recent events:", events.events.map((e) => e.event).join(", "));
  console.log("webhook target:", events.meta.webhookTargetUrl, "algo:", events.meta.webhookAlgorithm);

  console.log("\nDemo complete.");
}

async function pollPayout(reference: string, done: (p: { status: string }) => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const p = await client.payouts.getByReference(reference);
    if (done(p)) return p;
    await new Promise((r) => setTimeout(r, 500));
  }
  return client.payouts.getByReference(reference);
}

main().catch((err) => {
  console.error("\nDemo failed:");
  console.error(err instanceof Error ? err.toString() : err);
  if (err && typeof err === "object" && "toJSON" in err) {
    console.error(JSON.stringify((err as { toJSON(): unknown }).toJSON(), null, 2));
  }
  process.exit(1);
});
