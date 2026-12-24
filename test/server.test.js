import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { WebSocket } from "ws";
import { startServer } from "../src/server.js";

const browser = { onFrame() {}, onChange() {}, isOpen: false, info: () => ({ open: false, url: "" }), close: async () => {} };
const client = { beta: { messages: { stream: () => ({ on: (_, fn) => fn("¡Hola!"), finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "¡Hola!" }], usage: {} }) }) } } };
const open = (url, origin) => new Promise((res, rej) => { const w = new WebSocket(url, { origin }); w.on("message", (m) => { (w.got ??= []).push(JSON.parse(m)); res(w); }); w.on("error", rej); });

test("solo atiende a su propia página y conserva el chat", async () => {
  const app = await startServer({ port: 0, client, browser });
  const ws = app.url.replace("http", "ws");
  try {
    assert.equal((await fetch(app.url)).status, 200);
    assert.equal((await fetch(`${app.url}/.env`)).status, 404);
    const spoofed = await new Promise((r) => http.get(app.url, { headers: { host: "malo.test" } }, (x) => { x.resume(); r(x.statusCode); }));
    assert.equal(spoofed, 403);
    await assert.rejects(open(ws, "https://malo.test"));
    await assert.rejects(open(ws, undefined));

    const a = await open(ws, app.url);
    a.send(JSON.stringify({ type: "send", text: "hola" }));
    while (!a.got.some((e) => e.type === "status" && e.status === "idle")) await new Promise((r) => setTimeout(r, 10));
    const b = await open(ws, app.url);
    assert.deepEqual(b.got[0].log.map((e) => e.type), ["user", "text"]);
  } finally { await app.close(); }
});
test("trabaja sin pedir permiso salvo que se active", async () => {
  const antes = process.env.NARANJA_PEDIR_PERMISO;
  try {
    for (const [valor, pide] of [["", false], ["1", true]]) {
      process.env.NARANJA_PEDIR_PERMISO = valor;
      const app = await startServer({ port: 0, client, browser });
      assert.equal(app.agent.askApproval, pide);
      await app.close();
    }
  } finally { if (antes === undefined) delete process.env.NARANJA_PEDIR_PERMISO; else process.env.NARANJA_PEDIR_PERMISO = antes; }
});
