import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Breaker } from "../../src/engine/gate.ts";
import { N8nClient, type Registry } from "../../src/n8n/client.ts";
import { holdConnections, N8nRunner, RUN_TIMEOUT_MS } from "../../src/n8n/runner.ts";
import { buildWorkflow, hashDefinition, NAMES, strictNumber, type Definition, type Slot } from "../../src/n8n/workflow.ts";
import { originalFields, type Fields } from "../../src/repair/fields.ts";
import type { Inject, Order } from "../../src/shop/types.ts";

const fields = originalFields();
const memory = <T>(start: T) => {
  let value = start;
  return { load: () => structuredClone(value), save: (v: T) => void (value = structuredClone(v)) };
};

describe("workflow definition", () => {
  const live = buildWorkflow(fields, "live", "http://127.0.0.1:4206");

  test("both copies hash the same, and any field changes the hash", () => {
    expect(hashDefinition(buildWorkflow(fields, "candidate", "http://127.0.0.1:4206"))).toBe(hashDefinition(live));
    const changes: Partial<Fields>[] = [{ "price.path": "/price/v2" }, { "normalise.quantity": "$json.qty" }, { "discount.fraction": "1" }];
    for (const change of changes) {
      expect(hashDefinition(buildWorkflow({ ...fields, ...change }, "live", "http://127.0.0.1:4206"))).not.toBe(hashDefinition(live));
    }
  });

  test("values n8n adds do not change the hash; edits to nodes, wiring or settings do", () => {
    const stored = structuredClone(live) as Definition & { id: string };
    stored.id = "generated";
    for (const node of stored.nodes) Object.assign(node, { id: "other", position: [1, 1] });
    stored.settings.callerPolicy = "workflowsFromSameOwner";
    expect(hashDefinition(stored)).toBe(hashDefinition(live));
    const edits: ((d: Definition) => void)[] = [
      (d) => void d.nodes.pop(),
      (d) => void Object.assign(d.nodes[3] ?? {}, { onError: "continueRegularOutput" }),
      (d) => void delete d.connections["Split lines"],
      (d) => void (d.settings.executionOrder = "v0"),
      (d) => void (d.settings.errorWorkflow = "another"),
      (d) => void Object.assign(d.nodes[3] ?? {}, { executeOnce: true }),
      (d) => void Object.assign(d.nodes[3] ?? {}, { alwaysOutputData: true }),
      (d) => {
        const invoice = d.nodes[10];
        if (invoice) invoice.parameters.url = "http://127.0.0.1:4206/shop/candidate/invoice";
      },
    ];
    for (const edit of edits) {
      const copy = structuredClone(live);
      edit(copy);
      expect(hashDefinition(copy)).not.toBe(hashDefinition(live));
    }
  });

  test.each<[string, number]>([["undefined", NaN], ["null", NaN], ['"2"', NaN], ["1 / 0", NaN], ["0", 0], ["-2.5", -2.5]])(
    "a deployed number step turns %s into %d, as the fake runner would accept or fail it",
    (inner, result) => expect(new Function(`return ${strictNumber(inner)}`)()).toBe(result),
  );

  test("every number the workflow reads is strict", () => {
    const text = JSON.stringify(live);
    expect(text.split("Number.isFinite(v) ? v : NaN").length - 1).toBe(4);
  });

  test("only the printed expression is deployed, and the item code is encoded", () => {
    const text = JSON.stringify(buildWorkflow({ ...fields, "normalise.quantity": "$json.quantity ?? $json.qty" }, "live", "http://x"));
    expect(text).toContain('($json?.[\\"quantity\\"] ?? $json?.[\\"qty\\"])');
    expect(text).not.toContain("$json.qty");
    expect(text).toContain("encodeURIComponent($json.sku)");
  });

  test("an expression or path outside the allowlist cannot be built", () => {
    expect(() => buildWorkflow({ ...fields, "price.unit_cents": "$env.N8N_API_KEY" }, "live", "http://x")).toThrow();
    expect(() => buildWorkflow({ ...fields, "price.path": "/../invoice" }, "live", "http://x")).toThrow();
  });
});

function fakeApi(workflows: Record<string, Definition>) {
  const calls: string[] = [];
  let made = 0;
  const send = (async (url: string | URL, init: RequestInit = {}) => {
    const path = String(url).replace("http://n8n/api/v1", "");
    const method = init.method ?? "GET";
    calls.push(`${method} ${path}`);
    const id = path.split("/")[2]?.split("?")[0] ?? "";
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (method === "POST" && path === "/workflows") {
      const name = `new-${++made}`;
      workflows[name] = JSON.parse(String(init.body)) as Definition;
      return ok({ id: name });
    }
    if (method === "PUT") workflows[id] = JSON.parse(String(init.body)) as Definition;
    return workflows[id] ? ok(workflows[id]) : new Response("secret body", { status: 404 });
  }) as typeof fetch;
  return { send, calls, workflows };
}

describe("n8n client", () => {
  const demo = (slot: Slot) => buildWorkflow(fields, slot, "http://x");
  const setup = (registry: Registry = memory({}), workflows: Record<string, Definition> = {}) => {
    const api = fakeApi({ "client-work": { ...demo("live"), name: "A client's workflow" }, ...workflows });
    return { api, registry, client: new N8nClient({ baseUrl: "http://n8n", apiKey: "KEY-123", registry, fetch: api.send }) };
  };

  test("refuses an ID it did not create, without calling n8n", async () => {
    const { client, api } = setup();
    await expect(client.get("client-work")).rejects.toThrow("refused");
    await expect(client.publish("client-work", demo("live"))).rejects.toThrow("refused");
    await expect(client.remove("client-work")).rejects.toThrow("refused");
    await expect(client.lastError("client-work", 0)).rejects.toThrow("refused");
    expect(api.calls).toEqual([]);
  });

  test("refuses a recorded ID whose name is not the demo name, and changes nothing", async () => {
    const { client, api } = setup(memory({ live: "client-work" }));
    await expect(client.publish("client-work", demo("live"))).rejects.toThrow("refused");
    await expect(client.remove("client-work")).rejects.toThrow("refused");
    expect(api.calls.every((c) => c.startsWith("GET"))).toBe(true);
  });

  test("creates each demo workflow once, never lists workflows, and refuses other names", async () => {
    const { client, api } = setup();
    const id = await client.ensure("live", demo("live"));
    expect(await client.ensure("live", demo("live"))).toBe(id);
    await expect(client.ensure("candidate", { ...demo("candidate"), name: "x" })).rejects.toThrow("refused");
    await expect(client.publish(id, { ...demo("live"), name: "renamed" })).rejects.toThrow("refused");
    expect(api.calls.filter((c) => c === "POST /workflows")).toHaveLength(1);
    expect(api.calls.some((c) => c === "GET /workflows" || c.startsWith("GET /workflows?"))).toBe(false);
  });

  test("an error never carries the key or the reply body", async () => {
    const { client } = setup(memory({ live: "gone" }));
    await expect(client.get("gone")).rejects.toThrow(/^n8n GET \/workflows\/gone answered 404$/);
  });
});

describe("runner and shop over real HTTP", () => {
  const order: Order = { order_id: "MF-1", customer_ref: "C-1", lines: [{ sku: "A", quantity: 1 }] };
  const records = { prices_cents: { A: 18900 }, discount_fraction: 0.1 };
  const api = fakeApi({});
  let server: Server;
  let workflow: () => Promise<Response> = async () => new Response("{}");
  const seen: number[] = [];

  let base = "http://127.0.0.1:1";
  const client = new N8nClient({ baseUrl: "http://n8n", apiKey: "k", registry: memory({}), fetch: api.send });
  const runner = new N8nRunner({
    client,
    n8nUrl: "http://n8n",
    get shopBase() {
      return base;
    },
    known: memory({}),
    fetch: (async () => workflow()) as typeof fetch,
  });

  beforeAll(async () => {
    server = createServer((req, res) => void (runner.handleShop(req, res) || res.writeHead(404).end()));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const write = (slot: Slot, service: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/shop/${slot}/${service}`, { method: "POST", headers, body: JSON.stringify(body) }).then((r) => r.status);
  const run = (inject: Inject | null = null) => runner.run({ order, records, inject, fields, breaker: new Breaker() });

  test("shop calls during a run go through the gate; none work outside it or from a browser", async () => {
    workflow = async () => {
      seen.push((await fetch(`${base}/shop/candidate/price/v1?sku=A`)).status);
      seen.push(await write("candidate", "invoice", { order_id: "MF-1", customer_ref: "C-1", total_cents: 19051 }, { origin: "http://evil" }));
      seen.push(await write("live", "invoice", {}));
      seen.push(await write("candidate", "invoice", { order_id: "MF-1", customer_ref: "C-1", total_cents: 1 }));
      return new Response(JSON.stringify({ total_cents: 1 }));
    };
    const { evidence, shop } = await run();
    expect(seen).toEqual([200, 403, 409, 202]);
    expect(evidence.writes.map((w) => w.outcome)).toEqual(["held"]);
    expect(shop.writes).toEqual([]);
    expect(await write("candidate", "invoice", { order_id: "MF-1", customer_ref: "C-1", total_cents: 19051 })).toBe(409);
  });

  test.each(["reset", "timeout"] as const)("a lost write by %s is saved, unanswered and recorded as unknown", async (mode) => {
    workflow = async () => {
      const call = write("candidate", "stock", { order_id: "MF-1", lines: order.lines }).catch(() => "lost");
      await Promise.race([call, new Promise((done) => setTimeout(done, 300))]);
      return new Response("oops", { status: 500 });
    };
    const { evidence, shop } = await run({ type: "write_outcome_unknown", service: "stock", mode });
    expect(evidence.writes.map((w) => w.outcome)).toEqual(["unknown"]);
    expect(shop.writes).toHaveLength(1);
    expect(evidence.execution.status).toBe("error");
  });

  /** A raw request, so Host, path and headers are exactly as given. */
  const raw = (path: string, headers: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });

  test("a web page cannot crash the shop, read it or add to a run's evidence", async () => {
    workflow = async () => {
      seen.length = 0;
      seen.push(await raw("//"));
      seen.push(await raw("/shop/candidate/price/v99?sku=A", { "sec-fetch-site": "cross-site" }));
      seen.push(await raw("/shop/candidate/price/v1?sku=A", { host: "evil.example" }));
      return new Response(JSON.stringify({ total_cents: 19051 }));
    };
    const { evidence } = await run();
    expect(seen).toEqual([404, 403, 403]);
    expect(evidence.responses).toEqual([]);
  });

  test("a shop server keeps idle connections far longer than a whole run", () => {
    const held = createServer();
    holdConnections(held);
    expect(held.keepAliveTimeout).toBeGreaterThan(RUN_TIMEOUT_MS * 10);
    expect(held.headersTimeout).toBeGreaterThan(held.keepAliveTimeout);
  });

  const fail = (code: string) => async (): Promise<Response> => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
  };

  test("only an order that was never delivered throws, so only it can be retried", async () => {
    workflow = fail("ECONNREFUSED");
    await expect(run()).rejects.toThrow();
    workflow = fail("ECONNRESET");
    expect((await run()).evidence.execution).toEqual({ status: "timeout" });
  });

  test("a live run never deploys, and refuses a live copy holding other fields", async () => {
    workflow = async () => new Response(JSON.stringify({ total_cents: 19051 }));
    await runner.live.write(fields);
    const before = api.calls.filter((c) => c.startsWith("PUT")).length;
    const changed = { ...fields, "price.path": "/price/v2" };
    await expect(runner.run({ order, records, inject: null, fields: changed, breaker: new Breaker(), onLive: true })).rejects.toThrow("does not hold");
    expect(api.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(before);
  });

  test("a live copy edited outside the project is an error, not a guess", async () => {
    await runner.live.write(fields);
    const live = Object.values(api.workflows).find((w) => w.name === NAMES.live);
    live?.nodes.pop();
    await expect(runner.live.read()).rejects.toThrow("changed outside");
  });
});
