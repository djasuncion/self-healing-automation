import { parse, print } from "../repair/expression.ts";
import { type FieldName, type Fields } from "../repair/fields.ts";
import { sha256 } from "../repair/patch.ts";

export type Slot = "live" | "candidate";
export const NAMES: Record<Slot, string> = {
  live: "[SHA-DEMO] Order intake LIVE",
  candidate: "[SHA-DEMO] Order intake CANDIDATE",
};
export const webhookPath = (slot: Slot) => `sha-demo-order-${slot}`;

export type Node = {
  name: string;
  type: string;
  typeVersion: number;
  parameters: Record<string, unknown>;
  position: [number, number];
  id: string;
  webhookId?: string;
};
export type Definition = {
  name: string;
  nodes: Node[];
  connections: Record<string, { main: { node: string; type: "main"; index: number }[][] }>;
  settings: Record<string, unknown>;
};

/** Only the printed form of a parsed expression is ever deployed, never the text the AI wrote. */
function expression(fields: Fields, name: FieldName): string {
  const parsed = parse(fields[name]);
  if (!parsed.ok) throw new Error(`${name} is not an allowed expression`);
  return print(parsed.expr);
}

function path(fields: Fields, name: "price.path" | "discount.path"): string {
  const service = name.split(".")[0];
  if (!new RegExp(`^/${service}/v[1-9][0-9]?$`).test(fields[name])) throw new Error(`${name} is not an allowed path`);
  return fields[name];
}

/**
 * n8n turns a missing number into null and carries on with 0. NaN makes the step fail instead.
 * The expression is passed in once, as the argument, so it is evaluated once.
 */
export const strictNumber = (inner: string) => `((v) => typeof v === "number" && Number.isFinite(v) ? v : NaN)(${inner})`;

type Assignment = [name: string, type: "string" | "number" | "object", value: string];
const set = (values: Assignment[]) => ({
  assignments: { assignments: values.map(([name, type, value]) => ({ id: name, name, type, value: `={{ ${value} }}` })) },
  options: {},
});

const HTTP_TIMEOUT_MS = 8000;
const post = (url: string, body: string) => ({
  method: "POST",
  url,
  sendBody: true,
  specifyBody: "json",
  jsonBody: `={{ JSON.stringify(${body}) }}`,
  options: { timeout: HTTP_TIMEOUT_MS },
});

export function buildWorkflow(fields: Fields, slot: Slot, shopBase: string): Definition {
  const shop = `${shopBase}/shop/${slot}`;
  const order = "$('Order arrives').first().json.body";
  const steps: [name: string, type: string, version: number, parameters: Record<string, unknown>][] = [
    ["Order arrives", "n8n-nodes-base.webhook", 2, { httpMethod: "POST", path: webhookPath(slot), responseMode: "responseNode", options: {} }],
    ["Split lines", "n8n-nodes-base.splitOut", 1, { fieldToSplitOut: "body.lines", options: {} }],
    [
      "Normalise order",
      "n8n-nodes-base.set",
      3.4,
      set([
        ["sku", "string", expression(fields, "normalise.sku")],
        ["quantity", "number", strictNumber(expression(fields, "normalise.quantity"))],
      ]),
    ],
    [
      "Get price",
      "n8n-nodes-base.httpRequest",
      4.2,
      { url: `=${shop}${path(fields, "price.path")}?sku={{ encodeURIComponent($json.sku) }}`, options: { timeout: HTTP_TIMEOUT_MS } },
    ],
    [
      "Price lines",
      "n8n-nodes-base.set",
      3.4,
      set([["line_cents", "number", `${strictNumber(expression(fields, "price.unit_cents"))} * $('Normalise order').item.json.quantity`]]),
    ],
    [
      "Add up",
      "n8n-nodes-base.summarize",
      1,
      { fieldsToSummarize: { values: [{ aggregation: "sum", field: "line_cents" }] }, options: {} },
    ],
    ["Get discount", "n8n-nodes-base.httpRequest", 4.2, { url: `${shop}${path(fields, "discount.path")}`, options: { timeout: HTTP_TIMEOUT_MS } }],
    [
      "Read discount",
      "n8n-nodes-base.set",
      3.4,
      set([
        ["discount_fraction", "number", strictNumber(expression(fields, "discount.fraction"))],
        ["subtotal_cents", "number", "$('Add up').first().json.sum_line_cents"],
      ]),
    ],
    [
      "Calculate total",
      "n8n-nodes-base.set",
      3.4,
      set([["total_cents", "number", `Math.floor(${strictNumber(expression(fields, "total.unrounded_cents"))} + 0.5)`]]),
    ],
    [
      "Reserve stock",
      "n8n-nodes-base.httpRequest",
      4.2,
      post(`${shop}/stock`, `{ order_id: ${order}.order_id, lines: $('Normalise order').all().map(i => ({ sku: i.json.sku, quantity: i.json.quantity })) }`),
    ],
    [
      "Create invoice",
      "n8n-nodes-base.httpRequest",
      4.2,
      post(
        `${shop}/invoice`,
        `{ order_id: ${order}.order_id, customer_ref: ${order}.customer_ref, total_cents: $('Calculate total').first().json.total_cents }`,
      ),
    ],
    [
      "Respond",
      "n8n-nodes-base.respondToWebhook",
      1.1,
      { respondWith: "json", responseBody: "={{ JSON.stringify({ total_cents: $('Calculate total').first().json.total_cents }) }}", options: {} },
    ],
  ];

  const nodes: Node[] = steps.map(([name, type, typeVersion, parameters], index) => ({
    id: `sha-demo-${slot}-${index}`,
    name,
    type,
    typeVersion,
    parameters,
    position: [index * 220, 0],
    ...(index === 0 ? { webhookId: webhookPath(slot) } : {}),
  }));
  const connections: Definition["connections"] = {};
  nodes.slice(1).forEach((node, index) => {
    const from = nodes[index];
    if (from) connections[from.name] = { main: [[{ node: node.name, type: "main", index: 0 }]] };
  });
  return { name: NAMES[slot], nodes, connections, settings: { executionOrder: "v1" } };
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, sorted(v)]),
  );
}

/** Node keys that n8n or the editor may change without changing what runs. */
const COSMETIC = ["id", "position", "webhookId", "notes", "notesInFlow"];
/** Workflow settings that decide who may call or see it, not what a run does. */
const ADMIN_SETTINGS = ["callerPolicy", "availableInMCP"];

const unset = (v: unknown) => v === undefined || v === null || v === false;
const without = (value: object, drop: string[]) => Object.fromEntries(Object.entries(value).filter(([k, v]) => !drop.includes(k) && !unset(v)));

/** Everything that decides what a run does, without the name, webhook path, own shop slot or values n8n generates. */
export function hashDefinition(definition: Definition): string {
  const nodes = definition.nodes
    .map((node) => {
      const parameters = without(node.parameters, node.type.endsWith(".webhook") ? ["path"] : []);
      return { ...without(node, COSMETIC), parameters, name: node.name };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const settings = without(definition.settings, ADMIN_SETTINGS);
  const text = JSON.stringify(sorted({ nodes, connections: definition.connections, settings }));
  // Only this copy's own shop address is made generic. A request to the other copy's shop changes the hash.
  const own = definition.name === NAMES.live ? "live" : "candidate";
  return sha256(text.replaceAll(`/shop/${own}/`, "/shop/own/"));
}
