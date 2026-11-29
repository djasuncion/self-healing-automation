import type { State } from "../engine/engine.ts";
import { heldIds, toTicket, type Moment, type Replay } from "./ticket.ts";

/** One line of .local/history.jsonl, written by `npm run dev` after each state change. */
export type Row = { at: string; runner: string; state: State };

const moment = (state: State): Moment | null => (state.incident ? { ticket: toTicket(state.incident), held: heldIds(state) } : null);

/**
 * Builds replays from what actually happened on this computer. Only n8n runs count, and an approved step appears
 * only if a person approved it.
 */
export function toReplays(rows: Row[], labelFor: (orderId: string) => string | null): Replay[] {
  const byIncident = new Map<string, Row[]>();
  for (const row of rows) {
    const incident = row.state.incident;
    if (row.runner !== "n8n" || !incident?.uid || incident.interrupted) continue;
    const key = incident.uid;
    byIncident.set(key, [...(byIncident.get(key) ?? []), row]);
  }
  const replays = new Map<string, Replay>();
  for (const group of byIncident.values()) {
    const decided = group.find((r) => ["tested", "needs_person"].includes(r.state.incident?.status ?? ""));
    const first = decided && moment(decided.state);
    if (!decided || !first) continue;
    const orderId = first.ticket.orderId;
    const label = labelFor(orderId);
    if (!label) continue;
    const approvedAt = group.findLast((r) => r.state.incident?.status === "approved" && r.state.incident.approvedBy === "person");
    const rolledBackAt = group.findLast((r) => r.state.incident?.status === "rolled_back" && r.state.incident.approvedBy === "person");
    // A later run of the same failure replaces an earlier one.
    replays.set(label, {
      id: orderId,
      label,
      recorded: decided.at.slice(0, 10),
      ...first,
      approved: approvedAt ? moment(approvedAt.state) : null,
      rolledBack: approvedAt && rolledBackAt ? moment(rolledBackAt.state) : null,
    });
  }
  return [...replays.values()];
}
