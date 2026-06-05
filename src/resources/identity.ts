import { z } from "zod";

import type { AccountResolution } from "../types.ts";
import { validateInput } from "../validation.ts";
import { Resource } from "./base.ts";

export const verifyAccountInputSchema = z.object({
  accountNumber: z.string().min(1, "accountNumber is required"),
  bankCode: z.string().min(1, "bankCode is required"),
});

const accountResolutionSchema = z.looseObject({
  accountName: z.string(),
  resolved: z.boolean(),
});

export type VerifyAccountInput = z.infer<typeof verifyAccountInputSchema>;

export class IdentityResource extends Resource {
  async verifyAccount(input: VerifyAccountInput): Promise<AccountResolution> {
    const path = "/identity/verify-account-number";
    const body = validateInput(verifyAccountInputSchema, input, { method: "POST", path });
    const res = await this.http.request<AccountResolution>({
      method: "POST",
      path,
      auth: "secret",
      body,
      responseSchema: accountResolutionSchema,
    });
    return res.data;
  }
}
