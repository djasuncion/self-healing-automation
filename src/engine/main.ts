import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { holdConnections } from "../n8n/runner.ts";
import { connect, jsonFile, SHOP_PORT } from "../n8n/setup.ts";
import { askClaude, childEnv } from "../repair/claude.ts";
import { originalFields } from "../repair/fields.ts";
import { demoRecords, demoFailures } from "../shop/demo.ts";
import { Engine, type State } from "./engine.ts";
import { createEngineServer, UI_ORIGIN } from "./server.ts";

/** `npm run dev`: the engine and mock shop on 4206 and the page on 4106, both on this computer only. */
const { runner } = connect();
const store = jsonFile<State | null>("state.json", null);
const restored = store.load();
const engine = new Engine({
  runner,
  ai: askClaude,
  live: runner.live,
  suiteText: () => readFileSync("tests/original/suite.json", "utf8"),
  records: demoRecords,
  save: (state) => {
    store.save(state);
    appendFileSync(".local/history.jsonl", `${JSON.stringify({ at: new Date().toISOString(), runner: runner.name, state })}
`);
  },
  restored,
});

const token = randomBytes(24).toString("hex");
const server = createEngineServer(engine, token, demoFailures, (req, res) => runner.handleShop(req, res));
holdConnections(server);
await new Promise<void>((done) => server.listen(SHOP_PORT, "127.0.0.1", () => done()));
if (!restored) await runner.live.write(originalFields());
// Finishes an interrupted deploy and processes orders that were waiting.
await engine.resume();

const next = join("node_modules", "next", "dist", "bin", "next");
const page = spawn(process.execPath, [next, "dev", "-p", "4106", "-H", "localhost"], { stdio: "inherit", env: childEnv(process.env) });
page.on("exit", () => process.exit());
console.log(`\nOpen ${UI_ORIGIN}/#token=${token}\n`);
