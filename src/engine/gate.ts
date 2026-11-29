import { isDeepStrictEqual } from "node:util";
import { expectedTotal } from "../shop/calculator.ts";
import type { Reply, Shop } from "../shop/services.ts";
import type { Order, ShopRecords, WriteService } from "../shop/types.ts";
import type { WriteAttempt } from "./evidence.ts";

export class Breaker {
  #open = false;
  get isOpen(): boolean {
    return this.#open;
  }
  open(): void {
    this.#open = true;
  }
  close(): void {
    this.#open = false;
  }
}

export function expectedWrite(service: WriteService, order: Order, records: ShopRecords): Record<string, unknown> {
  const { order_id, customer_ref, lines } = order;
  return service === "stock" ? { order_id, lines } : { order_id, customer_ref, total_cents: expectedTotal(order, records) };
}

export function compareWrite(service: WriteService, body: unknown, order: Order, records: ShopRecords) {
  const got = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const want = expectedWrite(service, order, records);
  const keys = [...new Set([...Object.keys(want), ...Object.keys(got)])];
  return {
    order_id: typeof got.order_id === "string" ? got.order_id : null,
    differences: keys.filter((key) => !isDeepStrictEqual(want[key], got[key])),
  };
}

const HELD: Reply = { kind: "reply", status: 202, body: { held: true } };

/** The only way to a write service. Holds anything the calculator does not agree with. */
export class Gate {
  readonly attempts: WriteAttempt[] = [];
  readonly #shop: Shop;
  readonly #order: Order;
  readonly #breaker: Breaker;

  constructor(shop: Shop, order: Order, breaker: Breaker) {
    this.#shop = shop;
    this.#order = order;
    this.#breaker = breaker;
  }

  write(service: WriteService, body: unknown): Reply {
    const { order_id, differences } = compareWrite(service, body, this.#order, this.#shop.records);
    const breakerOpen = this.#breaker.isOpen;
    const note = (outcome: WriteAttempt["outcome"]) => this.attempts.push({ service, order_id, body: structuredClone(body), outcome, differences, breakerOpen });

    if (breakerOpen || differences.length > 0) {
      this.#breaker.open();
      note("held");
      return HELD;
    }
    const reply = this.#shop.write(service, this.#order.order_id, body);
    note(reply.kind === "lost" ? "unknown" : reply.status === 200 ? "saved" : "refused");
    if (reply.kind === "lost" || reply.status !== 200) this.#breaker.open();
    return reply;
  }
}
