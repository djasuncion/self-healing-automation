import type { Order, ShopRecords } from "./types.ts";

/** Integer arithmetic only: 12% tax on the discounted subtotal, rounded half up once. */
export function expectedTotal(order: Order, records: ShopRecords): number {
  const percentOff = Math.round(records.discount_fraction * 100);
  let subtotal = 0;
  for (const line of order.lines) {
    const price = Object.hasOwn(records.prices_cents, line.sku) ? records.prices_cents[line.sku] : undefined;
    if (price === undefined) throw new Error("no price record for an ordered item");
    subtotal += price * line.quantity;
  }
  return Math.floor((subtotal * (100 - percentOff) * 112 + 5000) / 10000);
}
