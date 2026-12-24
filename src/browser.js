import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const PAGE_CHARS = 30_000;
const ACTION_MS = 10_000;
// Claves y códigos, también cuando la página los muestra en claro.
const SECRET = ["input[type=password]", "input[autocomplete*=password]", "input[autocomplete=one-time-code]",
  ...["passw", "contrase", "otp", "mfa", "2fa"].flatMap((w) => [`input[name*="${w}" i]`, `input[id*="${w}" i]`])].join(",");
const SAFE_KEYS = /^(Shift\+)?(Tab|Enter|NumpadEnter|Escape)$/i;

/** Navegador real con perfil propio: las sesiones que inicies quedan guardadas en ese perfil. */
export class Browser {
  #context; #page; #cast; #castPage; #onFrame = () => {}; #onChange = () => {};

  constructor({ profileDir, downloadsDir, blockedOrigins = [], headless = false, channel = "chrome" }) {
    Object.assign(this, { profileDir, downloadsDir, blockedOrigins, headless, channel });
  }

  onFrame(fn) { this.#onFrame = fn; }
  onChange(fn) { this.#onChange = fn; }
  get isOpen() { return Boolean(this.#context); }

  async open() {
    if (this.#context) return;
    await mkdir(this.profileDir, { recursive: true });
    await mkdir(this.downloadsDir, { recursive: true });
    const context = await chromium.launchPersistentContext(this.profileDir, {
      channel: this.channel, headless: this.headless, viewport: { width: 1280, height: 800 }, acceptDownloads: true,
    });
    this.#context = context;
    context.on("close", () => { this.#context = this.#page = this.#cast = this.#castPage = undefined; this.#onChange(); });
    // El agente no puede abrir su propio panel: ahí están los botones de aprobar.
    await context.route((url) => this.#isBlocked(url), (route) => route.abort());
    context.on("page", (page) => { this.#watch(page); this.#use(page).catch(() => {}); });
    for (const page of context.pages()) this.#watch(page);
    await this.#use(context.pages()[0] ?? (await context.newPage()));
  }

  async close() { await this.#context?.close(); }
  async bringToFront() { await this.open(); await this.#page.bringToFront(); }

  info() {
    return { open: this.isOpen, url: this.#page?.url() ?? "" };
  }

  #isBlocked(url) {
    if (!URL.canParse(url)) return false;
    const u = new URL(url);
    return this.blockedOrigins.some((o) => {
      const b = new URL(o);
      const local = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"];
      return u.port === b.port && (u.hostname === b.hostname || u.hostname.endsWith(".localhost") || (local.includes(u.hostname) && local.includes(b.hostname)));
    });
  }

  #watch(page) {
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) this.#onChange(); });
    page.on("close", () => {
      if (page !== this.#page) return;
      const next = this.#context?.pages().at(-1);
      if (next) this.#use(next).catch(() => {});
    });
    page.on("download", async (d) => {
      const name = path.basename(d.suggestedFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
      await d.saveAs(path.join(this.downloadsDir, `${Date.now()}-${name}`)).catch(() => {});
    });
  }

  async #use(page) {
    this.#page = page;
    this.#onChange();
    if (this.#castPage === page) return;
    await this.#cast?.detach().catch(() => {});
    this.#castPage = page;
    const cdp = await this.#context.newCDPSession(page);
    if (this.#page !== page) return cdp.detach().catch(() => {});
    this.#cast = cdp;
    cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
      this.#onFrame(data);
      cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 65, maxWidth: 1280, maxHeight: 800, everyNthFrame: 2 });
  }

  /** Las redirecciones se saltan el filtro de rutas: si el panel llegó a cargarse, se saca antes de actuar. */
  async #expelPanel() {
    if (!this.#page.frames().some((f) => this.#isBlocked(f.url()))) return;
    await this.#page.goto("about:blank");
    throw new Error("La página intentó abrir el panel de control y se cerró");
  }

  #locate(ref) {
    if (!/^(f\d+)?e\d+$/.test(ref)) throw new Error(`Referencia no válida: ${ref}`);
    return this.#page.getByRef(ref);
  }

  /** Datos reales del elemento, sacados de la página y no de lo que diga el modelo. */
  async describe(tool, input) {
    if (!this.#page) return {};
    const read = (el, secret) => {
      const name = (n) => [n.getAttribute?.("aria-label"), n.innerText || n.textContent, n.getAttribute?.("title"),
        /^(submit|button|image|reset)$/.test(n.type ?? "") ? n.value || n.alt : ""].filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, 300);
      const host = el.closest?.("button,a,[role=button],[role=menuitem],[role=link],input,label,summary") ?? el;
      const form = el.closest?.("form");
      return {
        label: name(host),
        formLabels: form ? [...form.querySelectorAll("button,input[type=submit],input[type=image]")].map(name) : [],
        multiline: el.tagName === "TEXTAREA" || Boolean(el.isContentEditable),
        password: Boolean(el.matches?.(secret)),
      };
    };
    if (input.ref) return this.#locate(input.ref).evaluate(read, SECRET, { timeout: ACTION_MS });
    if (tool !== "press_key") return {};
    let frame = this.#page.mainFrame();
    for (;;) { // el foco puede estar dentro de un iframe
      const handle = await frame.evaluateHandle(() => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return el ?? document.body;
      });
      const child = await handle.asElement()?.contentFrame();
      if (!child) return handle.evaluate(read, SECRET);
      frame = child;
    }
  }

  async run(tool, input, signal) {
    await this.open();
    const page = this.#page;
    await this.#expelPanel();
    switch (tool) {
      case "read_page": return text(await this.#read(input.offset ?? 0));
      case "screenshot": {
        const data = (await page.screenshot({ type: "jpeg", quality: 70 })).toString("base64");
        return [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }];
      }
      case "navigate": {
        const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(input.url) && !/^[^/]+:\d+(\/|$)/.test(input.url) ? input.url : `https://${input.url}`);
        if (!/^https?:$/.test(url.protocol)) throw new Error("Solo se permiten direcciones http y https");
        if (this.#isBlocked(url)) throw new Error("Esa dirección es el panel de control y está bloqueada");
        await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
        break;
      }
      case "go_back": await page.goBack({ waitUntil: "domcontentloaded" }); break;
      case "click": await this.#locate(input.ref).click({ timeout: ACTION_MS }); break;
      case "type_text":
        if ((await this.describe(tool, input)).password) throw new Error("Es un campo de contraseña o código: pídele a la persona que lo escriba en la ventana de Chrome");
        await this.#locate(input.ref).fill(input.text, { timeout: ACTION_MS });
        break;
      case "select_option": await this.#locate(input.ref).selectOption({ label: input.option }, { timeout: ACTION_MS }); break;
      case "press_key":
        if (!SAFE_KEYS.test(input.key) && (await this.describe(tool, input)).password) throw new Error("No se escriben contraseñas con el teclado");
        await page.keyboard.press(input.key);
        break;
      case "scroll": await page.mouse.move(640, 400); await page.mouse.wheel(0, input.direction === "down" ? 650 : -650); break;
      case "wait": await sleep(Math.min(15, Math.max(0.5, input.seconds)) * 1000, signal); break;
      case "list_tabs": {
        const rows = await Promise.all(this.#context.pages().map(async (p, i) => `${i}${p === page ? " (actual)" : ""}: ${await p.title()} — ${p.url()}`));
        return text(rows.join("\n"));
      }
      case "switch_tab": {
        const next = this.#context.pages()[input.index];
        if (!next) throw new Error("No existe esa pestaña");
        await next.bringToFront();
        await this.#use(next);
        break;
      }
      default: throw new Error(`Herramienta desconocida: ${tool}`);
    }
    await sleep(400, signal);
    return text(`Hecho. Página actual: ${await this.#page.title().catch(() => "")} — ${this.#page.url()}`);
  }

  async #read(offset) {
    const page = this.#page;
    let tree = await page.ariaSnapshot({ mode: "ai", timeout: 15_000 });
    // Los valores de los campos reconocidos como secretos se tapan antes de enviar el texto al modelo.
    for (const frame of page.frames()) {
      const secrets = await frame.locator(SECRET)
        .evaluateAll((els) => els.map((e) => e.value)).catch(() => []);
      for (const s of secrets) if (s) tree = tree.replaceAll(s, "•••").replaceAll(JSON.stringify(s).slice(1, -1), "•••");
    }
    const part = tree.slice(offset, offset + PAGE_CHARS);
    const end = offset + part.length;
    const more = end < tree.length ? `\n[Cortado: van ${end} de ${tree.length} caracteres. Sigue con offset=${end}]` : "";
    return `Título: ${await page.title()}\nURL: ${page.url()}\n\n${part}${more}`;
  }
}

const text = (t) => [{ type: "text", text: t }];
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error("Detenido"));
  const stop = () => { clearTimeout(timer); reject(new Error("Detenido")); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});
