import { WebhooksResource } from "./resources/webhooks.ts";
import type { IdempotencyStore } from "./store.ts";
import { eventReference, type WebhookEvent } from "./webhooks/events.ts";

export interface WebhookReceipt {
  status: "processed" | "duplicate" | "rejected";
  httpStatus: number;
  rawBody: string;
  signature: string | null;
  event?: WebhookEvent;
  reference?: string;
}

export interface WebhookHandlerOptions {
  secret: string;
  store?: IdempotencyStore;
  onReceipt?: (r: WebhookReceipt) => void | Promise<void>;
}

export function createWebhookHandler(opts: WebhookHandlerOptions): (request: Request) => Promise<Response> {
  const webhooks = new WebhooksResource(opts.secret, opts.store);
  return async (request) => {
    const rawBody = await request.text();
    const signature = request.headers.get("x-fincra-signature");
    const outcome = await webhooks.handle(rawBody, signature);
    const respond = (httpStatus: number, body: unknown) =>
      new Response(JSON.stringify(body), { status: httpStatus, headers: { "content-type": "application/json" } });

    if (!outcome.ok) {
      await opts.onReceipt?.({ status: "rejected", httpStatus: outcome.status, rawBody, signature });
      return respond(outcome.status, { success: false, error: outcome.error });
    }
    const status = outcome.duplicate ? "duplicate" : "processed";
    await opts.onReceipt?.({ status, httpStatus: 200, rawBody, signature, event: outcome.event, reference: eventReference(outcome.event) });
    return respond(200, { success: true, status });
  };
}
