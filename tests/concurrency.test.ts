import { describe, expect, test } from "bun:test";

import { InMemoryIdempotencyStore } from "../src/store.ts";
import { processOnce, type WebhookEvent } from "../src/webhooks/events.ts";

const evt: WebhookEvent = { event: "payout.successful", data: { reference: "p1" } } as WebhookEvent;

describe("webhook dedup under concurrent delivery", () => {
  test("20 concurrent duplicate deliveries run the handler exactly once", async () => {
    const store = new InMemoryIdempotencyStore();
    let inFlight = 0;
    let maxInFlight = 0;
    let handled = 0;

    const handler = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      handled += 1;
      inFlight -= 1;
    };

    const results = await Promise.all(
      Array.from({ length: 20 }, () => processOnce("same-signature", evt, store, handler)),
    );

    expect(handled).toBe(1);
    expect(maxInFlight).toBe(1);
    expect(results.filter((r) => r.status === "processed")).toHaveLength(1);
    expect(results.filter((r) => r.status === "duplicate")).toHaveLength(19);
  });

  test("distinct signatures all process concurrently", async () => {
    const store = new InMemoryIdempotencyStore();
    let handled = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_unused, i) => processOnce(`sig-${i}`, evt, store, async () => { handled += 1; })),
    );
    expect(handled).toBe(20);
    expect(results.every((r) => r.status === "processed")).toBe(true);
  });

  test("a failed handler releases its reservation so a redelivery can still process", async () => {
    const store = new InMemoryIdempotencyStore();
    let attempts = 0;
    const flaky = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("boom");
    };
    await expect(processOnce("sig", evt, store, flaky)).rejects.toThrow("boom");
    const retry = await processOnce("sig", evt, store, flaky);
    expect(retry.status).toBe("processed");
    expect(attempts).toBe(2);
  });
});
