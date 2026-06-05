# Demo script (office presentation)

~10 minutes: happy path, one failure path, one craft highlight. Two terminals.

## Setup (run once, ~1 min)

```bash
# Terminal A: the sandbox (or point AFRIKART_BASE_URL at the hosted one)
cd participant-repo && bun run start          # :4000

# Terminal B: the SDK
cd afrikart-sdk && cp .env.example .env && bun install
bun test                                       # full suite; e2e runs live
```

Talking point: *"Base URL and credentials are env-driven, so the same code runs
against the hosted sandbox by changing `.env`."*

## 1. Happy path (~3 min)

```bash
bun run demo
```

Walk the output: collect -> settle -> verify destination -> **verified payout** ->
**idempotent replay returns the same payout** -> FX quote with a live TTL. Point
out the payout key `vendor-settlement:<ref>` and that `replayed: true` on the
second call.

## 2. Failure path (~3 min)

```bash
bun run demo:failures
```

Highlight: account ending in `9` resolves to `failed` with **funds restored**,
the `↻ retry` / `⚡ circuit` lines printed by the **EventEmitter** observability,
the **name-mismatch block** (a safe outcome, not a transfer), and the chargeback.

## 3. Craft highlight: a verifying webhook endpoint in one command (~3 min)

```bash
# Terminal B: webhook receiver
./afrikart webhooks listen --tunnel --forward-to http://localhost:4242/webhooks
#   afrikart webhooks listening on http://localhost:3000/webhooks/fincra
#   forwarding verified events to http://localhost:4242/webhooks
#   set the sandbox WEBHOOK_TARGET_URL to https://<id>.lhr.life/webhooks/fincra

# Terminal C: replay the GOLDEN fixture captured from the real server
RAW=$(cat tests/fixtures/golden-webhook.json)
SIG=67f7f25157767469e9f78d83929843ffd266f1d7e72e38a08b9eb67fda64ee7106aa6e0be8069defac396cb6ccc3fe435645d3ceb419bf8422d0dbbf8044e465

# valid -> processed
curl -s -XPOST localhost:3000/webhooks/fincra -H "x-fincra-signature: $SIG" -d "$RAW"
# again -> duplicate (deduped on the signature)
curl -s -XPOST localhost:3000/webhooks/fincra -H "x-fincra-signature: $SIG" -d "$RAW"
# tampered body, same sig -> 401 (constant-time, raw-bytes verify)
curl -s -o/dev/null -w "%{http_code}\n" -XPOST localhost:3000/webhooks/fincra \
  -H "x-fincra-signature: $SIG" -d "${RAW/25000/99999}"
```

Talking points:

- *"One command stands up a verifying, deduping webhook endpoint, exposes it
  publicly with `--tunnel` (no ngrok account, no deploy), and with `--forward-to`
  relays only clean events to a locally-running app. A dev tests a real handler
  against live hosted deliveries without writing any verification code."*
- *"The receiver is a thin adapter over the same `client.webhooks.handle` the SDK
  exposes. The signature is verified over the raw bytes with `timingSafeEqual` and
  doubles as the dedupe key, so the replay is caught (and not forwarded) and the
  tampered body is rejected even though it reuses a real signature."*

## Failure / operability scenarios (the live-extension list)

The live extension covers chaos, duplicate webhooks, and support escalation. Each
is a reproducible test you can run on the spot:

- **Provider chaos -> breaker trips and recovers.** `bun test tests/chaos.test.ts`.
  Shows the breaker opening after the failure threshold, **fast-failing without
  touching the provider**, and closing again on a half-open probe after cooldown
  (driven by an injected clock, so it's deterministic). Live version:
  `bun run start:chaos` in the sandbox, then `bun run demo:failures` and watch the
  `↻ retry` / `⚡ circuit` lines from the EventEmitter.
- **Concurrent duplicate webhooks -> handled once.** `bun test tests/concurrency.test.ts`.
  Fires 20 concurrent identical deliveries at `processOnce`; the handler runs
  **exactly once** (`maxInFlight === 1`), proving the reserve-before-await dedup.
- **Indeterminate outcome -> reconcile.** `bun test tests/reconciliation.test.ts`.
  A timed-out non-idempotent call throws `IndeterminateError` (don't mark failed);
  `./afrikart txn <ref>` then reveals the true outcome from the sandbox. This is the
  "support: what happened to transaction X?" loop closing.

## Retrospective (one-liner)

*With one more day:* persist the timeline + dedupe store (Redis `SET NX`) for
horizontal scale, and add contract tests generated from `/openapi.json`.
*Deliberately skipped:* reimplementing every endpoint and any persistence layer,
in favour of depth over breadth.
