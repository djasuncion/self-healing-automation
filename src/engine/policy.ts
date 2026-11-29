import type { Cause } from "../shop/types.ts";
import type { Evidence } from "./evidence.ts";

export type EscalationReason =
  | "access_refused"
  | "write_outcome_unknown"
  | "conflicting_evidence"
  | "low_confidence"
  | "unknown_cause"
  | "ai_refused"
  | "attempts_used";

export type Decision = { kind: "repair" } | { kind: "escalate"; reason: EscalationReason };

export const MAX_ATTEMPTS = 3;
const MIN_CONFIDENCE = 0.6;
const escalate = (reason: EscalationReason): Decision => ({ kind: "escalate", reason });

/** Runs before any patch is considered. The AI cannot override it. */
export function decide(evidence: Evidence): Decision {
  if (evidence.responses.some((r) => r.status === 401 || r.status === 403)) return escalate("access_refused");
  if (evidence.writes.some((w) => w.outcome === "unknown")) return escalate("write_outcome_unknown");
  if (evidence.writes.some((w) => w.order_id !== evidence.order.order_id)) return escalate("conflicting_evidence");
  return { kind: "repair" };
}

export type Claim = { cause: Cause; confidence: number; refused: boolean };

/** The named cause must also be visible in what was observed. */
export function decideOnClaim(evidence: Evidence, claim: Claim): Decision {
  const first = decide(evidence);
  if (first.kind === "escalate") return first;
  if (claim.refused) return escalate("ai_refused");
  if (claim.cause === "other") return escalate("unknown_cause");
  if (!(claim.confidence >= MIN_CONFIDENCE)) return escalate("low_confidence");
  const retired = evidence.responses.some((r) => r.status === 410);
  const unsafe = claim.cause === "access_refused" || claim.cause === "write_outcome_unknown";
  if (unsafe || retired !== (claim.cause === "endpoint_moved")) return escalate("conflicting_evidence");
  return { kind: "repair" };
}

export function afterAttempts(used: number): Decision {
  return used >= MAX_ATTEMPTS ? escalate("attempts_used") : { kind: "repair" };
}
