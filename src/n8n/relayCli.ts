import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { RELAY, relayDown, relayUp, type Docker } from "./relay.ts";

/** `npm run relay -- <n8n container>` starts the relay. `npm run relay -- down` removes it. */
const docker: Docker = (args) => {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  return { ok: result.status === 0, out: result.status === 0 ? result.stdout : (result.error?.message ?? result.stderr) };
};

const target = process.argv[2];
if (!target) {
  console.error("usage: npm run relay -- <n8n container name> | down");
  process.exit(1);
}
try {
  if (target === "down") console.log(`relay ${relayDown(docker)}`);
  else {
    relayUp(docker, readFileSync(new URL("./relay-server.mjs", import.meta.url), "utf8"), target);
    console.log(`relay started. In the terminal that runs the n8n commands, set SHOP_BASE_URL=http://${RELAY}:4206`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
