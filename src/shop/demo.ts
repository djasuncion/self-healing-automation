import type { Failure } from "../engine/server.ts";
import type { Inject, Order, ShopRecords } from "./types.ts";

/** The invented shop used by the live page. Separate from the scored cases. */
export const demoRecords: ShopRecords = { prices_cents: { "TENT-2": 18900, "LAMP-1": 2495, "BOOT-9": 12950 }, discount_fraction: 0.1 };

const failures: [string, Inject][] = [
  ["The shop renames an order field", { type: "input_field_renamed", from: "quantity", to: "qty" }],
  ["The price reply changes shape", { type: "response_shape_changed", service: "price", wrap: ["data"] }],
  ["The price address is retired", { type: "endpoint_moved", service: "price", to: "/price/v2" }],
  ["The discount changes its unit", { type: "unit_changed", unit: "percent" }],
  ["A service refuses access", { type: "access_refused", service: "invoice", status: 401 }],
  ["An invoice reply is lost", { type: "write_outcome_unknown", service: "invoice", mode: "timeout" }],
];

const order = (n: number): Order => ({
  order_id: `MF-30${n}-${Date.now().toString(36)}`,
  customer_ref: "C-300",
  lines: [{ sku: "TENT-2", quantity: 2 }, { sku: "LAMP-1", quantity: 3 }],
});

export const demoFailures: Failure[] = failures.map(([label, inject], index) => ({
  label,
  inject,
  get order() {
    return order(index + 1);
  },
}));
