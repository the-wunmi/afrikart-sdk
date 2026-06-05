import { createHmac } from "node:crypto";

import { describe, expect, test } from "bun:test";

import { AfrikartError } from "../src/errors.ts";
import { WebhooksResource } from "../src/resources/webhooks.ts";

const SECRET = "whsec_afrikart_secret";
const SIG = "67f7f25157767469e9f78d83929843ffd266f1d7e72e38a08b9eb67fda64ee7106aa6e0be8069defac396cb6ccc3fe435645d3ceb419bf8422d0dbbf8044e465";
const raw = await Bun.file(new URL("./fixtures/golden-webhook.json", import.meta.url)).text();

describe("WebhooksResource (framework-agnostic)", () => {
  test("constructEvent returns the typed event for a valid signature", () => {
    const wh = new WebhooksResource(SECRET);
    const event = wh.constructEvent(raw, SIG);
    expect(event.event).toBe("collection.successful");
  });

  test("constructEvent throws authentication on a bad signature", () => {
    const wh = new WebhooksResource(SECRET);
    expect(() => wh.constructEvent(raw, "deadbeef")).toThrow(AfrikartError);
    try {
      wh.constructEvent(raw, "deadbeef");
    } catch (e) {
      expect((e as AfrikartError).category).toBe("authentication");
    }
  });

  test("handle returns a plain outcome any server can map (no framework coupling)", async () => {
    const wh = new WebhooksResource(SECRET);
    const seenEvents: string[] = [];
    const first = await wh.handle(raw, SIG, (e) => {
      seenEvents.push(e.event);
    });
    expect(first).toMatchObject({ ok: true, duplicate: false });

    const second = await wh.handle(raw, SIG, (e) => {
      seenEvents.push(e.event);
    });
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(seenEvents).toHaveLength(1);
  });

  test("handle returns 401 on a bad signature, 400 on a bad envelope", async () => {
    const wh = new WebhooksResource(SECRET);
    expect(await wh.handle(raw, "nope")).toMatchObject({ ok: false, status: 401 });

    const bad = JSON.stringify({ not_event: "x" });
    const badSig = createHmac("sha512", SECRET).update(bad).digest("hex");
    expect(await wh.handle(bad, badSig)).toMatchObject({ ok: false, status: 400 });
  });
});
