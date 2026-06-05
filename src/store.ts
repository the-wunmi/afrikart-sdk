export type MaybePromise<T> = T | Promise<T>;

export interface IdempotencyStore {
  reserve(key: string): MaybePromise<boolean>;
  release(key: string): MaybePromise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly seen = new Set<string>();
  constructor(private readonly cap = 10_000) {}

  reserve(key: string): boolean {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    if (this.seen.size > this.cap) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }

  release(key: string): void {
    this.seen.delete(key);
  }
}
