import { detect } from "../engine/detect.ts";
import { Breaker } from "../engine/gate.ts";
import { expectedTotal } from "../shop/calculator.ts";
import type { Inject, Order, ShopRecords } from "../shop/types.ts";
import type { WorkflowRunner } from "../workflow/runner.ts";
import type { Fields } from "./fields.ts";
import { sha256 } from "./patch.ts";

export type SuiteCase = { order: Order; records: ShopRecords; total_cents: number };
export type TestOutcome = { name: string; passed: boolean; detail: string };
export type SuiteRead = { ok: true; cases: SuiteCase[] } | { ok: false; problem: string };
export type Captured = { order: Order; records: ShopRecords; inject: Inject | null };
export type CandidateResult = { passed: boolean; outcomes: TestOutcome[] };

/** Hash of tests/original/suite.json with LF line endings. Changing the suite means changing this, in review. */
export const SUITE_SHA256 = "ea6a21d62ec985022c7dd749e12de631b3f2a128c176f15e465adb87d5f6b7e4";

export function readSuite(text: string): SuiteRead {
  const normal = text.replaceAll("\r\n", "\n");
  if (sha256(normal) !== SUITE_SHA256) return { ok: false, problem: "the original suite was changed" };
  return { ok: true, cases: JSON.parse(normal) as SuiteCase[] };
}

/** One run against its own isolated shop. Any held, missing, repeated or wrong write fails it. */
export async function checkOrder(
  runner: WorkflowRunner,
  name: string,
  fields: Fields,
  captured: Captured,
  total: number,
  onLive = false,
): Promise<TestOutcome> {
  const { evidence } = await runner.run({ ...captured, fields, breaker: new Breaker(), onLive });
  const problems = detect(evidence, captured.records);
  const got = evidence.execution.status === "success" ? evidence.execution.total_cents : evidence.execution.status;
  const passed = problems.length === 0 && got === total;
  const kinds = problems.map((p) => p.kind).join(", ");
  return { name, passed, detail: passed ? "ok" : `expected ${total}, got ${String(got)}. ${kinds}` };
}

/** The same failure with other prices and another discount, so a fix that hardcodes a value fails. */
export function variant({ order, records, inject }: Captured): Captured {
  const prices = Object.entries(records.prices_cents).map(([sku, cents]) => [sku, cents + 137]);
  const percent = (Math.round(records.discount_fraction * 100) + 7) % 51;
  return { order, inject, records: { prices_cents: Object.fromEntries(prices), discount_fraction: (percent || 7) / 100 } };
}

/** The new test's answer comes from the calculator, never from the AI. */
export async function testCandidate(
  runner: WorkflowRunner,
  readText: () => string,
  before: Fields,
  candidate: Fields,
  captured: Captured,
): Promise<CandidateResult> {
  const suite = readSuite(readText());
  if (!suite.ok) return { passed: false, outcomes: [{ name: "original suite", passed: false, detail: suite.problem }] };

  const outcomes: TestOutcome[] = [];
  for (const { order, records, total_cents } of suite.cases) {
    outcomes.push(await checkOrder(runner, `original ${order.order_id}`, candidate, { order, records, inject: null }, total_cents));
  }
  const total = expectedTotal(captured.order, captured.records);
  const old = await checkOrder(runner, "new test fails on the old version", before, captured, total);
  outcomes.push({ ...old, passed: !old.passed, detail: old.passed ? "it passed, so it proves nothing" : "ok" });
  outcomes.push(await checkOrder(runner, "new test passes on the candidate", candidate, captured, total));
  const other = variant(captured);
  const otherTotal = expectedTotal(other.order, other.records);
  outcomes.push(await checkOrder(runner, "new test passes with other values", candidate, other, otherTotal));

  const after = readSuite(readText());
  if (!after.ok) outcomes.push({ name: "original suite", passed: false, detail: after.problem });
  return { passed: outcomes.every((o) => o.passed), outcomes };
}
