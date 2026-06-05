import { type Logger, createLogger } from "./logger.ts";

export interface AfrikartConfig {
  baseUrl: string;
  secretKey: string;
  publicKey: string;
  webhookSecret: string;
  apiVersion?: string;
  timeoutMs: number;
  retry: RetryConfig;
  logger: Logger;
  /** Override to return an existing trace id so SDK calls join a distributed trace. */
  generateCorrelationId: () => string;
  fetch: typeof fetch;
  now: () => number;
}

export interface RetryConfig {
  /** Attempts after the first try (4 = up to 5 total calls). */
  maxRetries: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  /** Cap on retries as a fraction of recent traffic — stops a retry storm. */
  retryBudgetRatio: number;
  circuitFailureThreshold: number;
  circuitResetMs: number;
}

export const DEFAULT_RETRY: RetryConfig = {
  maxRetries: 4,
  backoffBaseMs: 200,
  backoffCapMs: 5_000,
  retryBudgetRatio: 0.2,
  circuitFailureThreshold: 5,
  circuitResetMs: 10_000,
};

export type AfrikartConfigInput = Partial<Omit<AfrikartConfig, "retry">> & {
  retry?: Partial<RetryConfig>;
};

function required(value: string | undefined, name: string, envVar: string): string {
  if (!value || value.trim() === "") {
    throw new Error(
      `Afrikart SDK: missing ${name}. Set ${envVar} or pass it to createClient().`,
    );
  }
  return value.trim();
}

export function resolveConfig(input: AfrikartConfigInput = {}): AfrikartConfig {
  const env = (k: string) => process.env[k];

  const baseUrl = required(
    input.baseUrl ?? env("AFRIKART_BASE_URL"),
    "base URL",
    "AFRIKART_BASE_URL",
  ).replace(/\/+$/, "");

  return {
    baseUrl,
    secretKey: required(input.secretKey ?? env("AFRIKART_SECRET_KEY"), "secret key", "AFRIKART_SECRET_KEY"),
    publicKey: required(input.publicKey ?? env("AFRIKART_PUBLIC_KEY"), "public key", "AFRIKART_PUBLIC_KEY"),
    webhookSecret: required(
      input.webhookSecret ?? env("AFRIKART_WEBHOOK_SECRET"),
      "webhook secret",
      "AFRIKART_WEBHOOK_SECRET",
    ),
    apiVersion: input.apiVersion ?? env("AFRIKART_API_VERSION"),
    timeoutMs: input.timeoutMs ?? numFromEnv(env("AFRIKART_TIMEOUT_MS"), 10_000),
    retry: {
      maxRetries: input.retry?.maxRetries ?? numFromEnv(env("AFRIKART_MAX_RETRIES"), DEFAULT_RETRY.maxRetries),
      backoffBaseMs:
        input.retry?.backoffBaseMs ?? numFromEnv(env("AFRIKART_BACKOFF_BASE_MS"), DEFAULT_RETRY.backoffBaseMs),
      backoffCapMs:
        input.retry?.backoffCapMs ?? numFromEnv(env("AFRIKART_BACKOFF_CAP_MS"), DEFAULT_RETRY.backoffCapMs),
      retryBudgetRatio: input.retry?.retryBudgetRatio ?? DEFAULT_RETRY.retryBudgetRatio,
      circuitFailureThreshold: input.retry?.circuitFailureThreshold ?? DEFAULT_RETRY.circuitFailureThreshold,
      circuitResetMs: input.retry?.circuitResetMs ?? DEFAULT_RETRY.circuitResetMs,
    },
    logger: input.logger ?? createLogger(),
    generateCorrelationId: input.generateCorrelationId ?? (() => crypto.randomUUID()),
    fetch: input.fetch ?? fetch,
    now: input.now ?? Date.now,
  };
}

function numFromEnv(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
