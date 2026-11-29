/** A tiny expression language. Anything not listed here does not parse. */
export type Expr =
  | { t: "lit"; v: number | string | boolean | null }
  | { t: "path"; keys: string[] }
  | { t: "neg"; e: Expr }
  | { t: "num"; e: Expr }
  | { t: "bin"; op: string; l: Expr; r: Expr }
  | { t: "if"; c: Expr; a: Expr; b: Expr };

export type ParseResult = { ok: true; expr: Expr } | { ok: false; problem: string };

const MAX_LENGTH = 300;
const MAX_DEPTH = 20;
/** Names JavaScript itself gives to values. n8n would read them where `evaluate` does not, so they never parse. */
const BUILT_IN = new Set(
  [Object.prototype, Function.prototype, Array.prototype, String.prototype, Number.prototype, Boolean.prototype]
    .flatMap((p) => Object.getOwnPropertyNames(p))
    .concat("prototype"),
);
const LEVELS: string[][] = [["??"], ["===", "!=="], ["<", "<=", ">", ">="], ["+", "-"], ["*", "/"]];
const TOKEN =
  /\s*(?:(\d+(?:\.\d+)?)|("(?:[^"\\\r\n{}]*)"|'(?:[^'\\\r\n{}]*)')|(\$json|[A-Za-z_][A-Za-z0-9_]*)|(===|!==|<=|>=|\?\?|\?\.|[+\-*/<>?:().[\]]))/y;

type Token = { kind: "number" | "string" | "name" | "op"; text: string };

class Bad extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const end = source.trimEnd().length;
  while (at < end) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(source);
    if (!m) throw new Bad("character or syntax not allowed");
    at = TOKEN.lastIndex;
    if (m[1] !== undefined) tokens.push({ kind: "number", text: m[1] });
    else if (m[2] !== undefined) tokens.push({ kind: "string", text: m[2].slice(1, -1) });
    else if (m[3] !== undefined) tokens.push({ kind: "name", text: m[3] });
    else if (m[4] !== undefined) tokens.push({ kind: "op", text: m[4] });
  }
  return tokens;
}

class Parser {
  #at = 0;
  #depth = 0;
  readonly #tokens: Token[];

  constructor(tokens: Token[]) {
    this.#tokens = tokens;
  }

  parse(): Expr {
    const e = this.#ternary();
    if (this.#at < this.#tokens.length) throw new Bad("unexpected text after the expression");
    return e;
  }

  #peek(op: string): boolean {
    const t = this.#tokens[this.#at];
    return t?.kind === "op" && t.text === op;
  }

  #take(op: string): boolean {
    if (!this.#peek(op)) return false;
    this.#at++;
    return true;
  }

  #need(op: string): void {
    if (!this.#take(op)) throw new Bad(`expected ${op}`);
  }

  #ternary(): Expr {
    if (++this.#depth > MAX_DEPTH) throw new Bad("too deeply nested");
    const c = this.#binary(0);
    let e = c;
    if (this.#take("?")) {
      const a = this.#ternary();
      this.#need(":");
      e = { t: "if", c, a, b: this.#ternary() };
    }
    this.#depth--;
    return e;
  }

  #binary(level: number): Expr {
    const ops = LEVELS[level];
    if (!ops) return this.#unary();
    let l = this.#binary(level + 1);
    for (;;) {
      const op = ops.find((o) => this.#peek(o));
      if (!op) return l;
      this.#at++;
      l = { t: "bin", op, l, r: this.#binary(level + 1) };
    }
  }

  #unary(): Expr {
    if (!this.#take("-")) return this.#primary();
    if (this.#peek("-")) throw new Bad("repeated minus");
    return { t: "neg", e: this.#primary() };
  }

  #primary(): Expr {
    if (this.#take("(")) {
      const e = this.#ternary();
      this.#need(")");
      return e;
    }
    const token = this.#tokens[this.#at++];
    if (!token) throw new Bad("expression ends early");
    if (token.kind === "number") return { t: "lit", v: Number(token.text) };
    if (token.kind === "string") return { t: "lit", v: token.text };
    if (token.kind === "op") throw new Bad(`unexpected ${token.text}`);
    if (token.text === "true" || token.text === "false") return { t: "lit", v: token.text === "true" };
    if (token.text === "null") return { t: "lit", v: null };
    if (token.text === "Number") {
      this.#need("(");
      const e = this.#ternary();
      this.#need(")");
      return { t: "num", e };
    }
    if (token.text === "$json") return this.#path();
    throw new Bad("name not allowed");
  }

  #path(): Expr {
    const keys: string[] = [];
    for (;;) {
      const optional = this.#take("?.");
      let key: Token | undefined;
      if (this.#take("[")) {
        key = this.#tokens[this.#at++];
        if (key?.kind !== "string") throw new Bad("only quoted names in brackets");
        this.#need("]");
      } else if (optional || this.#take(".")) {
        key = this.#tokens[this.#at++];
        if (key?.kind !== "name" || key.text === "$json") throw new Bad("expected a field name");
      } else break;
      if (BUILT_IN.has(key.text) || !/^[A-Za-z_]/.test(key.text)) throw new Bad("field name not allowed");
      keys.push(key.text);
    }
    if (keys.length === 0) throw new Bad("$json needs a field");
    return { t: "path", keys };
  }
}

export function parse(source: string): ParseResult {
  if (source.length > MAX_LENGTH) return { ok: false, problem: "too long" };
  try {
    return { ok: true, expr: new Parser(tokenize(source)).parse() };
  } catch (error) {
    if (error instanceof Bad) return { ok: false, problem: error.message };
    throw error;
  }
}

/** Prints with `?.` throughout so a missing field reads as undefined in n8n, as it does here. */
export function print(e: Expr): string {
  switch (e.t) {
    case "lit":
      return JSON.stringify(e.v);
    case "path":
      return "$json" + e.keys.map((k) => `?.[${JSON.stringify(k)}]`).join("");
    case "neg":
      return `(-${print(e.e)})`;
    case "num":
      return `Number(${print(e.e)})`;
    case "bin":
      return `(${print(e.l)} ${e.op} ${print(e.r)})`;
    case "if":
      return `(${print(e.c)} ? ${print(e.a)} : ${print(e.b)})`;
  }
}

function at(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

export function evaluate(e: Expr, json: unknown): unknown {
  switch (e.t) {
    case "lit":
      return e.v;
    case "path":
      return e.keys.reduce(at, json);
    case "neg":
      return -(evaluate(e.e, json) as number);
    case "num":
      return Number(evaluate(e.e, json));
    case "if":
      return evaluate(e.c, json) ? evaluate(e.a, json) : evaluate(e.b, json);
    case "bin": {
      const l = evaluate(e.l, json);
      if (e.op === "??") return l ?? evaluate(e.r, json);
      const r = evaluate(e.r, json);
      const a = l as number;
      const b = r as number;
      switch (e.op) {
        case "===":
          return l === r;
        case "!==":
          return l !== r;
        case "<":
          return a < b;
        case "<=":
          return a <= b;
        case ">":
          return a > b;
        case ">=":
          return a >= b;
        case "+":
          return a + b;
        case "-":
          return a - b;
        case "*":
          return a * b;
        case "/":
          return a / b;
      }
      throw new Error(`unknown operator ${e.op}`);
    }
  }
}
