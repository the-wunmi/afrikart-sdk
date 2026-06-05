# Afrikart SDK

A typed client for the Afrikart (Fincra-style) sandbox API, with a timing-safe
webhook verifier, an operator CLI, and a self-contained webhook receiver. The goal
is a client that is easy to adopt and hard to misuse.

> **Role track:** Integration layer / SDK · **Target seniority:** Senior
>
> Design decisions are in [`docs/DECISIONS.md`](docs/DECISIONS.md); a
> demo walkthrough is in [`docs/DEMO.md`](docs/DEMO.md).

## Quickstart

```bash
cd afrikart-sdk
cp .env.example .env          # seeds a local sandbox; nothing is hardcoded
bun install
bun test                      # full suite; live e2e auto-skips without a sandbox
bun run typecheck             # tsc --noEmit, strict
```

Point `AFRIKART_BASE_URL` and the credentials at the hosted sandbox and the same
code runs unchanged.

- **One-command start** (clean checkout to end-to-end, sandbox on `:4000`):
  `cp .env.example .env && bun install && bun run demo:failures`
- **Demo:** `bun run demo:failures` runs the collect → verify → payout flow plus
  the failure paths.
- **Operator CLI:** `./afrikart --help` · `./afrikart txn <reference>`
  (the wrapper checks for Bun and installs deps on first run).
- **Webhook receiver:** `./afrikart webhooks listen`. Add `--tunnel` to expose a
  public localhost.run URL so a hosted sandbox can reach a local receiver, and
  `--forward-to <url>` to relay verified events to your own local app.
- **Build for Node:** `bun run build` → `dist/` (ESM + types + the `afrikart` CLI).

## Capabilities

| Capability | Where |
|---|---|
| Collect a payment, track its state | `checkout.initiate` / `simulate.settleCollection` |
| Async status via webhooks (HMAC-SHA512, duplicate delivery) | timing-safe verifier over raw bytes; signature-keyed dedupe |
| Verify a payout destination, safe outcome on mismatch | `payouts.createVerified` (resolve + name match) |
| Initiate a payout with no double-submit | `payouts.create`; the idempotency key is required by the type |
| Transaction timeline ("what happened to X?") | `./afrikart txn <ref>` (sandbox event log + statuses) |
| Failure handling | see [Failure handling](#failure-handling) below |

## Architecture

```text
caller → client.<resource>.<method>
           validate input (zod) → http pipeline → fetch → sandbox
                                    · auth header (api-key / x-pub-key), correlation id
                                    · timeout; retry = backoff + budget + breaker
                                    · classify errors, validate response

inbound webhook → client.webhooks.handle(rawBody, signature)
                    verify (raw bytes, timing-safe) → dedupe (atomic) → your handler

cli → ./afrikart <resource> <action> | txn <ref> | webhooks listen [--tunnel]
```

- **Client core** (`http.ts`): one request pipeline owns auth headers, correlation
  IDs, timeouts, envelope unwrapping, error classification, and the retry loop.
  Resource families live one per file under `resources/` (each owns its zod
  schemas); `client.ts` wires them together.
- **Error model** (`errors.ts`): an `AfrikartError` class hierarchy. Catch the
  base, branch with `instanceof`, or switch on `.category`. `RetryableError` marks
  the transient kinds; `IndeterminateError` marks an unknown outcome (don't retry,
  reconcile). `retryable` is a property, gated on idempotency.
- **Resilience** (`retry.ts`): full-jitter backoff, a retry budget, and a
  per-client circuit breaker (one provider host).
- **Webhooks** (`webhooks/`, `webhook-handler.ts`): verifier and idempotent
  processing; the `node:http` receiver is a thin adapter over `client.webhooks`.
- **CLI** (`cli.ts`): commands mirror the SDK (`<resource> <action>`), plus `txn`.
  Run with `./afrikart <args>` from the repo; after `bun run build` (+ install) the
  same CLI is the `afrikart` binary on PATH. Built on the SDK; runs on plain Node.
- **Runtime validation** (zod): inputs are validated before any network call;
  responses and webhook envelopes on the way in. Input types are inferred from the
  schemas.

## Data model

The SDK is stateless. These are the wire entities it speaks in (`types.ts`,
validated by each resource's zod schemas):

| Entity | Key fields | Lifecycle |
|---|---|---|
| **Payment** (collection) | `reference`, `amount`, `status` | `pending → successful/failed`; settled via webhook |
| **Payout** | `reference`, `customerReference` (internal ref), `status`, `recipient` | `processing → successful/failed`; acct ending 9 fails (funds restored), 7 is slow |
| **Wallet** + **BalanceLog** | `currency`, `balance`/`availableBalance`, credit/debit | every collection/payout/chargeback appends a paginated log entry |
| **Quote → Conversion** | `reference`, `rate`, `expireAt` | quote has a 5-min TTL; a conversion consumes a fresh quote |
| **Chargeback** | `paymentReference`, `amount`, `deadline` | debits the wallet; ties back to a Payment |
| **WebhookEvent** | `{ event, data }` signed with HMAC-SHA512 | async status for the above; deduped by signature |

The only in-memory state is the webhook receiver's dedupe set, keyed by signature for the purpose of this mock.
The transaction timeline is assembled on demand by `./afrikart txn` from the
sandbox's own event log and current statuses, so there is nothing to persist.

## Key design points

- **Retry safety.** A payout is retried only when it carried an idempotency key
  (the type requires one); a reused key returns the original payout, so a
  timed-out retry can't double-pay. Non-idempotent POSTs are attempted once.
- **Indeterminate outcomes.** A non-idempotent call that fails with an error that cannot be identified is an
  `IndeterminateError`: don't conclude it failed, reconcile, since it may have
  applied. `./afrikart txn <ref>` is the reconciliation tool.
- **Webhook verification.** HMAC-SHA512 over the raw received bytes (never a
  re-stringified parse), compared with `crypto.timingSafeEqual`. A fixture
  captured from the live server checks the signature byte-for-byte
  (`tests/verify.test.ts`).
- **Duplicate delivery.** The signature is a content hash, so it doubles as the
  dedupe key; `processOnce` reserves it atomically before the handler runs (a
  20-way concurrent test asserts the handler runs once).
- **Observability.** Per-request correlation IDs (`x-correlation-id`, on every log
  line and event); a typed `EventEmitter`
  (`client.on('request'|'response'|'retry'|'error'|'circuit')`) for metrics or
  tracing; leveled structured logging, off by default.

## Failure handling

| Failure | Handling |
|---|---|
| Bad input (amount, email, missing field) | `ValidationError` before any network call (zod) |
| Idempotent request times out | `NetworkError`, retried with full-jitter backoff |
| Non-idempotent POST times out | `IndeterminateError`; not retried, reconcile (may have applied) |
| Provider 503 / chaos | `ProviderError`, retried if idempotent; breaker trips if sustained |
| Rate limit (429) | `RateLimitError`, honors `retryAfter` |
| Response shape drift | `InvalidResponseError`, fails loud rather than leaking a bad shape |
| Insufficient funds | `InsufficientFundsError`, not retryable |
| Stale FX quote | rejected client-side before any money moves |
| Async payout failure (acct ending 9) | webhook `payout.failed`; funds restored; visible on the timeline |
| Chargeback | webhook `chargeback.created`; wallet debited |
| Forged webhook signature | rejected `401` (raw-byte, timing-safe verify) |
| Duplicate webhook delivery | deduped on the signature (atomic reserve) |

The dangerous case is `IndeterminateError`: don't record it as failed (money may
have moved), record it pending and reconcile with `./afrikart txn`.

### Debugging a stuck transaction

`./afrikart txn <ref>` assembles current collection/payout status plus every webhook
that references it, each flagged `(delivery failed)` when the provider emitted it
but the POST to your endpoint failed. That separates the two real causes:

1. **Resolved server-side but the webhook never reached you.** The event shows
   `delivered: false` with an `httpStatus`/`error` (also in `events.list()`);
   re-process from the event log or `events.replay`.
2. **Genuinely still processing.** Status `processing`, no terminal webhook; poll
   `payouts.getByReference`, don't re-submit (a re-submit without the original key
   risks a double-pay).

The correlation id (`x-correlation-id`, on every log line and event) traces the
originating request across systems, including its retries and breaker state.

## Receiving webhooks

The verify and dedupe logic is the SDK's; you mount it in whatever HTTP framework
you run. The primitive is `client.webhooks.handle(rawBody, signature)`, which
returns a plain outcome you map to a response in a few lines:

```ts
// Any fetch-native framework (Hono, Bun.serve, Deno, Workers): a WHATWG handler
const handler = createWebhookHandler({ secret });
app.post("/webhooks/fincra", (c) => handler(c.req.raw));   // Hono

// Express needs the raw body, then the same primitive:
app.post("/webhooks/fincra", express.raw({ type: "*/*" }), async (req, res) => {
  const out = await client.webhooks.handle(req.body.toString("utf8"), req.get("x-fincra-signature"));
  res.status(out.ok ? 200 : out.status).json(out);
});
```

`./afrikart webhooks listen` runs that handler on a `node:http` server, so the
receive side is runnable end-to-end. Point a local sandbox's `WEBHOOK_TARGET_URL`
at it; for a hosted sandbox that can't reach `localhost`, add `--tunnel` to open a
public localhost.run URL over `ssh` (no account or dependency) and the command
prints the `WEBHOOK_TARGET_URL` to set. Add `--forward-to <url>` to POST verified,
deduped events to your own locally-running app, so you can test a real handler
against live deliveries without implementing verification or deploying anything
(the receiver only forwards events that pass the signature check and aren't
duplicates).

## Configuration

| Env var | Purpose | Default |
|---|---|---|
| `AFRIKART_BASE_URL` | Sandbox base URL | required (`.env.example` seeds `localhost:4000`) |
| `AFRIKART_SECRET_KEY` / `AFRIKART_PUBLIC_KEY` | `api-key` / `x-pub-key` headers | required |
| `AFRIKART_WEBHOOK_SECRET` | verify `x-fincra-signature` | required |
| `AFRIKART_API_VERSION` | pin an upstream API version (`x-api-version`) | unset |
| `AFRIKART_TIMEOUT_MS` / `AFRIKART_MAX_RETRIES` | per-request timeout / retries | `10000` / `4` |
| `AFRIKART_LOG_LEVEL` · `NODE_DEBUG` · `DEBUG` | logging | silent |
| `PORT` / `AFRIKART_WEBHOOK_PATH` | webhook receiver | `3000` / `/webhooks/fincra` |

Config can also be passed to `createClient({ ... })`, which wins over env.

## Versioning

Release policy is SemVer: from 1.0 on, breaking changes (a renamed or removed
method) go in a major and additive changes in a minor. The package is pre-1.0
today, so the more useful question is how the SDK tolerates upstream change, which
is handled in three places in the code:

- The `WebhookEvent` union has an open `{ event: string; data: unknown }` member,
  so a new or unknown event type is absorbed rather than throwing.
- API response schemas are lenient (extra fields allowed), so a benign provider
  addition doesn't reject a valid response; a dropped *required* field surfaces as
  an `InvalidResponseError` instead of a silent `undefined`. (Webhook payloads are
  carried as `unknown` and not shape-validated, so a payload change there is
  absorbed and reflected in the typed `data` for that event.)
- `AFRIKART_API_VERSION` (sent as `x-api-version`) is an optional seam to pin a
  future versioned contract without a code change; the sandbox ignores it today.

## Commands

| Command | What |
|---|---|
| `bun test` / `bun run typecheck` | suite (live e2e auto-skips) / strict types |
| `bun run build` | `dist/` ESM + `.d.ts` + the `afrikart` CLI |
| `bun run demo` / `demo:failures` | end-to-end lifecycle against a sandbox |
| `./afrikart <…>` | operator CLI (`--help`) |
| `./afrikart webhooks listen` | webhook receiver |

## Limitations and non-goals

- Not a payment API or a reimplementation of the sandbox, and not every endpoint:
  the core lifecycle plus the helpers the demo and tests use.
- The webhook receiver's dedupe set is in-memory and single-instance. The
  `IdempotencyStore` interface (atomic `reserve`/`release`) is the seam for a
  shared backing store such as Redis `SET NX`.
- The circuit breaker and retry budget are per-process.
- Money fields are `number`. The API returns unquoted JSON numbers including floats
  (`vat: 28.13`), and integer amounts above `2^53` would lose precision (far beyond
  sandbox magnitudes).
