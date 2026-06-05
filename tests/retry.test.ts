import { describe, expect, test } from "bun:test";

import { backoffDelay, CircuitBreaker, effectiveDelay, RetryBudget } from "../src/retry.ts";

const cfg = { backoffBaseMs: 200, backoffCapMs: 5000 };

describe("backoff", () => {
  test("full-jitter stays within [0, min(cap, base*2^attempt))", () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const ceiling = Math.min(cfg.backoffCapMs, cfg.backoffBaseMs * 2 ** attempt);
      for (const r of [0, 0.5, 0.999]) {
        const d = backoffDelay(attempt, cfg, () => r);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThan(ceiling + 1);
      }
    }
  });

  test("respects the cap at high attempts", () => {
    expect(backoffDelay(20, cfg, () => 0.999)).toBeLessThan(cfg.backoffCapMs);
  });

  test("effectiveDelay honors retryAfter over jitter", () => {
    expect(effectiveDelay(0, 2, cfg, () => 0)).toBe(2000);
  });

  test("effectiveDelay falls back to jitter when no retryAfter", () => {
    expect(effectiveDelay(0, undefined, cfg, () => 0)).toBe(0);
  });
});

describe("retry budget", () => {
  test("allows a small burst then throttles", () => {
    let t = 0;
    const budget = new RetryBudget(0.2, () => t, 3);
    for (let i = 0; i < 3; i++) budget.recordAttempt();
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(false);
  });

  test("budget grows with traffic", () => {
    let t = 0;
    const budget = new RetryBudget(0.5, () => t, 0);
    for (let i = 0; i < 10; i++) budget.recordAttempt();
    let allowed = 0;
    while (budget.tryConsume()) allowed++;
    expect(allowed).toBe(5);
  });

  test("old attempts age out of the window", () => {
    let t = 0;
    const budget = new RetryBudget(0.5, () => t, 0);
    for (let i = 0; i < 10; i++) budget.recordAttempt();
    t += 11_000;
    expect(budget.tryConsume()).toBe(false);
  });
});

describe("circuit breaker", () => {
  test("opens after threshold consecutive failures", () => {
    let t = 0;
    const cb = new CircuitBreaker(3, 10_000, () => t);
    expect(cb.canRequest()).toBe(true);
    cb.onFailure();
    cb.onFailure();
    expect(cb.current).toBe("closed");
    cb.onFailure();
    expect(cb.current).toBe("open");
    expect(cb.canRequest()).toBe(false);
  });

  test("half-opens after resetMs and closes on a successful probe", () => {
    let t = 0;
    const cb = new CircuitBreaker(2, 10_000, () => t);
    cb.onFailure();
    cb.onFailure();
    expect(cb.current).toBe("open");
    t += 10_001;
    expect(cb.current).toBe("half_open");
    expect(cb.canRequest()).toBe(true);
    expect(cb.canRequest()).toBe(false);
    cb.onSuccess();
    expect(cb.current).toBe("closed");
  });

  test("a failed probe re-opens immediately", () => {
    let t = 0;
    const cb = new CircuitBreaker(2, 1000, () => t);
    cb.onFailure();
    cb.onFailure();
    t += 1001;
    expect(cb.current).toBe("half_open");
    cb.canRequest();
    cb.onFailure();
    expect(cb.current).toBe("open");
  });

  test("success resets the consecutive-failure count", () => {
    let t = 0;
    const cb = new CircuitBreaker(3, 1000, () => t);
    cb.onFailure();
    cb.onFailure();
    cb.onSuccess();
    cb.onFailure();
    cb.onFailure();
    expect(cb.current).toBe("closed");
  });
});
