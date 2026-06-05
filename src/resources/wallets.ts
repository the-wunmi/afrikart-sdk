import { z } from "zod";

import { PaginatedList } from "../pagination.ts";
import type { Currency, Paginated } from "../types.ts";
import { validateInput } from "../validation.ts";
import { Resource } from "./base.ts";

export interface Wallet {
  currency: Currency;
  balance: number;
  availableBalance: number;
}

export interface BalanceLog {
  id: string;
  currency: Currency;
  type: "credit" | "debit";
  amount: number;
  balanceAfter: number;
  availableAfter: number;
  reference: string;
  description: string;
  createdAt: string;
}

export const topupInputSchema = z.object({
  currency: z.string().min(1),
  amount: z.number().positive("amount must be greater than 0"),
});

const walletSchema = z.looseObject({
  currency: z.string(),
  balance: z.number(),
  availableBalance: z.number(),
});

export type TopupInput = z.infer<typeof topupInputSchema>;

export class WalletsResource extends Resource {
  async list(): Promise<Wallet[]> {
    return (
      await this.http.request<Wallet[]>({
        method: "GET",
        path: "/wallets",
        auth: "secret",
        responseSchema: z.array(walletSchema),
      })
    ).data;
  }

  // Auto-paginating: `await` for the first page, or `for await` to walk all pages.
  logs(
    query: { currency?: Currency; type?: "credit" | "debit"; page?: number; limit?: number } = {},
  ): PaginatedList<BalanceLog> {
    return new PaginatedList<BalanceLog>(
      async (page, limit) =>
        (
          await this.http.request<Paginated<BalanceLog>>({
            method: "GET",
            path: "/wallets/logs",
            auth: "secret",
            query: { currency: query.currency, type: query.type, page, limit },
            responseSchema: z.looseObject({ results: z.array(z.unknown()) }),
          })
        ).data,
      { startPage: query.page, pageSize: query.limit },
    );
  }

  async topup(input: TopupInput): Promise<Wallet> {
    const path = "/wallets/topup";
    const body = validateInput(topupInputSchema, input, { method: "POST", path });
    return (
      await this.http.request<Wallet>({
        method: "POST",
        path,
        auth: "secret",
        body,
        responseSchema: walletSchema,
      })
    ).data;
  }
}
