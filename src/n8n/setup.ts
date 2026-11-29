import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { N8nClient } from "./client.ts";
import { N8nRunner } from "./runner.ts";

export const LOCAL = ".local";
export const SHOP_PORT = 4206;

export function jsonFile<T>(name: string, empty: T): { load(): T; save(value: T): void } {
  const file = join(LOCAL, name);
  return {
    load() {
      try {
        return JSON.parse(readFileSync(file, "utf8")) as T;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
        throw error;
      }
    },
    save(value) {
      mkdirSync(LOCAL, { recursive: true });
      // Written aside and renamed, so a crash cannot leave half a file.
      writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1));
      renameSync(`${file}.tmp`, file);
    },
  };
}

export function connect(env: NodeJS.ProcessEnv = process.env) {
  const apiKey = env.N8N_API_KEY;
  if (!apiKey) throw new Error("N8N_API_KEY is not set in this terminal");
  const n8nUrl = (env.N8N_URL ?? "http://localhost:5678").replace(/\/$/, "");
  const shopBase = env.SHOP_BASE_URL ?? `http://127.0.0.1:${SHOP_PORT}`;
  const client = new N8nClient({ baseUrl: n8nUrl, apiKey, registry: jsonFile("n8n-ids.json", {}) });
  const runner = new N8nRunner({ client, n8nUrl, shopBase, known: jsonFile("n8n-known.json", {}) });
  return { client, runner, n8nUrl, shopBase };
}
