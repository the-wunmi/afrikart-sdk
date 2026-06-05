import { z } from "zod";

import { QuoteExpiredError } from "../errors.ts";
import { PaginatedList } from "../pagination.ts";
import type { Conversion, Currency, Paginated, Quote } from "../types.ts";
import { validateInput } from "../validation.ts";
import { Resource } from "./base.ts";

function isQuoteExpired(quote: Pick<Quote, "expireAt">, now: number = Date.now()): boolean {
  const expireAt = Date.parse(quote.expireAt);
  if (Number.isNaN(expireAt)) return true;
  return now >= expireAt;
}

export const quoteInputSchema = z.object({
  sourceCurrency: z.string().min(1),
  destinationCurrency: z.string().min(1),
  amount: z.number().positive("amount must be greater than 0"),
  action: z.string().optional(),
});

export const conversionExecuteInputSchema = z.object({
  quoteReference: z.string().min(1, "quoteReference is required"),
});

const quoteSchema = z.looseObject({
  reference: z.string(),
  rate: z.number(),
  expireAt: z.string(),
});
const conversionSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
});

export type QuoteInput = z.infer<typeof quoteInputSchema>;
export type ConversionExecuteInput = z.infer<typeof conversionExecuteInputSchema>;

export class ConversionsResource extends Resource {
  async quote(input: QuoteInput): Promise<Quote> {
    const path = "/conversions/quotes";
    const body = validateInput(quoteInputSchema, input, { method: "POST", path });
    return (
      await this.http.request<Quote>({
        method: "POST",
        path,
        auth: "secret",
        body,
        responseSchema: quoteSchema,
        idempotent: true,
      })
    ).data;
  }

  async execute(input: ConversionExecuteInput, opts: { quote?: Quote } = {}): Promise<Conversion> {
    const path = "/conversions";
    const body = validateInput(conversionExecuteInputSchema, input, { method: "POST", path });
    if (opts.quote && isQuoteExpired(opts.quote)) {
      throw new QuoteExpiredError("Refusing to execute an expired quote", {
        retryable: false,
        request: { method: "POST", path },
      });
    }
    return (
      await this.http.request<Conversion>({
        method: "POST",
        path,
        auth: "secret",
        body,
        responseSchema: conversionSchema,
      })
    ).data;
  }

  // Auto-paginating list (await for the first page, or `for await` for every item).
  list(query: { sourceCurrency?: Currency; destinationCurrency?: Currency; page?: number; limit?: number } = {}): PaginatedList<Conversion> {
    return new PaginatedList<Conversion>(
      async (page, limit) =>
        (
          await this.http.request<Paginated<Conversion>>({
            method: "GET",
            path: "/conversions",
            auth: "secret",
            query: { sourceCurrency: query.sourceCurrency, destinationCurrency: query.destinationCurrency, page, limit },
            responseSchema: z.looseObject({ results: z.array(z.unknown()) }),
          })
        ).data,
      { startPage: query.page, pageSize: query.limit },
    );
  }
}
