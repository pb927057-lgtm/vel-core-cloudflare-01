# SERVICIO EXTERNO — NETLIFY (ESTADO HISTÓRICO / LEGADO)

Guía aclaratoria sobre **Netlify** dentro del repositorio de **VEL 0.1**, documentando exactamente su situación real actual frente a **Cloudflare Workers**.

---

## 1. Para qué se usa en VEL (estado real verificado)

**Netlify ya NO es el entorno principal activo de despliegue ni de API en VEL 0.1.**

- Durante una etapa previa del proyecto, la PWA y los endpoints `/api/*` se ejecutaban sobre Netlify (`netlify/functions/*` con `netlify.toml`), tal como describen los documentos históricos `DEPLOY-NETLIFY.md` y `DEPLOY-GITHUB-NETLIFY.md`.
- En la arquitectura vigente actual (**VEL 0.1 sobre Cloudflare Workers**):
  - El sitio web y las 15 rutas `/api/*` se sirven desde **Cloudflare Workers** (`wrangler.jsonc`, `cloudflare/worker.ts`, `functions/api/*.ts`).
  - Los orígenes CORS oficiales y el portal de Blogger apuntan a `https://vel-core-cloudflare-01.pb927057.workers.dev` (`cloudflare/shared/corsBlogger.ts` y `blogger/vel-contratacion-mercadopago.html`).
  - Las funciones de la carpeta `netlify/functions/` permanecen en el repositorio como **artefacto heredado / de respaldo histórico**, no como la ruta activa de producción ni recibieron los últimos ajustes exclusivos del Worker (por ejemplo la ruta `/share-target` defensiva en `cloudflare/worker.ts`).

---

## 2. Cómo acceder al panel

Si aún mantienes el sitio histórico en Netlify para consulta o desactivación controlada:

1. Entra a **Netlify App** (`https://app.netlify.com/`).
2. Selecciona el sitio antiguo en el listado de *Sites*.

---

## 3. Qué proyecto o servicio corresponde exactamente

- **Sitios históricos mencionados en la documentación heredada del repositorio:**
  - `legendary-pasca-bf280b.netlify.app` (`DEPLOY-GITHUB-NETLIFY.md`)
  - `proyecto-vel.netlify.app` (ejemplo en `DEPLOY-NETLIFY.md`)
- **Archivos heredados presentes en el repositorio actual:**
  - Carpeta `netlify/functions/` (`account.ts`, `admin-pricing.ts`, `cancel-subscription.ts`, `create-preference.ts`, `create-subscription.ts`, `device-session.ts`, `download-package.ts`, `get-pricing.ts`, `mercadopago-webhook.ts`, `pairing-confirm.ts`, `payment-webhook.ts`, `register-device.ts`, `relay-config.ts`, `revoke-device.ts`, `verify-device-token.ts`, `shared/`).
  - Documentos históricos: `DEPLOY-NETLIFY.md`, `DEPLOY-GITHUB-NETLIFY.md`.

---

## 4. Qué configuraciones requiere

- **En la arquitectura vigente (Cloudflare Workers):** Netlify **no requiere ninguna configuración ni debe recibir tráfico nuevo de producción**.
- **Si por algún motivo histórico se mantuviera encendido el sitio antiguo en Netlify:**
  - Verificar que **no** tenga configurados webhooks activos duplicados de Mercado Pago apuntando a `*.netlify.app` si los pagos reales ya apuntan a Cloudflare Workers.
  - Verificar que los usuarios utilicen exclusivamente la URL vigente `https://vel-core-cloudflare-01.pb927057.workers.dev`.

---

## 5. Qué variables o secretos utiliza

En su etapa anterior, Netlify utilizaba el mismo conjunto conceptual de variables que hoy utiliza Cloudflare (`FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT`, `VEL_RELAY_WSS_URL`, `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `APP_BASE_URL`, `VEL_PORTAL_RETURN_URL`, `BLOGGER_ORIGIN`, `MP_WEBHOOK_MAX_AGE_SECONDS`), además de `AWS_LAMBDA_JS_RUNTIME`.

*Recomendación de seguridad:* si el sitio de Netlify ya fue reemplazado por completo por Cloudflare Workers, revoca o limpia las credenciales sensibles (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `FIREBASE_SERVICE_ACCOUNT`) del panel antiguo de Netlify cuando confirmes que no existe tráfico activo en él.

---

## 6. Cómo se conecta o verifica

- Para confirmar que el sistema activo ya **no** depende de Netlify:
  1. Revisar `blogger/vel-contratacion-mercadopago.html` (`DEFAULT_VEL_BASE = 'https://vel-core-cloudflare-01.pb927057.workers.dev'`).
  2. Revisar `cloudflare/shared/corsBlogger.ts` (`OFFICIAL_CLOUDFLARE_ORIGIN`).
  3. Confirmar en **Mercado Pago** y en **Firebase → Authorized domains** cuál es la URL activa en producción.

---

## 7. Cómo se actualiza la configuración

- **Regla oficial de VEL 0.1:** No publicar nuevas versiones de producción en Netlify ni usar `DEPLOY-NETLIFY.md` como guía activa. Todas las nuevas funcionalidades (como `Cámara VEL`, `Web Share Target`, `Llamadas` y defensa de `/share-target`) pertenecen al flujo **Vite + Cloudflare Workers** (`DESPLIEGUE/GUIA_DE_DESPLIEGUE_VEL.md`).
- La limpieza o archivado de `netlify/` se mantiene como tarea propuesta pendiente de autorización en `MODIFICACIONES_VEL.md`.

---

## 8. Cómo detectar y resolver errores de conexión

| Error o confusión frecuente | Causa real | Resolución |
|---|---|---|
| Cambios nuevos en VEL (por ejemplo `Cámara VEL` o `Web Share Target`) no aparecen al abrir la web | Se está abriendo la URL vieja de `*.netlify.app` en vez de `vel-core-cloudflare-01.pb927057.workers.dev` | Usar y reinstalar la PWA desde la URL activa de Cloudflare Workers. |
| Webhooks de pago fallan o llegan duplicados | Quedó una URL antigua de Netlify en Mercado Pago o en pruebas previas | Confirmar que el `notification_url` de Mercado Pago y `APP_BASE_URL` apunten a Cloudflare Workers. |
| Error `405` inesperado o falta de `SHARE_TARGET_REQUIRES_LOCAL_SW` | `netlify/functions` no incluye el router de `cloudflare/worker.ts` | No desplegar en Netlify; usar siempre `wrangler.jsonc` en Cloudflare Workers. |
