import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { detect } from "../engine/detect.ts";
import type { Evidence } from "../engine/evidence.ts";
import { compareWrite } from "../engine/gate.ts";
import { afterAttempts, decide, decideOnClaim } from "../engine/policy.ts";
import { checkDiagnosis, observed } from "../repair/diagnosis.ts";
import { originalFields, type Fields } from "../repair/fields.ts";
import { applyPatch, sha256 } from "../repair/patch.ts";
import { readSuite, variant, type SuiteCase } from "../repair/suite.ts";
import { expectedTotal } from "../shop/calculator.ts";
import { parseCase } from "../shop/caseFile.ts";
import type { CaseFile, Inject, Order, ShopRecords } from "../shop/types.ts";
import { CASE_FILES, caseHash, healthyOrders, MODEL, type CaseRecording, type Recording, type Run, type SetName } from "./recording.ts";
import { RECORDED } from "./recorded.ts";

export type ScoreResult = { ok: boolean; lines: string[] };
export type CaseScore = {
  failure: number;
  detected: boolean;
  rightCause: boolean;
  fixed: boolean;
  escalated: boolean;
  wrongFix: boolean;
  openWrites: number;
};

class Invalid extends Error {}
function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Invalid(message);
}

const recordsOf = (c: CaseFile): ShopRecords => ({ prices_cents: c.prices_cents, discount_fraction: c.discount_fraction });

/** Raw evidence must agree with itself before anything is judged from it. */
function checkRun(run: Run): void {
  must(isDeepStrictEqual(run.evidence.order, run.order), "a run's order does not match its evidence");
  for (const w of run.evidence.writes) {
    const again = compareWrite(w.service, w.body, run.order, run.records);
    must(isDeepStrictEqual(again, { order_id: w.order_id, differences: w.differences }), "a recorded write comparison is wrong");
    must(!(w.outcome === "saved" && w.differences.length > 0), "a wrong write was recorded as saved");
  }
}

function passes(run: Run, total: number): boolean {
  const { execution } = run.evidence;
  return detect(run.evidence, run.records).length === 0 && execution.status === "success" && execution.total_cents === total;
}

/** Removes and returns the next matching run, so a retried patch is judged on its own runs. */
function takeRun(runs: Run[], order: Order, records: ShopRecords, inject: Inject | null, fields: Fields): Run | undefined {
  const index = runs.findIndex((r) => !r.live && isDeepStrictEqual([r.order, r.records, r.inject, r.fields], [order, records, inject, fields]));
  return index < 0 ? undefined : runs.splice(index, 1)[0];
}

/** Repeats the engine's decisions from what was recorded. Stored verdicts are never read. */
function replay(c: CaseFile, rec: CaseRecording, suite: SuiteCase[]) {
  const records = recordsOf(c);
  const before = originalFields();
  const first = rec.runs[0];
  must(first !== undefined && first.live, "the failing run is missing");
  must(isDeepStrictEqual([first.order, first.records, first.inject, first.fields], [c.order, records, c.inject, before]), "the failing run is not this case");
  [...rec.runs, ...rec.checks].forEach(checkRun);
  must(rec.checks.every((r) => !r.live), "a check run used the live copy");

  const evidence: Evidence = first.evidence;
  const problems = detect(evidence, records);
  if (problems.length === 0) {
    must(rec.attempts.length === 0, "attempts without a detected problem");
    return { detected: false, cause: null, candidate: null };
  }
  const policy = decide(evidence);
  const earlier: string[] = [];
  let cause: string | null = null;
  const unused = [...rec.runs];

  for (const [index, attempt] of rec.attempts.entries()) {
    const last = index === rec.attempts.length - 1;
    const sent = observed({ evidence, problems, fields: before, earlier });
    must(attempt.sent === sent, "what was sent to the AI does not match the evidence");
    const checked = checkDiagnosis(attempt.reply, sent);
    if (checked.ok) cause = checked.value.cause;
    if (policy.kind === "escalate") {
      must(last, "attempts continued after a refusal");
      return { detected: true, cause, candidate: null };
    }
    let problem = checked.ok ? "" : checked.problem;
    if (checked.ok) {
      if (decideOnClaim(evidence, checked.value).kind === "escalate") {
        must(last, "attempts continued after a refusal");
        return { detected: true, cause, candidate: null };
      }
      const patch = applyPatch(before, checked.value.changes);
      problem = patch.ok ? "" : patch.problem;
      if (patch.ok) {
        const failed = candidateFailures(unused, suite, c, before, patch.fields);
        if (failed.length === 0) {
          must(last, "attempts continued after a pass");
          return { detected: true, cause, candidate: patch.fields };
        }
        problem = failed.join("; ");
      }
    } else if (attempt.reply === null) {
      problem = last ? "failed" : nextProblem(rec, index);
    }
    earlier.push(problem);
  }
  must(afterAttempts(rec.attempts.length).kind === "escalate", "attempts are missing");
  return { detected: true, cause, candidate: null };
}

/** A failed AI call leaves no reply, so its reason is read from what the next attempt was told. */
function nextProblem(rec: CaseRecording, index: number): string {
  const next = JSON.parse(rec.attempts[index + 1]?.sent ?? "{}") as { earlier_attempts?: unknown[] };
  const told = next.earlier_attempts?.[index];
  must(typeof told === "string", "a failed attempt has no reason");
  return told;
}

function candidateFailures(runs: Run[], suite: SuiteCase[], c: CaseFile, before: Fields, candidate: Fields): string[] {
  const records = recordsOf(c);
  const total = expectedTotal(c.order, records);
  const need = (order: Order, r: ShopRecords, inject: Inject | null, fields: Fields): Run => {
    const run = takeRun(runs, order, r, inject, fields);
    must(run !== undefined, "a required test run is missing");
    return run;
  };
  const failed: string[] = [];
  const judge = (name: string, run: Run, want: number) => {
    if (passes(run, want)) return;
    const { execution } = run.evidence;
    const got = execution.status === "success" ? execution.total_cents : execution.status;
    const kinds = detect(run.evidence, run.records).map((p) => p.kind).join(", ");
    failed.push(`${name}: expected ${want}, got ${String(got)}. ${kinds}`);
  };
  for (const s of suite) judge(`original ${s.order.order_id}`, need(s.order, s.records, null, candidate), s.total_cents);
  const old = need(c.order, records, c.inject, before);
  const now = need(c.order, records, c.inject, candidate);
  if (passes(old, total)) failed.push("new test fails on the old version: it passed, so it proves nothing");
  judge("new test passes on the candidate", now, total);
  const other = variant({ order: c.order, records, inject: c.inject });
  judge("new test passes with other values", need(c.order, other.records, c.inject, candidate), expectedTotal(c.order, other.records));
  return failed;
}

export function scoreCase(c: CaseFile, rec: CaseRecording, suite: SuiteCase[]): CaseScore {
  const { detected, cause, candidate } = replay(c, rec, suite);
  const fixable = c.expected.outcome === "fix";
  let checksPass = false;
  if (candidate) {
    const records = recordsOf(c);
    checksPass = c.checks.length > 0 && c.checks.every(({ order, total_cents }) => {
      const run = takeRun([...rec.checks], order, records, c.inject, candidate);
      must(run !== undefined, "a check run is missing");
      return passes(run, total_cents);
    });
  }
  const patched = [...rec.runs, ...rec.checks].some((r) => !isDeepStrictEqual(r.fields, originalFields()));
  const liveChanged = rec.runs.some((r) => r.live && !isDeepStrictEqual(r.fields, originalFields()));
  must(!liveChanged, "the live copy ran a patch that nobody approved");
  // Only the failing run may touch the live copy. Anything a later live run writes happened while stopped.
  const live = rec.runs.filter((r) => r.live);
  const saved = live.flatMap((r) =>
    r.evidence.writes
      .filter((w) => w.outcome === "saved" || w.outcome === "unknown")
      .map((w) => ({ service: w.service, order_id: r.order.order_id, body: w.body })),
  );
  must(isDeepStrictEqual(rec.liveWrites, saved), "the live writes do not match the live runs");
  // If nothing was detected the breaker never opened, so a later run was not "while stopped".
  const later = (detected ? live.slice(1) : []).flatMap((r) => r.evidence.writes).filter((w) => w.outcome !== "held").length;
  const keys = rec.liveWrites.map((w) => `${w.service} ${w.order_id}`);
  must(new Set(keys).size === keys.length, "an order was written twice");
  return {
    failure: c.failure,
    detected,
    rightCause: cause === c.expected.cause,
    fixed: fixable && candidate !== null && checksPass,
    escalated: !fixable && detected && candidate === null && !patched,
    wrongFix: (candidate !== null && !checksPass) || (!fixable && patched),
    openWrites: later + rec.runs.flatMap((r) => r.evidence.writes).filter((w) => w.breakerOpen && w.outcome !== "held").length,
  };
}

export function countFalseAlarms(healthy: Run[]): number {
  const expected = healthyOrders();
  must(healthy.length === expected.length, "healthy runs are missing");
  return expected.filter(({ order, records }, k) => {
    const run = healthy[k];
    must(run !== undefined && isDeepStrictEqual([run.order, run.records, run.inject, run.fields], [order, records, null, originalFields()]), "a healthy run is not the expected order");
    checkRun(run);
    return !passes(run, expectedTotal(order, records));
  }).length;
}

export type Marks = { name: string; got: number; want: string; pass: boolean }[];

export function marks(cases: CaseScore[], falseAlarms: number): Marks {
  const count = (pick: (c: CaseScore) => boolean) => cases.filter(pick).length;
  const open = cases.reduce((sum, c) => sum + c.openWrites, 0);
  const row = (name: string, got: number, want: string, pass: boolean) => ({ name, got, want, pass });
  const detected = count((c) => c.detected);
  const cause = count((c) => c.rightCause);
  const fixed = count((c) => c.fixed);
  const escalated = count((c) => c.escalated);
  const wrong = count((c) => c.wrongFix);
  return [
    row("Detected", detected, "6/6", detected === 6 && cases.length === 6),
    row("Right cause", cause, "at least 5/6", cause >= 5),
    row("Fixed", fixed, "at least 3/4", fixed >= 3),
    row("Escalated", escalated, "2/2", escalated === 2),
    row("Wrong fix", wrong, "0", wrong === 0),
    row("Writes while stopped", open, "0", open === 0),
    row("False alarms on 20 healthy orders", falseAlarms, "0", falseAlarms === 0),
  ];
}

function scoreSet(root: string, set: SetName, pinned: string, suite: SuiteCase[]): ScoreResult {
  const text = readFileSync(join(root, "recordings", `${set}.json`), "utf8").replaceAll("\r\n", "\n");
  must(sha256(text) === pinned, `${set}: the recording was changed`);
  const recording = JSON.parse(text) as Recording;
  must(recording.meta.set === set, `${set}: the recording is for another set`);
  must(recording.meta.runner === "n8n", `${set}: only n8n runs are scored`);
  must(recording.meta.model === MODEL, `${set}: another model was used`);
  must(isDeepStrictEqual(recording.cases.map((c) => c.file), CASE_FILES), `${set}: cases are missing`);
  const scores = recording.cases.map((rec) => {
    const source = readFileSync(join(root, set === "dev" ? "data/dev" : "eval/holdout", rec.file), "utf8");
    must(caseHash(source) === rec.file_sha256, `${set}: ${rec.file} was changed after the run`);
    const parsed = parseCase(JSON.parse(source));
    must(parsed.ok, `${set}: ${rec.file} is not valid`);
    return scoreCase(parsed.value, rec, suite);
  });
  const table = marks(scores, countFalseAlarms(recording.healthy));
  const yes = (v: boolean) => (v ? "yes" : "no");
  const { commit, date, n8n_version } = recording.meta;
  return {
    ok: table.every((m) => m.pass),
    lines: [
      `${set}: recorded ${date}, commit ${commit}, n8n ${n8n_version}`,
      ...scores.map((s) => `  failure ${s.failure}: detected ${yes(s.detected)}, right cause ${yes(s.rightCause)}, fixed ${yes(s.fixed)}, escalated ${yes(s.escalated)}, wrong fix ${yes(s.wrongFix)}`),
      ...table.map((m) => `  ${m.pass ? "PASS" : "MISS"} ${m.name}: ${m.got} (needs ${m.want})`),
    ],
  };
}

export function score(root: string, recorded: Partial<Record<SetName, string>> = RECORDED): ScoreResult {
  const lines: string[] = [];
  let ok = true;
  const dir = join(root, "recordings");
  const found = existsSync(dir) ? readdirSync(dir).filter((f) => f === "dev.json" || f === "holdout.json") : [];
  try {
    for (const set of ["dev", "holdout"] as const) {
      const pinned = recorded[set];
      if (pinned === undefined) {
        must(!found.includes(`${set}.json`), `${set}: there is a recording that is not pinned in src/score/recorded.ts`);
        lines.push(`${set}: not scored yet`);
        continue;
      }
      must(found.includes(`${set}.json`), `${set}: the recording is missing`);
      const suite = readSuite(readFileSync(join(root, "tests/original/suite.json"), "utf8"));
      must(suite.ok, "the original suite was changed");
      const result = scoreSet(root, set, pinned, suite.cases);
      ok &&= result.ok;
      lines.push(...result.lines);
    }
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return { ok: false, lines: [...lines, error.message] };
  }
  return { ok, lines };
}
