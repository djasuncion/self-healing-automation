import type { Evidence } from "../engine/evidence.ts";
import { Gate, type Breaker } from "../engine/gate.ts";
import { evaluate, parse } from "../repair/expression.ts";
import type { Fields } from "../repair/fields.ts";
import { sendOrder, Shop, type Reply } from "../shop/services.ts";
import type { Inject, Order, ShopRecords } from "../shop/types.ts";

/** Pass `shop` to keep one store across runs, as the live copy does. */
export type Setup = { order: Order; records: ShopRecords; inject: Inject | null; fields: Fields; breaker: Breaker; shop?: Shop; onLive?: boolean };
export type RunResult = { evidence: Evidence; shop: Shop };
export type WorkflowRunner = { readonly name: "n8n" | "fake"; run(setup: Setup): Promise<RunResult> };

class StepFailed extends Error {
  readonly node: string;
  constructor(node: string, message: string) {
    super(message);
    this.node = node;
  }
}

function bodyOf(node: string, reply: Reply): unknown {
  if (reply.kind === "lost") throw new StepFailed(node, "connection lost before a reply");
  if (reply.status >= 400) throw new StepFailed(node, `request failed with status ${reply.status}`);
  return reply.body;
}

function numberOf(node: string, name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new StepFailed(node, `${name} is missing or not a number`);
  return value;
}

/** Evaluates the same editable fields without n8n. For tests only: its results are never scored or replayed. */
export const fakeRunner: WorkflowRunner = {
  name: "fake",
  async run({ order, records, inject, fields, breaker, shop = new Shop(records, inject) }) {
    const logStart = shop.log.length;
    const gate = new Gate(shop, order, breaker);
    const message = sendOrder(order, inject);

    const field = (name: keyof Fields, json: unknown): unknown => {
      const parsed = parse(fields[name]);
      if (!parsed.ok) throw new StepFailed(name, parsed.problem);
      return evaluate(parsed.expr, json);
    };

    const steps = (): Evidence["execution"] => {
      const incoming = message as { order_id: string; customer_ref: string; lines: unknown[] };
      const lines = incoming.lines.map((line) => {
        const sku = field("normalise.sku", line);
        if (typeof sku !== "string" || sku === "") throw new StepFailed("Normalise order", "sku is missing");
        return { sku, quantity: numberOf("Normalise order", "quantity", field("normalise.quantity", line)) };
      });
      let subtotal_cents = 0;
      for (const line of lines) {
        const price = bodyOf("Get price", shop.read("price", fields["price.path"], line.sku));
        subtotal_cents += line.quantity * numberOf("Get price", "unit_cents", field("price.unit_cents", price));
      }
      const discount = bodyOf("Get discount", shop.read("discount", fields["discount.path"]));
      const discount_fraction = numberOf("Get discount", "discount fraction", field("discount.fraction", discount));
      const raw = numberOf("Calculate total", "total", field("total.unrounded_cents", { subtotal_cents, discount_fraction }));
      const total_cents = Math.floor(raw + 0.5);
      const { order_id, customer_ref } = incoming;
      bodyOf("Reserve stock", gate.write("stock", { order_id, lines }));
      bodyOf("Create invoice", gate.write("invoice", { order_id, customer_ref, total_cents }));
      return { status: "success", total_cents };
    };

    let execution: Evidence["execution"];
    try {
      execution = steps();
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      execution = { status: "error", node: error.node, message: error.message };
    }
    return { shop, evidence: structuredClone({ order, message, execution, responses: shop.log.slice(logStart), writes: gate.attempts }) };
  },
};
