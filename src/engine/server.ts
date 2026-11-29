import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { sha256 } from "../repair/patch.ts";
import type { Inject, Order } from "../shop/types.ts";
import type { Engine, Outcome } from "./engine.ts";

export const UI_ORIGIN = "http://localhost:4106";
const HOSTS = ["localhost:4206", "127.0.0.1:4206"];
const MAX_BODY = 20_000;

export type Failure = { label: string; inject: Inject; order: Order };

function sameToken(given: unknown, token: string): boolean {
  return typeof given === "string" && timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(token)));
}

/** Every state change must come from the local page: right Host, right Origin, right session token. */
export function mayChange(headers: IncomingMessage["headers"], token: string): boolean {
  return HOSTS.includes(headers.host ?? "") && headers.origin === UI_ORIGIN && sameToken(headers["x-session-token"], token);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > MAX_BODY) return undefined;
  }
  try {
    return text === "" ? {} : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

export type ShopHandler = (req: IncomingMessage, res: ServerResponse) => boolean;

export function createEngineServer(engine: Engine, token: string, failures: readonly Failure[], shop?: ShopHandler): Server {
  const act = async (path: string, body: Record<string, unknown>): Promise<Outcome> => {
    switch (path) {
      case "/api/inject": {
        if (body.failure === null) return engine.inject(null);
        const chosen = typeof body.failure === "number" ? failures[body.failure - 1] : undefined;
        return chosen ? engine.inject(chosen.inject) : { ok: false, problem: "unknown failure" };
      }
      case "/api/order":
        return engine.submit(body.order);
      case "/api/approve":
        return engine.approve(String(body.candidateHash), String(body.liveHash), "person");
      case "/api/reject":
        return engine.reject();
      case "/api/rollback":
        return engine.rollback();
      case "/api/resolve":
        return engine.resolve();
    }
    return { ok: false, problem: "unknown action" };
  };

  return createServer((req, res) => {
    if (shop?.(req, res)) return;
    const send = (status: number, value: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "access-control-allow-origin": UI_ORIGIN,
        "access-control-allow-headers": "content-type, x-session-token",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(value));
    };
    const handle = async () => {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (!HOSTS.includes(req.headers.host ?? "")) return send(403, { ok: false, problem: "host not allowed" });
      if (req.method === "OPTIONS") return send(204, {});
      if (req.method === "GET" && path === "/api/state") return send(200, engine.state);
      if (req.method === "GET" && path === "/api/failures") return send(200, failures.map(({ label, order }) => ({ label, order })));
      if (req.method !== "POST") return send(404, { ok: false, problem: "not found" });
      if (!mayChange(req.headers, token)) return send(403, { ok: false, problem: "not allowed" });
      const body = await readJson(req);
      if (typeof body !== "object" || body === null || Array.isArray(body)) return send(400, { ok: false, problem: "bad request" });
      const outcome = await act(path, body as Record<string, unknown>);
      return send(outcome.ok ? 200 : 409, outcome);
    };
    handle().catch(() => send(500, { ok: false, problem: "engine error" }));
  });
}
