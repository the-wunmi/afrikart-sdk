import { describe, expect, test } from "bun:test";

import {
  AfrikartError,
  IndeterminateError,
  NetworkError,
  RateLimitError,
  RetryableError,
  ValidationError,
  classifyResponse,
  errorFromNetwork,
  errorFromResponse,
} from "../src/errors.ts";

describe("error classification", () => {
  test("400 generic -> validation, not retryable", () => {
    const c = classifyResponse(400, { success: false, error: "bad" }, false);
    expect(c.category).toBe("validation");
    expect(c.retryable).toBe(false);
  });

  test("400 INSUFFICIENT_FUNDS -> insufficient_funds", () => {
    expect(classifyResponse(400, { errorType: "INSUFFICIENT_FUNDS" }, false).category).toBe("insufficient_funds");
  });

  test("400 QUOTE_EXPIRED -> quote_expired", () => {
    expect(classifyResponse(400, { errorType: "QUOTE_EXPIRED" }, false).category).toBe("quote_expired");
  });

  test("401 -> authentication", () => {
    expect(classifyResponse(401, undefined, true).category).toBe("authentication");
  });

  test("404 -> not_found", () => {
    expect(classifyResponse(404, undefined, true).category).toBe("not_found");
  });

  test("409 -> duplicate, not retryable", () => {
    const c = classifyResponse(409, undefined, false);
    expect(c.category).toBe("duplicate");
    expect(c.retryable).toBe(false);
  });

  test("429 -> rate_limit, retryable", () => {
    const c = classifyResponse(429, { retryAfter: 1 }, false);
    expect(c.category).toBe("rate_limit");
    expect(c.retryable).toBe(true);
  });

  test("503 retryable only for idempotent requests", () => {
    expect(classifyResponse(503, { errorType: "PROVIDER_ERROR" }, true).retryable).toBe(true);
    expect(classifyResponse(503, { errorType: "PROVIDER_ERROR" }, false).retryable).toBe(false);
  });

  test("unclassifiable status: unknown when idempotent, indeterminate when not", () => {
    expect(classifyResponse(418, undefined, true).category).toBe("unknown");
    expect(classifyResponse(418, undefined, false).category).toBe("indeterminate");
  });
});

describe("error hierarchy", () => {
  const req = { method: "POST", path: "/x" };

  test("errorFromResponse builds the right subclass, all extend AfrikartError", () => {
    const rl = errorFromResponse({ status: 429, body: { retryAfter: 1 }, idempotentRequest: false, correlationId: "c", request: req });
    const val = errorFromResponse({ status: 400, body: { error: "bad" }, idempotentRequest: false, correlationId: "c", request: req });
    expect(rl).toBeInstanceOf(RateLimitError);
    expect(val).toBeInstanceOf(ValidationError);
    expect(rl).toBeInstanceOf(AfrikartError);
    expect(val).toBeInstanceOf(AfrikartError);
  });

  test("transient kinds are RetryableError; permanent kinds are not", () => {
    const provider = errorFromResponse({ status: 503, body: { errorType: "PROVIDER_ERROR" }, idempotentRequest: true, correlationId: "c", request: req });
    const validation = errorFromResponse({ status: 400, body: {}, idempotentRequest: false, correlationId: "c", request: req });
    expect(provider).toBeInstanceOf(RetryableError);
    expect(validation).not.toBeInstanceOf(RetryableError);
  });

  test("idempotent timeout is a retryable NetworkError with a known outcome", () => {
    const onGet = errorFromNetwork({ cause: new Error(), idempotentRequest: true, correlationId: "c", request: req, timedOut: true });
    expect(onGet).toBeInstanceOf(NetworkError);
    expect(onGet).toBeInstanceOf(RetryableError);
    expect(onGet.retryable).toBe(true);
    expect(onGet.isIndeterminate).toBe(false);
  });

  test("non-idempotent timeout is an IndeterminateError, not retryable", () => {
    const onPost = errorFromNetwork({ cause: new Error(), idempotentRequest: false, correlationId: "c", request: req, timedOut: true });
    expect(onPost).toBeInstanceOf(IndeterminateError);
    expect(onPost).not.toBeInstanceOf(RetryableError);
    expect(onPost.retryable).toBe(false);
    expect(onPost.isIndeterminate).toBe(true);
    expect(onPost.category).toBe("indeterminate");
  });

  test("name reflects the concrete subclass", () => {
    expect(new NetworkError("x", { retryable: true }).name).toBe("NetworkError");
  });
});
