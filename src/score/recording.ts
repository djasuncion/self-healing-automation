import { Engine, type Deps, type LiveCopy } from "../engine/engine.ts";
import type { Evidence } from "../engine/evidence.ts";
import { Breaker } from "../engine/gate.ts";
import { MODEL, type AskAi } from "../repair/claude.ts";
import { originalFields, type Fields } from "../repair/fields.ts";
import { sha256 } from "../repair/patch.ts";
import type { Shop } from "../shop/services.ts";
import type { CaseFile, Inject, Order, ShopRecords } from "../shop/types.ts";
import type { WorkflowRunner } from "../workflow/runner.ts";

export type Run = { order: Order; records: ShopRecords; inject: Inject | null; fields: Fields; live: boolean; evidence: Evidence };
export type CaseRecording = {
  file: string;
  file_sha256: string;
  runs: Run[];
  attempts: { sent: string; reply: unknown }[];
  checks: Run[];
  liveWrites: Shop["writes"];
};
export type Meta = { set: SetName; runner: string; commit: string; date: string; model: string; n8n_version: string; resumed?: number; interruptions?: string[] };
export type Recording = { meta: Meta; cases: CaseRecording[]; healthy: Run[] };
export type SetName = "dev" | "holdout";

export const CASE_FILES = [1, 2, 3, 4, 5, 6].map((n) => `case-${n}.json`);
export const caseHash = (text: string) => sha256(text.replaceAll("\r\n", "\n"));

/** 20 ordinary orders, the same for every set. */
export function healthyOrders(): { order: Order; records: ShopRecords }[] {
  return Array.from({ length: 20 }, (_, k) => ({
    order: {
      order_id: `MF-90${String(k + 1).padStart(2, "0")}`,
      customer_ref: `C-9${String(k + 1).padStart(2, "0")}`,
      lines: k % 3 === 0 ? [{ sku: "ROPE-3", quantity: k + 1 }, { sku: "MAT-5", quantity: 2 }] : [{ sku: "MAT-5", quantity: k + 1 }],
    },
    records: { prices_cents: { "ROPE-3": 1599, "MAT-5": 4250 }, discount_fraction: (k * 2) / 100 },
  }));
}

function recorder(runner: WorkflowRunner, runs: Run[]): WorkflowRunner {
  return {
    name: runner.name,
    async run(setup) {
      const { order, records, inject, fields, shop } = structuredCloneSetup(setup);
      const result = await runner.run(setup);
      runs.push({ order, records, inject, fields, live: shop, evidence: structuredClone(result.evidence) });
      return result;
    },
  };
}

function structuredCloneSetup(setup: Parameters<WorkflowRunner["run"]>[0]) {
  const { order, records, inject, fields } = setup;
  return { ...structuredClone({ order, records, inject, fields }), shop: setup.shop !== undefined };
}

export async function recordCase(
  runner: WorkflowRunner,
  ai: AskAi,
  suiteText: () => string,
  file: string,
  text: string,
  c: CaseFile,
  liveCopy?: LiveCopy,
): Promise<CaseRecording> {
  const runs: Run[] = [];
  const records: ShopRecords = { prices_cents: c.prices_cents, discount_fraction: c.discount_fraction };
  let fields = originalFields();
  const deps: Deps = {
    runner: recorder(runner, runs),
    ai,
    suiteText,
    records,
    save: () => undefined,
    live: liveCopy ?? { read: async () => ({ ...fields }), write: async (f) => void (fields = { ...f }) },
  };
  const engine = new Engine(deps);
  engine.inject(c.inject);
  await engine.submit(c.order);
  // A second order arrives while stopped. It must be held, never run.
  await engine.submit({ ...c.order, order_id: `${c.order.order_id}-NEXT` });
  const { incident, liveWrites } = engine.state;
  const checks: Run[] = [];
  if (incident?.candidate) {
    const checking = recorder(runner, checks);
    for (const { order } of c.checks) {
      await checking.run({ order, records, inject: c.inject, fields: incident.candidate, breaker: new Breaker() });
    }
  }
  const attempts = (incident?.attempts ?? []).map(({ sent, reply }) => ({ sent, reply }));
  return { file, file_sha256: caseHash(text), runs, attempts, checks, liveWrites };
}

export async function recordHealthy(runner: WorkflowRunner): Promise<Run[]> {
  const runs: Run[] = [];
  for (const { order, records } of healthyOrders()) {
    await recorder(runner, runs).run({ order, records, inject: null, fields: originalFields(), breaker: new Breaker() });
  }
  return runs;
}

export { MODEL };
