import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { LiveCopy } from "../engine/engine.ts";
import type { Evidence } from "../engine/evidence.ts";
import { Gate } from "../engine/gate.ts";
import { originalFields, type Fields } from "../repair/fields.ts";
import { sendOrder, Shop, type Reply } from "../shop/services.ts";
import type { RunResult, Setup, WorkflowRunner } from "../workflow/runner.ts";
import type { N8nClient } from "./client.ts";
import { buildWorkflow, hashDefinition, webhookPath, type Slot } from "./workflow.ts";

export const RUN_TIMEOUT_MS = 20_000;

/**
 * Keeps n8n's connections to the shop open. Through Docker Desktop, some new connections never deliver
 * their request, and Node's default of closing idle ones after 5 seconds also left n8n reusing dead ones.
 */
export function holdConnections(server: Server): void {
  server.keepAliveTimeout = 10 * 60_000;
  server.headersTimeout = server.keepAliveTimeout + 5_000;
}

/** Which fields each deployed hash stands for, so reading n8n back can name them. */
export type Known = { load(): Record<string, Fields>; save(known: Record<string, Fields>): void };

type Options = { client: N8nClient; known: Known; n8nUrl: string; shopBase: string; fetch?: typeof fetch };
type Session = { shop: Shop; gate: Gate; hanging: Set<ServerResponse> };

export class N8nRunner implements WorkflowRunner {
  readonly name = "n8n";
  readonly #o: Options;
  readonly #sessions = new Map<Slot, Session>();
  readonly #deployed = new Map<Slot, string>();

  constructor(options: Options) {
    this.#o = options;
  }

  #definition(slot: Slot, fields: Fields) {
    return buildWorkflow(fields, slot, this.#o.shopBase);
  }

  #remember(slot: Slot, fields: Fields): string {
    const hash = hashDefinition(this.#definition(slot, fields));
    this.#o.known.save({ ...this.#o.known.load(), [hash]: fields });
    return hash;
  }

  async deploy(slot: Slot, fields: Fields): Promise<void> {
    const definition = this.#definition(slot, fields);
    const hash = this.#remember(slot, fields);
    const id = await this.#o.client.ensure(slot, definition);
    this.#deployed.delete(slot);
    await this.#o.client.publish(id, definition);
    this.#deployed.set(slot, hash);
  }

  /** Reads what n8n holds. A definition this project did not write is an error, never a guess. */
  async #readSlot(slot: Slot): Promise<{ id: string; hash: string; fields: Fields }> {
    const id = await this.#o.client.ensure(slot, this.#definition(slot, originalFields()));
    const hash = hashDefinition(await this.#o.client.get(id));
    this.#remember(slot, originalFields());
    const fields = this.#o.known.load()[hash];
    if (!fields) throw new Error(`the ${slot} workflow was changed outside this project`);
    return { id, hash, fields };
  }

  /** The only path that changes the live workflow. */
  readonly live: LiveCopy = {
    read: async () => ({ ...(await this.#readSlot("live")).fields }),
    write: async (fields) => this.deploy("live", fields),
  };

  async run({ order, records, inject, fields, breaker, shop: kept, onLive }: Setup): Promise<RunResult> {
    const slot: Slot = kept || onLive ? "live" : "candidate";
    if (this.#sessions.has(slot)) throw new Error(`a run is already open on the ${slot} workflow`);
    const wanted = hashDefinition(this.#definition(slot, fields));
    // Candidate runs deploy what they test. A live run never deploys: it only confirms what is there.
    if (slot === "candidate" && this.#deployed.get(slot) !== wanted) await this.deploy(slot, fields);
    const { id, hash } = await this.#readSlot(slot);
    if (hash !== wanted) throw new Error(`the ${slot} workflow does not hold the fields for this run`);

    const shop = kept ?? new Shop(records, inject);
    const logStart = shop.log.length;
    const session: Session = { shop, gate: new Gate(shop, order, breaker), hanging: new Set() };
    this.#sessions.set(slot, session);
    const message = sendOrder(order, inject);
    try {
      const execution = await this.#send(slot, id, message);
      const evidence: Evidence = { order, message, execution, responses: shop.log.slice(logStart), writes: session.gate.attempts };
      return { shop, evidence: structuredClone(evidence) };
    } finally {
      // Once closed, a late request from this execution finds no session and cannot write.
      this.#sessions.delete(slot);
      for (const response of session.hanging) response.destroy();
    }
  }

  /** Throws only when the order was provably never delivered, so the engine may safely try again. */
  async #send(slot: Slot, id: string, message: unknown): Promise<Evidence["execution"]> {
    const started = Date.now();
    let reply: Response;
    try {
      reply = await (this.#o.fetch ?? fetch)(`${this.#o.n8nUrl}/webhook/${webhookPath(slot)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(RUN_TIMEOUT_MS),
      });
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      if (code === "ECONNREFUSED" || code === "ENOTFOUND") throw error;
      return { status: "timeout" };
    }
    if (reply.status === 404) throw new Error(`the ${slot} webhook is not published`);
    const body = (await reply.json().catch(() => null)) as { total_cents?: unknown } | null;
    if (reply.ok && body && "total_cents" in body) return { status: "success", total_cents: body.total_cents };
    const failed = await this.#o.client.lastError(id, started).catch(() => null);
    return { status: "error", node: failed?.node ?? "unknown step", message: failed?.message ?? `the workflow answered ${reply.status}` };
  }

  /** The mock shop as n8n sees it. Returns false when the request is not for the shop. */
  handleShop(req: IncomingMessage, res: ServerResponse): boolean {
    let url: URL;
    try {
      // Joined as text, so a path such as "//" cannot be read as another host.
      url = new URL(`http://shop${req.url ?? "/"}`);
    } catch {
      res.writeHead(400).end();
      return true;
    }
    const match = /^\/shop\/(live|candidate)(\/(?:price|discount)\/v[1-9][0-9]?|\/(?:stock|invoice))$/.exec(url.pathname);
    if (!match) return false;
    const [, slot, path = ""] = match;
    const answer = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const session = this.#sessions.get(slot as Slot);
    // Browsers send Origin or Sec-Fetch-Site, and a rebound name has another Host. n8n does neither.
    const browser = req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined;
    if (browser || req.headers.host !== new URL(this.#o.shopBase).host) answer(403, { error: "not allowed" });
    else if (!session) answer(409, { error: "no run is open" });
    else this.#serve(session, req, res, path, url.searchParams.get("sku") ?? undefined, answer).catch(() => res.destroy());
    return true;
  }

  async #serve(
    session: Session,
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    sku: string | undefined,
    answer: (status: number, body: unknown) => void,
  ): Promise<void> {
    const service = path.split("/")[1];
    let reply: Reply;
    if ((service === "price" || service === "discount") && req.method === "GET") {
      reply = session.shop.read(service, path, sku);
    } else if ((service === "stock" || service === "invoice") && req.method === "POST") {
      let text = "";
      for await (const chunk of req) {
        text += String(chunk);
        if (text.length > 20_000) return answer(413, { error: "too large" });
      }
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // The gate holds a body that is not the expected object.
      }
      // The run may have closed while the body was arriving.
      if (![...this.#sessions.values()].includes(session)) return answer(409, { error: "no run is open" });
      reply = session.gate.write(service, body);
    } else return answer(405, { error: "method not allowed" });

    if (reply.kind === "reply") return answer(reply.status, reply.body);
    if (reply.mode === "reset") req.socket.destroy();
    else session.hanging.add(res);
  }
}
