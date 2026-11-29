import type { SetName } from "./recording.ts";

export function parseSet(args: string[]): SetName {
  const value = args[args.indexOf("--set") + 1];
  if (!args.includes("--set") || (value !== "dev" && value !== "holdout")) throw new Error("use --set dev or --set holdout");
  return value;
}

export type GuardInput = {
  set: SetName;
  resume: boolean;
  dirty: boolean;
  commit: string;
  progressCommit: string | null;
  recorded: Partial<Record<SetName, string>>;
  recordingExists: boolean;
  /** A marker in .local/ left by a finished holdout run. It outlives a deleted recording. */
  holdoutFinished: boolean;
  /** The pinned dev recording passes `npm run score`. */
  devPasses: boolean;
  /** Files changed since the commit the dev recording names. */
  changedSinceDev: string[];
};

/** What may differ between the dev run and the holdout run: results and writing, never code, prompts or tests. */
const NOT_CODE = /^(recordings\/|docs\/(?!SPEC\.md)|tasks\/|eval\/holdout\/|CHANGELOG\.md$|README\.md$|public\/replays\.json$|src\/score\/recorded\.ts$)/;

/** Why a scored run may not start, or null. Holdout runs once, at a committed state, after dev is recorded. */
export function guard(g: GuardInput): string | null {
  if (g.dirty) return "commit everything first, so the recording names the code it ran";
  if (g.progressCommit !== null && !g.resume) return "an earlier run is unfinished. Use --resume only after a crash outside this project";
  if (g.progressCommit !== null && g.progressCommit !== g.commit) return "the code changed since the unfinished run";
  if (g.resume && g.progressCommit === null) return "there is nothing to resume";
  if (g.set === "holdout") {
    if (g.recorded.dev === undefined) return "dev must be recorded and pinned first";
    if (!g.devPasses) return "the pinned dev recording does not meet every pass mark";
    if (g.changedSinceDev.some((f) => !NOT_CODE.test(f))) return "the code changed since the dev run. Record dev again first";
    if (g.recorded.holdout !== undefined || g.recordingExists || g.holdoutFinished) return "holdout has already run. It runs once";
  }
  return null;
}
