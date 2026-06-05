import { describe, expect, test } from "bun:test";

import { InMemoryIdempotencyStore } from "../src/store.ts";
import { processOnce, eventReference, type WebhookEvent } from "../src/webhooks/events.ts";

describe("idempotent event processing", () => {
  const evt: WebhookEvent = { event: "payout.successful", data: { reference: "payout_1", status: "successful" } } as WebhookEvent;

  test("processes once, skips duplicates", async () => {
    const seen = new InMemoryIdempotencyStore();
    let handled = 0;
    const first = await processOnce("sig-abc", evt, seen, () => { handled++; });
    const second = await processOnce("sig-abc", evt, seen, () => { handled++; });
    expect(first.status).toBe("processed");
    expect(second.status).toBe("duplicate");
    expect(handled).toBe(1);
  });

  test("a thrown handler is NOT marked seen (so a redelivery can retry)", async () => {
    const seen = new InMemoryIdempotencyStore();
    let attempts = 0;
    const flaky = () => {
      attempts++;
      if (attempts === 1) throw new Error("boom");
    };
    await expect(processOnce("sig-x", evt, seen, flaky)).rejects.toThrow("boom");
    const retry = await processOnce("sig-x", evt, seen, flaky);
    expect(retry.status).toBe("processed");
    expect(attempts).toBe(2);
  });

  test("eventReference extracts a business key", () => {
    expect(eventReference(evt)).toBe("payout_1");
  });
});

describe("IdempotencyStore (in-memory)", () => {
  test("reserve is atomic compare-and-set; release allows re-reserve", () => {
    const store = new InMemoryIdempotencyStore();
    expect(store.reserve("k")).toBe(true);
    expect(store.reserve("k")).toBe(false);
    store.release("k");
    expect(store.reserve("k")).toBe(true);
  });
});
