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

export type AiReply = { ok: true; output: unknown } | { ok: false; problem: string };
export type AskAi = (sent: string) => Promise<AiReply>;

/** Keys stay out of the child process, including the n8n key. */
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^(N8N_|ANTHROPIC_API_KEY$)/i.test(k))) as NodeJS.ProcessEnv;
}

export function readReply(stdout: string): AiReply {
  try {
    const outer = JSON.parse(stdout) as Record<string, unknown>;
    if (outer.is_error === true || outer.subtype !== "success") return { ok: false, problem: "Claude reported an error" };
    if (outer.structured_output !== undefined) return { ok: true, output: outer.structured_output };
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
      child.on("error", () => resolve({ ok: false, problem: "Claude could not be started" }));
      child.on("close", (code) => resolve(code === 0 ? readReply(out) : { ok: false, problem: "Claude stopped or timed out" }));
      child.stdin.end(sent);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};
