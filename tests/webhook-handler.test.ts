import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";

import { createWebhookHandler, type WebhookReceipt } from "../src/webhook-handler.ts";

const SECRET = "whsec_afrikart_secret";
const SIG = "67f7f25157767469e9f78d83929843ffd266f1d7e72e38a08b9eb67fda64ee7106aa6e0be8069defac396cb6ccc3fe435645d3ceb419bf8422d0dbbf8044e465";
const raw = await Bun.file(new URL("./fixtures/golden-webhook.json", import.meta.url)).text();
const req = (body: string, sig: string) =>
  new Request("http://x/webhooks/fincra", { method: "POST", headers: { "x-fincra-signature": sig }, body });

describe("createWebhookHandler (framework-agnostic WHATWG handler)", () => {
  const receipts: WebhookReceipt[] = [];
  const handler = createWebhookHandler({ secret: SECRET, onReceipt: (r) => void receipts.push(r) });

  test("processes a valid delivery and reports the receipt", async () => {
    const res = await handler(req(raw, SIG));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, status: "processed" });
    const r = receipts.at(-1);
    expect(r).toMatchObject({ status: "processed", reference: "golden_order_1" });
    expect(r?.event?.event).toBe("collection.successful");
  });

  test("dedupes a replay of the same signed delivery", async () => {
    expect(await (await handler(req(raw, SIG))).json()).toMatchObject({ status: "duplicate" });
  });

  test("rejects a tampered body that reuses a real signature with 401", async () => {
    expect((await handler(req(raw.replace("25000", "99999"), SIG))).status).toBe(401);
  });

  test("rejects a validly-signed but structurally-invalid envelope with 400", async () => {
    const bad = JSON.stringify({ not_event: "x" });
    const badSig = createHmac("sha512", SECRET).update(bad).digest("hex");
    expect((await handler(req(bad, badSig))).status).toBe(400);
  });
});

describe("onReceipt carries the event, raw body, and signature (for forwarding)", () => {
  test("a processed delivery includes the parsed event, raw body, and signature", async () => {
    const receipts: WebhookReceipt[] = [];
    const handler = createWebhookHandler({ secret: SECRET, onReceipt: (r) => void receipts.push(r) });
    await handler(req(raw, SIG));
    const r = receipts.at(-1)!;
    expect(r.status).toBe("processed");
    expect(r.event?.event).toBe("collection.successful");
    expect(r.rawBody).toBe(raw);
    expect(r.signature).toBe(SIG);
  });

  test("a replay reports duplicate, so a consumer can skip forwarding it", async () => {
    const receipts: WebhookReceipt[] = [];
    const handler = createWebhookHandler({ secret: SECRET, onReceipt: (r) => void receipts.push(r) });
    await handler(req(raw, SIG));
    await handler(req(raw, SIG));
    expect(receipts.map((r) => r.status)).toEqual(["processed", "duplicate"]);
  });

  test("a rejected delivery still reports the raw body and signature, with no event", async () => {
    const receipts: WebhookReceipt[] = [];
    const handler = createWebhookHandler({ secret: SECRET, onReceipt: (r) => void receipts.push(r) });
    await handler(req(raw.replace("25000", "99999"), SIG));
    const r = receipts.at(-1)!;
    expect(r.status).toBe("rejected");
    expect(r.event).toBeUndefined();
    expect(r.signature).toBe(SIG);
  });
});
