import { createHmac, timingSafeEqual } from "node:crypto";

export type RawBody = string | Uint8Array | ArrayBuffer;

function toBuffer(body: RawBody): Buffer {
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(body);
}

export function computeSignature(rawBody: RawBody, secret: string): string {
  return createHmac("sha512", secret).update(toBuffer(rawBody)).digest("hex");
}

/** Verify `x-fincra-signature` in constant time. Never throws — returns false on bad input. */
export function verifyWebhookSignature(rawBody: RawBody, signature: string | null | undefined, secret: string): boolean {
  if (!signature || !secret) return false;

  const expected = Buffer.from(computeSignature(rawBody, secret), "hex");
  const provided = Buffer.from(signature.trim(), "hex");

  if (provided.length !== expected.length) {
    timingSafeEqual(expected, expected); // keep failure-path cost constant
    return false;
  }
  return timingSafeEqual(expected, provided);
}
