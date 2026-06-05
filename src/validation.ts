import type { z } from "zod";

import { ValidationError } from "./errors.ts";

function summarizeIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

export function validateInput<S extends z.ZodType>(
  schema: S,
  value: unknown,
  request: { method: string; path: string },
): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(`Invalid input — ${summarizeIssues(result.error)}`, {
      retryable: false,
      request,
      body: result.error.issues,
    });
  }
  return result.data;
}
