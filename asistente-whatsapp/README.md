# Asistente de WhatsApp de Elsa — Edificio Vicente Valdés

Responde automáticamente el WhatsApp del edificio con inteligencia artificial (Claude), usando **solo** la información de
[`src/conocimiento.md`](src/conocimiento.md). Cuando alguien quiere visitar, pide precio o pregunta por su financiamiento,
le avisa a Elsa por WhatsApp con el nombre, el número, el depto y lo que quiere.

Corre como un Cloudflare Worker (gratis) conectado a la API oficial de WhatsApp (Cloud API de Meta).

## Qué se necesita

| Qué | Dónde | Costo |
|---|---|---|
| Un chip nuevo (número sin WhatsApp activo) | Cualquier compañía, prepago | Bajo |
| Cuenta de Meta Business + app con WhatsApp | business.facebook.com y developers.facebook.com | Gratis; 1.000 respuestas/mes gratis, luego ~US$0,02 c/u en Chile |
| Clave de la API de Claude | console.anthropic.com | Pago por uso, pocos dólares al mes |
| Cuenta de Cloudflare | dash.cloudflare.com | Gratis |

## Puesta en marcha

1. **Meta**: crear la app (tipo *Business*), agregar el producto *WhatsApp*, registrar el número nuevo y generar un
   token permanente (usuario de sistema con permiso `whatsapp_business_messaging`). Anotar el *Phone Number ID* y el *App Secret*.
2. **Plantilla de aviso a Elsa**: en WhatsApp Manager crear la plantilla `aviso_interesado` (categoría *Utilidad*, idioma español)
   con el cuerpo: `Nuevo interesado en Vicente Valdés: {{1}} (+{{2}}). Depto: {{3}}. Quiere: {{4}}`
3. **Cloudflare**:
   ```bash
   npm i -g wrangler && wrangler login
   wrangler kv namespace create HISTORIAL      # copiar el id en wrangler.toml
   wrangler secret put WHATSAPP_TOKEN
   wrangler secret put PHONE_NUMBER_ID
   wrangler secret put APP_SECRET
   wrangler secret put VERIFY_TOKEN            # una palabra secreta inventada
   wrangler secret put ANTHROPIC_API_KEY
   wrangler deploy
   ```
4. **Webhook en Meta**: URL `https://asistente-vicente-valdes.<tu-subdominio>.workers.dev/webhook`, token de verificación = `VERIFY_TOKEN`,
   suscribirse al campo `messages`.
5. **Landing**: cambiar el número del botón de WhatsApp por el nuevo.

## Actualizar lo que sabe
Editar `src/conocimiento.md` y volver a ejecutar `wrangler deploy`.
