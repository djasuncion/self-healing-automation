import { readFileSync, writeFileSync } from "node:fs";
import { demoFailures } from "../shop/demo.ts";
import { toReplays, type Row } from "./export.ts";

/** `npm run replays`: turns the history of live runs on this computer into public/replays.json. */
const rows = readFileSync(".local/history.jsonl", "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as Row);
const labelFor = (orderId: string) => {
  const number = /^MF-30([1-6])-/.exec(orderId)?.[1];
  return number ? (demoFailures[Number(number) - 1]?.label ?? null) : null;
};
const replays = toReplays(rows, labelFor).sort((a, b) => a.id.localeCompare(b.id));
writeFileSync("public/replays.json", `${JSON.stringify(replays, null, 1)}\n`);
console.log(`wrote ${replays.length} replays`);
for (const r of replays) console.log(`  ${r.label}: ${r.ticket.stamp}${r.approved ? ", approved" : ""}${r.rolledBack ? ", rolled back" : ""}`);
