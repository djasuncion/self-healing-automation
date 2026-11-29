import { NAMES, type Definition, type Slot } from "./workflow.ts";

/** IDs this project created. Kept in .local/, and the only workflows the client will touch. */
export type Registry = { load(): Partial<Record<Slot, string>>; save(ids: Partial<Record<Slot, string>>): void };

export type ExecutionError = { node: string; message: string };

export type N8nOptions = { baseUrl: string; apiKey: string; registry: Registry; fetch?: typeof fetch };

export class N8nError extends Error {}

/** The only code that calls the n8n API. It has no bulk calls and never edits anything it found by listing. */
export class N8nClient {
  readonly #base: string;
  readonly #key: string;
  readonly #registry: Registry;
  readonly #fetch: typeof fetch;

  constructor({ baseUrl, apiKey, registry, fetch: send = fetch }: N8nOptions) {
    this.#base = baseUrl.replace(/\/$/, "");
    this.#key = apiKey;
    this.#registry = registry;
    this.#fetch = send;
  }

  /** Errors name the method, path and status only, so the key and response bodies are never logged. */
  async #call(method: string, path: string, body?: unknown): Promise<unknown> {
    const reply = await this.#fetch(`${this.#base}/api/v1${path}`, {
      method,
      headers: { "X-N8N-API-KEY": this.#key, accept: "application/json", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!reply.ok) throw new N8nError(`n8n ${method} ${path.split("?")[0]} answered ${reply.status}`);
    return reply.status === 204 ? null : reply.json();
  }

  /** Both checks must pass: we created this ID, and what is there now still has our name. */
  async get(id: string): Promise<Definition> {
    const slot = (["live", "candidate"] as const).find((s) => this.#registry.load()[s] === id);
    if (!slot) throw new N8nError("refused: this project did not create that workflow");
    const found = (await this.#call("GET", `/workflows/${encodeURIComponent(id)}`)) as Definition;
    if (found.name !== NAMES[slot]) throw new N8nError("refused: the workflow does not have the demo name");
    return found;
  }

  async ensure(slot: Slot, definition: Definition): Promise<string> {
    if (definition.name !== NAMES[slot]) throw new N8nError("refused: not a demo definition");
    const known = this.#registry.load()[slot];
    if (known) {
      await this.get(known);
      return known;
    }
    const made = (await this.#call("POST", "/workflows", definition)) as { id?: unknown };
    if (typeof made.id !== "string") throw new N8nError("n8n did not return a workflow id");
    this.#registry.save({ ...this.#registry.load(), [slot]: made.id });
    return made.id;
  }

  /** Saves the definition and publishes it, so the production webhook runs this version. */
  async publish(id: string, definition: Definition): Promise<void> {
    const current = await this.get(id);
    if (definition.name !== current.name) throw new N8nError("refused: a publish cannot rename a workflow");
    await this.#call("PUT", `/workflows/${encodeURIComponent(id)}`, definition);
    await this.#call("POST", `/workflows/${encodeURIComponent(id)}/activate`, {});
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.#call("POST", `/workflows/${encodeURIComponent(id)}/deactivate`, {});
    await this.#call("DELETE", `/workflows/${encodeURIComponent(id)}`);
    const ids = Object.fromEntries(Object.entries(this.#registry.load()).filter(([, known]) => known !== id));
    this.#registry.save(ids);
  }

  /** The failing step of the newest run that started after `since`. */
  async lastError(id: string, since: number): Promise<ExecutionError | null> {
    await this.get(id);
    const list = (await this.#call("GET", `/executions?workflowId=${encodeURIComponent(id)}&includeData=true&limit=1`)) as {
      data?: { startedAt?: string; data?: { resultData?: { lastNodeExecuted?: string; error?: { message?: string; description?: string } } } }[];
    };
    const latest = list.data?.[0];
    const result = latest?.data?.resultData;
    if (!latest?.startedAt || Date.parse(latest.startedAt) < since - 5000 || !result?.error) return null;
    const message = [result.error.message, result.error.description].filter(Boolean).join(". ");
    return { node: result.lastNodeExecuted ?? "unknown step", message: message.slice(0, 500) };
  }
}
