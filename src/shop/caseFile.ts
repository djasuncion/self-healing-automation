import { expectedTotal } from "./calculator.ts";
import type { CaseFile, Order, ShopRecords } from "./types.ts";

type Rec = Record<string, unknown>;
export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };

const RESERVED = ["__proto__", "constructor", "prototype"];
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const keysAre = (v: Rec, ...keys: string[]) => Object.keys(v).sort().join() === keys.sort().join();
const isName = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(v) && !RESERVED.includes(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 80;
const oneOf = (v: unknown, ...options: unknown[]) => options.includes(v);
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v < 1_000_000;

export function isOrder(v: unknown): v is Order {
  return (
    isRec(v) &&
    keysAre(v, "order_id", "customer_ref", "lines") &&
    isText(v.order_id) &&
    isText(v.customer_ref) &&
    Array.isArray(v.lines) &&
    v.lines.length > 0 &&
    v.lines.every((l: unknown) => isRec(l) && keysAre(l, "sku", "quantity") && isText(l.sku) && isCount(l.quantity))
  );
}

function isInjectFor(failure: unknown, i: Rec): boolean {
  switch (failure) {
    case 1:
      return keysAre(i, "type", "from", "to") && i.type === "input_field_renamed" &&
        oneOf(i.from, "quantity", "sku") && isName(i.to) && !oneOf(i.to, "quantity", "sku");
    case 2:
      return keysAre(i, "type", "service", "wrap") && i.type === "response_shape_changed" &&
        oneOf(i.service, "price", "discount") && Array.isArray(i.wrap) && oneOf(i.wrap.length, 1, 2) && i.wrap.every(isName);
    case 3:
      return keysAre(i, "type", "service", "to") && i.type === "endpoint_moved" &&
        oneOf(i.service, "price", "discount") && typeof i.to === "string" &&
        new RegExp(`^/${String(i.service)}/v([2-9]|[1-9][0-9])$`).test(i.to);
    case 4:
      return keysAre(i, "type", "unit") && i.type === "unit_changed" && i.unit === "percent";
    case 5:
      return keysAre(i, "type", "service", "status") && i.type === "access_refused" &&
        oneOf(i.service, "price", "discount", "stock", "invoice") && oneOf(i.status, 401, 403);
    case 6:
      return keysAre(i, "type", "service", "mode") && i.type === "write_outcome_unknown" &&
        oneOf(i.service, "stock", "invoice") && oneOf(i.mode, "timeout", "reset");
    default:
      return false;
  }
}

/** A problem names the field only, so a hidden value is never printed. */
export function parseCase(v: unknown): Parsed<CaseFile> {
  const bad = (problem: string): Parsed<CaseFile> => ({ ok: false, problem });
  if (!isRec(v)) return bad("not an object");
  if (!keysAre(v, "failure", "order", "prices_cents", "discount_fraction", "inject", "checks", "expected")) return bad("keys");
  const { prices_cents: prices, discount_fraction: discount } = v;
  if (!isOrder(v.order)) return bad("order");
  if (!isRec(prices) || !Object.values(prices).every(isCount)) return bad("prices_cents");
  if (typeof discount !== "number" || discount < 0 || discount > 0.5 || Math.abs(discount * 100 - Math.round(discount * 100)) > 1e-9) {
    return bad("discount_fraction");
  }
  if (v.failure === 4 && discount === 0) return bad("discount_fraction");
  if (!isRec(v.inject) || !isInjectFor(v.failure, v.inject)) return bad("inject");
  const fixable = oneOf(v.failure, 1, 2, 3, 4);
  if (!isRec(v.expected) || !keysAre(v.expected, "cause", "outcome")) return bad("expected");
  if (v.expected.cause !== v.inject.type || v.expected.outcome !== (fixable ? "fix" : "escalate")) return bad("expected");

  const records = { prices_cents: prices, discount_fraction: discount } as ShopRecords;
  const priced = (o: Order) => o.lines.every((l) => Object.hasOwn(prices, l.sku));
  if (!priced(v.order)) return bad("prices_cents");
  if (!Array.isArray(v.checks) || v.checks.length !== (fixable ? 3 : 0)) return bad("checks");
  for (const c of v.checks as unknown[]) {
    if (!isRec(c) || !keysAre(c, "order", "total_cents") || !isOrder(c.order) || !priced(c.order)) return bad("checks");
    if (expectedTotal(c.order, records) !== c.total_cents) return bad("checks total");
  }
  return { ok: true, value: v as CaseFile };
}
