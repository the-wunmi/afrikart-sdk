import type { AfrikartClient } from "../client.ts";
import { NotFoundError } from "../errors.ts";
import type { Payment, Payout } from "../types.ts";

export interface TransactionTimeline {
  reference: string;
  found: boolean;
  payout?: Payout;
  payment?: Payment;
  events: Array<{ event: string; at: string; delivered: boolean }>;
}

const orNotFound = async <T>(p: Promise<T>): Promise<T | undefined> => {
  try {
    return await p;
  } catch (err) {
    if (err instanceof NotFoundError) return undefined;
    throw err;
  }
};

export async function buildTransactionTimeline(client: AfrikartClient, reference: string): Promise<TransactionTimeline> {
  const [payout, payment, { events }] = await Promise.all([
    orNotFound(client.payouts.getByReference(reference)),
    orNotFound(client.checkout.get(reference)),
    client.events.list({ limit: 200 }),
  ]);

  const related = events
    .filter((e) => {
      const d = (e.payload?.data ?? {}) as Record<string, unknown>;
      const ref = d.reference ?? d.paymentReference ?? d.customerReference ?? d.id;
      return ref === reference;
    })
    .map((e) => ({ event: e.event, at: e.createdAt, delivered: e.delivered }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return { reference, found: Boolean(payout || payment || related.length), payout, payment, events: related };
}

export function formatTimeline(t: TransactionTimeline): string {
  if (!t.found) return `No record found for ${t.reference}.`;
  const lines: string[] = [`Transaction ${t.reference}`];
  if (t.payout) lines.push(`  payout:  ${t.payout.status}  (${t.payout.sourceCurrency} ${t.payout.amountCharged} -> ${t.payout.recipient.name})`);
  if (t.payment) lines.push(`  payment: ${t.payment.status}  (${t.payment.currency} ${t.payment.amount})`);
  if (t.events.length) {
    lines.push("  webhooks:");
    for (const e of t.events) lines.push(`    ${e.at}  ${e.event}${e.delivered ? "" : "  (delivery failed)"}`);
  }
  return lines.join("\n");
}
