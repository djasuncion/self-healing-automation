export type Line = { sku: string; quantity: number };
export type Order = { order_id: string; customer_ref: string; lines: Line[] };

export type ReadService = "price" | "discount";
export type WriteService = "stock" | "invoice";
export type Service = ReadService | WriteService;

export type Inject =
  | { type: "input_field_renamed"; from: "quantity" | "sku"; to: string }
  | { type: "response_shape_changed"; service: ReadService; wrap: string[] }
  | { type: "endpoint_moved"; service: ReadService; to: string }
  | { type: "unit_changed"; unit: "percent" }
  | { type: "access_refused"; service: Service; status: 401 | 403 }
  | { type: "write_outcome_unknown"; service: WriteService; mode: "timeout" | "reset" };

/** What the shop itself knows. The calculator trusts this, never messages or responses. */
export type ShopRecords = { prices_cents: Record<string, number>; discount_fraction: number };

export type Cause = Inject["type"] | "other";

export type CaseFile = ShopRecords & {
  failure: 1 | 2 | 3 | 4 | 5 | 6;
  order: Order;
  inject: Inject;
  checks: { order: Order; total_cents: number }[];
  expected: { cause: Cause; outcome: "fix" | "escalate" };
};
