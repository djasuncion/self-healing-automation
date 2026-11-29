import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type ScoreResult = { ok: boolean; lines: string[] };

/** Recordings cannot be scored until the scorer exists, so finding any is a failure, not a pass. */
export function score(root: string): ScoreResult {
  const dir = join(root, "recordings");
  const found = existsSync(dir) ? readdirSync(dir).filter((name) => name !== ".gitkeep") : [];
  if (found.length > 0) return { ok: false, lines: ["recordings exist but the scorer is not built yet"] };
  return { ok: true, lines: ["not scored yet"] };
}
