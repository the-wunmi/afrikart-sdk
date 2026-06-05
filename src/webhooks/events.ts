import { z } from "zod";

import type { IdempotencyStore } from "../store.ts";
import type { Chargeback, Conversion, Payment, Payout } from "../types.ts";

export const webhookEnvelopeSchema = z.looseObject({
  event: z.string().min(1),
  data: z.unknown(),
});

export interface CollectionSummary {
  id: string;
  amountReceived: number;
  amountCredited: number;
  currency: string;
  fee: number;
  vat: number;
  paymentStatus: string;
  paymentSource: string;
  customer: { name: string; email: string };
  feeBearer: string;
  reference: string;
  createdAt: string;
  updatedAt: string;
  metadata?: Record<string, unknown>;
  settlementDestination: string;
}

export type WebhookEvent =
  | { event: "collection.successful"; data: CollectionSummary }
  | { event: "collection.failed"; data: CollectionSummary }
  | { event: "charge.successful"; data: Payment }
  | { event: "charge.failed"; data: Payment }
  | { event: "payout.successful"; data: Payout }
  | { event: "payout.failed"; data: Payout }
  | { event: "virtualaccount.approved"; data: unknown }
  | { event: "conversion.successful"; data: Conversion }
  | { event: "chargeback.created"; data: Chargeback }
  | { event: string; data: unknown };

export function parseWebhookEvent(
  raw: string,
): { ok: true; event: WebhookEvent } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Malformed JSON body" };
  }
  const result = webhookEnvelopeSchema.safeParse(json);
  if (!result.success) {
    return { ok: false, error: "Webhook envelope failed validation (missing/!string event)" };
  }
  return { ok: true, event: result.data as WebhookEvent };
}

export function eventReference(evt: WebhookEvent): string | undefined {
  const data = evt.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return undefined;
  return (
    (data.reference as string | undefined) ??
    (data.paymentReference as string | undefined) ??
    (data.customerReference as string | undefined) ??
    (data.id as string | undefined)
  );
}

export interface ProcessResult {
  status: "processed" | "duplicate";
  dedupeKey: string;
  event: WebhookEvent;
}

export async function processOnce(
  signature: string,
  event: WebhookEvent,
  store: IdempotencyStore,
  handler: (event: WebhookEvent) => void | Promise<void>,
): Promise<ProcessResult> {
  const dedupeKey = signature;
  if (!(await store.reserve(dedupeKey))) {
    return { status: "duplicate", dedupeKey, event };
  }
  try {
    await handler(event);
  } catch (err) {
    await store.release(dedupeKey);
    throw err;
  }
  return { status: "processed", dedupeKey, event };
}
