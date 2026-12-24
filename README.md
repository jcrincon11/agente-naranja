# Naranja

Agente de IA local que maneja un Chrome real para hacer tareas repetitivas. Le pides la tarea por chat y ves en vivo lo que mira y lo que hace.

![Naranja registrando dos facturas en un portal de prueba](docs/naranja.webp)

*Portal de prueba con datos ficticios.*

## Qué hace

- Lee la página, llena formularios, hace clic, navega entre pestañas y comprueba el resultado.
- Trabaja con las sesiones que inicias en su Chrome; quedan guardadas en tu computador.
- Conversa en español, inglés, italiano, portugués y francés.
- Se puede detener en cualquier momento.

## Cómo funciona

```
Panel (127.0.0.1:4820)  <- WebSocket ->  Servidor Node  <- herramientas ->  Claude
  chat + vista en vivo                        |
                                        Playwright -> Chrome con perfil propio
```

- `src/browser.js`: navegador. Entrega la página a Claude como árbol de accesibilidad con referencias, no como píxeles.
- `src/agent.js`: ciclo del agente sobre la API de Claude.
- `src/plan-agent.js`: el mismo agente sobre Claude Agent SDK, con las acciones expuestas por MCP. Claude solo recibe las herramientas del navegador, sin archivos ni terminal.
- `src/risk.js`: reglas en código que detectan acciones delicadas (pagar, enviar, borrar) en cinco idiomas.
- `src/server.js` y `public/`: panel local, sin compilación ni frameworks.

## Instalación

Necesitas Windows, Node 22 o superior y Google Chrome.

1. `npm install`
2. Copia `.env.example` como `.env` y elige cómo conectar Claude:
   - con tu propia `ANTHROPIC_API_KEY`, que se paga por uso; o
   - sin clave, con tu sesión de Claude Code (`claude` y luego `/login`). Solo para uso personal en tu propio equipo, según las condiciones de Anthropic.
3. Doble clic en `iniciar.cmd`, o `npm start` y abre http://localhost:4820.
4. Pulsa **Abrir Chrome**, inicia sesión en tus plataformas y pide la tarea.

| Variable | Para qué |
| --- | --- |
| `NARANJA_PEDIR_PERMISO=1` | Pide tu visto bueno antes de enviar, pagar o borrar |
| `NARANJA_MODELO` | Modelo al usar Claude Code: `sonnet` (por defecto), `opus` o `haiku` |
| `PORT` | Puerto del panel (4820 por defecto) |

![Naranja esperando aprobación antes de enviar una factura](docs/naranja-aprobacion.webp)

## Seguridad y límites

Es un proyecto personal, no un producto endurecido.

- **Por defecto actúa sin pedir aprobación.** Actívala con `NARANJA_PEDIR_PERMISO=1`. La detección se basa en el texto de los botones y puede fallar.
- **Una página o un correo malicioso puede intentar darle instrucciones** para actuar en tus cuentas o filtrar lo que lee. El modelo tiene orden de ignorarlas, pero no es una garantía: no inicies sesión en bancos ni en tu correo principal.
- Con Claude Code no hay tope de pasos: vigila las tareas largas. Con clave de API se detiene cada 80.
- El texto y las capturas de las páginas que lee se envían a Claude. Con Claude Code, la conversación también puede quedar guardada en `~/.claude`.
- No escribe en los campos que reconoce como contraseña o código, y tapa su valor en el texto. Un campo sin identificar o una captura de pantalla sí podrían mostrarlos.
- `data/perfil` contiene tus sesiones iniciadas. No la compartas; Git ya la ignora.
- El panel solo escucha en tu computador y rechaza otras páginas web, pero no a otros programas de tu equipo. El agente puede abrir direcciones de tu red local.
- Respeta las condiciones de los sitios donde lo uses.

## Pruebas

`npm test`
