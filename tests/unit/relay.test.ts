import { spawn, type ChildProcess } from "node:child_process";
import { Agent, createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { relayDown, relayUp, type Docker } from "../../src/n8n/relay.ts";

describe("relay server over real HTTP", () => {
  const seen: string[] = [];
  let shop: Server;
  let relay: ChildProcess;
  let port = 0;

  beforeAll(async () => {
    shop = createServer((req, res) => {
      if (req.url === "/relay-ping") return void res.writeHead(404).end();
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        seen.push(`${req.method} ${req.url} ${body}`.trim());
        if (req.url === "/reset") return void req.socket.destroy();
        if (req.url === "/half") {
          res.writeHead(200, { "content-length": "100" });
          return void res.write("part", () => setTimeout(() => req.socket.destroy(), 20));
        }
        if (req.url === "/slow") return void setTimeout(() => res.end("slow"), 600);
        if (req.url === "/headers") res.setHeader("keep-alive", "timeout=1");
        res.end("ok");
      });
    });
    await new Promise<void>((done) => shop.listen(0, "127.0.0.1", () => done()));
    relay = spawn(process.execPath, ["src/n8n/relay-server.mjs"], {
      env: { ...process.env, RELAY_PORT: "0", RELAY_UPSTREAM_HOST: "127.0.0.1", RELAY_UPSTREAM_PORT: String((shop.address() as AddressInfo).port) },
    });
    port = await new Promise<number>((done) =>
      relay.stdout?.on("data", (chunk: Buffer) => done(Number(/relay on (\d+)/.exec(chunk.toString())?.[1]))),
    );
  });
  afterAll(() => {
    relay.kill();
    shop.closeAllConnections();
    shop.close();
  });

  const send = (path: string, body = "", giveUpAfter?: number) =>
    new Promise<string>((done) => {
      const q = request({ host: "127.0.0.1", port, path, method: "POST", agent: false }, (r) => {
        let text = "";
        r.on("data", (chunk: Buffer) => (text += chunk.toString()));
        r.on("close", () => done(r.complete ? text : "broken"));
      });
      q.on("error", () => done("broken"));
      if (giveUpAfter !== undefined) setTimeout(() => q.destroy(), giveUpAfter);
      q.end(body);
    });

  test("passes the method, path and body through, and the reply back", async () => {
    seen.length = 0;
    expect(await send("/stock", "two")).toBe("ok");
    expect(seen).toEqual(["POST /stock two"]);
  });

  test("keeps its own connection open and does not pass on the shop's connection headers", async () => {
    const header = await new Promise<string | undefined>((done) => {
      const q = request({ host: "127.0.0.1", port, path: "/headers", method: "POST", agent: new Agent({ keepAlive: true }) }, (r) => {
        r.resume();
        r.on("end", () => done(String(r.headers["keep-alive"])));
      });
      q.end();
    });
    expect(header).toBe("timeout=600");
  });

  test("a lost reply breaks the caller's connection and the request is not sent again", async () => {
    seen.length = 0;
    expect(await send("/reset")).toBe("broken");
    expect(await send("/next")).toBe("ok");
    expect(seen).toEqual(["POST /reset", "POST /next"]);
  });

  test("a reply that breaks off partway does not look complete or block later requests", async () => {
    expect(await send("/half")).toBe("broken");
    expect(await send("/next")).toBe("ok");
  });

  test("a request abandoned while it waited never reaches the shop", async () => {
    seen.length = 0;
    const slow = send("/slow");
    await new Promise((done) => setTimeout(done, 100));
    const abandoned = send("/invoice", "late", 100);
    expect(await slow).toBe("slow");
    await abandoned;
    expect(await send("/next")).toBe("ok");
    expect(seen).toEqual(["POST /slow", "POST /next"]);
  });
});

describe("relay command", () => {
  const fake = (state: { networks?: string; network?: boolean; label?: string | null }) => {
    const calls: string[][] = [];
    const docker: Docker = (args) => {
      calls.push(args);
      if (args[0] === "container" && args.at(-1) === "sha-demo-relay") {
        return state.label == null ? { ok: false, out: "no such container" } : { ok: true, out: state.label };
      }
      if (args[0] === "container") return { ok: state.networks !== undefined, out: state.networks ?? "no such container" };
      if (args[0] === "network" && args[1] === "inspect") return { ok: state.network === true, out: "" };
      return { ok: true, out: "" };
    };
    const did = (verb: string) => calls.filter((c) => c.slice(0, verb.split(" ").length).join(" ") === verb);
    return { docker, did };
  };

  test("creates the network, connects n8n and starts the relay with the script", () => {
    const { docker, did } = fake({ networks: "bridge " });
    relayUp(docker, "SCRIPT", "my-n8n");
    expect(did("network create")).toHaveLength(1);
    expect(did("network connect")[0]).toEqual(["network", "connect", "sha-demo-net", "my-n8n"]);
    expect(did("run")[0]?.at(-1)).toBe("SCRIPT");
    expect(did("rm")).toHaveLength(0);
  });

  test("replaces its own relay and leaves an existing network alone", () => {
    const { docker, did } = fake({ networks: "bridge sha-demo-net ", network: true, label: "yes\n" });
    relayUp(docker, "SCRIPT", "my-n8n");
    expect(did("network create")).toHaveLength(0);
    expect(did("network connect")).toHaveLength(0);
    expect(did("rm")).toHaveLength(1);
  });

  test("never removes a container it did not create", () => {
    const { docker, did } = fake({ networks: "bridge ", label: "" });
    expect(() => relayUp(docker, "SCRIPT", "my-n8n")).toThrow("did not create");
    expect(() => relayDown(docker)).toThrow("did not create");
    expect(did("rm")).toHaveLength(0);
    expect(did("run")).toHaveLength(0);
  });

  test("changes nothing when the n8n container does not exist", () => {
    const { docker, did } = fake({});
    expect(() => relayUp(docker, "SCRIPT", "typo")).toThrow("docker container inspect failed");
    expect(did("network create")).toHaveLength(0);
    expect(did("run")).toHaveLength(0);
  });

  test("removing an absent relay is not an error", () => {
    expect(relayDown(fake({}).docker)).toBe("absent");
  });

  test("does not call the relay absent when docker itself fails", () => {
    expect(() => relayDown(() => ({ ok: false, out: "failed to connect to the docker API" }))).toThrow("failed to connect");
  });
});
