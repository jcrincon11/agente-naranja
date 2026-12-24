import assert from "node:assert/strict";
import test from "node:test";
import { approvalReason, isRiskyLabel } from "../src/risk.js";

test("detecta botones delicados en los cinco idiomas", () => {
  for (const l of ["Pagar ahora", "ENVIAR", "Eliminar", "Send", "Delete account", "Invia", "Elimina", "Acquista", "Excluir", "Assinar", "Envoyer", "Supprimer", "Répondre", "Confirmar", "Place  order"])
    assert.ok(isRiskyLabel(l), l);
});
test("deja pasar los botones normales", () => {
  for (const l of ["Buscar", "Siguiente", "Filtrar", "Search", "Avanti", "Próximo", "Suivant", "Descargar PDF", "Reenviados", "Postales", ""])
    assert.ok(!isRiskyLabel(l), l);
});
test("la etiqueta real manda aunque el modelo diga que no hay riesgo", () => {
  assert.ok(approvalReason("click", { ref: "e1", irreversible: false }, { label: "Eliminar" }));
  assert.ok(approvalReason("click", { ref: "e1", irreversible: true }, { label: "OK" }));
  assert.equal(approvalReason("click", { ref: "e1", irreversible: false }, { label: "Buscar" }), null);
});
test("Enter se frena en formularios delicados y mensajes, no en búsquedas", () => {
  const enter = { key: "Enter", irreversible: false };
  assert.ok(approvalReason("press_key", enter, { formLabels: ["Enviar"] }));
  assert.ok(approvalReason("press_key", { ...enter, key: "Control+Enter" }, { multiline: true }));
  assert.ok(approvalReason("press_key", { ...enter, key: "Space" }, { label: "Pagar" }));
  assert.equal(approvalReason("press_key", enter, { formLabels: ["Buscar"] }), null);
});
