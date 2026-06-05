import { createHmac } from "node:crypto";

import { describe, expect, test } from "bun:test";

import { computeSignature, verifyWebhookSignature } from "../src/webhooks/verify.ts";

const GOLDEN_SECRET = "whsec_afrikart_secret";
const GOLDEN_SIG =
  "67f7f25157767469e9f78d83929843ffd266f1d7e72e38a08b9eb67fda64ee7106aa6e0be8069defac396cb6ccc3fe435645d3ceb419bf8422d0dbbf8044e465";

const rawBody = await Bun.file(new URL("./fixtures/golden-webhook.json", import.meta.url)).text();

describe("webhook signature verification", () => {
  test("accepts the real sandbox signature over the raw body", () => {
    expect(verifyWebhookSignature(rawBody, GOLDEN_SIG, GOLDEN_SECRET)).toBe(true);
  });

  test("computeSignature reproduces the sandbox signature exactly", () => {
    expect(computeSignature(rawBody, GOLDEN_SECRET)).toBe(GOLDEN_SIG);
  });

  test("rejects a tampered body (one byte changed)", () => {
    const tampered = rawBody.replace("25000", "99999");
    expect(verifyWebhookSignature(tampered, GOLDEN_SIG, GOLDEN_SECRET)).toBe(false);
  });

  test("verifies raw bytes, not a re-serialized form — fails if verification ever re-serializes", () => {
    const drifting = '{"event":"payout.successful", "data":{"amount":28.130}}';
    expect(JSON.stringify(JSON.parse(drifting))).not.toBe(drifting);
    const sig = createHmac("sha512", GOLDEN_SECRET).update(drifting).digest("hex");
    expect(verifyWebhookSignature(drifting, sig, GOLDEN_SECRET)).toBe(true);
    expect(verifyWebhookSignature(JSON.stringify(JSON.parse(drifting)), sig, GOLDEN_SECRET)).toBe(false);
  });

  test("rejects wrong secret", () => {
    expect(verifyWebhookSignature(rawBody, GOLDEN_SIG, "wrong_secret")).toBe(false);
  });

  test("rejects missing or empty signature without throwing", () => {
    expect(verifyWebhookSignature(rawBody, null, GOLDEN_SECRET)).toBe(false);
    expect(verifyWebhookSignature(rawBody, "", GOLDEN_SECRET)).toBe(false);
    expect(verifyWebhookSignature(rawBody, undefined, GOLDEN_SECRET)).toBe(false);
  });

  test("rejects non-hex / wrong-length signature without throwing", () => {
    expect(verifyWebhookSignature(rawBody, "not-a-hex-signature", GOLDEN_SECRET)).toBe(false);
    expect(verifyWebhookSignature(rawBody, "abc123", GOLDEN_SECRET)).toBe(false);
  });

  test("verifies Uint8Array bodies identically to strings", () => {
    const bytes = new TextEncoder().encode(rawBody);
    expect(verifyWebhookSignature(bytes, GOLDEN_SIG, GOLDEN_SECRET)).toBe(true);
  });
});
