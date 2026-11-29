import { randomUUID } from "node:crypto";
import { checkDiagnosis, observed, type Diagnosis } from "../repair/diagnosis.ts";
import type { AskAi } from "../repair/claude.ts";
import { fieldNames, type Fields } from "../repair/fields.ts";
import { applyPatch, hashFields } from "../repair/patch.ts";
import { checkOrder, testCandidate, type Captured, type CandidateResult } from "../repair/suite.ts";
import { expectedTotal } from "../shop/calculator.ts";
import { isOrder } from "../shop/caseFile.ts";
import { Shop } from "../shop/services.ts";
import type { Inject, Order, ShopRecords } from "../shop/types.ts";
import type { WorkflowRunner } from "../workflow/runner.ts";
import { detect, type Problem } from "./detect.ts";
import type { Evidence } from "./evidence.ts";
import { Breaker } from "./gate.ts";
import { afterAttempts, decide, decideOnClaim, type EscalationReason } from "./policy.ts";

/** Where the live fields are kept. n8n implements this; tests use memory. */
export type LiveCopy = { read(): Promise<Fields>; write(fields: Fields): Promise<void> };

export type Attempt = { sent: string; reply: unknown; problem: string | null; result: CandidateResult | null };
export type Status = "diagnosing" | "tested" | "deploying" | "needs_person" | "approved" | "rejected" | "rolled_back";

export type Incident = {
  id: number;
  /** Never repeats, unlike the ticket number, which starts again after an incident is resolved. */
  uid: string;
  status: Status;
  evidence: Evidence;
  problems: Problem[];
  attempts: Attempt[];
  diagnosis: Diagnosis | null;
  candidate: Fields | null;
  candidateHash: string | null;
  liveHash: string;
  changes: { field: string; before: string; after: string }[];
  refusedBy: "policy" | "ai" | "person" | null;
  reason: EscalationReason | "engine_restarted" | "rejected" | null;
  approvedBy: "person" | "test-harness" | null;
  /** The run was cut off. Its evidence is a placeholder, not something observed. */
  interrupted?: true;
};

export type State = {
  liveWrites: Shop["writes"];
  held: Order[];
  breakerOpen: boolean;
  incident: Incident | null;
  /** The live copy as it was before the last deploy, kept so a restart can still put it back. */
  previous: Fields | null;
  /** The order being run on the live copy. Still set after a restart means its writes are unknown. */
  running: string | null;
  /** Orders with a write of unknown outcome. They are never run again. */
  blocked: string[];
};
export type Outcome = { ok: true } | { ok: false; problem: string };
const no = (problem: string): Outcome => ({ ok: false, problem });

export type Deps = {
  runner: WorkflowRunner;
  ai: AskAi;
  live: LiveCopy;
  suiteText: () => string;
  records: ShopRecords;
  save: (state: State) => void;
  restored?: State | null;
};

export class Engine {
  readonly #deps: Deps;
  readonly #breaker = new Breaker();
  #shop: Shop;
  #held: Order[] = [];
  #incident: Incident | null = null;
  #previous: Fields | null = null;
  #blocked: string[] = [];
  #running: string | null = null;
  #busy = false;

  constructor(deps: Deps) {
    this.#deps = deps;
    this.#shop = new Shop(deps.records, null);
    const old = deps.restored;
    if (!old) return;
    this.#shop.writes.push(...old.liveWrites);
    this.#held = old.held;
    this.#incident = old.incident;
    this.#previous = old.previous;
    this.#blocked = old.blocked;
    if (old.incident && (old.incident.status === "diagnosing" || old.incident.status === "tested")) {
      this.#incident = { ...old.incident, status: "needs_person", reason: "engine_restarted" };
    }
    if (old.breakerOpen) this.#breaker.open();
    const cut = old.held.find((o) => o.order_id === old.running);
    if (cut) this.#interrupted(cut, old.incident?.liveHash ?? "");
  }

  get state(): State {
    return structuredClone({
      liveWrites: this.#shop.writes,
      held: this.#held,
      breakerOpen: this.#breaker.isOpen,
      incident: this.#incident,
      previous: this.#previous,
      blocked: this.#blocked,
      running: this.#running,
    });
  }

  #save(): void {
    this.#deps.save(this.state);
  }

  /** One state change at a time, so two requests cannot both approve or race a deploy. */
  async #alone(work: () => Promise<Outcome>): Promise<Outcome> {
    if (this.#busy) return no("busy");
    this.#busy = true;
    try {
      return await work();
    } finally {
      this.#busy = false;
      this.#save();
    }
  }

  /** Breaks the mock shop. The detector and the AI are not told. */
  inject(inject: Inject | null): Outcome {
    if (this.#busy) return no("busy");
    if (this.#breaker.isOpen) return no("an incident is open");
    const next = new Shop(this.#deps.records, inject);
    next.writes.push(...this.#shop.writes);
    this.#shop = next;
    return { ok: true };
  }

  async submit(order: unknown): Promise<Outcome> {
    if (!isOrder(order) || !order.lines.every((l) => Object.hasOwn(this.#deps.records.prices_cents, l.sku))) return no("order is not valid");
    if (this.#blocked.includes(order.order_id)) return no("this order has a write of unknown outcome");
    // Held first, so an error anywhere later cannot lose it.
    this.#held.push(order);
    this.#save();
    if (this.#busy || this.#breaker.isOpen) return { ok: true };
    return this.resume();
  }

  /** Processes held orders in arrival order. Also finishes putting back an interrupted deploy. */
  async resume(): Promise<Outcome> {
    return this.#alone(async () => {
      if (this.#incident?.status === "deploying") return this.#restore(this.#incident);
      await this.#drain();
      return { ok: true };
    });
  }

  /** An order leaves the queue only after a healthy run. A failure opens an incident and stops the queue. */
  async #drain(): Promise<void> {
    const { runner, live, records } = this.#deps;
    while (!this.#breaker.isOpen) {
      const order = this.#held[0];
      if (!order) return;
      const fields = await live.read();
      const inject = this.#shop.inject;
      const seen = this.#shop.log.length + this.#shop.writes.length;
      // Saved before the run, so a crash during it cannot lead to running the order again.
      this.#running = order.order_id;
      this.#save();
      let evidence: Evidence;
      try {
        ({ evidence } = await runner.run({ order, records, inject, fields, breaker: this.#breaker, shop: this.#shop }));
      } catch (error) {
        // Nothing reached the shop, so the order can safely wait for another try.
        const untouched = !this.#breaker.isOpen && seen === this.#shop.log.length + this.#shop.writes.length;
        this.#running = null;
        if (untouched) throw error;
        this.#interrupted(order, hashFields(fields));
        return;
      }
      this.#running = null;
      const problems = detect(evidence, records);
      if (problems.length === 0) {
        this.#held.shift();
        this.#save();
        continue;
      }
      this.#breaker.open();
      const incident: Incident = {
        id: (this.#incident?.id ?? 0) + 1,
      uid: randomUUID(),
        status: "diagnosing",
        evidence,
        problems,
        attempts: [],
        diagnosis: null,
        candidate: null,
        candidateHash: null,
        liveHash: hashFields(fields),
        changes: [],
        refusedBy: null,
        reason: null,
        approvedBy: null,
      };
      this.#incident = incident;
      this.#save();
      await this.#repair(incident, fields, { order, records, inject });
    }
  }

  /** A run that ended without evidence. Whether it wrote anything is unknown, so only a person can move on. */
  #interrupted(order: Order, liveHash: string): void {
    this.#breaker.open();
    this.#incident = {
      id: (this.#incident?.id ?? 0) + 1,
      uid: randomUUID(),
      status: "needs_person",
      evidence: {
        order,
        message: order,
        execution: { status: "timeout" },
        responses: [],
        writes: [{ service: "invoice", order_id: order.order_id, body: null, outcome: "unknown", differences: [], breakerOpen: false }],
      },
      problems: [{ kind: "run_timed_out" }],
      attempts: [],
      diagnosis: null,
      candidate: null,
      candidateHash: null,
      liveHash,
      changes: [],
      refusedBy: "policy",
      reason: "write_outcome_unknown",
      approvedBy: null,
      interrupted: true,
    };
  }

  #escalate(incident: Incident, reason: EscalationReason): void {
    incident.status = "needs_person";
    incident.reason = reason;
    incident.refusedBy = reason === "ai_refused" ? "ai" : "policy";
    incident.candidate = null;
    incident.candidateHash = null;
    incident.changes = [];
  }

  async #repair(incident: Incident, fields: Fields, captured: Captured): Promise<void> {
    const earlier: string[] = [];
    const first = decide(incident.evidence);
    for (;;) {
      const sent = observed({ evidence: incident.evidence, problems: incident.problems, fields, earlier });
      const reply = await this.#deps.ai(sent).catch(() => ({ ok: false as const, problem: "the AI call failed" }));
      const attempt: Attempt = { sent, reply: reply.ok ? reply.output : null, problem: reply.ok ? null : reply.problem, result: null };
      incident.attempts.push(attempt);
      const checked = reply.ok ? checkDiagnosis(reply.output, sent) : null;
      if (checked?.ok) incident.diagnosis = checked.value;
      else if (checked) attempt.problem = checked.problem;

      // Unsafe incidents get a diagnosis for the ticket, never a patch.
      if (first.kind === "escalate") return this.#escalate(incident, first.reason);

      if (checked?.ok) {
        const claim = decideOnClaim(incident.evidence, checked.value);
        if (claim.kind === "escalate") return this.#escalate(incident, claim.reason);
        const patch = applyPatch(fields, checked.value.changes);
        if (patch.ok) {
          const result = await testCandidate(this.#deps.runner, this.#deps.suiteText, fields, patch.fields, captured);
          attempt.result = result;
          if (result.passed) return this.#ready(incident, fields, patch.fields);
          attempt.problem = result.outcomes.filter((o) => !o.passed).map((o) => `${o.name}: ${o.detail}`).join("; ");
        } else attempt.problem = patch.problem;
      }
      earlier.push(attempt.problem ?? "failed");
      const limit = afterAttempts(incident.attempts.length);
      if (limit.kind === "escalate") return this.#escalate(incident, limit.reason);
      this.#save();
    }
  }

  #ready(incident: Incident, before: Fields, candidate: Fields): void {
    incident.status = "tested";
    incident.candidate = candidate;
    incident.candidateHash = hashFields(candidate);
    incident.changes = fieldNames
      .filter((n) => before[n] !== candidate[n])
      .map((field) => ({ field, before: before[field], after: candidate[field] }));
  }

  #captured(incident: Incident): Captured {
    return { order: incident.evidence.order, records: this.#deps.records, inject: this.#shop.inject };
  }

  async #works(fields: Fields, captured: Captured): Promise<boolean> {
    const total = expectedTotal(captured.order, captured.records);
    try {
      return (await checkOrder(this.#deps.runner, "smoke", fields, captured, total, true)).passed;
    } catch {
      return false;
    }
  }

  async #put(fields: Fields): Promise<boolean> {
    try {
      await this.#deps.live.write(fields);
      return hashFields(await this.#deps.live.read()) === hashFields(fields);
    } catch {
      return false;
    }
  }

  async approve(candidateHash: string, liveHash: string, by: "person" | "test-harness"): Promise<Outcome> {
    return this.#alone(async () => {
      const incident = this.#incident;
      if (incident?.status !== "tested" || !incident.candidate) return no("nothing to approve");
      if (candidateHash !== incident.candidateHash || candidateHash !== hashFields(incident.candidate)) return no("stale candidate");
      const current = await this.#deps.live.read();
      if (liveHash !== incident.liveHash || hashFields(current) !== liveHash) return no("stale live copy");

      this.#previous = current;
      incident.status = "deploying";
      this.#save();
      if (!(await this.#put(incident.candidate)) || !(await this.#works(incident.candidate, this.#captured(incident)))) {
        const restored = await this.#restore(incident);
        return no(restored.ok ? "the live check failed, so it was rolled back" : "the live check failed and rollback is not confirmed");
      }
      incident.status = "approved";
      incident.approvedBy = by;
      this.#breaker.close();
      await this.#drain();
      return { ok: true };
    });
  }

  /** Puts the previous live copy back. Until that is confirmed the incident stays "deploying" and cannot be resolved. */
  async #restore(incident: Incident): Promise<Outcome> {
    this.#breaker.open();
    if (!this.#previous || !(await this.#put(this.#previous))) return no("rollback could not be confirmed");
    incident.status = "rolled_back";
    this.#previous = null;
    return { ok: true };
  }

  async reject(): Promise<Outcome> {
    return this.#alone(async () => {
      if (this.#incident?.status !== "tested") return no("nothing to reject");
      Object.assign(this.#incident, { status: "rejected", reason: "rejected", refusedBy: "person" });
      return { ok: true };
    });
  }

  async rollback(): Promise<Outcome> {
    return this.#alone(async () => {
      const incident = this.#incident;
      if (!incident || !["approved", "deploying"].includes(incident.status)) return no("nothing to roll back");
      const previous = this.#previous;
      const restored = await this.#restore(incident);
      if (restored.ok && previous && (await this.#works(previous, this.#captured(incident)))) {
        this.#breaker.close();
        await this.#drain();
      }
      return restored;
    });
  }

  /** A person has dealt with it outside the demo. Orders with an unknown write stay out of the replay. */
  async resolve(): Promise<Outcome> {
    return this.#alone(async () => {
      const incident = this.#incident;
      if (!incident || !["needs_person", "rejected", "rolled_back"].includes(incident.status)) return no("nothing to resolve");
      const unknown = incident.evidence.writes.some((w) => w.outcome === "unknown");
      if (unknown) {
        const { order_id } = incident.evidence.order;
        this.#blocked.push(order_id);
        this.#held = this.#held.filter((o) => o.order_id !== order_id);
      }
      const healthy = new Shop(this.#deps.records, null);
      healthy.writes.push(...this.#shop.writes);
      this.#shop = healthy;
      this.#incident = null;
      this.#breaker.close();
      await this.#drain();
      return { ok: true };
    });
  }
}
