const $ = (id) => document.getElementById(id);
const STATUS = { idle: "Listo para trabajar", thinking: "Pensando", working: "Trabajando", waiting: "Esperando tu visto bueno", error: "Algo falló", offline: "Sin conexión con Naranja" };
let plan = false, ws, pendingId, frameUrl, texts = new Map(), actions = new Map();

function add(kind, content) {
  const log = $("log");
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const el = document.createElement("div");
  el.className = kind;
  el.textContent = content;
  log.append(el);
  if (atEnd || kind === "user") log.scrollTop = log.scrollHeight;
  return el;
}

function setStatus(status) {
  document.body.dataset.status = status;
  $("status").textContent = STATUS[status];
  const busy = ["thinking", "working", "waiting"].includes(status);
  $("stop").hidden = !busy;
  $("send").hidden = busy;
  $("send").disabled = status === "offline";
  $("reset").disabled = busy || status === "offline";
  $("open").disabled = status === "offline";
}

function setBrowser({ open, url }) {
  $("url").textContent = !open ? "Navegador cerrado" : url === "about:blank" ? "Página en blanco" : url;
  $("url").title = open ? url : "";
  $("open").textContent = open ? "Ir a Chrome" : "Abrir Chrome";
  if (!open) { $("frame").hidden = true; $("empty").hidden = false; }
}

function setApproval(p) {
  pendingId = p?.id;
  $("approval").hidden = !p;
  if (!p) return;
  $("reason").textContent = p.reason;
  $("where").textContent = p.url;
  $("no").focus(); // un Enter accidental nunca aprueba
}

function clear() { $("log").replaceChildren(); texts.clear(); actions.clear(); setCost(0); }
const setCost = (usd) => { $("cost").textContent = plan ? "Usa tu plan de Claude" : `US$${usd.toFixed(2)}`; $("cost").title = plan ? "Cuenta para los límites de tu plan" : "Costo aproximado de este chat"; };

function handle(e) {
  switch (e.type) {
    case "hello":
      plan = e.plan;
      clear();
      e.log.forEach(handle);
      setStatus(e.status); setCost(e.cost); setBrowser(e.browser); setApproval(e.pending);
      break;
    case "text": {
      const el = texts.get(e.id) ?? add("say", "");
      texts.set(e.id, el);
      const log = $("log"), atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      el.textContent += e.delta;
      if (atEnd) log.scrollTop = log.scrollHeight;
      break;
    }
    case "action": {
      let el = actions.get(e.id);
      if (!el) actions.set(e.id, (el = add("action", e.detail ?? "Acción")));
      el.dataset.state = e.state;
      if (e.state === "denied") el.textContent += " (rechazada)";
      if (e.state === "failed") el.title = e.error ?? "";
      break;
    }
    case "user": case "notice": case "progress": case "error": add(e.type, e.text); break;
    case "status": setStatus(e.status); break;
    case "browser": setBrowser(e); break;
    case "approval": setApproval(e); break;
    case "approval_closed": setApproval(null); $("input").focus(); break;
    case "cost": setCost(e.usd); break;
    case "cleared": clear(); break;
  }
}

function connect() {
  ws = new WebSocket(`ws://${location.host}`);
  ws.binaryType = "blob";
  ws.onmessage = ({ data }) => {
    if (typeof data === "string") return handle(JSON.parse(data));
    const old = frameUrl;
    frameUrl = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
    $("frame").onload = () => old && URL.revokeObjectURL(old);
    $("frame").src = frameUrl;
    $("frame").hidden = false;
    $("empty").hidden = true;
  };
  ws.onclose = () => { setStatus("offline"); setApproval(null); setTimeout(connect, 1500); };
}

const tell = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
$("form").onsubmit = (ev) => {
  ev.preventDefault();
  const text = $("input").value.trim();
  if (!text || $("send").hidden || $("send").disabled) return;
  tell({ type: "send", text });
  $("input").value = "";
};
$("input").onkeydown = (ev) => { if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); $("form").requestSubmit(); } };
$("stop").onclick = () => tell({ type: "stop" });
$("open").onclick = () => tell({ type: "open" });
$("reset").onclick = () => tell({ type: "reset" });
$("yes").onclick = () => tell({ type: "answer", id: pendingId, approved: true });
$("no").onclick = () => tell({ type: "answer", id: pendingId, approved: false });
connect();
