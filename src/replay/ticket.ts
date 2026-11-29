import type { Incident, State } from "../engine/engine.ts";

export type Stamp = "Open" | "Tested" | "Deploying" | "Needs a person" | "Approved" | "Rejected" | "Rolled back";

export type Ticket = {
  number: string;
  stamp: Stamp;
  orderId: string;
  failedStep: string | null;
  runStatus: "green" | "failed" | "no reply";
  symptoms: string[];
  cause: string | null;
  explanation: string | null;
  quotes: string[];
  refusedBy: Incident["refusedBy"];
  reason: string | null;
  changes: Incident["changes"];
  tests: { name: string; passed: boolean }[];
  candidateHash: string | null;
  liveHash: string;
  wouldHave: string;
  interrupted: boolean;
  unconfirmed: boolean;
};

export type Moment = { ticket: Ticket; held: string[] };

/** One recorded run, stepped through by the public page. A step exists only if it was recorded. */
export type Replay = Moment & { id: string; label: string; recorded: string; approved: Moment | null; rolledBack: Moment | null };

const CAUSES: Record<string, string> = {
  input_field_renamed: "The shop renamed a field in its orders",
  response_shape_changed: "A service changed the shape of its reply",
  endpoint_moved: "A service moved to a new address",
  unit_changed: "A service changed its unit",
  access_refused: "A service refused access",
  write_outcome_unknown: "A write may or may not have gone through",
  other: "Cause not recognised",
};

const REASONS: Record<string, string> = {
  access_refused: "Access was refused. Renewing access is a person's job.",
  write_outcome_unknown: "A write may have gone through. Trying again could bill or reserve twice.",
  conflicting_evidence: "The evidence does not agree with the suggested cause.",
  low_confidence: "The diagnosis was not confident enough.",
  unknown_cause: "The cause was not recognised.",
  ai_refused: "The AI declined to suggest a repair.",
  attempts_used: "Three attempts did not produce a repair that passed its checks.",
  engine_restarted: "The engine restarted before this was decided.",
  rejected: "A person rejected the repair.",
};

const STAMPS: Record<Incident["status"], Stamp> = {
  diagnosing: "Open",
  tested: "Tested",
  deploying: "Deploying",
  needs_person: "Needs a person",
  approved: "Approved",
  rejected: "Rejected",
  rolled_back: "Rolled back",
};

const STEPS: Record<string, string> = { price: "Get price", discount: "Get discount", stock: "Reserve stock", invoice: "Create invoice" };

export const money = (cents: number) => `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;

function symptom(p: Incident["problems"][number]): string {
  switch (p.kind) {
    case "run_failed":
      return `The run failed at ${p.node}: ${p.message}`;
    case "run_timed_out":
      return "The run gave no reply within 20 seconds";
    case "service_error":
      return p.status === "lost" ? `The ${p.service} service went silent mid-request` : `The ${p.service} service answered ${p.status}`;
    case "wrong_total":
      return `Total is ${typeof p.got === "number" ? money(p.got) : "missing"}, should be ${money(p.expected)}`;
    case "wrong_write":
      return `The ${p.service} request was wrong in: ${p.fields.join(", ")}`;
    case "wrong_write_count":
      return `Saved ${p.service} records: ${p.count}, should be 1`;
  }
}

function wouldHave(i: Incident): string {
  const wrong = i.problems.find((p) => p.kind === "wrong_total");
  if (wrong?.kind === "wrong_total" && typeof wrong.got === "number") {
    return `n8n showed a green run. Without the check, ${i.evidence.order.order_id} would have been invoiced ${money(wrong.got)} instead of ${money(wrong.expected)}.`;
  }
  if (i.evidence.execution.status === "success") return "n8n showed a green run, so the wrong result could have gone unnoticed.";
  if (i.evidence.writes.some((w) => w.outcome === "unknown")) return "A retry without checking could have charged or reserved the same order twice.";
  return `${i.evidence.order.order_id} and every order after it would have failed until someone noticed.`;
}

function failedStep(i: Incident): string | null {
  if (i.evidence.execution.status === "error") return i.evidence.execution.node;
  const service = i.problems.find((p) => p.kind === "service_error" || p.kind === "wrong_write");
  return service && "service" in service ? (STEPS[service.service] ?? null) : i.problems.some((p) => p.kind === "wrong_total") ? "Calculate total" : null;
}

export function toTicket(i: Incident): Ticket {
  const status = i.evidence.execution.status;
  const last = i.attempts.at(-1);
  return {
    number: `SHA-${String(i.id).padStart(4, "0")}`,
    stamp: STAMPS[i.status],
    orderId: i.evidence.order.order_id,
    failedStep: i.interrupted ? null : failedStep(i),
    runStatus: status === "success" ? "green" : status === "error" ? "failed" : "no reply",
    symptoms: i.interrupted ? ["The run was cut off, so what it wrote is not known"] : i.problems.map(symptom),
    cause: i.diagnosis ? (CAUSES[i.diagnosis.cause] ?? null) : null,
    explanation: i.diagnosis?.explanation ?? null,
    quotes: i.diagnosis?.evidence ?? [],
    refusedBy: i.refusedBy,
    reason: i.interrupted
      ? "Only a person can check what was written. This order will not be run again."
      : i.reason
        ? (REASONS[i.reason] ?? i.reason)
        : null,
    interrupted: i.interrupted === true,
    unconfirmed: i.status === "deploying",
    changes: i.changes,
    tests: (last?.result?.outcomes ?? []).map(({ name, passed }) => ({ name, passed })),
    candidateHash: i.candidateHash,
    liveHash: i.liveHash,
    wouldHave: wouldHave(i),
  };
}

export const heldIds = (s: State) => s.held.map((o) => o.order_id);

/** The replay's stages: 0 nothing yet, 1 stopped, 2 diagnosed, 3 tested or refused, 4 approved, 5 rolled back. */
export function atStage(r: Replay, stage: number): Moment | null {
  if (stage <= 0) return null;
  const { ticket, held } = r;
  const open = { ...ticket, changes: [], tests: [], reason: null, refusedBy: null, stamp: "Open" as const };
  if (stage === 1) return { ticket: { ...open, cause: null, explanation: null, quotes: [] }, held };
  if (stage === 2) return { ticket: open, held };
  if (stage === 3) return { ticket, held };
  return stage === 4 ? r.approved : r.rolledBack;
}
