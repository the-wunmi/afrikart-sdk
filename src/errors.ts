export type ErrorCategory =
  | "validation"
  | "authentication"
  | "not_found"
  | "duplicate"
  | "insufficient_funds"
  | "quote_expired"
  | "rate_limit"
  | "provider_error"
  | "network"
  | "invalid_response"
  | "indeterminate"
  | "unknown";

export interface AfrikartErrorContext {
  status?: number;
  errorType?: string;
  retryAfter?: number;
  correlationId?: string;
  request?: { method: string; path: string };
  retryable: boolean;
  body?: unknown;
  cause?: unknown;
}

export abstract class AfrikartError extends Error {
  abstract readonly category: ErrorCategory;
  readonly status?: number;
  readonly errorType?: string;
  readonly retryAfter?: number;
  readonly correlationId?: string;
  readonly request?: { method: string; path: string };
  readonly retryable: boolean;
  readonly body?: unknown;

  constructor(message: string, ctx: AfrikartErrorContext) {
    super(message, { cause: ctx.cause });
    this.name = new.target.name;
    this.status = ctx.status;
    this.errorType = ctx.errorType;
    this.retryAfter = ctx.retryAfter;
    this.correlationId = ctx.correlationId;
    this.request = ctx.request;
    this.retryable = ctx.retryable;
    this.body = ctx.body;
  }

  get isIndeterminate(): boolean {
    return this instanceof IndeterminateError;
  }

  toJSON() {
    return {
      name: this.name,
      message: this.message,
      category: this.category,
      status: this.status,
      errorType: this.errorType,
      retryAfter: this.retryAfter,
      correlationId: this.correlationId,
      request: this.request,
      retryable: this.retryable,
    };
  }
}

export abstract class RetryableError extends AfrikartError {}

export class RateLimitError extends RetryableError {
  readonly category = "rate_limit" as const;
}
export class ProviderError extends RetryableError {
  readonly category = "provider_error" as const;
}
export class NetworkError extends RetryableError {
  readonly category = "network" as const;
}

export class IndeterminateError extends AfrikartError {
  readonly category = "indeterminate" as const;
}

export class ValidationError extends AfrikartError {
  readonly category = "validation" as const;
}
export class AuthenticationError extends AfrikartError {
  readonly category = "authentication" as const;
}
export class NotFoundError extends AfrikartError {
  readonly category = "not_found" as const;
}
export class DuplicateError extends AfrikartError {
  readonly category = "duplicate" as const;
}
export class InsufficientFundsError extends AfrikartError {
  readonly category = "insufficient_funds" as const;
}
export class QuoteExpiredError extends AfrikartError {
  readonly category = "quote_expired" as const;
}
export class InvalidResponseError extends AfrikartError {
  readonly category = "invalid_response" as const;
}
export class UnknownError extends AfrikartError {
  readonly category = "unknown" as const;
}

const ERROR_CLASSES = {
  validation: ValidationError,
  authentication: AuthenticationError,
  not_found: NotFoundError,
  duplicate: DuplicateError,
  insufficient_funds: InsufficientFundsError,
  quote_expired: QuoteExpiredError,
  rate_limit: RateLimitError,
  provider_error: ProviderError,
  network: NetworkError,
  invalid_response: InvalidResponseError,
  indeterminate: IndeterminateError,
  unknown: UnknownError,
} satisfies Record<ErrorCategory, new (message: string, ctx: AfrikartErrorContext) => AfrikartError>;

export function createError(category: ErrorCategory, message: string, ctx: AfrikartErrorContext): AfrikartError {
  return new ERROR_CLASSES[category](message, ctx);
}

interface ApiErrorBody {
  success?: boolean;
  error?: string;
  errorType?: string;
  retryAfter?: number;
}

export function classifyResponse(
  status: number,
  body: ApiErrorBody | undefined,
  idempotentRequest: boolean,
): { category: ErrorCategory; retryable: boolean } {
  const errorType = body?.errorType?.toUpperCase();

  if (status === 401) return { category: "authentication", retryable: false };
  if (status === 404) return { category: "not_found", retryable: false };
  if (status === 409) return { category: "duplicate", retryable: false };
  if (status === 429) return { category: "rate_limit", retryable: true };

  if (status === 400) {
    if (errorType === "INSUFFICIENT_FUNDS") return { category: "insufficient_funds", retryable: false };
    if (errorType === "QUOTE_EXPIRED") return { category: "quote_expired", retryable: false };
    return { category: "validation", retryable: false };
  }

  if (status >= 500) return { category: "provider_error", retryable: idempotentRequest };

  return idempotentRequest ? { category: "unknown", retryable: false } : { category: "indeterminate", retryable: false };
}

export function errorFromResponse(args: {
  status: number;
  body: ApiErrorBody | undefined;
  idempotentRequest: boolean;
  correlationId: string;
  request: { method: string; path: string };
}): AfrikartError {
  const { category, retryable } = classifyResponse(args.status, args.body, args.idempotentRequest);
  const message = args.body?.error ?? `Request failed with status ${args.status}`;
  return createError(category, message, {
    status: args.status,
    errorType: args.body?.errorType,
    retryAfter: args.body?.retryAfter,
    correlationId: args.correlationId,
    request: args.request,
    retryable,
    body: args.body,
  });
}

export function errorFromNetwork(args: {
  cause: unknown;
  idempotentRequest: boolean;
  correlationId: string;
  request: { method: string; path: string };
  timedOut: boolean;
}): AfrikartError {
  const what = args.timedOut ? "timed out" : "network error";
  const message = `Request ${what}: ${args.request.method} ${args.request.path}`;
  const ctx: AfrikartErrorContext = {
    correlationId: args.correlationId,
    request: args.request,
    retryable: args.idempotentRequest,
    cause: args.cause,
  };
  return args.idempotentRequest ? new NetworkError(message, ctx) : new IndeterminateError(message, { ...ctx, retryable: false });
}
