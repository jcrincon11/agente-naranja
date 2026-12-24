// Herramientas que ve Claude. El orden y el contenido deben quedar fijos: así se aprovecha la caché.
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const ref = { type: "string", description: "Referencia del elemento tal como sale en read_page, por ejemplo e12 o f1e3" };
const irreversible = {
  type: "boolean",
  description: "true si esta acción paga, envía, publica, firma, borra o confirma algo difícil de deshacer",
};

export const TOOLS = [
  { name: "read_page", description: "Lee la página actual como árbol de elementos con referencias [ref=e12]. Úsala antes de interactuar. Si el resultado sale cortado, pide la parte siguiente con offset.",
    input_schema: obj({ offset: { type: "integer", description: "Carácter desde el que leer; 0 por defecto" } }) },
  { name: "screenshot", description: "Captura visible de la página. Úsala solo cuando el texto no baste: gráficos, imágenes o diseño.", input_schema: obj({}) },
  { name: "navigate", description: "Abre una dirección http o https en la pestaña actual.", input_schema: obj({ url: { type: "string" } }, ["url"]) },
  { name: "go_back", description: "Vuelve a la página anterior.", input_schema: obj({}) },
  { name: "click", description: "Hace clic en un elemento.", input_schema: obj({ ref, irreversible }, ["ref", "irreversible"]) },
  { name: "type_text", description: "Reemplaza el contenido de un campo por el texto dado. No sirve para contraseñas ni códigos: esos los escribe la persona.",
    input_schema: obj({ ref, text: { type: "string" } }, ["ref", "text"]) },
  { name: "select_option", description: "Elige una opción de una lista desplegable por su texto visible.", input_schema: obj({ ref, option: { type: "string" } }, ["ref", "option"]) },
  { name: "press_key", description: "Pulsa una tecla o combinación sobre el elemento enfocado, por ejemplo Enter, Tab, Escape o Control+A.",
    input_schema: obj({ key: { type: "string" }, irreversible }, ["key", "irreversible"]) },
  { name: "scroll", description: "Desplaza la página.", input_schema: obj({ direction: { type: "string", enum: ["up", "down"] } }, ["direction"]) },
  { name: "wait", description: "Espera a que la página termine de cargar o cambiar.", input_schema: obj({ seconds: { type: "number", description: "Entre 0.5 y 15" } }, ["seconds"]) },
  { name: "list_tabs", description: "Lista las pestañas abiertas.", input_schema: obj({}) },
  { name: "switch_tab", description: "Cambia a otra pestaña por su número.", input_schema: obj({ index: { type: "integer" } }, ["index"]) },
];

const JS_TYPE = { string: "string", boolean: "boolean", number: "number", integer: "number" };

/** Devuelve un mensaje de error si la entrada no cumple el esquema, o null. */
export function validateInput(name, input) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return `No existe la herramienta ${name}`;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "La entrada debe ser un objeto";
  const { properties, required } = tool.input_schema;
  for (const key of required) if (input[key] === undefined) return `Falta el parámetro ${key}`;
  for (const [key, value] of Object.entries(input)) {
    const spec = properties[key];
    if (!spec) return `Parámetro desconocido: ${key}`;
    if (typeof value !== JS_TYPE[spec.type]) return `${key} debe ser de tipo ${spec.type}`;
    if (spec.type === "integer" && !Number.isInteger(value)) return `${key} debe ser entero`;
    if (spec.enum && !spec.enum.includes(value)) return `${key} debe ser uno de: ${spec.enum.join(", ")}`;
  }
  return null;
}
