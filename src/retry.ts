import type { RetryConfig } from "./config.ts";

/** Full-jitter backoff: random(0, min(cap, base * 2^attempt)). `attempt` is 0-based. */
export function backoffDelay(
  attempt: number,
  cfg: Pick<RetryConfig, "backoffBaseMs" | "backoffCapMs">,
  rng: () => number = Math.random,
): number {
  const exp = cfg.backoffBaseMs * 2 ** attempt;
  const ceiling = Math.min(cfg.backoffCapMs, exp);
  return Math.floor(rng() * ceiling);
}

/** A 429 may carry an explicit retry-after (seconds). Honor it over jitter. */
export function effectiveDelay(
  attempt: number,
  retryAfterSeconds: number | undefined,
  cfg: Pick<RetryConfig, "backoffBaseMs" | "backoffCapMs">,
  rng: () => number = Math.random,
): number {
  if (retryAfterSeconds != null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
    return Math.ceil(retryAfterSeconds * 1000);
  }
  return backoffDelay(attempt, cfg, rng);
}

// Sliding-window retry budget: retries may not exceed `ratio` of recent
// attempts (plus a small floor so the first failure can still retry).
export class RetryBudget {
  private readonly windowMs = 10_000;
  private attempts: number[] = [];
  private retries: number[] = [];

  constructor(
    private readonly ratio: number,
    private readonly now: () => number = Date.now,
    private readonly minAllowance = 3,
  ) {}

  recordAttempt(): void {
    this.attempts.push(this.now());
  }

  tryConsume(): boolean {
    this.gc();
    const allowed = Math.max(this.minAllowance, Math.floor(this.attempts.length * this.ratio));
    if (this.retries.length >= allowed) return false;
    this.retries.push(this.now());
    return true;
  }

  private gc(): void {
    const cutoff = this.now() - this.windowMs;
    this.attempts = this.attempts.filter((t) => t >= cutoff);
    this.retries = this.retries.filter((t) => t >= cutoff);
  }
}

export type CircuitState = "closed" | "open" | "half_open";

// Circuit breaker: closed -> open after `failureThreshold` consecutive failures
// (reject fast for `resetMs`) -> half-open probe -> close on success, re-open on fail.
export class CircuitBreaker {
  private state: CircuitState = "closed";
  private consecutiveFailures = 0;
  private openedAt = 0;
  private probing = false;

  constructor(
    private readonly failureThreshold: number,
    private readonly resetMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get current(): CircuitState {
    this.maybeHalfOpen();
    return this.state;
  }

  canRequest(): boolean {
    this.maybeHalfOpen();
    if (this.state === "open") return false;
    if (this.state === "half_open") {
      // Allow exactly one in-flight probe.
      if (this.probing) return false;
      this.probing = true;
    }
    return true;
  }

  onSuccess(): void {
    this.consecutiveFailures = 0;
    this.probing = false;
    this.state = "closed";
  }

  onFailure(): void {
    this.consecutiveFailures += 1;
    this.probing = false;
    if (this.state === "half_open" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "open";
      this.openedAt = this.now();
    }
  }

  private maybeHalfOpen(): void {
    if (this.state === "open" && this.now() - this.openedAt >= this.resetMs) {
      this.state = "half_open";
      this.probing = false;
    }
  }
}
