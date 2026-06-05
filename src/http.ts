import type { ZodType } from "zod";

import type { AfrikartConfig } from "./config.ts";
import { AfrikartError, IndeterminateError, InvalidResponseError, ProviderError, UnknownError, errorFromNetwork, errorFromResponse } from "./errors.ts";
import type { AfrikartEmitter } from "./instrumentation.ts";
import { CircuitBreaker, type CircuitState, RetryBudget, effectiveDelay } from "./retry.ts";

export type AuthMode = "secret" | "public" | "none";

export interface RequestSpec {
  method: "GET" | "POST";
  path: string;
  auth: AuthMode;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  idempotent?: boolean;
  responseSchema?: ZodType;
}

export interface RawResponse<T> {
  data: T;
  status: number;
  correlationId: string;
  raw: unknown;
}

interface Envelope {
  success?: boolean;
  data?: unknown;
  error?: string;
  errorType?: string;
  message?: string;
  meta?: unknown;
  retryAfter?: number;
  results?: unknown;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class HttpClient {
  private readonly breaker: CircuitBreaker;
  private readonly budget: RetryBudget;
  private breakerState: CircuitState = "closed";

  constructor(
    private readonly cfg: AfrikartConfig,
    private readonly emitter: AfrikartEmitter,
  ) {
    this.breaker = new CircuitBreaker(
      cfg.retry.circuitFailureThreshold,
      cfg.retry.circuitResetMs,
      cfg.now,
    );
    this.budget = new RetryBudget(cfg.retry.retryBudgetRatio, cfg.now);
  }

  private syncBreakerState(): void {
    const next = this.breaker.current;
    if (next !== this.breakerState) {
      const from = this.breakerState;
      this.breakerState = next;
      this.cfg.logger.warn("afrikart.circuit_state", { from, to: next });
      this.emitter.emit("circuit", { from, to: next });
    }
  }

  /** Whether replaying this request can't double-apply a side effect. */
  private isIdempotent(spec: RequestSpec): boolean {
    if (spec.idempotent != null) return spec.idempotent;
    if (spec.method === "GET") return true;
    return spec.idempotencyKey != null; // POST is safe only with a key
  }

  async request<T = unknown>(spec: RequestSpec): Promise<RawResponse<T>> {
    const idempotent = this.isIdempotent(spec);
    const correlationId = this.cfg.generateCorrelationId();
    const url = this.buildUrl(spec);
    const reqInfo = { method: spec.method, path: spec.path };
    const maxAttempts = idempotent ? this.cfg.retry.maxRetries + 1 : 1;
    const requestStart = this.cfg.now();

    let lastError: AfrikartError | undefined;
    let attempts = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      attempts = attempt + 1;
      this.budget.recordAttempt();

      // Fail fast while the breaker is open.
      if (!this.breaker.canRequest()) {
        this.syncBreakerState();
        this.cfg.logger.warn("afrikart.circuit_open", { correlationId, ...reqInfo });
        lastError = new ProviderError("Circuit breaker open — refusing to call provider", {
          correlationId,
          request: reqInfo,
          retryable: true, // transient + nothing was sent -> safe to retry later
        });
        break;
      }

      this.cfg.logger.debug("afrikart.request.start", {
        correlationId,
        ...reqInfo,
        attempt: attempt + 1,
        maxAttempts,
        idempotent,
      });
      this.emitter.emit("request", { correlationId, ...reqInfo, attempt: attempt + 1, maxAttempts, idempotent });

      try {
        const result = await this.attempt<T>(spec, url, correlationId, idempotent, reqInfo, attempt);
        this.breaker.onSuccess();
        this.syncBreakerState();
        this.emitter.emit("response", {
          correlationId,
          ...reqInfo,
          status: result.status,
          durationMs: this.cfg.now() - requestStart,
          attempts,
        });
        return result;
      } catch (err) {
        const e = err as AfrikartError;
        lastError = e;

        const transient = e.category === "rate_limit" || e.category === "provider_error" || e.category === "network";
        if (transient) this.breaker.onFailure();
        else this.breaker.onSuccess(); // a 400/404/etc means the host is healthy
        this.syncBreakerState();

        const canRetry =
          e.retryable &&
          attempt < maxAttempts - 1 &&
          this.budget.tryConsume();

        if (!canRetry) break;

        const delay = effectiveDelay(attempt, e.retryAfter, this.cfg.retry);
        this.cfg.logger.warn("afrikart.retry", {
          correlationId,
          ...reqInfo,
          attempt: attempt + 1,
          category: e.category,
          delayMs: delay,
        });
        this.emitter.emit("retry", { correlationId, ...reqInfo, attempt: attempt + 1, category: e.category, delayMs: delay });
        await sleep(delay);
      }
    }

    const finalError =
      lastError ??
      (idempotent
        ? new UnknownError("Request failed", { correlationId, request: reqInfo, retryable: false })
        : new IndeterminateError("Request failed", { correlationId, request: reqInfo, retryable: false }));
    this.cfg.logger.warn("afrikart.request.failed", {
      correlationId,
      ...reqInfo,
      category: finalError.category,
      status: finalError.status,
    });
    this.emitter.emit("error", {
      correlationId,
      ...reqInfo,
      category: finalError.category,
      status: finalError.status,
      durationMs: this.cfg.now() - requestStart,
      attempts,
    });
    throw finalError;
  }

  // One attempt: fetch, timeout, parse, classify.
  private async attempt<T>(
    spec: RequestSpec,
    url: string,
    correlationId: string,
    idempotent: boolean,
    reqInfo: { method: string; path: string },
    attempt: number,
  ): Promise<RawResponse<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    const start = this.cfg.now();

    let response: Response;
    try {
      response = await this.cfg.fetch(url, {
        method: spec.method,
        headers: this.buildHeaders(spec, correlationId),
        body: spec.body != null ? JSON.stringify(spec.body) : undefined,
        signal: controller.signal,
      });
    } catch (cause) {
      const timedOut = controller.signal.aborted;
      throw errorFromNetwork({ cause, idempotentRequest: idempotent, correlationId, request: reqInfo, timedOut });
    } finally {
      clearTimeout(timer);
    }

    const body = await this.parseBody(response);

    if (!response.ok || (isEnvelope(body) && body.success === false)) {
      throw errorFromResponse({
        status: response.status,
        body: isEnvelope(body) ? body : undefined,
        idempotentRequest: idempotent,
        correlationId,
        request: reqInfo,
      });
    }

    const data = this.unwrap<T>(body);

    if (spec.responseSchema) {
      const parsed = spec.responseSchema.safeParse(data);
      if (!parsed.success) {
        throw new InvalidResponseError("Response failed schema validation — provider contract may have changed", {
          status: response.status,
          correlationId,
          request: reqInfo,
          retryable: false,
          body: parsed.error.issues,
        });
      }
    }

    this.cfg.logger.debug("afrikart.request", {
      correlationId,
      ...reqInfo,
      status: response.status,
      durationMs: this.cfg.now() - start,
      attempt: attempt + 1,
    });

    return { data, status: response.status, correlationId, raw: body };
  }

  private unwrap<T>(body: unknown): T {
    if (isEnvelope(body)) {
      if (body.data !== undefined) return body.data as T;
      return body as unknown as T;
    }
    return body as T;
  }

  private async parseBody(response: Response): Promise<unknown> {
    const text = await response.text();
    if (text === "") return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return { success: false, error: text, errorType: "NON_JSON_RESPONSE" };
    }
  }

  private buildUrl(spec: RequestSpec): string {
    const url = new URL(this.cfg.baseUrl + spec.path);
    if (spec.query) {
      for (const [k, v] of Object.entries(spec.query)) {
        if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private buildHeaders(spec: RequestSpec, correlationId: string): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      "x-correlation-id": correlationId,
    };
    if (spec.auth === "secret") headers["api-key"] = this.cfg.secretKey;
    if (spec.auth === "public") headers["x-pub-key"] = this.cfg.publicKey;
    if (spec.idempotencyKey) headers["x-idempotency-key"] = spec.idempotencyKey;
    if (this.cfg.apiVersion) headers["x-api-version"] = this.cfg.apiVersion;
    return headers;
  }
}

function isEnvelope(body: unknown): body is Envelope {
  return typeof body === "object" && body !== null;
}
