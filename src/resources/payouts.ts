import { z } from "zod";

import { NotFoundError } from "../errors.ts";
import type { HttpClient } from "../http.ts";
import type { AccountResolution, Payout, PayoutStatus } from "../types.ts";
import { validateInput } from "../validation.ts";
import { Resource } from "./base.ts";
import type { IdentityResource } from "./identity.ts";

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr.push(Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost));
    }
    prev = curr;
  }
  return prev[b.length]!;
}

function nameSimilarity(intent: string, resolved: string): number {
  const norm = (s: string) =>
    s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
  const a = norm(intent);
  const b = norm(resolved);
  if (!a || !b) return 0;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

export const recipientSchema = z.object({
  name: z.string().min(1, "recipient.name is required"),
  accountNumber: z.string().min(1, "recipient.accountNumber is required"),
  bankCode: z.string().min(1, "recipient.bankCode is required"),
  email: z.email().optional(),
});

export const payoutInputSchema = z.object({
  amount: z.number().positive("amount must be greater than 0"),
  sourceCurrency: z.string().optional(),
  destinationCurrency: z.string().optional(),
  customerReference: z.string().optional(),
  narration: z.string().optional(),
  quoteReference: z.string().optional(),
  recipient: recipientSchema,
});

const payoutSchema = z.looseObject({
  reference: z.string(),
  status: z.string(),
});

export type Recipient = z.infer<typeof recipientSchema>;
export type PayoutInput = z.infer<typeof payoutInputSchema>;

export const idempotentOptionsSchema = z.object({
  idempotencyKey: z.string().trim().min(1, "idempotencyKey is required (non-empty)"),
});
export type IdempotentOptions = z.infer<typeof idempotentOptionsSchema>;

export const verifiedPayoutOptionsSchema = idempotentOptionsSchema.extend({
  nameMatchThreshold: z.number().min(0).max(1).optional(),
});
export type VerifiedPayoutOptions = z.infer<typeof verifiedPayoutOptionsSchema>;

export type VerifiedPayoutResult =
  | { ok: true; payout: Payout; replayed: boolean; resolution: AccountResolution }
  | { ok: false; reason: "unresolved" | "name_mismatch"; resolution: AccountResolution | null; matchScore?: number };

export class PayoutsResource extends Resource {
  constructor(
    http: HttpClient,
    private readonly identity: IdentityResource,
  ) {
    super(http);
  }

  async create(input: PayoutInput, opts: IdempotentOptions): Promise<{ payout: Payout; replayed: boolean }> {
    const path = "/disbursements/payouts/bank";
    const { idempotencyKey } = validateInput(idempotentOptionsSchema, opts, { method: "POST", path });
    const body = validateInput(payoutInputSchema, input, { method: "POST", path });
    const res = await this.http.request<Payout>({
      method: "POST",
      path,
      auth: "secret",
      body,
      responseSchema: payoutSchema,
      idempotencyKey,
    });
    return { payout: res.data, replayed: res.status === 200 };
  }

  async createVerified(input: PayoutInput, opts: VerifiedPayoutOptions): Promise<VerifiedPayoutResult> {
    const validated = validateInput(verifiedPayoutOptionsSchema, opts, { method: "POST", path: "/disbursements/payouts/bank" });

    let resolution: AccountResolution;
    try {
      resolution = await this.identity.verifyAccount({
        accountNumber: input.recipient.accountNumber,
        bankCode: input.recipient.bankCode,
      });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return { ok: false, reason: "unresolved", resolution: null };
      }
      throw err;
    }

    if (!resolution.resolved) {
      return { ok: false, reason: "unresolved", resolution };
    }

    const score = nameSimilarity(input.recipient.name, resolution.accountName);
    if (score < (validated.nameMatchThreshold ?? 0.8)) {
      return { ok: false, reason: "name_mismatch", resolution, matchScore: score };
    }

    const { payout, replayed } = await this.create(input, validated);
    return { ok: true, payout, replayed, resolution };
  }

  async getByReference(reference: string): Promise<Payout> {
    return (
      await this.http.request<Payout>({
        method: "GET",
        path: `/disbursements/payouts/reference/${encodeURIComponent(reference)}`,
        auth: "secret",
        responseSchema: payoutSchema,
      })
    ).data;
  }

  async list(query: { status?: PayoutStatus } = {}): Promise<{ results: Payout[]; total: number }> {
    return (
      await this.http.request<{ results: Payout[]; total: number }>({
        method: "GET",
        path: "/disbursements/payouts",
        auth: "secret",
        query,
      })
    ).data;
  }
}
