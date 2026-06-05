import type { Chargeback } from "../types.ts";
import { Resource } from "./base.ts";

export class SimulateResource extends Resource {
  async settleCollection(input: { reference: string; status?: string; channel?: string }): Promise<unknown> {
    return (await this.http.request({ method: "POST", path: "/simulate/collections/settle", auth: "none", body: input })).raw;
  }

  async completeCheckout(reference: string, input: { type?: string; status?: string } = {}): Promise<unknown> {
    return (
      await this.http.request({
        method: "POST",
        path: `/simulate/checkout/complete/${encodeURIComponent(reference)}`,
        auth: "none",
        body: input,
      })
    ).raw;
  }

  async chargeback(input: { paymentReference: string; amount?: number; reason?: string }): Promise<Chargeback> {
    return (await this.http.request<Chargeback>({ method: "POST", path: "/simulate/chargeback", auth: "secret", body: input })).data;
  }
}
