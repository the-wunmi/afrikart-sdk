# Design decisions

The decisions that shaped the SDK, each with the trade-off I accepted and the
alternatives I turned down.

## 1. Hand-write the client, not generate it from the spec

The sandbox serves an `/openapi.json`, so a typed client could be generated with
`openapi-typescript` or a similar tool. I hand-wrote it instead, because generation
gives you the wrong layer. What a spec produces is the endpoint shapes: a typed body
and response for `POST /disbursements/payouts/bank`. The value of this SDK is
everything layered on top, which a spec can't express: the idempotency key required
in the type, verify-before-pay, the error hierarchy, signature-based dedup. So
generation would automate the cheap part (the endpoint types for a small surface)
and leave the part that matters hand-written anyway. Hand-written code is also easier
to own and defend, and a derived OpenAPI can be loose on the details that bite: the
`success: false` envelope, header auth, number formatting.

Trade-off: the response types are maintained by hand, so they can drift from the
API. For a larger or real upstream the better split is a hybrid: generate the raw
request/response types from the spec as the source of truth, then keep the
hand-written safe-default resources, input schemas, and error model on top. Contract
tests generated from the spec would catch drift cheaply; that's a next step, not in
the box today. Rejected: a fully generated client (typed endpoints with none of the
safe defaults, and generated code that would be harder to defend line by line).

## 2. The idempotency key is required by the type

A double-pay after a timeout is the worst failure here: you send a payout, the
response is lost, you retry, and the first attempt already debited the wallet. The
common mitigation is a convention ("always pass an idempotency key"), which is the
first thing to slip under pressure.

So `payouts.create(input, { idempotencyKey })` requires the key in its signature, so
you can't call it without one. The pipeline backs this up: it only retries requests
it can prove are replay-safe (a GET, or a POST carrying a key), and attempts an
unkeyed POST exactly once. "When is it safe to retry a payout?" then has a
structural answer instead of a procedural one.

The catch is that the key has to be deterministic from business intent
(`vendor-settlement:<invoiceId>`); a random key per call would type-check and still
double-pay on retry. The type can't enforce that part, so the example models it.

Trade-off: a little more friction at the call site. Rejected: a random key per call
(defeats the point), and an optional key with a warning (warnings get ignored).

## 3. One `retryable` flag was hiding three questions

Most clients reduce a failure to a single `retryable` boolean. For payments that
blurs three questions a caller answers separately:

- Could a retry ever fix this? Intrinsic to the failure, so a `RetryableError`
  base class.
- Is retrying *this* call safe? Contextual: a 503 is retryable on a keyed POST and
  not on an unkeyed one (same error, opposite answer), so a `retryable` property,
  set per request.
- Did the effect happen? An `IndeterminateError` class.

The third earns its own class because it's a reconciliation signal, not a retry
one, and it lives inside `retryable: false` where the flag has nothing left to say.
After a non-retryable failure the caller still has to record something: a
`ValidationError` means it failed (nothing happened); an `IndeterminateError` (an
unkeyed POST that timed out) means record it pending and reconcile, because money
may have moved. The flag collapses both to "don't retry"; only the class tells them
apart.

Trade-off: about a dozen small subclasses instead of one type, and `instanceof` can
break across duplicate installs (mitigated by keeping `.category` on every error).
Rejected: one error type plus a boolean (collapses the three questions), and a
retryable/permanent split that bakes the retry decision into the type (wrong,
because retryability is contextual).

## 4. Verify the bytes that were signed

The provider signs the exact JSON string it sends. The obvious verifier parses the
body, re-serializes it, and hashes that, which is broken two ways. Re-serialization
can drift from the original on key order or number formatting (`28.13`), so valid
webhooks get rejected; and a developer who loosens the comparison to "fix" the false
rejects ends up accepting forgeries. `===` on a hex digest also leaks match length
through timing.

So the verifier hashes the raw received bytes and compares with
`crypto.timingSafeEqual`. That reaches up the stack: the HTTP layer has to expose
the raw body before parsing, which is why the webhook handler reads the body as text
first and stays framework-agnostic. Two tests hold the line. A fixture from the live
server reproduces its signature exactly, and a body that drifts under JSON
round-trip is signed over its raw bytes and asserted to verify, so a change that
re-serializes before hashing fails the suite.

Trade-off: every receiver adapter reads raw bytes first, a little more plumbing than
taking a parsed object. Rejected: the naive `expected === signature` over a
re-stringified body, the exact pattern this avoids.

## 5. Three mechanisms for three failure modes

"Resilient" usually means exponential backoff, which fixes a transient blip and
makes two other modes worse. Under a broad outage, per-request retries multiply load
(N requests become N×(retries+1)) on a service that's already struggling; under a
hard-down dependency, every caller waits out the full backoff before failing.

So three mechanisms, each for a different mode: full-jitter backoff de-synchronizes
retries; a retry budget caps retries as a fraction of recent traffic so an outage
can't be amplified; a per-client circuit breaker fails fast while the provider is
down. They compose: the breaker short-circuits before the budget is consulted, and
the budget bounds how often backoff runs. Each is a small unit-tested primitive, and
the breaker's trip-and-recover is tested with an injected clock.

Trade-off: more moving parts, and all three are per-process, so a horizontally
scaled fleet reasons from its own view rather than a shared one. Rejected: backoff
alone, which still lets a fleet amplify load on a struggling provider.

## 6. The signature is the dedupe key, if the dedup is atomic

Processing each webhook once, even on duplicate delivery, looks like it needs an
event id from the provider. It doesn't: the HMAC signature is a keyed hash of the
exact body, so duplicates share it and distinct events don't. That makes it a free,
content-addressed dedupe key.

The correctness is in *when* the record is committed, not that it's checked. A naive
`has()` then `await handler()` then `add()` has a window where two concurrent
duplicates both pass `has()` before either runs `add()`, and the handler runs twice.
So the store reserves the key synchronously before awaiting the handler, and releases
it only if the handler throws (so a real redelivery can retry). A test fires 20
concurrent identical deliveries and asserts the handler ran once. The reserve/release
shape is the `SET NX` / unique-constraint contract, so the in-memory store swaps for
a distributed one without touching callers.

Trade-off: the default store is in-memory and single-instance, and two distinct
events with byte-identical payloads would collide (not possible here, since every
payload carries unique ids). Rejected: trusting an in-body event id (absent), and
check-then-act dedup around the await (the race this avoids).

## 7. Validate inputs and responses at the boundary

TypeScript types vanish at runtime, so a plain-JS caller gets no protection and
`payouts.create({ amount: "100" })` would reach the API. So zod validates inputs
before any network call, and responses and webhook envelopes on the way in, with
input types inferred from the schemas so the compile-time and runtime contracts
stay in sync. A bad input throws a `ValidationError` before a request goes out; a
response that doesn't match throws `InvalidResponseError` instead of leaking a
malformed shape to the caller.

Trade-off: a dependency and a little per-call cost. Response schemas stay lenient
(extra fields allowed) so a benign provider addition doesn't reject a valid
response. Rejected: no validation (fine for a pure-TS caller, unsafe for JS);
hand-rolled guards (more code, worse messages, no inference); valibot (lighter, but
zod is the more familiar contract for integrators).

## 8. The CLI is built on the SDK, mirroring the resources

The same surface is useful from a terminal. `./afrikart <resource> <action>`
mirrors the SDK methods, `txn <ref>` answers "what happened to this transaction" by
assembling status and webhooks from the sandbox, and `webhooks listen` runs the
verify/dedupe path as a real endpoint (with `--tunnel` to reach a hosted sandbox
over localhost.run, and `--forward-to` to relay verified events to a local app).
None of it is new behaviour: the commands are thin wrappers and
the only real logic, the `txn` assembly, sits behind a tested function, so the CLI
also serves as proof the SDK is easy to consume.

Trade-off: a parser dependency (commander) and shelling out to `ssh` for the tunnel
(best-effort; the receiver runs without it). Rejected: hand-rolled argv parsing
(reinvents `--help`); shipping an HTTP server from the SDK itself (a client
shouldn't own a server lifecycle, so it's a `node:http` adapter in the CLI over
`client.webhooks.handle`). Past a few dozen commands the explicit wiring would move
to decorator-driven discovery, but below that it reads more clearly as is.
