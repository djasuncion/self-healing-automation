import type { SetName } from "./recording.ts";

/** Hash of each recorded set. Once a set is listed here, a missing or changed recording fails the score. */
export const RECORDED: Partial<Record<SetName, string>> = {};
