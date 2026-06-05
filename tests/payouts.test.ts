import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import type { AfrikartConfigInput } from "../src/config.ts";

function clientWith(accountName: string, resolved = true): AfrikartClient {
  const fn = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/identity/verify-account-number") {
      return Response.json({ success: true, data: { accountNumber: "0123456789", bankCode: "058", accountName, resolved } });
    }
    if (path === "/disbursements/payouts/bank") {
      return Response.json({ success: true, data: { reference: "payout_1", status: "processing" } });
    }
    return Response.json({ success: false, error: "not found" }, { status: 404 });
  }) as unknown as typeof fetch;
  const cfg: AfrikartConfigInput = { baseUrl: "https://x", secretKey: "s", publicKey: "p", webhookSecret: "w", fetch: fn };
  return new AfrikartClient(cfg);
}

const recipient = (name: string) => ({ amount: 1000, recipient: { name, accountNumber: "0123456789", bankCode: "058" } });
const key = { idempotencyKey: "k" };

describe("payouts.createVerified destination name matching (Levenshtein)", () => {
  test("pays when the bank name matches exactly", async () => {
    const r = await clientWith("Ada Lovelace").payouts.createVerified(recipient("Ada Lovelace"), key);
    expect(r.ok).toBe(true);
  });

  test("pays when the name is reordered (word order ignored)", async () => {
    const r = await clientWith("Lovelace Ada").payouts.createVerified(recipient("Ada Lovelace"), key);
    expect(r.ok).toBe(true);
  });

  test("pays through a minor typo", async () => {
    const r = await clientWith("Ada Lovelace").payouts.createVerified(recipient("Ada Lovalace"), key);
    expect(r.ok).toBe(true);
  });

  test("blocks a genuinely different name (safe outcome, no payout)", async () => {
    const r = await clientWith("Totally Different Person").payouts.createVerified(recipient("Ada Lovelace"), key);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("name_mismatch");
  });

  test("blocks when the account can't be resolved", async () => {
    const r = await clientWith("Ada Lovelace", false).payouts.createVerified(recipient("Ada Lovelace"), key);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("unresolved");
  });
});
