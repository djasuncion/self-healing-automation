import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { OUTPUT_SCHEMA, SYSTEM_PROMPT } from "./diagnosis.ts";

export const MODEL = "claude-sonnet-5-5";
export const TIMEOUT_MS = 180_000;

export const CLAUDE_ARGS = [
  "-p", "--model", MODEL, "--output-format", "json", "--tools", "", "--safe-mode", "--strict-mcp-config",
  "--setting-sources", "", "--no-session-persistence", "--disable-slash-commands",
  "--json-schema", JSON.stringify(OUTPUT_SCHEMA), "--system-prompt", SYSTEM_PROMPT,
];

/** `outage` marks a failure of the service itself, such as a usage limit. A poor or slow answer is not one. */
export type AiReply = { ok: true; output: unknown } | { ok: false; problem: string; outage?: true };
export type AskAi = (sent: string) => Promise<AiReply>;

/** The only error results that are the model's own failure. Every other error is treated as an outage. */
const MODEL_FAILURES = ["error_max_structured_output_retries", "error_max_turns"];

const outage = (problem: string): AiReply => ({ ok: false, problem, outage: true });

/** Keys stay out of the child process, including the n8n key. */
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^(N8N_|ANTHROPIC_API_KEY$)/i.test(k))) as NodeJS.ProcessEnv;
}

/** The result is read even after a nonzero exit, since it says what kind of failure happened. */
export function readReply(stdout: string, code: number | null = 0): AiReply {
  let outer: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(stdout);
    if (typeof value === "object" && value !== null && (value as { type?: unknown }).type === "result") {
      outer = value as Record<string, unknown>;
    }
  } catch {
    // No result object. The exit code decides below.
  }
  if (!outer) return code === 0 ? { ok: false, problem: "reply was not JSON" } : outage("Claude stopped without a result");
  if (outer.is_error === true || outer.subtype !== "success" || code !== 0) {
    if (MODEL_FAILURES.includes(String(outer.subtype))) return { ok: false, problem: "Claude did not produce an answer" };
    return outage("the Claude service failed");
  }
  if (outer.structured_output !== undefined) return { ok: true, output: outer.structured_output };
  try {
    return { ok: true, output: JSON.parse(String(outer.result)) as unknown };
  } catch {
    return { ok: false, problem: "reply was not JSON" };
  }
}

/** npm on Windows installs a .cmd shim, which cannot be started without a shell, so find the program behind it. */
export function claudeProgram(path: string, platform: NodeJS.Platform, exists = existsSync): string {
  if (platform !== "win32") return "claude";
  const inside = join("node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
  const places = path.split(delimiter).filter(Boolean).flatMap((dir) => [join(dir, "claude.exe"), join(dir, inside)]);
  return places.find((p) => exists(p)) ?? "claude";
}

export const askClaude: AskAi = async (sent) => {
  const program = claudeProgram(process.env.PATH ?? "", process.platform);
  const cwd = await mkdtemp(join(tmpdir(), "sha-ai-"));
  try {
    return await new Promise<AiReply>((resolve) => {
      const child = spawn(program, CLAUDE_ARGS, { cwd, env: childEnv(process.env), windowsHide: true, timeout: TIMEOUT_MS });
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.stderr.resume();
      child.stdin.on("error", () => undefined);
      child.on("error", () => resolve(outage("Claude could not be started")));
      child.on("close", (code, signal) => {
        resolve(signal ? { ok: false, problem: "Claude timed out" } : readReply(out, code));
      });
      child.stdin.end(sent);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};
