import { expectedTotal } from "../shop/calculator.ts";
import type { ShopRecords } from "../shop/types.ts";
import type { Evidence } from "./evidence.ts";

export type Problem =
  | { kind: "run_failed"; node: string; message: string }
  | { kind: "run_timed_out" }
  | { kind: "service_error"; service: string; status: number | "lost" }
  | { kind: "wrong_total"; expected: number; got: unknown }
  | { kind: "wrong_write"; service: string; fields: string[] }
  | { kind: "wrong_write_count"; service: string; count: number };

/** A green run is not trusted: totals and writes are checked as well. */
export function detect(evidence: Evidence, records: ShopRecords): Problem[] {
  const problems: Problem[] = [];
  const { execution } = evidence;
  if (execution.status === "error") problems.push({ kind: "run_failed", node: execution.node, message: execution.message });
  if (execution.status === "timeout") problems.push({ kind: "run_timed_out" });
  for (const r of evidence.responses) {
    if (r.status !== 200) problems.push({ kind: "service_error", service: r.service, status: r.status });
  }
  for (const w of evidence.writes) {
    if (w.differences.length > 0) problems.push({ kind: "wrong_write", service: w.service, fields: w.differences });
  }
  if (execution.status === "success") {
    const expected = expectedTotal(evidence.order, records);
    if (execution.total_cents !== expected) problems.push({ kind: "wrong_total", expected, got: execution.total_cents });
    for (const service of ["stock", "invoice"] as const) {
      const count = evidence.writes.filter((w) => w.service === service && w.outcome === "saved").length;
      if (count !== 1) problems.push({ kind: "wrong_write_count", service, count });
    }
  }
  return problems;
}
