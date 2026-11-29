import { createServer } from "node:http";
import { originalFields } from "../repair/fields.ts";
import { detect } from "../engine/detect.ts";
import { Breaker } from "../engine/gate.ts";
import { healthyOrders } from "../score/recording.ts";
import { holdConnections } from "./runner.ts";
import { connect, SHOP_PORT } from "./setup.ts";

/** Writes only to the two demo workflows. Stops at the first check that fails. */
const { runner, n8nUrl } = connect();
const server = createServer((req, res) => {
  if (!runner.handleShop(req, res)) res.writeHead(404).end();
});
holdConnections(server);
await new Promise<void>((done) => server.listen(SHOP_PORT, "127.0.0.1", () => done()));

let step = "n8n is reachable";
const done = (next: string) => {
  console.log(`ok  ${step}`);
  step = next;
};
try {
  const health = await fetch(`${n8nUrl}/healthz`, { signal: AbortSignal.timeout(5000) });
  if (!health.ok) throw new Error(`health check answered ${health.status}`);
  const settings = (await fetch(`${n8nUrl}/rest/settings`)
    .then((r) => r.json())
    .catch(() => null)) as { data?: { versionCli?: string } } | null;
  console.log(`    n8n version: ${settings?.data?.versionCli ?? "not reported"}`);
  done("API key may create, read, update and publish the demo workflows");

  await runner.deploy("candidate", originalFields());
  await runner.live.write(originalFields());
  await runner.live.read();
  done("a healthy order runs and n8n reaches the shop");

  const [sample] = healthyOrders();
  if (!sample) throw new Error("no sample order");
  const run = async (fields = originalFields()) => {
    const { evidence } = await runner.run({ ...sample, inject: null, fields, breaker: new Breaker() });
    return { evidence, problems: detect(evidence, sample.records) };
  };
  const healthy = await run();
  if (healthy.problems.length > 0) throw new Error(JSON.stringify({ execution: healthy.evidence.execution, problems: healthy.problems }));
  done("publishing a new version changes what the webhook runs");

  const changed = await run({ ...originalFields(), "total.unrounded_cents": "1" });
  if (changed.problems.every((p) => p.kind !== "wrong_total" && p.kind !== "wrong_write")) throw new Error("the old version still ran");
  if ((await run()).problems.length > 0) throw new Error("publishing the original again did not restore it");
  done("a failing step is named in the execution");

  const failed = await run({ ...originalFields(), "normalise.quantity": "$json.missing_field" });
  console.log(`    execution: ${JSON.stringify(failed.evidence.execution)}`);
  const { execution } = failed.evidence;
  if (execution.status !== "error" || execution.node === "unknown step") throw new Error("a missing number did not fail at a named step");
  await runner.deploy("candidate", originalFields());
  done("finished");
  console.log("preflight passed");
} catch (error) {
  console.error(`FAILED  ${step}: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  server.close();
}
