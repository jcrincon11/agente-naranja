import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { Browser } from "../src/browser.js";

const PAGE = `<!doctype html><title>Prueba</title>
<form onsubmit="event.preventDefault();document.title='enviado'"><input aria-label="Nombre"><input type="password" aria-label="Clave" value="s3creto-xyz"><input autocomplete="current-password" aria-label="Clave a la vista" value="visible-xyz"><input name="otp_code" aria-label="Codigo" value="918273">
<select aria-label="Mes"><option>Enero</option><option>Febrero</option></select><button>Enviar</button></form>
<button onclick="document.title='borrado'"><span>Eliminar</span></button>
<a href="/doc" download="informe.txt">Bajar</a><a href="/otra" target="_blank">Nueva</a>
<iframe srcdoc="<textarea aria-label='Mensaje'></textarea>"></iframe>`;
let dir, site, panel, base, b, frames = 0;
const read = async () => (await b.run("read_page", {}))[0].text;
const refOf = (tree, re) => tree.split("\n").find((l) => re.test(l)).match(/\[ref=(\w+)\]/)[1];

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "naranja-"));
  site = http.createServer((q, r) => { if (q.url === "/salta") return r.writeHead(302, { location: `http://127.0.0.1:${panel.address().port}/` }).end(); if (q.url === "/marco") return r.setHeader("content-type", "text/html").end('<title>Marco</title><iframe src="/salta"></iframe>'); r.setHeader("content-type", q.url === "/doc" ? "text/plain" : "text/html; charset=utf-8"); r.end(q.url === "/" ? PAGE : "<title>Otra</title>hola"); });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  panel = http.createServer((q, r) => r.setHeader("content-type", "text/html").end("<title>Panel</title><button>Aprobar</button>"));
  await new Promise((r) => panel.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${site.address().port}`;
  b = new Browser({ profileDir: path.join(dir, "p"), downloadsDir: path.join(dir, "d"), headless: true, blockedOrigins: ["http://localhost:4820", `http://localhost:${panel.address().port}`] });
  b.onFrame(() => frames++);
  await b.run("navigate", { url: base });
});
after(async () => { await b?.close(); site?.close(); panel?.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

test("maneja la página de punta a punta", async () => {
  let tree = await read();
  assert.ok(!tree.includes("s3creto-xyz"), "la contraseña no debe salir");

  await b.run("type_text", { ref: refOf(tree, /"Nombre"/), text: "María" });
  await b.run("select_option", { ref: refOf(tree, /"Mes"/), option: "Febrero" });
  assert.match(await read(), /María/);
  tree = await read();
  await assert.rejects(b.run("type_text", { ref: refOf(tree, /"Clave"/), text: "x" }), /contraseña/);

  const del = refOf(tree, /"Eliminar"/);
  assert.equal((await b.describe("click", { ref: del })).label, "Eliminar");
  await b.run("click", { ref: refOf(tree, /"Nombre"/) });
  assert.deepEqual((await b.describe("press_key", { key: "Enter" })).formLabels, ["Enviar"]);
  await b.run("click", { ref: refOf(tree, /"Mensaje"/) });
  assert.equal((await b.describe("press_key", { key: "Enter" })).multiline, true);
  assert.match((await b.run("click", { ref: del }))[0].text, /borrado/);

  await b.run("click", { ref: refOf(await read(), /"Bajar"/) });
  let files = [];
  for (let i = 0; i < 50 && !files.length; i++) { await new Promise((r) => setTimeout(r, 100)); files = await readdir(path.join(dir, "d")); }
  assert.match(files[0], /informe\.txt$/);

  assert.equal((await b.run("screenshot", {}))[0].type, "image");
  await b.run("click", { ref: refOf(await read(), /"Nueva"/) });
  assert.match((await b.run("list_tabs", {}))[0].text, /Otra/);
  assert.match(await read(), /hola/);
  await b.run("switch_tab", { index: 0 });
  assert.ok(frames > 0, "debe haber vista en vivo");
});
test("una redirección no puede meter el panel en el navegador del agente", async () => {
  for (const ruta of ["/salta", "/marco"]) {
    await b.run("navigate", { url: base + ruta }).catch(() => {});
    await assert.rejects(read(), /panel/, ruta);
    assert.doesNotMatch(await read(), /Aprobar/);
  }
});
test("no escribe ni pega en claves o códigos, aunque estén a la vista", async () => {
  await b.run("navigate", { url: base });
  await b.run("click", { ref: refOf(await read(), /"Clave"/) });
  for (const key of ["a", "Shift+A", "Control+V", "Shift+Insert"]) await assert.rejects(b.run("press_key", { key }), /contraseñas/, key);
  await b.run("press_key", { key: "Tab" });
  const tree = await read();
  assert.ok(!tree.includes("visible-xyz") && !tree.includes("918273"), "claves visibles y códigos se ocultan");
  await assert.rejects(b.run("type_text", { ref: refOf(tree, /"Codigo"/), text: "1" }), /contraseña/);
});
test("bloquea el panel y protocolos locales", async () => {
  for (const url of ["http://localhost:4820", "127.0.0.1:4820/", "http://[::1]:4820"]) await assert.rejects(b.run("navigate", { url }), /bloqueada/, url);
  for (const url of ["file:///C:/Windows/win.ini", "javascript:alert(1)"]) await assert.rejects(b.run("navigate", { url }), /http/, url);
});
