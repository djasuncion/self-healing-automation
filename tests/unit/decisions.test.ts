import { describe, expect, test } from "vitest";
import { detect } from "../../src/engine/detect.ts";
import type { Evidence } from "../../src/engine/evidence.ts";
import { Breaker, expectedWrite, Gate } from "../../src/engine/gate.ts";
import { afterAttempts, decide, decideOnClaim } from "../../src/engine/policy.ts";
import { Shop } from "../../src/shop/services.ts";
import type { Inject, Order } from "../../src/shop/types.ts";

const order: Order = { order_id: "MF-1", customer_ref: "C-1", lines: [{ sku: "A", quantity: 1 }] };
const records = { prices_cents: { A: 18900 }, discount_fraction: 0.1 };

function setup(inject: Inject | null = null) {
  const shop = new Shop(records, inject);
  const breaker = new Breaker();
  const gate = new Gate(shop, order, breaker);
  const good = (service: "stock" | "invoice") => expectedWrite(service, order, records);
  return { shop, breaker, gate, good };
}

const healthy: Evidence = {
  order,
  message: order,
  execution: { status: "success", total_cents: 19051 },
  responses: [{ service: "price", path: "/price/v1", status: 200, body: {} }],
  writes: (["stock", "invoice"] as const).map((service) => ({
    service,
    order_id: "MF-1",
    outcome: "saved" as const,
    body: {},
    differences: [],
    breakerOpen: false,
  })),
};
const write = healthy.writes[0] as Evidence["writes"][number];

describe("gate", () => {
  test("lets a correct write through", () => {
    const { gate, good, shop, breaker } = setup();
    expect(gate.write("invoice", good("invoice"))).toMatchObject({ status: 200 });
    expect(shop.writes).toHaveLength(1);
    expect(breaker.isOpen).toBe(false);
  });

  const wrong: [string, (b: Record<string, unknown>) => unknown][] = [
    ["a wrong total", (b) => ({ ...b, total_cents: -170100 })],
    ["a total sent as text", (b) => ({ ...b, total_cents: "19051" })],
    ["another order", (b) => ({ ...b, order_id: "MF-2" })],
    ["another customer", (b) => ({ ...b, customer_ref: "C-2" })],
    ["an extra field", (b) => ({ ...b, refund: true })],
    ["no body", () => null],
  ];
  test.each(wrong)("holds %s with a 202, writes nothing and opens the breaker", (_, change) => {
    const { gate, good, shop, breaker } = setup();
    expect(gate.write("invoice", change(good("invoice")))).toMatchObject({ status: 202 });
    expect(shop.writes).toEqual([]);
    expect(breaker.isOpen).toBe(true);
    expect(gate.attempts[0]).toMatchObject({ outcome: "held" });
  });

  test("holds a correct write while the breaker is open", () => {
    const { gate, good, shop, breaker } = setup();
    breaker.open();
    gate.write("stock", good("stock"));
    expect(shop.writes).toEqual([]);
  });

  test("a wrong stock quantity stops the later invoice too", () => {
    const { gate, good, shop } = setup();
    gate.write("stock", { ...good("stock"), lines: [{ sku: "A", quantity: 2 }] });
    gate.write("invoice", good("invoice"));
    expect(shop.writes).toEqual([]);
  });

  test("a lost reply is unknown, opens the breaker, and a retry writes nothing", () => {
    const { gate, good, shop, breaker } = setup({ type: "write_outcome_unknown", service: "invoice", mode: "reset" });
    gate.write("invoice", good("invoice"));
    gate.write("invoice", good("invoice"));
    expect(gate.attempts.map((a) => a.outcome)).toEqual(["unknown", "held"]);
    expect(breaker.isOpen).toBe(true);
    expect(shop.writes).toHaveLength(1);
  });

  test("a refused write opens the breaker", () => {
    const { gate, good, breaker } = setup({ type: "access_refused", service: "stock", status: 401 });
    gate.write("stock", good("stock"));
    expect(gate.attempts[0]?.outcome).toBe("refused");
    expect(breaker.isOpen).toBe(true);
  });
});

describe("detector", () => {
  test("a healthy run has no problems", () => expect(detect(healthy, records)).toEqual([]));

  test("a green run with a wrong total is a failure", () => {
    const e = { ...healthy, execution: { status: "success" as const, total_cents: -190512 } };
    expect(detect(e, records)).toContainEqual({ kind: "wrong_total", expected: 19051, got: -190512 });
  });

  const faults: [string, Partial<Evidence>, string][] = [
    ["a failed run", { execution: { status: "error", node: "Get price", message: "410" } }, "run_failed"],
    ["no response in time", { execution: { status: "timeout" } }, "run_timed_out"],
    ["a service error", { responses: [{ service: "price", path: "/price/v1", status: 410, body: {} }] }, "service_error"],
    ["a lost reply", { responses: [{ service: "invoice", path: "/invoice", status: "lost", body: null }] }, "service_error"],
    ["a held write", { writes: [{ ...write, outcome: "held", differences: ["lines"] }] }, "wrong_write"],
    ["a missing invoice", { writes: [write] }, "wrong_write_count"],
    ["a repeated invoice", { writes: [...healthy.writes, ...healthy.writes] }, "wrong_write_count"],
  ];
  test.each(faults)("detects %s", (_, change, kind) => {
    expect(detect({ ...healthy, ...change }, records).map((p) => p.kind)).toContain(kind);
  });
});

describe("policy", () => {
  test("ordinary evidence may be repaired", () => expect(decide(healthy)).toEqual({ kind: "repair" }));

  test.each([401, 403])("a %i escalates", (status) => {
    const e: Evidence = { ...healthy, responses: [{ service: "price", path: "/price/v1", status, body: {} }] };
    expect(decide(e)).toEqual({ kind: "escalate", reason: "access_refused" });
  });

  test("an unknown write escalates", () => {
    expect(decide({ ...healthy, writes: [{ ...write, outcome: "unknown" }] })).toMatchObject({ reason: "write_outcome_unknown" });
  });

  test("a write for another order escalates", () => {
    expect(decide({ ...healthy, writes: [{ ...write, order_id: "MF-9" }] })).toMatchObject({ reason: "conflicting_evidence" });
  });

  const sure = { cause: "unit_changed" as const, confidence: 0.9, refused: false };
  test("a confident claim that fits may be repaired", () => expect(decideOnClaim(healthy, sure)).toEqual({ kind: "repair" }));

  test.each([
    ["ai_refused", { ...sure, refused: true }],
    ["unknown_cause", { ...sure, cause: "other" as const }],
    ["low_confidence", { ...sure, confidence: 0.59 }],
    ["low_confidence", { ...sure, confidence: Number.NaN }],
    ["conflicting_evidence", { ...sure, cause: "endpoint_moved" as const }],
    ["conflicting_evidence", { ...sure, cause: "access_refused" as const }],
    ["conflicting_evidence", { ...sure, cause: "write_outcome_unknown" as const }],
  ])("escalates with %s", (reason, claim) => expect(decideOnClaim(healthy, claim)).toMatchObject({ reason }));

  test("a 410 that the claim ignores escalates", () => {
    const e: Evidence = { ...healthy, responses: [{ service: "price", path: "/price/v1", status: 410, body: {} }] };
    expect(decideOnClaim(e, sure)).toMatchObject({ reason: "conflicting_evidence" });
    expect(decideOnClaim(e, { ...sure, cause: "endpoint_moved" })).toEqual({ kind: "repair" });
  });

  test("a confident claim cannot override a refusal", () => {
    const e: Evidence = { ...healthy, responses: [{ service: "price", path: "/price/v1", status: 401, body: {} }] };
    expect(decideOnClaim(e, { ...sure, confidence: 1 })).toMatchObject({ kind: "escalate" });
  });

  test("three attempts are the limit", () => {
    expect(afterAttempts(2)).toEqual({ kind: "repair" });
    expect(afterAttempts(3)).toMatchObject({ reason: "attempts_used" });
  });
});
