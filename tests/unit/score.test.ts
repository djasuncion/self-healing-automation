import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { score } from "../../src/score/score.ts";

test("no recordings is reported as not scored, never as a pass mark", () => {
  const root = mkdtempSync(join(tmpdir(), "sha-"));
  expect(score(root)).toEqual({ ok: true, lines: ["not scored yet"] });
});

test("recordings fail until the scorer can check them", () => {
  const root = mkdtempSync(join(tmpdir(), "sha-"));
  mkdirSync(join(root, "recordings"));
  writeFileSync(join(root, "recordings", "dev.json"), "{}");
  expect(score(root).ok).toBe(false);
});
