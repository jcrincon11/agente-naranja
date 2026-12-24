import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { system } from "./prompt.js";
import { approvalReason } from "./risk.js";
import { TOOLS, validateInput } from "./tools.js";

const MODEL = "claude-opus-5-6";
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }; // USD por millón de tokens

/** Ciclo del agente: Claude pide acciones, el navegador las ejecuta y la persona aprueba las delicadas. */
export class Agent {
  #history = []; #abort = null; #pending = null; #cost = 0;

  constructor({ client, browser, emit, maxSteps = 80, askApproval = true }) {
    Object.assign(this, { client, browser, emit, maxSteps, askApproval, system: system(askApproval) });
  }

  get running() { return Boolean(this.#abort); }
  get pending() { return this.#pending && { id: this.#pending.id, reason: this.#pending.reason, url: this.#pending.url }; }
  get cost() { return this.#cost; }

  stop() { this.#abort?.abort(); }
  reset() { if (this.running) return false; this._forget(); this.#cost = 0; return true; }
  _begin(userText) { this.#history.push({ role: "user", content: userText }); }
  _forget() { this.#history = []; }

  answer(id, approved) {
    if (this.#pending?.id !== id) return false;
    this.#pending.resolve(approved === true);
    return true;
  }

  async send(userText) {
    if (this.running) throw new Error("El agente ya está trabajando");
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    this._begin(userText);
    this.emit({ type: "status", status: "thinking" });
    let final = "idle";
    try {
      final = await this._loop(signal, userText);
    } catch (err) {
      if (signal.aborted) this.emit({ type: "notice", text: "Detenido. Dime cómo seguimos." });
      else { final = "error"; this.emit({ type: "error", text: this._explain(err) }); }
    } finally {
      this.#abort = null;
      this.emit({ type: "status", status: final });
    }
  }

  async _loop(signal, userText) {
    for (let step = 0; step < this.maxSteps; step++) {
      signal.throwIfAborted();
      this.emit({ type: "status", status: "thinking" });
      const message = await this.#ask(signal);
      this.#track(message.usage);

      if (message.stop_reason === "refusal") {
        this.emit({ type: "notice", text: "El modelo no quiso continuar con esta petición. Prueba a plantearla de otra forma." });
        return "idle";
      }
      const calls = message.content.filter((b) => b.type === "tool_use");
      if (message.stop_reason !== "tool_use" && calls.length) throw new Error(`Respuesta incompleta (${message.stop_reason})`);
      if (message.content.length) this.#history.push({ role: "assistant", content: message.content });
      if (message.stop_reason === "pause_turn") continue;
      if (!calls.length) {
        if (message.stop_reason === "max_tokens") this.emit({ type: "notice", text: "La respuesta quedó cortada por longitud." });
        return "idle";
      }

      // Cada llamada debe recibir resultado, incluso si se detiene a mitad: si no, el historial queda inválido.
      const results = [];
      let skip = null;
      for (const call of calls) {
        if (signal.aborted) skip = "La persona detuvo la tarea";
        const result = skip ? { content: skip, is_error: true } : await this._execute(call, signal);
        if (result.denied) skip = "No ejecutada: la persona rechazó la acción anterior";
        results.push({ type: "tool_result", tool_use_id: call.id, content: result.content, ...(result.is_error && { is_error: true }) });
      }
      this.#history.push({ role: "user", content: results });
    }
    this.emit({ type: "notice", text: `Llegué al límite de ${this.maxSteps} pasos. Escribe «continúa» si quieres que siga.` });
    return "idle";
  }

  async #ask(signal) {
    const id = randomUUID();
    const stream = this.client.beta.messages.stream({
      model: MODEL,
      max_tokens: 32_000,
      betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18", "context-management-2025-06-27"],
      fallbacks: "default",
      thinking: { type: "adaptive", display: "updates" },
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      // Las lecturas viejas de páginas se descartan en el servidor cuando la conversación crece.
      context_management: { edits: [{ type: "clear_tool_uses_20250919", trigger: { type: "input_tokens", value: 100_000 }, keep: { type: "tool_uses", value: 6 }, clear_at_least: { type: "input_tokens", value: 30_000 } }] },
      system: this.system,
      tools: TOOLS,
      messages: this.#history,
    }, { signal });
    stream.on("text", (delta) => this.emit({ type: "text", id, delta }));
    const message = await stream.finalMessage();
    for (const b of message.content) if (b.type === "thinking" && b.thinking) this.emit({ type: "progress", text: b.thinking });
    return message;
  }

  async _execute(call, signal) {
    const invalid = validateInput(call.name, call.input);
    if (invalid) return { content: invalid, is_error: true };
    const id = call.id;
    try {
      const target = await this.browser.describe(call.name, call.input);
      this.emit({ type: "action", id, tool: call.name, detail: detail(call, target), state: "running" });
      const reason = this.askApproval && approvalReason(call.name, call.input, target);
      if (reason) {
        if (!(await this.#approve(reason, signal))) {
          this.emit({ type: "action", id, state: "denied" });
          return signal.aborted ? { content: "La persona detuvo la tarea", is_error: true } : { content: "La persona rechazó esta acción. No la intentes por otra vía.", is_error: true, denied: true };
        }
        // Lo aprobado debe seguir siendo lo mismo que se va a pulsar.
        const now = await this.browser.describe(call.name, call.input);
        if (now.label !== target.label) throw new Error("El elemento cambió mientras se esperaba la aprobación. Vuelve a leer la página.");
      }
      this.emit({ type: "status", status: "working" });
      const content = await this.browser.run(call.name, call.input, signal);
      this.emit({ type: "action", id, state: "done" });
      return { content };
    } catch (err) {
      const message = String(err?.message ?? err).split("\n")[0].slice(0, 500);
      this.emit({ type: "action", id, tool: call.name, detail: detail(call), state: "failed", error: message });
      return { content: message, is_error: true };
    }
  }

  _explain(err) { return explain(err); }

  #approve(reason, signal) {
    return new Promise((resolve) => {
      const finish = (ok) => {
        signal.removeEventListener("abort", cancel);
        this.#pending = null;
        this.emit({ type: "approval_closed", id, approved: ok });
        resolve(ok);
      };
      const cancel = () => finish(false);
      const id = randomUUID();
      const { url } = this.browser.info();
      this.#pending = { id, reason, url, resolve: finish };
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      this.emit({ type: "status", status: "waiting" });
      this.emit({ type: "approval", id, reason, url });
    });
  }

  #track(u) {
    if (!u) return;
    this.#cost += ((u.input_tokens ?? 0) * PRICE.input + (u.output_tokens ?? 0) * PRICE.output
      + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite) / 1e6;
    this.emit({ type: "cost", usd: this.#cost });
  }
}

function detail({ name, input }, target = {}) {
  const on = target.label ? `«${target.label.slice(0, 70)}»` : "un elemento";
  switch (name) {
    case "read_page": return "Leyendo la página";
    case "screenshot": return "Mirando la pantalla";
    case "navigate": return `Abriendo ${input.url}`;
    case "go_back": return "Volviendo atrás";
    case "click": return `Clic en ${on}`;
    case "type_text": return `Escribiendo «${String(input.text).slice(0, 70)}»`;
    case "select_option": return `Eligiendo «${input.option}»`;
    case "press_key": return `Tecla ${input.key}`;
    case "scroll": return input.direction === "down" ? "Bajando" : "Subiendo";
    case "wait": return "Esperando a la página";
    case "list_tabs": return "Revisando pestañas";
    case "switch_tab": return `Cambiando a la pestaña ${input.index}`;
    default: return name;
  }
}

export function explain(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Claude rechazó la credencial. Revisa ANTHROPIC_API_KEY en el archivo .env y reinicia.";
  if (err instanceof Anthropic.RateLimitError) return "Claude está limitando las peticiones. Espera un momento y escribe «continúa».";
  if (err instanceof Anthropic.APIConnectionError) return "No hay conexión con Claude. Revisa tu internet.";
  if (err instanceof Anthropic.APIError) return `Error de Claude (${err.status ?? "sin código"}): ${err.message}`;
  if (/authentication|apiKey|credential/i.test(err?.message ?? "")) return "Falta conectar Claude: pon tu ANTHROPIC_API_KEY en el archivo .env y reinicia.";
  return err?.message ?? String(err);
}
