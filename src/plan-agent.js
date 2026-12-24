import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { Agent } from "./agent.js";
import { TOOLS } from "./tools.js";

const SERVER = "navegador";
const PREFIX = `mcp__${SERVER}__`;

const shape = ({ properties, required }) => Object.fromEntries(Object.entries(properties).map(([key, p]) => {
  let s = p.enum ? z.enum(p.enum) : p.type === "integer" ? z.number().int() : p.type === "number" ? z.number() : p.type === "boolean" ? z.boolean() : z.string();
  if (p.description) s = s.describe(p.description);
  return [key, required.includes(key) ? s : s.optional()];
}));

const toMcp = (content) => (typeof content === "string" ? [{ type: "text", text: content }] : content.map((b) =>
  b.type === "image" ? { type: "image", data: b.source.data, mimeType: b.source.media_type } : b));

/** Usa el plan de Claude de la persona a través de Claude Code. Las acciones y aprobaciones son las mismas de Agent. */
export class PlanAgent extends Agent {
  #session; #queue = Promise.resolve(); #denials = 0; #ids = 0;

  constructor({ runQuery = query, workDir, executable, model = "sonnet", maxSteps = Infinity, ...rest }) {
    super({ ...rest, maxSteps }); // sin tope: el plan no cobra por paso y la persona puede detenerlo
    Object.assign(this, { runQuery, workDir, executable, model });
  }

  _begin() {}
  _forget() { this.#session = undefined; }

  /** Una acción a la vez; si la persona rechaza una, las que ya estaban en cola no se ejecutan. */
  call(name, input, signal) {
    const denials = this.#denials;
    const job = this.#queue.then(async () => {
      if (signal.aborted) return { content: "La persona detuvo la tarea", is_error: true };
      if (denials !== this.#denials) return { content: "No ejecutada: la persona rechazó la acción anterior", is_error: true };
      const result = await this._execute({ id: `plan-${Date.now()}-${++this.#ids}`, name, input }, signal);
      if (result.denied) this.#denials++;
      if (!signal.aborted) this.emit({ type: "status", status: "thinking" });
      return result;
    });
    this.#queue = job.catch(() => {});
    return job;
  }

  async _loop(signal, userText) {
    mkdirSync(this.workDir, { recursive: true });
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal.addEventListener("abort", abort, { once: true });
    const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", MCP_TOOL_TIMEOUT: "86400000" };
    // Con una clave en el entorno, Claude Code cobraría a la API en vez de usar el plan.
    for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"]) delete env[key];

    const server = createSdkMcpServer({
      name: SERVER, alwaysLoad: true,
      tools: TOOLS.map((t) => tool(t.name, t.description, shape(t.input_schema), async (input) => {
        const r = await this.call(t.name, input, signal);
        return { content: toMcp(r.content), ...(r.is_error && { isError: true }) };
      })),
    });
    try {
      const run = this.runQuery({
        prompt: userText,
        options: {
          model: this.model, systemPrompt: this.system, cwd: this.workDir, env, abortController,
          ...(Number.isFinite(this.maxSteps) && { maxTurns: this.maxSteps }),
          tools: [], mcpServers: { [SERVER]: server }, strictMcpConfig: true, settingSources: [],
          allowedTools: TOOLS.map((t) => PREFIX + t.name), permissionMode: "dontAsk",
          ...(this.executable && { pathToClaudeCodeExecutable: this.executable }),
          ...(this.#session && { resume: this.#session }),
        },
      });
      for await (const m of run) {
        if (m.type === "system" && m.subtype === "init") {
          // El agente solo debe tener el navegador: ni archivos, ni terminal, ni otros conectores.
          const extra = (m.tools ?? []).filter((t) => !t.startsWith(PREFIX));
          if (extra.length) throw new Error(`Claude Code cargó herramientas de más: ${extra.join(", ")}`);
          this.#session = m.session_id;
        } else if (m.type === "assistant" && !m.parent_tool_use_id && !m.error) {
          for (const b of m.message.content) if (b.type === "text" && b.text) this.emit({ type: "text", id: m.uuid, delta: b.text });
        } else if (m.type === "assistant" && m.error) {
          throw new Error(m.message.content.find((b) => b.type === "text")?.text ?? m.error);
        } else if (m.type === "result") {
          if (m.subtype === "error_max_turns") this.emit({ type: "notice", text: `Llegué al límite de ${this.maxSteps} pasos. Escribe «continúa» si quieres que siga.` });
          else if (m.is_error) throw new Error(m.errors?.join("; ") || m.result || "Claude Code no pudo terminar");
        }
      }
      signal.throwIfAborted();
      return "idle";
    } finally {
      signal.removeEventListener("abort", abort);
      abort();
    }
  }

  _explain(err) {
    const text = String(err?.message ?? err);
    if (/limit/i.test(text)) return `Llegaste al límite de tu plan de Claude: ${text}`;
    if (/log ?in|authenticat|oauth|401/i.test(text)) return "Tu sesión de Claude Code venció. Abre una terminal, escribe claude y luego /login.";
    return text;
  }
}
