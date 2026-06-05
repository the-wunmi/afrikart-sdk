import { type AfrikartConfigInput, resolveConfig } from "./config.ts";
import { HttpClient } from "./http.ts";
import { AfrikartEmitter, type AfrikartEventName, type AfrikartListener } from "./instrumentation.ts";
import { CheckoutResource } from "./resources/checkout.ts";
import { ConversionsResource } from "./resources/conversions.ts";
import { EventsResource } from "./resources/events.ts";
import { IdentityResource } from "./resources/identity.ts";
import { PayoutsResource } from "./resources/payouts.ts";
import { SimulateResource } from "./resources/simulate.ts";
import { WalletsResource } from "./resources/wallets.ts";
import { WebhooksResource } from "./resources/webhooks.ts";

export type { IdempotentOptions } from "./resources/payouts.ts";

export class AfrikartClient {
  private readonly http: HttpClient;
  private readonly emitter: AfrikartEmitter;

  readonly checkout: CheckoutResource;
  readonly identity: IdentityResource;
  readonly wallets: WalletsResource;
  readonly conversions: ConversionsResource;
  readonly payouts: PayoutsResource;
  readonly events: EventsResource;
  readonly simulate: SimulateResource;
  readonly webhooks: WebhooksResource;

  constructor(config: AfrikartConfigInput = {}) {
    const cfg = resolveConfig(config);
    this.emitter = new AfrikartEmitter((err, event) =>
      cfg.logger.error("afrikart.listener_error", { event, err: String(err) }),
    );
    this.http = new HttpClient(cfg, this.emitter);

    this.identity = new IdentityResource(this.http);
    this.checkout = new CheckoutResource(this.http);
    this.wallets = new WalletsResource(this.http);
    this.conversions = new ConversionsResource(this.http);
    this.payouts = new PayoutsResource(this.http, this.identity);
    this.events = new EventsResource(this.http);
    this.simulate = new SimulateResource(this.http);
    this.webhooks = new WebhooksResource(cfg.webhookSecret);
  }

  on<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): this {
    this.emitter.on(event, listener);
    return this;
  }

  once<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): this {
    this.emitter.once(event, listener);
    return this;
  }

  off<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): this {
    this.emitter.off(event, listener);
    return this;
  }
}

export function createClient(config: AfrikartConfigInput = {}): AfrikartClient {
  return new AfrikartClient(config);
}
