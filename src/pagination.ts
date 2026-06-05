// Auto-paginating list: both awaitable and async-iterable. 
// Stops at an empty/short page or once `total` is reached.

import type { Paginated } from "./types.ts";

const MAX_PAGE_SIZE = 100;

export class PaginatedList<T> implements PromiseLike<Paginated<T>>, AsyncIterable<T> {
  constructor(
    private readonly fetchPage: (page: number, limit: number) => Promise<Paginated<T>>,
    private readonly opts: { startPage?: number; pageSize?: number } = {},
  ) {}

  private get pageSize(): number {
    return Math.min(this.opts.pageSize ?? 50, MAX_PAGE_SIZE);
  }
  private get startPage(): number {
    return this.opts.startPage ?? 1;
  }

  // Makes the list awaitable → resolves to the first page.
  then<R1 = Paginated<T>, R2 = never>(
    onfulfilled?: ((value: Paginated<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.firstPage().then(onfulfilled, onrejected);
  }

  firstPage(): Promise<Paginated<T>> {
    return this.fetchPage(this.startPage, this.pageSize);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    let page = this.startPage;
    let seen = 0;
    for (;;) {
      const res = await this.fetchPage(page, this.pageSize);
      for (const item of res.results) yield item;
      seen += res.results.length;
      if (res.results.length === 0 || res.results.length < this.pageSize) break;
      if (typeof res.total === "number" && seen >= res.total) break;
      page += 1;
    }
  }

  async toArray(): Promise<T[]> {
    const out: T[] = [];
    for await (const item of this) out.push(item);
    return out;
  }
}
