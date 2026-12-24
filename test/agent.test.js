import assert from "node:assert/strict";
import test from "node:test";
import { Agent } from "../src/agent.js";

const use = (name, input, id = "t1") => ({ type: "tool_use", id, name, input });
const turn = (stop_reason, ...content) => ({ stop_reason, content, usage: { input_tokens: 1e6, output_tokens: 0 } });
const say = (text) => turn("end_turn", { type: "text", text });

function setup(turns, { labels = ["Eliminar"], maxSteps } = {}) {
  const requests = [], ran = [], events = [];
  const client = { beta: { messages: { stream: (req) => {
    requests.push(structuredClone(req));
    const next = turns.shift();
    return { on() {}, finalMessage: async () => { if (next instanceof Error) throw next; return next; } };
  } } } };
  const browser = {
    info: () => ({ url: "https://x.test" }),
    describe: async () => ({ label: labels.length > 1 ? labels.shift() : labels[0] }),
    run: async (name) => { ran.push(name); return [{ type: "text", text: "ok" }]; },
  };
  let onApproval = () => {};
  const agent = new Agent({ client, browser, maxSteps, emit: (e) => { events.push(e); if (e.type === "approval") setImmediate(() => onApproval(e)); } });
  return { agent, requests, ran, events, onApproval: (fn) => { onApproval = fn; } };
}
const results = (req) => req.messages.at(-1).content;
const del = () => turn("tool_use", use("click", { ref: "e1", irreversible: false }));

test("ejecuta herramientas y devuelve el resultado al modelo", async () => {
  const s = setup([turn("tool_use", use("read_page", {})), say("listo")]);
  await s.agent.send("lee");
  assert.deepEqual(s.ran, ["read_page"]);
  assert.equal(results(s.requests[1])[0].tool_use_id, "t1");
  assert.equal(s.agent.running, false);
  assert.equal(s.agent.cost, 8);
});
test("aprobado: ejecuta", async () => {
  const s = setup([del(), say("listo")]);
  s.onApproval((e) => s.agent.answer(e.id, true));
  await s.agent.send("borra");
  assert.deepEqual(s.ran, ["click"]);
});
test("rechazado: no ejecuta esa ni las siguientes del mismo turno", async () => {
  const s = setup([turn("tool_use", use("click", { ref: "e1", irreversible: false }, "a"), use("read_page", {}, "b")), say("ok")]);
  s.onApproval((e) => s.agent.answer(e.id, false));
  await s.agent.send("borra");
  assert.deepEqual(s.ran, []);
  assert.deepEqual(results(s.requests[1]).map((r) => [r.tool_use_id, r.is_error]), [["a", true], ["b", true]]);
});
test("solo un true exacto con el id correcto aprueba", async () => {
  const s = setup([del(), say("ok")]);
  s.onApproval((e) => { assert.equal(s.agent.answer("otro", true), false); s.agent.answer(e.id, "true"); });
  await s.agent.send("borra");
  assert.deepEqual(s.ran, []);
});
test("si el elemento cambia durante la aprobación, no se pulsa", async () => {
  const s = setup([del(), say("ok")], { labels: ["Enviar borrador", "Pagar"] });
  s.onApproval((e) => s.agent.answer(e.id, true));
  await s.agent.send("envía");
  assert.deepEqual(s.ran, []);
});
test("detener durante una aprobación deja el historial válido para seguir", async () => {
  const s = setup([del(), say("sigo")]);
  s.onApproval(() => s.agent.stop());
  await s.agent.send("borra");
  assert.deepEqual(s.ran, []);
  await s.agent.send("continúa");
  assert.deepEqual(s.requests[1].messages.map((m) => m.role), ["user", "assistant", "user", "user"]);
  assert.equal(s.requests[1].messages[2].content[0].tool_use_id, "t1");
});
test("entrada inválida no llega al navegador", async () => {
  const s = setup([turn("tool_use", use("click", { ref: "e1" })), say("ok")]);
  await s.agent.send("x");
  assert.deepEqual(s.ran, []);
  assert.equal(results(s.requests[1])[0].is_error, true);
});
test("respuesta truncada no ejecuta herramientas", async () => {
  const s = setup([turn("max_tokens", use("read_page", {}))]);
  await s.agent.send("x");
  assert.deepEqual(s.ran, []);
  assert.equal(s.events.at(-1).status, "error");
});
test("se detiene en el límite de pasos", async () => {
  const s = setup([1, 2, 3].map(() => turn("tool_use", use("read_page", {}))), { maxSteps: 2 });
  await s.agent.send("x");
  assert.equal(s.requests.length, 2);
  assert.match(s.events.find((e) => e.type === "notice").text, /límite/);
});

test("sin aprobaciones: ejecuta de corrido y el prompt no promete un botón", async () => {
  const s = setup([del(), say("ok")]);
  const agent = new Agent({ client: s.agent.client, browser: s.agent.browser, emit: s.agent.emit, askApproval: false });
  await agent.send("borra");
  assert.deepEqual(s.ran, ["click"]);
  assert.ok(!s.events.some((e) => e.type === "approval"));
  assert.match(s.requests[0].system, /No hay botón de aprobación/);
});
