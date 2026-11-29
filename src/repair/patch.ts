import { createHash } from "node:crypto";
import { parse } from "./expression.ts";
import { FIELDS, fieldNames, isFieldName, type Fields } from "./fields.ts";

export type Change = { field: string; value: string };
export type PatchResult = { ok: true; fields: Fields } | { ok: false; problem: string };

export function applyPatch(current: Fields, changes: readonly Change[]): PatchResult {
  const bad = (problem: string): PatchResult => ({ ok: false, problem });
  if (changes.length === 0) return bad("no changes");
  const next = { ...current };
  const seen = new Set<string>();
  for (const { field, value } of changes) {
    if (!isFieldName(field)) return bad("field not allowed");
    if (seen.has(field)) return bad(`${field}: changed twice`);
    seen.add(field);
    const spec = FIELDS[field];
    if (spec.kind === "path") {
      if (!new RegExp(`^/${spec.service}/v[1-9][0-9]?$`).test(value)) return bad(`${field}: path not allowed`);
    } else {
      const parsed = parse(value);
      if (!parsed.ok) return bad(`${field}: ${parsed.problem}`);
    }
    if (value === current[field]) return bad(`${field}: no change`);
    next[field] = value;
  }
  return { ok: true, fields: next };
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function hashFields(fields: Fields): string {
  return sha256(JSON.stringify(fieldNames.map((n) => [n, fields[n]])));
}
