import { expect, test } from "vitest";
import type { Incident } from "../../src/engine/engine.ts";
import { toTicket } from "../../src/replay/ticket.ts";

const cut: Incident = {
  id: 1,
  uid: "u",
  status: "needs_person",
  evidence: { order: { order_id: "MF-1", customer_ref: "C-1", lines: [] }, message: {}, execution: { status: "timeout" }, responses: [], writes: [] },
  problems: [{ kind: "run_timed_out" }],
  attempts: [],
  diagnosis: null,
  candidate: null,
  candidateHash: null,
  liveHash: "",
  changes: [],
  refusedBy: "policy",
  reason: "write_outcome_unknown",
  approvedBy: null,
  interrupted: true,
};

test("a cut-off run presents nothing as observed", () => {
  const t = toTicket(cut);
  expect(t.symptoms.join()).not.toContain("20 seconds");
  expect(t.symptoms.join()).toContain("cut off");
  expect(t).toMatchObject({ interrupted: true, failedStep: null, cause: null });
});

test("a deploy in progress is not shown as open", () => {
  expect(toTicket({ ...cut, status: "deploying" }).unconfirmed).toBe(true);
  expect(toTicket({ ...cut, status: "deploying" }).stamp).toBe("Deploying");
});

test("a green run with no total is not described as failing", () => {
  const green = { ...cut, interrupted: undefined, evidence: { ...cut.evidence, execution: { status: "success" as const, total_cents: null } } };
  expect(toTicket(green).wouldHave).toContain("green run");
});
