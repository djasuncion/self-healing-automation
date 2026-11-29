import { describe, expect, test } from "vitest";
import { evaluate, parse, print } from "../../src/repair/expression.ts";
import { fieldNames, originalFields } from "../../src/repair/fields.ts";
import { applyPatch, hashFields } from "../../src/repair/patch.ts";

function run(source: string, json: unknown): unknown {
  const p = parse(source);
  if (!p.ok) throw new Error(p.problem);
  return evaluate(p.expr, json);
}

describe("expressions", () => {
  test.each<[string, unknown, unknown]>([
    ["1 + 2 * 3", {}, 7],
    ["(1 + 2) * 3", {}, 9],
    ["8 / 4 / 2", {}, 1],
    ["5 - 2 - 1", {}, 2],
    ["-$json.a", { a: 2 }, -2],
    ["$json.quantity ?? $json.qty", { qty: 3 }, 3],
    ["$json.a.b", {}, undefined],
    ["$json?.['a']?.[\"b\"]", { a: { b: 1 } }, 1],
    ["$json.a ?? 5", { a: 0 }, 0],
    ["Number($json.a)", { a: "12.5" }, 12.5],
    ["$json.unit === 'percent' ? $json.value / 100 : $json.value", { unit: "percent", value: 10 }, 0.1],
    ["$json.a > 1 ? 1 : $json.a < 0 ? 2 : 3", { a: 0 }, 3],
    ["$json.a !== null", { a: null }, false],
    ["true", {}, true],
  ])("%s", (source, json, value) => expect(run(source, json)).toEqual(value));

  test("what is printed for n8n means the same thing", () => {
    for (const source of ["1 - (2 - 3)", "$json.a ?? $json.b", "$json.u === 'x' ? -$json.v : Number($json.v)"]) {
      for (const json of [{ a: 1, u: "x", v: 4 }, { b: 2, v: "4" }, {}]) {
        const p = parse(source);
        if (!p.ok) throw new Error(p.problem);
        const inJs: unknown = new Function("$json", `return ${print(p.expr)}`)(json);
        expect(inJs).toEqual(evaluate(p.expr, json));
      }
    }
  });

  test.each([
    "",
    "$json",
    "process.env.N8N_API_KEY",
    "process",
    "undefined",
    "globalThis",
    "$env.KEY",
    "$json.a.toString()",
    "$json.constructor",
    "$json['constructor']",
    "$json.__proto__.x",
    "$json?.['prototype']",
    "$json[$json.a]",
    "$json[0]",
    "Number.constructor",
    "Number",
    "Function('x')",
    "fetch('http://x')",
    "require('fs')",
    "$('Webhook').item",
    "$json.a = 1",
    "$json.a; 1",
    "$json.a, 1",
    "`${1}`",
    "'}} {{ $env.X'",
    "'\\u007d'",
    "1 + ",
    "(1",
    "1 2",
    "() => 1",
    "new Date()",
    "/x/",
    "$json.a /* x */",
    "$json.a // x",
    "--1",
    "$json.$json",
    "(".repeat(40) + "1" + ")".repeat(40),
    "1" + "+1".repeat(200),
  ])("rejects %s", (source) => expect(parse(source).ok).toBe(false));

  test.each(["toString", "length", "valueOf", "map", "concat", "toFixed", "call", "at"])("a built-in name never parses: %s", (name) => {
    expect(parse(`$json.${name}`).ok).toBe(false);
    expect(parse(`$json.sku['${name}']`).ok).toBe(false);
    expect(parse(`$json?.${name} ?? 5`).ok).toBe(false);
  });

  test("positions inside text never parse", () => expect(parse(`$json.sku["0"]`).ok).toBe(false));
});

describe("patches", () => {
  const base = originalFields();

  test("every original value is itself allowed", () => {
    for (const n of fieldNames) {
      if (!n.endsWith(".path")) expect(parse(base[n])).toMatchObject({ ok: true });
    }
  });

  test("applies an allowed change without touching the original", () => {
    const r = applyPatch(base, [{ field: "normalise.quantity", value: "$json.quantity ?? $json.qty" }]);
    expect(r).toMatchObject({ ok: true, fields: { "normalise.quantity": "$json.quantity ?? $json.qty" } });
    expect(base["normalise.quantity"]).toBe("$json.quantity");
  });

  test.each([
    ["no changes", []],
    ["an unknown field", [{ field: "invoice.url", value: "1" }]],
    ["an inherited field", [{ field: "constructor", value: "1" }]],
    ["the gate", [{ field: "gate", value: "true" }]],
    ["the same field twice", [{ field: "price.path", value: "/price/v2" }, { field: "price.path", value: "/price/v3" }]],
    ["another host", [{ field: "price.path", value: "http://example.com/price/v2" }]],
    ["a host-relative path", [{ field: "price.path", value: "//example.com/price/v2" }]],
    ["path traversal", [{ field: "price.path", value: "/price/../invoice" }]],
    ["another service", [{ field: "price.path", value: "/discount/v2" }]],
    ["a query", [{ field: "price.path", value: "/price/v2?x=1" }]],
    ["a trailing newline", [{ field: "price.path", value: "/price/v2\n" }]],
    ["an expression in a path", [{ field: "price.path", value: "{{ $env.X }}" }]],
    ["code", [{ field: "price.unit_cents", value: "fetch('x')" }]],
    ["no difference", [{ field: "price.path", value: "/price/v1" }]],
    ["one bad change among good ones", [{ field: "price.path", value: "/price/v2" }, { field: "tests", value: "1" }]],
  ])("rejects %s", (_, changes) => expect(applyPatch(base, changes).ok).toBe(false));

  test("a hash changes with any field and ignores key order", () => {
    for (const n of fieldNames) expect(hashFields({ ...base, [n]: "x" })).not.toBe(hashFields(base));
    const reversed = Object.fromEntries(Object.entries(base).reverse()) as typeof base;
    expect(hashFields(reversed)).toBe(hashFields(base));
  });
});
