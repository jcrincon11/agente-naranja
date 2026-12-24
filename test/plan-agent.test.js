import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { PlanAgent } from "../src/plan-agent.js";

const init = { type: "system", subtype: "init", session_id: "s1", tools: ["mcp__navegador__click"] };
const done = { type: "result", subtype: "success", is_error: false };
function setup(script) {
  const events = [], ran = [], calls = [];
  const browser = { info: () => ({ url: "" }), describe: async (_, i) => ({ label: i.ref === "e1" ? "Eliminar" : "Buscar" }), run: async (n, i) => { ran.push(i.ref ?? n); return [{ type: "text", text: "ok" }]; } };
  const agent = new PlanAgent({ browser, workDir: os.tmpdir(), emit: (e) => { events.push(e); if (e.type === "approval") setImmediate(() => agent.decide(e)); },
    runQuery: (q) => { calls.push(q); return script(agent, q); } });
  return { agent, events, ran, calls };
}
const click = (ref) => ["click", { ref, irreversible: false }];

test("usa el plan: sin clave, sin herramientas ajenas, y retoma la conversación", async () => {
  process.env.ANTHROPIC_API_KEY = "x";
  const s = setup(async function* () { yield init; yield { type: "assistant", uuid: "u", message: { content: [{ type: "text", text: "Hola" }] } }; yield done; });
  await s.agent.send("a"); await s.agent.send("b");
  delete process.env.ANTHROPIC_API_KEY;
  const [a, b] = s.calls.map((c) => c.options);
  assert.equal(a.env.ANTHROPIC_API_KEY, undefined);
  assert.deepEqual([a.tools, a.settingSources, a.strictMcpConfig, a.permissionMode], [[], [], true, "dontAsk"]);
  assert.ok(!("maxTurns" in a));
  assert.equal(a.resume, undefined); assert.equal(b.resume, "s1");
  assert.equal(s.events.find((e) => e.type === "text").delta, "Hola");
  s.agent.reset(); await s.agent.send("c");
  assert.equal(s.calls[2].options.resume, undefined);
});
test("se niega a trabajar si aparecen otras herramientas", async () => {
  const s = setup(async function* () { yield { ...init, tools: ["Bash"] }; yield done; });
  await s.agent.send("a");
  assert.match(s.events.find((e) => e.type === "error").text, /Bash/);
});
test("un rechazo cancela también las acciones en cola", async () => {
  const signal = new AbortController().signal;
  const s = setup(async function* (agent) { yield init; await Promise.all([agent.call(...click("e1"), signal), agent.call(...click("e2"), signal)]); await agent.call(...click("e3"), signal); yield done; });
  s.agent.decide = (e) => s.agent.answer(e.id, false);
  await s.agent.send("a");
  assert.deepEqual(s.ran, ["e3"]);
});
test("detener corta la tarea y permite seguir", async () => {
  const s = setup(async function* (agent, q) { yield init; agent.stop(); assert.ok(q.options.abortController.signal.aborted); throw new Error("abortado"); });
  await s.agent.send("a");
  assert.match(s.events.find((e) => e.type === "notice").text, /Detenido/);
  assert.equal(s.agent.running, false);
});
test("explica el límite del plan", async () => {
  const s = setup(async function* () { yield init; yield { type: "result", subtype: "success", is_error: true, result: "You've hit your limit" }; });
  await s.agent.send("a");
  assert.match(s.events.find((e) => e.type === "error").text, /límite de tu plan/);
});
