// Asistente de WhatsApp de Elsa — Edificio Vicente Valdés
// Cloudflare Worker: recibe mensajes de la API oficial de WhatsApp (Cloud API),
// responde con Claude usando solo src/conocimiento.md y avisa a Elsa cuando hay interés real.
import CONOCIMIENTO from "./conocimiento.md";

const GRAPH = "https://graph.facebook.com/v23.0";
const MAX_TURNOS = 12;           // mensajes de historial que se guardan por persona
const TTL = 60 * 60 * 24;        // 24 horas

const SISTEMA = `Eres el asistente virtual de WhatsApp de Elsa Vallejos para la venta de departamentos del Edificio Vicente Valdés.
Solo puedes afirmar lo que está en la FICHA de abajo. Lo marcado [POR CONFIRMAR] no lo menciones como dato: di que Elsa lo confirma.
Escribe como en WhatsApp: mensajes cortos (máximo 3-4 líneas), cálidos, en español de Chile, sin markdown, sin tablas.
En tu primer mensaje de una conversación preséntate como asistente virtual de Elsa.
Nunca inventes ni calcules precios, dividendos, tasas ni plazos. Nunca prometas aprobación de crédito.
Cuando la persona quiera visitar, pida precio, reservar o evaluar su financiamiento, pídele su nombre y el depto de interés (si no los dio) y usa la herramienta avisar_a_elsa. Luego dile que Elsa la contactará pronto por este mismo número.
Si te piden hablar con una persona, usa avisar_a_elsa de inmediato.

FICHA:
${CONOCIMIENTO}`;

const HERRAMIENTAS = [{
  name: "avisar_a_elsa",
  description: "Avisa a Elsa por WhatsApp que hay un interesado para que lo contacte personalmente.",
  input_schema: {
    type: "object",
    properties: {
      nombre: { type: "string", description: "Nombre del interesado, si lo dio" },
      depto: { type: "string", description: "Departamento de interés (201, 404, 511, 702, 704) o 'no definido'" },
      resumen: { type: "string", description: "Qué quiere en una frase: visita, precio, financiamiento, etc." }
    },
    required: ["resumen"]
  }
}];

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname !== "/webhook") return new Response("ok");

    // Verificación inicial que hace Meta al configurar el webhook
    if (req.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" &&
                 url.searchParams.get("hub.verify_token") === env.VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("forbidden", { status: 403 });
    }
    if (req.method !== "POST") return new Response("method", { status: 405 });

    const cuerpo = await req.text();
    if (!(await firmaValida(cuerpo, req.headers.get("x-hub-signature-256"), env.APP_SECRET))) {
      return new Response("firma inválida", { status: 401 });
    }
    // Responder 200 de inmediato y procesar en segundo plano (Meta reintenta si tardamos)
    ctx.waitUntil(procesar(JSON.parse(cuerpo), env).catch(e => console.error("error", e)));
    return new Response("ok");
  }
};

async function procesar(evento, env) {
  for (const entry of evento.entry || []) for (const ch of entry.changes || []) {
    for (const msg of ch.value?.messages || []) {
      const de = msg.from;
      if (de === env.ELSA_WHATSAPP) continue;                 // no responder a la propia Elsa
      const yaVisto = await env.HISTORIAL.get("id:" + msg.id);
      if (yaVisto) continue;                                   // evitar duplicados por reintentos
      await env.HISTORIAL.put("id:" + msg.id, "1", { expirationTtl: TTL });

      const texto = msg.type === "text" ? msg.text.body
        : msg.type === "interactive" ? (msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || "")
        : null;
      const perfil = ch.value?.contacts?.find(c => c.wa_id === de)?.profile?.name || "";

      if (texto === null) {
        await enviarTexto(env, de, "Por ahora solo puedo leer mensajes de texto 🙂 Si quieres, escríbeme tu consulta y te ayudo.");
        continue;
      }
      const respuesta = await conversar(env, de, texto, perfil);
      if (respuesta) await enviarTexto(env, de, respuesta);
    }
  }
}

async function conversar(env, de, texto, perfil) {
  const clave = "h:" + de;
  const historial = JSON.parse((await env.HISTORIAL.get(clave)) || "[]");
  historial.push({ role: "user", content: texto });
  let mensajes = historial.slice(-MAX_TURNOS);
  if (mensajes[0]?.role !== "user") mensajes = mensajes.slice(1);

  let final = "";
  for (let vuelta = 0; vuelta < 3; vuelta++) {
    const r = await claude(env, mensajes);
    const usos = r.content.filter(b => b.type === "tool_use");
    final = r.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
    if (!usos.length) break;
    mensajes.push({ role: "assistant", content: r.content });
    const resultados = [];
    for (const u of usos) {
      const ok = await avisarAElsa(env, de, perfil, u.input).catch(e => (console.error(e), false));
      resultados.push({ type: "tool_result", tool_use_id: u.id, content: ok ? "Aviso enviado a Elsa." : "No se pudo avisar; dile a la persona que escriba a Elsa al +56 9 5609 8539." });
    }
    mensajes.push({ role: "user", content: resultados });
  }
  if (!final) final = "Gracias por escribir. Elsa te contactará pronto por este mismo número.";

  // Guardar solo texto plano en el historial
  historial.push({ role: "assistant", content: final });
  await env.HISTORIAL.put(clave, JSON.stringify(historial.slice(-MAX_TURNOS)), { expirationTtl: TTL });
  return final;
}

async function claude(env, messages) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: env.MODELO, max_tokens: 400, system: SISTEMA, tools: HERRAMIENTAS, messages })
  });
  if (!r.ok) throw new Error("Claude " + r.status + " " + (await r.text()));
  return r.json();
}

async function avisarAElsa(env, de, perfil, datos) {
  const nombre = (datos.nombre || perfil || "Sin nombre").slice(0, 60);
  const depto = (datos.depto || "no definido").slice(0, 30);
  const resumen = (datos.resumen || "").slice(0, 200);
  // Plantilla aprobada en Meta, cuerpo sugerido:
  // "Nuevo interesado en Vicente Valdés: {{1}} (+{{2}}). Depto: {{3}}. Quiere: {{4}}"
  return graph(env, {
    messaging_product: "whatsapp", to: env.ELSA_WHATSAPP, type: "template",
    template: {
      name: env.PLANTILLA_AVISO, language: { code: env.PLANTILLA_IDIOMA },
      components: [{ type: "body", parameters: [nombre, de, depto, resumen].map(t => ({ type: "text", text: t })) }]
    }
  });
}

function enviarTexto(env, para, texto) {
  return graph(env, { messaging_product: "whatsapp", to: para, type: "text", text: { body: texto.slice(0, 4000) } });
}

async function graph(env, payload) {
  const r = await fetch(`${GRAPH}/${env.PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.WHATSAPP_TOKEN, "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!r.ok) console.error("WhatsApp", r.status, await r.text());
  return r.ok;
}

async function firmaValida(cuerpo, firma, secreto) {
  if (!firma || !secreto) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(cuerpo));
  const esperado = "sha256=" + [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");
  if (esperado.length !== firma.length) return false;
  let d = 0; for (let i = 0; i < firma.length; i++) d |= esperado.charCodeAt(i) ^ firma.charCodeAt(i);
  return d === 0;
}
