import { z } from "zod";

import type { Payment } from "../types.ts";
import { validateInput } from "../validation.ts";
import { Resource } from "./base.ts";

export interface CheckoutInitiateResult {
  reference: string;
  checkoutUrl: string;
  payment: Payment;
}

export const customerSchema = z.object({
  name: z.string().min(1, "customer.name is required"),
  email: z.email("customer.email must be a valid email"),
});

export const checkoutInitiateInputSchema = z.object({
  amount: z.number().positive("amount must be greater than 0"),
  currency: z.string().optional(),
  reference: z.string().optional(),
  feeBearer: z.enum(["business", "customer"]).optional(),
  customer: customerSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
  redirectUrl: z.string().optional(),
});

const checkoutInitiateResultSchema = z.looseObject({
  reference: z.string(),
  checkoutUrl: z.string(),
});
const paymentSchema = z.looseObject({
  reference: z.string(),
  amount: z.number(),
  currency: z.string(),
  status: z.string(),
});

export type Customer = z.infer<typeof customerSchema>;
export type CheckoutInitiateInput = z.infer<typeof checkoutInitiateInputSchema>;

export class CheckoutResource extends Resource {
  async initiate(input: CheckoutInitiateInput): Promise<CheckoutInitiateResult> {
    const path = "/checkout/initiate";
    const body = validateInput(checkoutInitiateInputSchema, input, { method: "POST", path });
    const res = await this.http.request<CheckoutInitiateResult>({
      method: "POST",
      path,
      auth: "public",
      body,
      responseSchema: checkoutInitiateResultSchema,
      idempotent: true,
    });
    return res.data;
  }

  async get(reference: string): Promise<Payment> {
    const res = await this.http.request<Payment>({
      method: "GET",
      path: `/checkout/payments/${encodeURIComponent(reference)}`,
      auth: "secret",
      responseSchema: paymentSchema,
    });
    return res.data;
  }
}
