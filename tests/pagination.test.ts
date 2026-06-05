import { describe, expect, test } from "bun:test";

import { AfrikartClient } from "../src/client.ts";
import type { AfrikartConfigInput } from "../src/config.ts";

function pagedFetch() {
  const pages: Record<number, { results: unknown[]; total: number }> = {
    1: { results: [{ id: "l1" }, { id: "l2" }], total: 5 },
    2: { results: [{ id: "l3" }, { id: "l4" }], total: 5 },
    3: { results: [{ id: "l5" }], total: 5 },
  };
  const calls: number[] = [];
  const fn = (async (url: string) => {
    const page = Number(new URL(url).searchParams.get("page") ?? "1");
    calls.push(page);
    return new Response(JSON.stringify({ success: true, data: pages[page] ?? { results: [], total: 5 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function client(fetchImpl: typeof fetch, overrides: Partial<AfrikartConfigInput> = {}): AfrikartClient {
  return new AfrikartClient({
    baseUrl: "https://sandbox.example",
    secretKey: "sk",
    publicKey: "pk",
    webhookSecret: "wh",
    fetch: fetchImpl,
    ...overrides,
  });
}

describe("auto-pagination", () => {
  test("awaiting returns just the first page (back-compatible)", async () => {
    const { fn, calls } = pagedFetch();
    const c = client(fn);
    const page = await c.wallets.logs({ currency: "NGN", limit: 2 });
    expect(page.results).toHaveLength(2);
    expect(page.total).toBe(5);
    expect(calls).toEqual([1]);
  });

  test("for-await iterates every item across pages, lazily", async () => {
    const { fn, calls } = pagedFetch();
    const c = client(fn);
    const ids: string[] = [];
    for await (const log of c.wallets.logs({ currency: "NGN", limit: 2 })) {
      ids.push((log as { id: string }).id);
    }
    expect(ids).toEqual(["l1", "l2", "l3", "l4", "l5"]);
    expect(calls).toEqual([1, 2, 3]);
  });

  test("toArray() collects everything", async () => {
    const { fn } = pagedFetch();
    const c = client(fn);
    const all = await c.wallets.logs({ limit: 2 }).toArray();
    expect(all).toHaveLength(5);
  });

  test("stops at total without fetching an extra empty page", async () => {
    const { fn, calls } = pagedFetch();
    const c = client(fn);
    for await (const _ of c.wallets.logs({ limit: 2 })) void _;
    expect(calls).not.toContain(4);
  });
});
