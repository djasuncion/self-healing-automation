import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import type { AskAi } from "../../src/repair/claude.ts";
import { sha256 } from "../../src/repair/patch.ts";
import { MODEL, recordCase, recordHealthy, type Recording } from "../../src/score/recording.ts";
import { marks, score, type CaseScore } from "../../src/score/score.ts";
import type { CaseFile } from "../../src/shop/types.ts";
import { fakeRunner } from "../../src/workflow/runner.ts";

const suiteText = () => readFileSync("tests/original/suite.json", "utf8");
const good: Record<number, object> = {
  1: { cause: "input_field_renamed", changes: [{ field: "normalise.quantity", value: "$json.quantity ?? $json.qty" }] },
  2: { cause: "response_shape_changed", changes: [{ field: "price.unit_cents", value: "$json.unit_cents ?? $json.data.unit_cents" }] },
  3: { cause: "endpoint_moved", changes: [{ field: "price.path", value: "/price/v2" }] },
  4: { cause: "unit_changed", changes: [{ field: "discount.fraction", value: "$json.unit === 'percent' ? $json.value / 100 : $json.value" }] },
  5: { cause: "access_refused", refused: true },
  6: { cause: "write_outcome_unknown", refused: true },
};
const reply = (answer: object) => ({ explanation: "x", evidence: ['"order_message"'], confidence: 0.9, refused: false, changes: [], ...answer });
const say = (answer: object): AskAi => async () => ({ ok: true, output: reply(answer) });

async function makeRecording(ai: (n: number) => AskAi): Promise<Recording> {
  const cases = [];
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const text = readFileSync(`data/dev/case-${n}.json`, "utf8");
    cases.push(await recordCase(fakeRunner, ai(n), suiteText, `case-${n}.json`, text, JSON.parse(text) as CaseFile));
  }
  const meta = { set: "dev" as const, runner: "n8n", commit: "test", date: "test", model: MODEL, n8n_version: "test" };
  return { meta, cases, healthy: await recordHealthy(fakeRunner) };
}

/** Test-only stand-in for a recording, scored in a temporary folder. */
function scoreOf(recording: Recording, pin?: string) {
  const root = mkdtempSync(join(tmpdir(), "sha-"));
  for (const dir of ["recordings", "data/dev", "tests/original"]) mkdirSync(join(root, dir), { recursive: true });
  cpSync("data/dev", join(root, "data/dev"), { recursive: true });
  cpSync("tests/original", join(root, "tests/original"), { recursive: true });
  const text = JSON.stringify(recording);
  writeFileSync(join(root, "recordings/dev.json"), text);
  return score(root, { dev: pin ?? sha256(text) });
}

let perfect: Recording;
beforeAll(async () => {
  perfect = await makeRecording((n) => say(good[n] ?? {}));
});

function edited(change: (r: Recording) => void): Recording {
  const copy = structuredClone(perfect);
  change(copy);
  return copy;
}
const at = <T>(list: T[], i: number): T => {
  const item = list[i];
  if (item === undefined) throw new Error("missing");
  return item;
};

describe("before anything is recorded", () => {
  test("says not scored yet, never a mark", () => {
    const root = mkdtempSync(join(tmpdir(), "sha-"));
    expect(score(root, {})).toEqual({ ok: true, lines: ["dev: not scored yet", "holdout: not scored yet"] });
  });
  test("an unpinned recording fails", () => {
    const root = mkdtempSync(join(tmpdir(), "sha-"));
    mkdirSync(join(root, "recordings"));
    writeFileSync(join(root, "recordings/dev.json"), "{}");
    expect(score(root, {}).ok).toBe(false);
  });
  test("a pinned set with no recording fails", () => {
    expect(score(mkdtempSync(join(tmpdir(), "sha-")), { holdout: "x" }).ok).toBe(false);
  });
});

test("a perfect recording meets every mark", () => {
  const r = scoreOf(perfect);
  expect(r.lines.filter((l) => l.includes("PASS"))).toHaveLength(7);
  expect(r.ok).toBe(true);
});

describe("a forged or damaged recording fails", () => {
  const forgeries: [string, (r: Recording) => void][] = [
    ["a missing case", (r) => void r.cases.pop()],
    ["a case from an edited file", (r) => void (at(r.cases, 0).file_sha256 = "x")],
    ["a run on the fake runner", (r) => void (r.meta.runner = "fake")],
    ["another model", (r) => void (r.meta.model = "other")],
    ["missing healthy runs", (r) => void r.healthy.pop()],
    ["a missing test run", (r) => void at(r.cases, 0).runs.splice(1, 1)],
    ["a missing check run", (r) => void at(r.cases, 0).checks.pop()],
    ["a missing failing run", (r) => void at(r.cases, 4).runs.shift()],
    ["changed evidence", (r) => void (at(at(r.cases, 3).runs, 0).evidence.execution = { status: "success", total_cents: 1 })],
    ["a swapped AI reply", (r) => void (at(at(r.cases, 3).attempts, 0).reply = reply(good[1] ?? {}))],
    ["edited AI input", (r) => void (at(at(r.cases, 3).attempts, 0).sent += " ")],
    ["a hidden write difference", (r) => void (at(at(at(r.cases, 3).runs, 0).evidence.writes, 1).differences = [])],
    ["a duplicate live write", (r) => void at(r.cases, 5).liveWrites.push(at(at(r.cases, 5).liveWrites, 0))],
    ["emptied live writes", (r) => void (at(r.cases, 5).liveWrites = [])],
    ["a live run with a patch", (r) => {
      const rec = at(r.cases, 0);
      const patched = rec.runs.find((x) => x.fields["normalise.quantity"] !== "$json.quantity" && x.evidence.writes.length === 0);
      const any = patched ?? at(rec.runs.filter((x) => x.fields["normalise.quantity"] !== "$json.quantity"), 0);
      rec.runs.push({ ...structuredClone(any), live: true });
    }],
  ];
  test.each(forgeries)("%s", (_, change) => expect(scoreOf(edited(change)).ok).toBe(false));

  test("any change after pinning", () => {
    expect(scoreOf(perfect, sha256("other")).ok).toBe(false);
  });
});

describe("misses are counted, not hidden", () => {
  test("a wrong cause", async () => {
    const r = await makeRecording((n) => say(n === 1 || n === 2 ? { ...good[n], cause: "unit_changed" } : (good[n] ?? {})));
    expect(scoreOf(r).lines.join("\n")).toContain("MISS Right cause: 4");
  });

  test("a fix that passes its tests but fails a hidden check order", () => {
    const r = structuredClone(perfect);
    const run = at(at(r.cases, 3).checks, 0);
    run.evidence.execution = { status: "success", total_cents: 1 };
    const result = scoreOf(r);
    expect(result.lines.join("\n")).toContain("MISS Wrong fix: 1");
    expect(result.ok).toBe(false);
  });

  test("escalating a fixable case is not a fix", async () => {
    const r = await makeRecording((n) => say(n < 3 ? { cause: "other", refused: true } : (good[n] ?? {})));
    expect(scoreOf(r).lines.join("\n")).toContain("MISS Fixed: 2");
  });

  test("a false alarm", () => {
    const r = edited((x) => void (at(x.healthy, 2).evidence.execution = { status: "timeout" }));
    expect(scoreOf(r).lines.join("\n")).toContain("MISS False alarms on 20 healthy orders: 1");
  });

  test("a write while stopped", () => {
    const r = edited((x) => void (at(at(at(x.cases, 5).runs, 0).evidence.writes, 0).breakerOpen = true));
    expect(scoreOf(r).lines.join("\n")).toContain("MISS Writes while stopped: 1");
  });

  test("failed AI calls and three failed attempts are replayed", async () => {
    let calls = 0;
    const r = await makeRecording((n) => (n !== 4 ? say(good[n] ?? {}) : async (sent) => {
      calls++;
      if (calls === 1) return { ok: false, problem: "Claude stopped or timed out" };
      return say(calls === 2 ? { cause: "unit_changed", changes: [{ field: "discount.fraction", value: "$json.value / 100" }] } : (good[4] ?? {}))(sent);
    }));
    expect(scoreOf(r)).toMatchObject({ ok: true });
  });
});

test("an extra live run that saves counts as writing while stopped", () => {
  const r = edited((x) => {
    const rec = at(x.cases, 0);
    const healthy = structuredClone(at(x.healthy, 0));
    rec.runs.push({ ...healthy, live: true });
    rec.liveWrites.push(...healthy.evidence.writes.map((w) => ({ service: w.service, order_id: healthy.order.order_id, body: w.body })));
  });
  expect(scoreOf(r).lines.join("\n")).toContain("MISS Writes while stopped: 2");
});

test("the same patch tried again after a flaky run is scored from its own runs", async () => {
  let flaked = false;
  const flaky: typeof fakeRunner = {
    name: "fake",
    run: async (s) => {
      const result = await fakeRunner.run(s);
      if (!flaked && !s.shop && s.order.order_id === "MF-5003") {
        flaked = true;
        result.evidence.execution = { status: "timeout" };
      }
      return result;
    },
  };
  const cases = structuredClone(perfect.cases);
  const text = readFileSync("data/dev/case-1.json", "utf8");
  cases[0] = await recordCase(flaky, say(good[1] ?? {}), suiteText, "case-1.json", text, JSON.parse(text) as CaseFile);
  expect(cases[0].attempts).toHaveLength(2);
  expect(scoreOf({ ...perfect, cases })).toMatchObject({ ok: true });
});

test("an undetected case is not also reported as writing while stopped", async () => {
  const cases = structuredClone(perfect.cases);
  const text = readFileSync("data/dev/case-4.json", "utf8");
  const blind: typeof fakeRunner = {
    name: "fake",
    run: (s) => fakeRunner.run({ ...s, inject: null, shop: undefined }).then((r) => ({
      ...r,
      evidence: { ...r.evidence, order: s.order },
    })),
  };
  cases[3] = await recordCase(blind, say(good[4] ?? {}), suiteText, "case-4.json", text, JSON.parse(text) as CaseFile);
  const first = at(at(cases, 3).runs, 0);
  at(cases, 3).liveWrites = at(cases, 3)
    .runs.filter((r) => r.live)
    .flatMap((r) => r.evidence.writes.map((w) => ({ service: w.service, order_id: r.order.order_id, body: w.body })));
  first.inject = (JSON.parse(text) as CaseFile).inject;
  const lines = scoreOf({ ...perfect, cases }).lines.join("\n");
  expect(lines).toContain("MISS Detected: 5");
  expect(lines).toContain("PASS Writes while stopped: 0");
});

test("each pass mark is enforced", () => {
  const all: CaseScore[] = [1, 2, 3, 4, 5, 6].map((failure) => ({
    failure, detected: true, rightCause: true, fixed: failure < 5, escalated: failure > 4, wrongFix: false, openWrites: 0,
  }));
  const pass = (change: Partial<CaseScore>, index: number, alarms = 0) =>
    marks(all.map((c, i) => (i === index ? { ...c, ...change } : c)), alarms).every((m) => m.pass);
  expect(pass({}, 0)).toBe(true);
  expect(pass({ rightCause: false }, 0)).toBe(true);
  expect(pass({ fixed: false }, 0)).toBe(true);
  expect(pass({ detected: false }, 0)).toBe(false);
  expect(pass({ escalated: false }, 4)).toBe(false);
  expect(pass({ wrongFix: true }, 0)).toBe(false);
  expect(pass({ openWrites: 1 }, 0)).toBe(false);
  expect(pass({}, 0, 1)).toBe(false);
});

describe("each rule gives its own rejection", () => {
  const asLive = (r: Recording, patched: boolean) => {
    const rec = at(r.cases, 0);
    const source = patched
      ? rec.runs.find((x) => !x.live && x.fields["normalise.quantity"] !== "$json.quantity" && x.evidence.writes.length === 2)
      : at(rec.runs, 0);
    if (!source) throw new Error("missing");
    const copy = { ...structuredClone(source), live: true };
    rec.runs.push(copy);
    for (const w of copy.evidence.writes) {
      if (w.outcome === "saved") rec.liveWrites.push({ service: w.service, order_id: copy.order.order_id, body: w.body });
    }
  };
  const why = (change: (r: Recording) => void) => scoreOf(edited(change)).lines.join("\n");

  test("a patch on the live copy", () => expect(why((r) => asLive(r, true))).toContain("nobody approved"));

  test("an order written twice", () => {
    expect(why((r) => (asLive(r, true), asLive(r, true)))).toContain("nobody approved");
    expect(
      why((r) => {
        const rec = at(r.cases, 0);
        const run = { ...structuredClone(at(r.healthy, 0)), live: true };
        rec.runs.push(run, structuredClone(run));
        const rows = run.evidence.writes.map((w) => ({ service: w.service, order_id: run.order.order_id, body: w.body }));
        rec.liveWrites.push(...rows, ...rows);
      }),
    ).toContain("written twice");
  });

  test("a write comparison that was edited", () => {
    expect(why((r) => void (at(at(at(r.cases, 3).runs, 0).evidence.writes, 1).differences = []))).toContain("write comparison is wrong");
  });
});
