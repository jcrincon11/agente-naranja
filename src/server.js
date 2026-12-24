import Anthropic from "@anthropic-ai/sdk";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { Agent } from "./agent.js";
import { Browser } from "./browser.js";
import { PlanAgent } from "./plan-agent.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};
const MAX_LOG = 600;

/** Panel local. Solo escucha en este computador y solo acepta órdenes de su propia página. */
export async function startServer({ port = 4820, client, browser, dataDir = path.join(ROOT, "data") } = {}) {
  const sockets = new Set();
  let log = [];
  let status = "idle";
  let lastFrame = null;

  const broadcast = (event) => { const s = JSON.stringify(event); for (const ws of sockets) if (ws.readyState === 1) ws.send(s); };
  const emit = (event) => {
    if (event.type === "status") status = event.status;
    else if (event.type === "text" && log.at(-1)?.type === "text" && log.at(-1).id === event.id) log.at(-1).delta += event.delta;
    else if (["text", "action", "user", "notice", "progress", "error"].includes(event.type)) log.push({ ...event });
    if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
    broadcast(event);
  };

  let origins = [];
  const server = http.createServer(async (req, res) => {
    const allowedHost = origins.some((o) => new URL(o).host === req.headers.host);
    const file = FILES[req.url];
    if (!allowedHost || req.method !== "GET" || !file) { res.writeHead(allowedHost ? 404 : 403).end(); return; }
    const body = await readFile(path.join(ROOT, "public", file[0]));
    res.writeHead(200, {
      "content-type": file[1], "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'",
    }).end(body);
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  const actualPort = server.address().port;
  origins = [`http://localhost:${actualPort}`, `http://127.0.0.1:${actualPort}`];

  browser ??= new Browser({ profileDir: path.join(dataDir, "perfil"), downloadsDir: path.join(dataDir, "descargas"), blockedOrigins: origins });
  // Con clave de API se paga por uso; sin ella se usa el plan de Claude con el que está abierto Claude Code.
  const usesPlan = !client && !process.env.ANTHROPIC_API_KEY;
  // Por defecto trabaja de corrido; con NARANJA_PEDIR_PERMISO=1 vuelve a pedir el visto bueno.
  const askApproval = process.env.NARANJA_PEDIR_PERMISO === "1";
  const agent = usesPlan
    ? new PlanAgent({ browser, emit, askApproval, workDir: path.join(dataDir, "claude"), model: process.env.NARANJA_MODELO || "sonnet" })
    : new Agent({ client: client ?? new Anthropic(), browser, emit, askApproval });

  browser.onFrame((base64) => {
    lastFrame = Buffer.from(base64, "base64");
    for (const ws of sockets) if (ws.readyState === 1 && ws.bufferedAmount < 1_000_000) ws.send(lastFrame);
  });
  browser.onChange(() => {
    if (!browser.isOpen) lastFrame = null;
    broadcast({ type: "browser", ...browser.info() });
  });

  const wss = new WebSocketServer({
    server, maxPayload: 100_000,
    verifyClient: ({ origin, req }) => origins.includes(origin) && origins.some((o) => new URL(o).host === req.headers.host),
  });
  wss.on("connection", (ws) => {
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
    ws.on("error", () => sockets.delete(ws));
    ws.send(JSON.stringify({ type: "hello", log, status, plan: usesPlan, cost: agent.cost, pending: agent.pending, browser: browser.info() }));
    if (lastFrame) ws.send(lastFrame);
    ws.on("message", async (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === "send" && typeof msg.text === "string" && msg.text.trim()) {
          if (agent.running) return;
          emit({ type: "user", text: msg.text.trim() });
          await agent.send(msg.text.trim());
        } else if (msg.type === "stop") agent.stop();
        else if (msg.type === "answer") agent.answer(msg.id, msg.approved);
        else if (msg.type === "open") await browser.bringToFront();
        else if (msg.type === "reset" && agent.reset()) { log = []; broadcast({ type: "cleared" }); }
      } catch (err) {
        emit({ type: "error", text: /Failed to launch|not found|executable/i.test(err.message) ? "No pude abrir Chrome. Cierra la otra ventana de Naranja, si quedó abierta, y vuelve a intentar." : String(err.message).split("\n")[0] });
      }
    });
  });

  return {
    url: origins[0], agent, browser,
    close: async () => { agent.stop(); for (const ws of sockets) ws.terminate(); wss.close(); await browser.close().catch(() => {}); await new Promise((r) => server.close(r)); },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = path.join(ROOT, ".env");
  if (existsSync(env)) process.loadEnvFile(env);
  const port = Number(process.env.PORT) || 4820;
  const show = () => process.argv.includes("--abrir") && spawn("explorer.exe", [`http://localhost:${port}`], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  const app = await startServer({ port }).catch((err) => {
    if (err.code === "EADDRINUSE") { console.log(`Naranja ya está abierto en http://localhost:${port}`); show(); process.exit(0); }
    console.error(err);
    process.exit(1);
  });
  show();
  console.log(`\n  Naranja está listo en ${app.url}\n  Para cerrarlo: Ctrl+C\n`);
  process.on("SIGINT", async () => { await app.close(); process.exit(0); });
}
