import type { Inject, Order, ReadService, Service, ShopRecords, WriteService } from "./types.ts";

export type Reply = { kind: "reply"; status: number; body: unknown } | { kind: "lost"; mode: "timeout" | "reset" };
export type WriteRow = { service: WriteService; order_id: string; body: unknown };
export type LogRow = { service: Service; path: string; status: number | "lost"; body: unknown };

/** The order message as the shop sends it. */
export function sendOrder(order: Order, inject: Inject | null): unknown {
  if (inject?.type !== "input_field_renamed") return structuredClone(order);
  const { from, to } = inject;
  const rename = (line: object) => Object.fromEntries(Object.entries(line).map(([k, v]) => [k === from ? to : k, v]));
  return { ...order, lines: order.lines.map(rename) };
}

/** Mock shop. One instance per workflow copy, so candidate writes stay isolated. */
export class Shop {
  readonly writes: WriteRow[] = [];
  readonly log: LogRow[] = [];
  readonly records: ShopRecords;
  readonly inject: Inject | null;

  constructor(records: ShopRecords, inject: Inject | null) {
    this.records = records;
    this.inject = inject;
  }

  #logged(service: Service, path: string, reply: Reply): Reply {
    const seen = reply.kind === "lost" ? { status: "lost" as const, body: null } : { status: reply.status, body: reply.body };
    this.log.push(structuredClone({ service, path, ...seen }));
    return reply;
  }

  read(service: ReadService, path: string, sku?: string): Reply {
    const reply = (status: number, body: unknown) => this.#logged(service, path, { kind: "reply", status, body });
    const i = this.inject;
    if (i?.type === "access_refused" && i.service === service) return reply(i.status, { error: "access refused" });
    const moved = i?.type === "endpoint_moved" && i.service === service ? i.to : null;
    if (moved && path === `/${service}/v1`) return reply(410, { error: "endpoint retired", moved_to: moved });
    if (![`/${service}/v1`, `/${service}/v2`, moved].includes(path)) return reply(404, { error: "no such endpoint" });

    let body: unknown;
    if (service === "price") {
      const prices = this.records.prices_cents;
      if (sku === undefined || !Object.hasOwn(prices, sku)) return reply(422, { error: "unknown sku" });
      body = { sku, unit_cents: prices[sku] };
    } else if (i?.type === "unit_changed") {
      body = { value: Math.round(this.records.discount_fraction * 100), unit: "percent" };
    } else {
      body = { value: this.records.discount_fraction, unit: "fraction" };
    }
    if (i?.type === "response_shape_changed" && i.service === service) {
      body = i.wrap.reduceRight<unknown>((inner, key) => ({ [key]: inner }), body);
    }
    return reply(200, body);
  }

  /** Called only by the gate. A repeat of the same order and step never writes twice. */
  write(service: WriteService, order_id: string, body: unknown): Reply {
    const path = `/${service}`;
    const i = this.inject;
    if (i?.type === "access_refused" && i.service === service) {
      return this.#logged(service, path, { kind: "reply", status: i.status, body: { error: "access refused" } });
    }
    const repeat = this.writes.some((w) => w.service === service && w.order_id === order_id);
    if (!repeat) this.writes.push({ service, order_id, body: structuredClone(body) });
    if (i?.type === "write_outcome_unknown" && i.service === service) {
      return this.#logged(service, path, { kind: "lost", mode: i.mode });
    }
    return this.#logged(service, path, { kind: "reply", status: 200, body: { saved: true, repeat } });
  }
}
