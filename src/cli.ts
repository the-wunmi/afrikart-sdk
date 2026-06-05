#!/usr/bin/env node
import { type IncomingMessage, createServer } from "node:http";

import { Command } from "commander";

import { createClient } from "./client.ts";
import { buildTransactionTimeline, formatTimeline } from "./cli/commands.ts";
import { startTunnel } from "./cli/tunnel.ts";
import { AfrikartError } from "./errors.ts";
import { createWebhookHandler } from "./webhook-handler.ts";

const nodeHeaders = (req: IncomingMessage): Headers => {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  return headers;
};

const program = new Command();
program
  .name("afrikart")
  .description("Operator CLI over the Afrikart SDK. Configure via env (AFRIKART_BASE_URL + keys) or --base-url.")
  .version("0.1.0")
  .option("--base-url <url>", "override AFRIKART_BASE_URL")
  .option("--json", "print raw JSON");

const client = () => createClient({ baseUrl: program.opts().baseUrl });
const print = (v: unknown) => console.log(JSON.stringify(v, null, 2));
const num = (v: string) => Number(v);

const wallets = program.command("wallets").description("balances and history");
wallets.command("list").action(async () => print(await client().wallets.list()));
wallets
  .command("logs")
  .option("--currency <c>")
  .option("--type <credit|debit>")
  .option("--limit <n>", "page size", num)
  .action(async (o) => print(await client().wallets.logs({ currency: o.currency, type: o.type, limit: o.limit })));
wallets
  .command("topup")
  .requiredOption("--currency <c>")
  .requiredOption("--amount <n>", "minor units", num)
  .action(async (o) => print(await client().wallets.topup({ currency: o.currency, amount: o.amount })));

const payouts = program.command("payouts").description("bank disbursements");
payouts
  .command("create")
  .requiredOption("--amount <n>", "minor units", num)
  .requiredOption("--to-name <name>")
  .requiredOption("--to-account <number>")
  .requiredOption("--to-bank <code>")
  .requiredOption("--idempotency-key <key>", "deterministic key — required so a retry can't double-pay")
  .option("--to-email <email>")
  .option("--source-currency <c>", "default NGN")
  .option("--verify", "resolve + name-match the destination before paying")
  .action(async (o) => {
    const input = {
      amount: o.amount,
      sourceCurrency: o.sourceCurrency,
      recipient: { name: o.toName, accountNumber: o.toAccount, bankCode: o.toBank, email: o.toEmail },
    };
    const opts = { idempotencyKey: o.idempotencyKey };
    print(o.verify ? await client().payouts.createVerified(input, opts) : await client().payouts.create(input, opts));
  });
payouts.command("get <reference>").action(async (reference) => print(await client().payouts.getByReference(reference)));
payouts.command("list").option("--status <status>").action(async (o) => print(await client().payouts.list({ status: o.status })));

const identity = program.command("identity").description("account / BVN resolution");
identity
  .command("verify-account")
  .requiredOption("--account <number>")
  .requiredOption("--bank <code>")
  .action(async (o) => print(await client().identity.verifyAccount({ accountNumber: o.account, bankCode: o.bank })));

const checkout = program.command("checkout").description("collections");
checkout
  .command("initiate")
  .requiredOption("--amount <n>", "minor units", num)
  .requiredOption("--customer-name <name>")
  .requiredOption("--customer-email <email>")
  .option("--currency <c>", "default NGN")
  .option("--reference <ref>")
  .action(async (o) =>
    print(
      await client().checkout.initiate({
        amount: o.amount,
        currency: o.currency,
        reference: o.reference,
        customer: { name: o.customerName, email: o.customerEmail },
      }),
    ),
  );
checkout.command("get <reference>").action(async (reference) => print(await client().checkout.get(reference)));

const conversions = program.command("conversions").description("FX");
conversions
  .command("quote")
  .requiredOption("--from <currency>")
  .requiredOption("--to <currency>")
  .requiredOption("--amount <n>", "minor units", num)
  .action(async (o) => print(await client().conversions.quote({ sourceCurrency: o.from, destinationCurrency: o.to, amount: o.amount })));
conversions
  .command("execute")
  .requiredOption("--quote-reference <ref>")
  .action(async (o) => print(await client().conversions.execute({ quoteReference: o.quoteReference })));
conversions
  .command("list")
  .option("--from <currency>")
  .option("--to <currency>")
  .action(async (o) => print(await client().conversions.list({ sourceCurrency: o.from, destinationCurrency: o.to })));

const webhooks = program.command("webhooks").description("inbound webhook receiver");
webhooks
  .command("listen")
  .description("run a self-contained webhook receiver (verify + dedupe)")
  .option("--port <n>", "default 3000", num)
  .option("--path <path>", "default /webhooks/fincra")
  .option("--webhook-secret <secret>", "default AFRIKART_WEBHOOK_SECRET")
  .option("--tunnel", "expose a public URL via localhost.run (needs ssh) for the hosted sandbox")
  .option("--forward-to <url>", "POST verified, deduped events to your locally-running app")
  .action((o) => {
    const secret = o.webhookSecret ?? process.env.AFRIKART_WEBHOOK_SECRET;
    if (!secret) {
      console.error("A webhook secret is required (AFRIKART_WEBHOOK_SECRET or --webhook-secret).");
      process.exit(1);
    }
    const port = o.port ?? Number(process.env.PORT ?? 3000);
    const path = o.path ?? process.env.AFRIKART_WEBHOOK_PATH ?? "/webhooks/fincra";
    const forwardTo: string | undefined = o.forwardTo;
    const handler = createWebhookHandler({
      secret,
      onReceipt: async (r) => {
        console.log(`${r.status.padEnd(9)} ${r.event?.event ?? `HTTP ${r.httpStatus}`}${r.reference ? `  ${r.reference}` : ""}`);
        if (!forwardTo || r.status !== "processed") return;
        try {
          const res = await fetch(forwardTo, {
            method: "POST",
            headers: { "content-type": "application/json", "x-fincra-signature": r.signature ?? "" },
            body: r.rawBody,
          });
          console.log(`  -> forwarded to ${forwardTo} (${res.status})`);
        } catch (err) {
          console.warn(`  ! forward to ${forwardTo} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    });

    const server = createServer(async (req, res) => {
      let response: Response;
      if (req.method === "POST" && new URL(req.url ?? "/", "http://localhost").pathname === path) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        response = await handler(new Request(`http://localhost${req.url}`, { method: "POST", headers: nodeHeaders(req), body: Buffer.concat(chunks).toString("utf8") }));
      } else {
        response = new Response(JSON.stringify({ success: false, error: "Not found" }), { status: 404, headers: { "content-type": "application/json" } });
      }
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    });

    server.listen(port, () => {
      console.log(`afrikart webhooks listening on http://localhost:${port}${path}`);
      if (forwardTo) console.log(`  -> forwarding verified events to ${forwardTo}`);
      if (!o.tunnel) {
        console.log(`  -> point the sandbox WEBHOOK_TARGET_URL here`);
        return;
      }
      console.log(`  -> opening a public tunnel via localhost.run…`);
      const tunnel = startTunnel(
        port,
        (url) => console.log(`  -> set the sandbox WEBHOOK_TARGET_URL to ${url}${path}`),
        (msg) => console.warn(`  ! ${msg}`),
      );
      process.on("SIGINT", () => {
        tunnel.stop();
        server.close();
        process.exit(0);
      });
    });
  });

const events = program.command("events").description("webhook event log");
events
  .command("list")
  .option("--event <name>")
  .option("--limit <n>", "max", num)
  .action(async (o) => print(await client().events.list({ event: o.event, limit: o.limit })));
events.command("replay <eventId>").action(async (eventId) => print(await client().events.replay(eventId)));

const simulate = program.command("simulate").description("sandbox-only triggers");
simulate
  .command("settle-collection")
  .requiredOption("--reference <ref>")
  .option("--status <status>", "default successful")
  .action(async (o) => print(await client().simulate.settleCollection({ reference: o.reference, status: o.status })));
simulate
  .command("chargeback")
  .requiredOption("--payment-reference <ref>")
  .option("--amount <n>", "minor units", num)
  .option("--reason <text>")
  .action(async (o) => print(await client().simulate.chargeback({ paymentReference: o.paymentReference, amount: o.amount, reason: o.reason })));

program
  .command("txn <reference>")
  .description("what happened to a transaction (support escalation)")
  .action(async (reference) => {
    const timeline = await buildTransactionTimeline(client(), reference);
    console.log(program.opts().json ? JSON.stringify(timeline, null, 2) : formatTimeline(timeline));
  });

program.parseAsync(process.argv).catch((err) => {
  if (err instanceof AfrikartError) {
    console.error(`Error [${err.category}]: ${err.message}${err.correlationId ? `  (correlationId ${err.correlationId})` : ""}`);
  } else {
    console.error(err instanceof Error ? err.message : String(err));
  }
  process.exit(1);
});
