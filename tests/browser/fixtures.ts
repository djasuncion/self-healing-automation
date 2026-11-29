import { readFileSync } from "node:fs";
import { Engine } from "../../src/engine/engine.ts";
import { originalFields } from "../../src/repair/fields.ts";
import { heldIds, toTicket, type Moment, type Replay } from "../../src/replay/ticket.ts";
import type { CaseFile } from "../../src/shop/types.ts";
import { fakeRunner } from "../../src/workflow/runner.ts";

/** Test fixtures from the fake runner. Never shipped: the site's replays.json holds recorded runs only. */
export async function fixture(n: number, label: string, answer: object): Promise<Replay> {
  const c: CaseFile = JSON.parse(readFileSync(`data/dev/case-${n}.json`, "utf8"));
  let fields = originalFields();
  const engine = new Engine({
    runner: fakeRunner,
    ai: async () => ({
      ok: true,
      output: { explanation: "Test fixture.", evidence: ['"order_message"'], confidence: 0.9, refused: false, changes: [], ...answer },
    }),
    live: { read: async () => ({ ...fields }), write: async (f) => void (fields = f) },
    suiteText: () => readFileSync("tests/original/suite.json", "utf8"),
    records: { prices_cents: c.prices_cents, discount_fraction: c.discount_fraction },
    save: () => undefined,
  });
  engine.inject(c.inject);
  await engine.submit(c.order);
  const moment = (): Moment => {
    const { incident } = engine.state;
    if (!incident) throw new Error("no incident");
    return { ticket: toTicket(incident), held: heldIds(engine.state) };
  };
  const tested = moment();
  let approved: Moment | null = null;
  let rolledBack: Moment | null = null;
  const { incident } = engine.state;
  if (incident?.candidateHash) {
    await engine.approve(incident.candidateHash, incident.liveHash, "test-harness");
    approved = moment();
    if (n === 4) {
      await engine.rollback();
      rolledBack = moment();
    }
  }
  return { id: `case-${n}`, label, recorded: "test fixture", ...tested, approved, rolledBack };
}
