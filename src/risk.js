// Decide qué acciones se detienen a esperar el visto bueno de la persona.
// Vive en código, no en el prompt: una página maliciosa no puede convencerlo de saltárselo.

const strip = (s) =>
  String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

// Verbos de efecto difícil de deshacer en es, en, it, pt y fr (sin tildes).
const STEMS = [
  // pagar / comprar / transferir
  "pagar", "paga", "comprar", "compra", "transferir", "transfiere", "pay", "purchase", "buy", "checkout",
  "place order", "transfer", "paga ora", "acquista", "compra ora", "trasferisci", "bonifico",
  "finalizar compra", "payer", "acheter", "commander", "virement",
  // enviar / publicar / radicar / firmar
  "enviar", "envia", "envie", "publicar", "publica", "radicar", "radica", "firmar", "firma", "presentar", "compartir",
  "send", "submit", "post", "publish", "sign", "share", "reply", "responder", "invia", "inviare", "pubblica", "firma",
  "condividi", "rispondi", "publicar", "assinar", "compartilhar", "envoyer", "publier", "signer", "partager",
  "soumettre", "repondre", "tweet",
  // borrar / cancelar
  "eliminar", "elimina", "borrar", "borra", "suprimir", "cancelar suscripcion", "dar de baja", "delete", "remove",
  "erase", "unsubscribe", "deactivate", "elimina", "cancella", "rimuovi", "excluir", "apagar", "remover", "supprimer",
  "effacer", "desactivar", "anular",
  // confirmar
  "confirmar", "confirma", "confirm", "conferma", "confermare", "confirmer", "aprobar", "approve", "approva",
  "aprovar", "approuver", "autorizar", "authorize", "autorizza", "autoriser",
];
const RISKY = new RegExp(`(^|[^a-z])(${[...new Set(STEMS)].sort((a, b) => b.length - a.length).join("|")})(?=$|[^a-z])`);

export const isRiskyLabel = (label) => RISKY.test(strip(label));

/**
 * @param {string} tool nombre de la herramienta
 * @param {object} input parámetros que pidió el modelo
 * @param {{label?: string, formLabels?: string[], multiline?: boolean, submits?: boolean}} target elemento afectado
 * @returns {string|null} motivo para pedir aprobación, o null
 */
export function approvalReason(tool, input, target = {}) {
  if (tool === "click") {
    if (isRiskyLabel(target.label)) return `Hacer clic en «${target.label.slice(0, 120)}»`;
    if (input.irreversible) return `Hacer clic en «${(target.label || "elemento sin nombre").slice(0, 120)}»`;
  }
  if (tool === "press_key" && /(^|\+)(enter|numpadenter|space| )$/i.test(input.key ?? "")) {
    if (isRiskyLabel(target.label)) return `Activar «${target.label.slice(0, 120)}» con el teclado`;
    if (/enter$/i.test(input.key)) {
      const risky = (target.formLabels ?? []).find(isRiskyLabel);
      if (risky) return `Enviar el formulario con Enter («${risky.slice(0, 120)}»)`;
      if (target.multiline) return "Pulsar Enter en un cuadro de mensaje (podría enviarlo)";
    }
    if (input.irreversible) return `Pulsar ${input.key}`;
  }
  return null;
}
