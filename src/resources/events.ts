import { Resource } from "./base.ts";

export interface WebhookEventLogEntry {
  id: string;
  event: string;
  delivered: boolean;
  payload: { event: string; data: unknown };
  signature: string;
  createdAt: string;
  target: string | null;
  httpStatus?: number;
  error?: string;
}

export interface EventsListResult {
  events: WebhookEventLogEntry[];
  meta: {
    total: number;
    webhookTargetUrl: string;
    webhookHeader: string;
    webhookAlgorithm: string;
    webhookSecretConfigured: boolean;
  };
}

export class EventsResource extends Resource {
  async list(query: { event?: string; limit?: number } = {}): Promise<EventsListResult> {
    const res = await this.http.request<WebhookEventLogEntry[]>({
      method: "GET",
      path: "/events",
      auth: "secret",
      query,
    });
    const raw = res.raw as { data?: WebhookEventLogEntry[]; meta?: EventsListResult["meta"] };
    return {
      events: raw.data ?? [],
      meta: raw.meta ?? {
        total: 0,
        webhookTargetUrl: "",
        webhookHeader: "x-fincra-signature",
        webhookAlgorithm: "HMAC-SHA512",
        webhookSecretConfigured: false,
      },
    };
  }

  async replay(eventId: string): Promise<unknown> {
    return (
      await this.http.request({
        method: "POST",
        path: `/simulate/webhooks/replay/${encodeURIComponent(eventId)}`,
        auth: "secret",
        idempotent: true,
      })
    ).raw;
  }
}
