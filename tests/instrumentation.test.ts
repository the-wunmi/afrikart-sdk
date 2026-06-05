import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import type { AfrikartConfigInput } from "../src/config.ts";
import type { CircuitStateChangeEvent, ErrorEvent, ResponseEvent, RetryEvent } from "../src/instrumentation.ts";

function makeFetch(steps: Array<{ status?: number; body?: unknown }>) {
  let i = 0;
  return (async () => {
    const step = steps[Math.min(i++, steps.length - 1)]!;
    return new Response(JSON.stringify(step.body ?? { success: true, data: {} }), {
      status: step.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function baseConfig(fetchImpl: typeof fetch, overrides: Partial<AfrikartConfigInput> = {}): AfrikartConfigInput {
  return {
    baseUrl: "https://sandbox.example",
    secretKey: "sk",
    publicKey: "pk",
    webhookSecret: "wh",
    fetch: fetchImpl,
    retry: { backoffBaseMs: 0, backoffCapMs: 0, maxRetries: 4, ...((overrides.retry as object) ?? {}) },
    ...overrides,
  };
}

const ok = { status: 200, body: { success: true, data: [] } };
const down = { status: 503, body: { success: false, error: "down", errorType: "PROVIDER_ERROR" } };

describe("event emitter observability", () => {
  test("emits request + response on success with timing and attempts", async () => {
    const responses: ResponseEvent[] = [];
    let requests = 0;
    const client = new AfrikartClient(baseConfig(makeFetch([ok])))
      .on("request", () => requests++)
      .on("response", (e) => responses.push(e));
    await client.wallets.list();
    expect(requests).toBe(1);
    expect(responses).toHaveLength(1);
    expect(responses[0]!.attempts).toBe(1);
    expect(responses[0]!.status).toBe(200);
  });

  test("emits retry per retry and a final error", async () => {
    const retries: RetryEvent[] = [];
    const errors: ErrorEvent[] = [];
    const client = new AfrikartClient(baseConfig(makeFetch([down]), { retry: { maxRetries: 2, backoffBaseMs: 0, backoffCapMs: 0 } }))
      .on("retry", (e) => retries.push(e))
      .on("error", (e) => errors.push(e));
    await expect(client.wallets.list()).rejects.toThrow();
    expect(retries.length).toBe(2);
    expect(retries[0]!.category).toBe("provider_error");
    expect(errors).toHaveLength(1);
    expect(errors[0]!.category).toBe("provider_error");
    expect(errors[0]!.attempts).toBe(3);
  });

  test("supports multiple independent listeners on the same event", async () => {
    let a = 0;
    let b = 0;
    const client = new AfrikartClient(baseConfig(makeFetch([ok])))
      .on("response", () => a++)
      .on("response", () => b++);
    await client.wallets.list();
    expect(a).toBe(1);
    expect(b).toBe(1);
  });

  test("off() removes a listener", async () => {
    let count = 0;
    const listener = () => count++;
    const client = new AfrikartClient(baseConfig(makeFetch([ok, ok])));
    client.on("response", listener);
    await client.wallets.list();
    client.off("response", listener);
    await client.wallets.list();
    expect(count).toBe(1);
  });

  test("a throwing listener never breaks the request", async () => {
    const client = new AfrikartClient(baseConfig(makeFetch([ok]))).on("response", () => {
      throw new Error("telemetry exploded");
    });
    await expect(client.wallets.list()).resolves.toEqual([]);
  });

  test("injectable correlation id flows onto events", async () => {
    const responses: ResponseEvent[] = [];
    const client = new AfrikartClient(baseConfig(makeFetch([ok]), { generateCorrelationId: () => "trace-123" })).on(
      "response",
      (e) => responses.push(e),
    );
    await client.wallets.list();
    expect(responses[0]!.correlationId).toBe("trace-123");
  });

  test("emits circuit state change when the breaker opens", async () => {
    const changes: CircuitStateChangeEvent[] = [];
    const client = new AfrikartClient(
      baseConfig(makeFetch([down]), {
        retry: { maxRetries: 10, backoffBaseMs: 0, backoffCapMs: 0, circuitFailureThreshold: 3, circuitResetMs: 10_000 },
      }),
    ).on("circuit", (e) => changes.push(e));
    await expect(client.wallets.list()).rejects.toThrow();
    expect(changes.some((c) => c.to === "open")).toBe(true);
  });
});
