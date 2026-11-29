import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { holdConnections } from "../n8n/runner.ts";
import { connect, jsonFile, SHOP_PORT } from "../n8n/setup.ts";
import { askClaude, MODEL, type AskAi } from "../repair/claude.ts";
import { originalFields } from "../repair/fields.ts";
import { sha256 } from "../repair/patch.ts";
import { parseCase } from "../shop/caseFile.ts";
import { guard, parseSet } from "./guard.ts";
import { CASE_FILES, recordCase, recordHealthy, type CaseRecording, type Recording } from "./recording.ts";
import { RECORDED } from "./recorded.ts";
import { score } from "./score.ts";

/** `npm run score:live -- --set dev|holdout [--resume]`. Prints file names and progress, never case contents. */
const set = parseSet(process.argv.slice(2));
const resume = process.argv.includes("--resume");
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
type Progress = { commit: string; resumed: number; interruptions: string[]; cases: CaseRecording[] };
const progressFile = jsonFile<Progress | null>(`score-${set}.json`, null);
const progress = progressFile.load();
const output = join("recordings", `${set}.json`);
const finished = jsonFile<{ commit: string; date: string } | null>("holdout-finished.json", null);

const devRecording = join("recordings", "dev.json");
const devCommit = existsSync(devRecording) ? (JSON.parse(readFileSync(devRecording, "utf8")) as Recording).meta.commit : null;
const devPasses = set === "holdout" && RECORDED.dev !== undefined && score(process.cwd(), { dev: RECORDED.dev }).ok;
const changedSinceDev = devCommit ? git("diff", "--name-only", "--no-renames", devCommit, commit).split("\n").filter(Boolean) : [];

const refusal = guard({
  set,
  resume,
  dirty: git("status", "--porcelain") !== "",
  commit,
  progressCommit: progress?.commit ?? null,
  recorded: RECORDED,
  recordingExists: existsSync(output),
  holdoutFinished: finished.load() !== null,
  devPasses,
  changedSinceDev,
});
if (refusal) {
  console.error(`refused: ${refusal}`);
  process.exit(1);
}

const { runner, n8nUrl } = connect();
const settings = (await fetch(`${n8nUrl}/rest/settings`)
  .then((r) => r.json())
  .catch(() => null)) as { data?: { versionCli?: string } } | null;
const typed = process.env.N8N_VERSION;
const version = settings?.data?.versionCli ?? (typed ? `${typed} (typed by hand, not reported by n8n)` : undefined);
if (!version) {
  console.error("refused: n8n did not report its version. Set N8N_VERSION to the version it runs.");
  process.exit(1);
}

const server = createServer((req, res) => {
  if (!runner.handleShop(req, res)) res.writeHead(404).end();
});
holdConnections(server);
await new Promise<void>((done) => server.listen(SHOP_PORT, "127.0.0.1", () => done()));

const suiteText = () => readFileSync("tests/original/suite.json", "utf8");
const cases = progress?.cases ?? [];
const resumed = (progress?.resumed ?? 0) + (resume ? 1 : 0);
const interruptions = progress?.interruptions ?? [];
// Saved before anything runs, so an interrupted run can only be resumed, and the resume is counted.
progressFile.save({ commit, resumed, interruptions, cases });

let outage: string | null = null;
const ai: AskAi = async (sent) => {
  const reply = await askClaude(sent);
  if (!reply.ok && reply.outage) outage = reply.problem;
  return reply;
};

try {
  for (const file of CASE_FILES) {
    if (cases.some((c) => c.file === file)) continue;
    const text = readFileSync(join(set === "dev" ? "data/dev" : "eval/holdout", file), "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(`${file}: not valid JSON`);
    }
    const parsed = parseCase(value);
    if (!parsed.ok) throw new Error(`${file}: not a valid case`);
    await runner.live.write(originalFields());
    console.log(`running ${file}`);
    const recorded = await recordCase(runner, ai, suiteText, file, text, parsed.value, runner.live);
    // A usage limit or a broken CLI is not a result. The case stays unfinished.
    if (outage) {
      progressFile.save({ commit, resumed, interruptions: [...interruptions, `${file}: ${outage}`], cases });
      throw new Error(`${outage}. Run again with --resume when it works`);
    }
    cases.push(recorded);
    progressFile.save({ commit, resumed, interruptions, cases });
  }
  await runner.live.write(originalFields());
  console.log("running 20 healthy orders");
  const healthy = await recordHealthy(runner);
  const meta = { set, runner: runner.name, commit, date: new Date().toISOString(), model: MODEL, n8n_version: version, resumed, interruptions };
  const recording: Recording = { meta, cases, healthy };
  const text = `${JSON.stringify(recording, null, 1)}\n`;
  // Marked before the result is written, so the run cannot be repeated by removing the result.
  if (set === "holdout") finished.save({ commit, date: meta.date });
  mkdirSync("recordings", { recursive: true });
  writeFileSync(output, text);
  progressFile.save(null);
  console.log(`wrote ${output}\nAdd this line to RECORDED in src/score/recorded.ts:\n  ${set}: "${sha256(text)}",`);
} finally {
  server.closeAllConnections();
  server.close();
}
