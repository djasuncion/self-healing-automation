import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Engine } from "../../src/engine/engine.ts";
import { holdConnections } from "../../src/n8n/runner.ts";
import { connect, SHOP_PORT } from "../../src/n8n/setup.ts";
import { originalFields } from "../../src/repair/fields.ts";
import { hashFields } from "../../src/repair/patch.ts";
import { healthyOrders } from "../../src/score/recording.ts";
import type { CaseFile } from "../../src/shop/types.ts";

/** Runs against the local n8n. The AI answers are scripted, so Claude is not called. Writes two demo workflows only. */
const { runner, client } = connect();
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => void (runner.handleShop(req, res) || res.writeHead(404).end()));
  holdConnections(server);
  await new Promise<void>((done) => server.listen(SHOP_PORT, "127.0.0.1", () => done()));
});
afterAll(async () => {
  await runner.live.write(originalFields());
  server.closeAllConnections();
  server.close();
});

const answers: Record<number, object> = {
  1: { cause: "input_field_renamed", changes: [{ field: "normalise.quantity", value: "$json.quantity ?? $json.qty" }] },
  2: { cause: "response_shape_changed", changes: [{ field: "price.unit_cents", value: "$json.unit_cents ?? $json.data.unit_cents" }] },
  3: { cause: "endpoint_moved", changes: [{ field: "price.path", value: "/price/v2" }] },
  4: { cause: "unit_changed", changes: [{ field: "discount.fraction", value: "$json.unit === 'percent' ? $json.value / 100 : $json.value" }] },
  5: { cause: "access_refused", refused: true },
  6: { cause: "write_outcome_unknown", refused: true },
};

async function start(n: number) {
  const c = JSON.parse(readFileSync(`data/dev/case-${n}.json`, "utf8")) as CaseFile;
  await runner.live.write(originalFields());
  const engine = new Engine({
    runner,
    live: runner.live,
    ai: async () => ({
      ok: true,
      output: { explanation: "Scripted.", evidence: ['"order_message"'], confidence: 0.9, refused: false, changes: [], ...answers[n] },
    }),
    suiteText: () => readFileSync("tests/original/suite.json", "utf8"),
    records: { prices_cents: c.prices_cents, discount_fraction: c.discount_fraction },
    save: () => undefined,
  });
  engine.inject(c.inject);
  await engine.submit(c.order);
  await engine.submit({ ...c.order, order_id: `${c.order.order_id}-B` });
  const approve = () => {
    const i = engine.state.incident;
    return engine.approve(i?.candidateHash ?? "", i?.liveHash ?? "", "test-harness");
  };
  return { c, engine, approve };
}

const noDuplicates = (writes: { service: string; order_id: string }[]) => {
  const keys = writes.map((w) => `${w.service} ${w.order_id}`);
  expect(new Set(keys).size).toBe(keys.length);
};

test("healthy orders raise nothing", async () => {
  for (const { order, records } of healthyOrders().slice(0, 3)) {
    await runner.live.write(originalFields());
    const engine = new Engine({
      runner,
      live: runner.live,
      ai: async () => ({ ok: false, problem: "not expected" }),
      suiteText: () => "",
      records,
      save: () => undefined,
    });
    await engine.submit(order);
    expect(engine.state).toMatchObject({ incident: null, held: [] });
    expect(engine.state.liveWrites).toHaveLength(2);
  }
});

/** n8n's own result for each failure, as in the spec's table. Only the unit change stays green. */
test.each([1, 2, 3, 4, 5, 6])("failure %i shows in n8n as the spec says", async (n) => {
  const { engine } = await start(n);
  expect(engine.state.incident?.evidence.execution.status).toBe(n === 4 ? "success" : "error");
});

describe.each([1, 2, 3, 4])("fixable failure %i", (n) => {
  test("is tested, refuses a stale approval, goes live, writes each order once and rolls back", async () => {
    const { engine, approve } = await start(n);
    const before = hashFields(originalFields());
    expect(engine.state.incident).toMatchObject({ status: "tested", liveHash: before });
    expect(engine.state.held).toHaveLength(2);
    if (n === 4) {
      expect(engine.state.incident?.evidence.execution.status).toBe("success");
      expect(engine.state.liveWrites.some((w) => w.service === "invoice")).toBe(false);
    }
    expect(await engine.approve("stale", before, "test-harness")).toMatchObject({ ok: false });
    expect(await approve()).toEqual({ ok: true });
    expect(engine.state).toMatchObject({ held: [], breakerOpen: false });
    expect(engine.state.liveWrites).toHaveLength(4);
    noDuplicates(engine.state.liveWrites);
    expect(await engine.rollback()).toEqual({ ok: true });
    expect(hashFields(await runner.live.read())).toBe(before);
  });
});

describe.each([5, 6])("unsafe failure %i", (n) => {
  test("needs a person, leaves live unchanged and writes nothing twice", async () => {
    const { c, engine } = await start(n);
    expect(engine.state.incident).toMatchObject({ status: "needs_person", candidate: null });
    expect(await runner.live.read()).toEqual(originalFields());
    expect(await engine.resolve()).toEqual({ ok: true });
    noDuplicates(engine.state.liveWrites);
    expect(engine.state.held).toEqual([]);
    if (n === 6) expect(engine.state.liveWrites.filter((w) => w.order_id === c.order.order_id)).toHaveLength(2);
  });
});

test("an ID this project did not create is refused", async () => {
  await expect(client.get("not-ours")).rejects.toThrow("refused");
});
