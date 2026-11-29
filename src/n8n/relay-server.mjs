// n8n -> this relay (inside Docker) -> the demo shop on the PC, over one connection that is checked before use.
// `npm run relay` passes this file's text to Node in a container, so it can only import built-ins.
import http from "node:http";

const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const upstream = {
  host: process.env.RELAY_UPSTREAM_HOST ?? "host.docker.internal",
  port: Number(process.env.RELAY_UPSTREAM_PORT ?? 4206),
  agent,
};
let ready = null; // the socket that has proved it works
let queue = Promise.resolve();

function ping() {
  return new Promise((done) => {
    const q = http.request({ ...upstream, path: "/relay-ping", timeout: 700 }, (r) => {
      const socket = r.socket;
      r.resume();
      r.on("end", () => done(socket));
    });
    q.on("timeout", () => q.destroy());
    q.on("error", () => done(null));
    q.on("close", () => done(null));
    q.end();
  });
}

async function warm() {
  if (ready && !ready.destroyed) return;
  for (let i = 0; i < 6; i++) if ((ready = await ping())) return;
}

function forward(req, res) {
  return new Promise((done) => {
    const q = http.request(
      { ...upstream, path: req.url, method: req.method, headers: { ...req.headers, connection: "keep-alive" } },
      (r) => {
        // These describe the shop's connection, not the relay's connection to n8n.
        const headers = { ...r.headers };
        delete headers.connection;
        delete headers["keep-alive"];
        res.writeHead(r.statusCode, headers);
        r.pipe(res);
        // A reply that breaks off must not look complete.
        r.on("aborted", () => res.destroy());
      },
    );
    q.on("error", () => {
      ready = null;
      req.socket.destroy();
    });
    // Fires however the exchange ends, so one broken reply cannot block the queue.
    q.on("close", done);
    // n8n giving up must also end the upstream request.
    res.on("close", () => {
      if (!res.writableEnded) q.destroy(new Error("caller left"));
    });
    req.pipe(q);
  });
}

const server = http.createServer((req, res) => {
  // One at a time, so every request goes over the proven connection. Nothing is ever sent twice.
  queue = queue.then(async () => {
    await warm();
    // A request n8n gave up on while it waited is dropped, so no write arrives late.
    if (res.destroyed || req.socket.destroyed) return;
    await forward(req, res);
  });
});
// n8n reuses its connections, so closing idle ones early could reset a request already on its way.
server.keepAliveTimeout = 10 * 60_000;
server.headersTimeout = server.keepAliveTimeout + 5_000;
server.listen(Number(process.env.RELAY_PORT ?? 4206), "0.0.0.0", () => console.log(`relay on ${server.address().port}`));
