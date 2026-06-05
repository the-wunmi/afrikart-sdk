import { AuthenticationError, ValidationError } from "../errors.ts";
import { type IdempotencyStore, InMemoryIdempotencyStore } from "../store.ts";
import { parseWebhookEvent, processOnce, type WebhookEvent } from "../webhooks/events.ts";
import { type RawBody, verifyWebhookSignature } from "../webhooks/verify.ts";

export type WebhookOutcome =
  | { ok: true; event: WebhookEvent; duplicate: boolean }
  | { ok: false; status: 400 | 401; error: string };

export class WebhooksResource {
  constructor(
    private readonly secret: string,
    private readonly store: IdempotencyStore = new InMemoryIdempotencyStore(),
  ) {}

  verify(rawBody: RawBody, signature: string | null | undefined): boolean {
    return verifyWebhookSignature(rawBody, signature, this.secret);
  }

  constructEvent<T extends WebhookEvent = WebhookEvent>(rawBody: string, signature: string | null | undefined): T {
    if (!this.verify(rawBody, signature)) {
      throw new AuthenticationError("Invalid webhook signature", { retryable: false });
    }
    const parsed = parseWebhookEvent(rawBody);
    if (!parsed.ok) {
      throw new ValidationError(parsed.error, { retryable: false });
    }
    return parsed.event as T;
  }

  async handle(
    rawBody: string,
    signature: string | null | undefined,
    onEvent?: (event: WebhookEvent) => void | Promise<void>,
  ): Promise<WebhookOutcome> {
    if (!this.verify(rawBody, signature)) return { ok: false, status: 401, error: "Invalid signature" };
    const parsed = parseWebhookEvent(rawBody);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    const result = await processOnce(signature as string, parsed.event, this.store, async (e) => {
      if (onEvent) await onEvent(e);
    });
    return { ok: true, event: parsed.event, duplicate: result.status === "duplicate" };
  }
}
