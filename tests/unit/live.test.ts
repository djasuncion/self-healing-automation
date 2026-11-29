import { describe, expect, test } from "vitest";
import type { State } from "../../src/engine/engine.ts";
import { toReplays, type Row } from "../../src/replay/export.ts";
import { guard, parseSet, type GuardInput } from "../../src/score/guard.ts";

describe("scored run guard", () => {
  const ok: GuardInput = { set: "holdout", resume: false, dirty: false, commit: "a", progressCommit: null, recorded: { dev: "x" }, recordingExists: false, holdoutFinished: false, devPasses: true, changedSinceDev: ["recordings/dev.json", "src/score/recorded.ts", "docs/REPORT.md"] };
  test("allows holdout once, after dev, on committed code", () => expect(guard(ok)).toBeNull());
  test.each<[string, Partial<GuardInput>]>([
    ["uncommitted changes", { dirty: true }],
    ["before dev is pinned", { recorded: {} }],
    ["a dev recording that misses a mark", { devPasses: false }],
    ["code changed since dev", { changedSinceDev: ["src/repair/diagnosis.ts"] }],
    ["the spec changed since dev", { changedSinceDev: ["docs/SPEC.md"] }],
    ["tests changed since dev", { changedSinceDev: ["tests/original/suite.json"] }],
    ["a second holdout run", { recorded: { dev: "x", holdout: "y" } }],
    ["a holdout recording already on disk", { recordingExists: true }],
    ["a rerun after the finished recording was deleted", { holdoutFinished: true }],
    ["resuming a finished holdout", { holdoutFinished: true, resume: true, progressCommit: "a" }],
    ["restarting an unfinished run", { progressCommit: "a" }],
    ["resuming after the code changed", { progressCommit: "b", resume: true }],
    ["resuming nothing", { resume: true }],
  ])("refuses %s", (_, change) => expect(guard({ ...ok, ...change })).toEqual(expect.any(String)));
  test("allows resuming the same commit", () => expect(guard({ ...ok, resume: true, progressCommit: "a" })).toBeNull());
  test("dev may be rerun", () => expect(guard({ ...ok, set: "dev", recordingExists: true })).toBeNull());
  test.each([[[]], [["--set"]], [["--set", "prod"]], [["dev"]]])("rejects arguments %j", (args) => expect(() => parseSet(args)).toThrow());
});

describe("replay export", () => {
  const row = (status: string, over: object = {}, runner = "n8n", held: string[] = []): Row => ({
    // Every row below is the same incident unless a uid says otherwise.
    at: "2026-11-30T01:02:03Z",
    runner,
    state: {
      held: held.map((order_id) => ({ order_id, customer_ref: "C", lines: [] })),
      incident: {
        id: 1,
        uid: "first",
        status,
        approvedBy: null,
        evidence: { order: { order_id: "MF-304-x", customer_ref: "C", lines: [] }, message: {}, execution: { status: "success", total_cents: 1 }, responses: [], writes: [] },
        problems: [],
        attempts: [],
        diagnosis: null,
        candidate: null,
        candidateHash: null,
        liveHash: "",
        changes: [],
        refusedBy: null,
        reason: null,
        ...over,
      },
    } as unknown as State,
  });
  const label = () => "Unit change";

  test("takes only what happened, with its date", () => {
    const [r] = toReplays([row("diagnosing"), row("tested", {}, "n8n", ["MF-304-x"])], label);
    expect(r).toMatchObject({ recorded: "2026-11-30", approved: null, rolledBack: null, held: ["MF-304-x"] });
  });
  test("shows approval and rollback only when a person approved", () => {
    const person = { approvedBy: "person" };
    const [r] = toReplays([row("tested"), row("approved", person), row("rolled_back", person)], label);
    expect(r?.approved?.ticket.stamp).toBe("Approved");
    expect(r?.rolledBack?.ticket.stamp).toBe("Rolled back");
    const [harness] = toReplays([row("tested"), row("approved", { approvedBy: "test-harness" })], label);
    expect(harness?.approved).toBeNull();
  });
  test("a rejected run is never shown as the approval of a later run with the same number and order", () => {
    const later = { uid: "second", approvedBy: "person" };
    const [r] = toReplays([row("tested"), row("rejected"), row("approved", later)], label);
    expect(r?.approved).toBeNull();
  });
  test("ignores fake runs, cut-off runs, undecided runs and unknown orders", () => {
    expect(toReplays([row("tested", {}, "fake")], label)).toEqual([]);
    expect(toReplays([row("needs_person", { interrupted: true })], label)).toEqual([]);
    expect(toReplays([row("diagnosing")], label)).toEqual([]);
    expect(toReplays([row("tested")], () => null)).toEqual([]);
  });
});
