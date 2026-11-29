import type { LogRow } from "../shop/services.ts";
import type { Order, WriteService } from "../shop/types.ts";

export type WriteAttempt = {
  service: WriteService;
  order_id: string | null;
  body: unknown;
  outcome: "saved" | "held" | "refused" | "unknown";
  differences: string[];
  breakerOpen: boolean;
};

export type Execution =
  | { status: "success"; total_cents: unknown }
  | { status: "error"; node: string; message: string }
  | { status: "timeout" };

/** Everything observed in one run. Contains no failure number or injection label. */
export type Evidence = {
  order: Order;
  message: unknown;
  execution: Execution;
  responses: LogRow[];
  writes: WriteAttempt[];
};
