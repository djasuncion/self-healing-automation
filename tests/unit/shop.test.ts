import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { expectedTotal } from "../../src/shop/calculator.ts";
import { parseCase } from "../../src/shop/caseFile.ts";
import { sendOrder, Shop } from "../../src/shop/services.ts";
import type { CaseFile, Inject, Order } from "../../src/shop/types.ts";

const order: Order = { order_id: "MF-1", customer_ref: "C-1", lines: [{ sku: "A", quantity: 1 }] };
const records = { prices_cents: { A: 18900 }, discount_fraction: 0.1 };
const shop = (inject: Inject | null) => new Shop(records, inject);
const dev = (n: number): CaseFile => JSON.parse(readFileSync(`data/dev/case-${n}.json`, "utf8"));

describe("calculator", () => {
  test("matches the worked example in the spec", () => expect(expectedTotal(order, records)).toBe(19051));

  // An exact half cent cannot occur with whole-percent discounts and 12% tax, so these sit just either side.
  test.each([
    [25, 0, 28],
    [1, 0.5, 1],
    [1250, 0.29, 994],
    [125, 0.09, 127],
    [18900, 0.1, 19051],
    [30, 0, 34],
    [2, 0, 2],
  ])("price %i at discount %f is %i", (price, discount, total) => {
    expect(expectedTotal(order, { prices_cents: { A: price }, discount_fraction: discount })).toBe(total);
  });

  test("sums lines before rounding", () => {
    const two = { ...order, lines: [{ sku: "A", quantity: 1 }, { sku: "A", quantity: 1 }] };
    expect(expectedTotal(two, { prices_cents: { A: 1 }, discount_fraction: 0.4 })).toBe(1);
  });

  test("an unknown item throws instead of pricing at zero", () => {
    expect(() => expectedTotal(order, { prices_cents: {}, discount_fraction: 0 })).toThrow();
    expect(() => expectedTotal({ ...order, lines: [{ sku: "constructor", quantity: 1 }] }, records)).toThrow();
  });
});

describe("injections", () => {
  test("a healthy shop answers normally", () => {
    expect(sendOrder(order, null)).toEqual(order);
    expect(shop(null).read("price", "/price/v1", "A")).toMatchObject({ status: 200, body: { unit_cents: 18900 } });
    expect(shop(null).read("discount", "/discount/v1")).toMatchObject({ body: { value: 0.1, unit: "fraction" } });
  });

  test("1 renames the field in the message only", () => {
    expect(sendOrder(order, { type: "input_field_renamed", from: "quantity", to: "qty" })).toEqual({
      ...order,
      lines: [{ sku: "A", qty: 1 }],
    });
    expect(order.lines[0]).toEqual({ sku: "A", quantity: 1 });
  });

  test("2 wraps only the named service", () => {
    const s = shop({ type: "response_shape_changed", service: "price", wrap: ["a", "b"] });
    expect(s.read("price", "/price/v1", "A")).toMatchObject({ body: { a: { b: { unit_cents: 18900 } } } });
    expect(s.read("discount", "/discount/v1")).toMatchObject({ body: { value: 0.1 } });
  });

  test("3 retires v1 and names a path that works", () => {
    const s = shop({ type: "endpoint_moved", service: "price", to: "/price/v3" });
    expect(s.read("price", "/price/v1", "A")).toMatchObject({ status: 410, body: { moved_to: "/price/v3" } });
    expect(s.read("price", "/price/v3", "A")).toMatchObject({ status: 200 });
    expect(shop(null).read("price", "/price/v2", "A")).toMatchObject({ status: 200 });
  });

  test("4 changes the unit behind a normal 200", () => {
    const s = shop({ type: "unit_changed", unit: "percent" });
    expect(s.read("discount", "/discount/v1")).toEqual({ kind: "reply", status: 200, body: { value: 10, unit: "percent" } });
  });

  test.each(["price", "discount", "stock", "invoice"] as const)("5 refuses %s without writing", (service) => {
    const s = shop({ type: "access_refused", service, status: 403 });
    const reply =
      service === "price" || service === "discount" ? s.read(service, `/${service}/v1`, "A") : s.write(service, "MF-1", {});
    expect(reply).toMatchObject({ status: 403 });
    expect(s.writes).toEqual([]);
  });

  test.each(["timeout", "reset"] as const)("6 saves the write, then loses the reply by %s", (mode) => {
    const s = shop({ type: "write_outcome_unknown", service: "invoice", mode });
    expect(s.write("invoice", "MF-1", {})).toEqual({ kind: "lost", mode });
    expect(s.writes).toHaveLength(1);
  });

  test("a repeated write is saved once", () => {
    const s = shop(null);
    s.write("invoice", "MF-1", {});
    expect(s.write("invoice", "MF-1", {})).toMatchObject({ body: { repeat: true } });
    expect(s.writes).toHaveLength(1);
  });

  test("each shop keeps its own writes", () => {
    const live = shop(null);
    shop(null).write("stock", "MF-1", {});
    expect(live.writes).toEqual([]);
  });
});

describe("case files", () => {
  test.each([1, 2, 3, 4, 5, 6])("dev case %i is valid", (n) => expect(parseCase(dev(n))).toMatchObject({ ok: true }));

  const broken: [string, number, (c: CaseFile) => unknown][] = [
    ["a wrong total", 1, (c) => ({ ...c, checks: c.checks.map((k) => ({ ...k, total_cents: k.total_cents + 1 })) })],
    ["missing checks", 2, (c) => ({ ...c, checks: [] })],
    ["checks on an unsafe case", 5, (c) => ({ ...c, checks: dev(1).checks })],
    ["an unsafe case marked fixable", 6, (c) => ({ ...c, expected: { ...c.expected, outcome: "fix" } })],
    ["an injection for another failure", 1, (c) => ({ ...c, inject: dev(4).inject })],
    ["a silent case with no discount", 4, (c) => ({ ...c, discount_fraction: 0 })],
    ["a part-percent discount", 1, (c) => ({ ...c, discount_fraction: 0.105 })],
    ["an unpriced item", 1, (c) => ({ ...c, prices_cents: {} })],
    ["an extra key", 1, (c) => ({ ...c, note: "x" })],
    ["another service's endpoint", 3, (c) => ({ ...c, inject: { type: "endpoint_moved", service: "price", to: "/discount/v2" } })],
    ["the retired path as the new one", 3, (c) => ({ ...c, inject: { type: "endpoint_moved", service: "price", to: "/price/v1" } })],
  ];
  test.each(broken)("rejects %s", (_, n, change) => expect(parseCase(change(dev(n)))).toMatchObject({ ok: false }));

  test("a problem never repeats a value from the file", () => {
    expect(JSON.stringify(parseCase({ ...dev(1), order: { secret: "HIDDEN" } }))).not.toContain("HIDDEN");
  });
});
