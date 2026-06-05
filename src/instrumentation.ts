import { EventEmitter } from "node:events";

import type { CircuitState } from "./retry.ts";
import type { ErrorCategory } from "./errors.ts";

export interface RequestStartEvent {
  correlationId: string;
  method: string;
  path: string;
  /** 1-based attempt number. */
  attempt: number;
  maxAttempts: number;
  idempotent: boolean;
}

export interface ResponseEvent {
  correlationId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  /** Total attempts made, including the successful one. */
  attempts: number;
}

export interface RetryEvent {
  correlationId: string;
  method: string;
  path: string;
  /** The attempt that just failed (1-based). */
  attempt: number;
  category: ErrorCategory;
  delayMs: number;
}

export interface ErrorEvent {
  correlationId: string;
  method: string;
  path: string;
  category: ErrorCategory;
  status?: number;
  durationMs: number;
  attempts: number;
}

export interface CircuitStateChangeEvent {
  from: CircuitState;
  to: CircuitState;
}

export interface AfrikartEvents {
  request: RequestStartEvent;
  response: ResponseEvent;
  retry: RetryEvent;
  error: ErrorEvent;
  circuit: CircuitStateChangeEvent;
}

export type AfrikartEventName = keyof AfrikartEvents;
export type AfrikartListener<E extends AfrikartEventName> = (payload: AfrikartEvents[E]) => void;

export class AfrikartEmitter {
  private readonly ee = new EventEmitter();
  private readonly wrappers = new WeakMap<AfrikartListener<AfrikartEventName>, (p: unknown) => void>();

  constructor(private readonly onListenerError: (err: unknown, event: AfrikartEventName) => void = () => {}) {
    this.ee.setMaxListeners(0);
  }

  private wrap<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): (p: unknown) => void {
    const wrapped = (payload: unknown) => {
      try {
        listener(payload as AfrikartEvents[E]);
      } catch (err) {
        this.onListenerError(err, event);
      }
    };
    this.wrappers.set(listener as AfrikartListener<AfrikartEventName>, wrapped);
    return wrapped;
  }

  on<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): this {
    this.ee.on(event, this.wrap(event, listener));
    return this;
  }

  once<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): this {
    this.ee.once(event, this.wrap(event, listener));
    return this;
  }

  off<E extends AfrikartEventName>(event: E, listener: AfrikartListener<E>): this {
    const wrapped = this.wrappers.get(listener as AfrikartListener<AfrikartEventName>);
    if (wrapped) this.ee.off(event, wrapped);
    return this;
  }

  emit<E extends AfrikartEventName>(event: E, payload: AfrikartEvents[E]): void {
    if (event === "error" && this.ee.listenerCount("error") === 0) return;
    this.ee.emit(event, payload);
  }

  listenerCount(event: AfrikartEventName): number {
    return this.ee.listenerCount(event);
  }
}
