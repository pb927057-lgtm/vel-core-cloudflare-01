# SERVICIO EXTERNO — CLOUDFLARE WORKERS

Guía oficial de integración, configuración y diagnóstico de **Cloudflare Workers** en **VEL 0.1**.

---

## 1. Para qué se usa en VEL

Cloudflare Workers es el **alojamiento activo de producción del frontend PWA (`dist/`)** y el **servidor HTTP/API (`/api/*`)** de VEL 0.1:

- Sirve los activos compilados de React + PWA (`dist/` incluyendo `index.html`, `manifest.json` y `sw.js`).
- Ejecuta las **15 rutas `/api/*`** declaradas en `cloudflare/worker.ts` y `functions/api/*.ts` (registro de dispositivos, sesión, emparejamiento, revocación, verificación de token, configuración del Relay, precios, preferencias y webhooks de Mercado Pago, cuentas y paquetes).
- Rechaza de forma defensiva (`HTTP 405`) cualquier `POST /share-target` que llegue al servidor por error sin ser interceptado por el Service Worker local, evitando que archivos compartidos desde WhatsApp lleguen a Cloudflare.

---

## 2. Cómo acceder al panel

1. Entra al panel oficial de **Cloudflare Dashboard** (`https://dash.cloudflare.com/`).
2. En el menú lateral ve a **Compute (Workers) → Workers & Pages** (o **Workers & Pages**).
3. Selecciona el Worker del proyecto.

---

## 3. Qué proyecto o servicio corresponde exactamente

- **Nombre del Worker (`wrangler.jsonc`):** `vel-core-cloudflare-01`
- **Dominio de producción verificado en código (`cloudflare/shared/corsBlogger.ts`):** `https://vel-core-cloudflare-01.pb927057.workers.dev`
- **Archivo de configuración:** `wrangler.jsonc`
- **Punto de entrada del Worker:** `cloudflare/worker.ts`
- **Directorio de endpoints HTTP:** `functions/api/` (15 módulos) + utilidades compartidas en `cloudflare/shared/` (10 módulos).

---

## 4. Qué configuraciones requiere

En `wrangler.jsonc`:

- `name`: `"vel-core-cloudflare-01"`
- `main`: `"./cloudflare/worker.ts"`
- `compatibility_date`: `"2025-05-01"`
- `assets.directory`: `"./dist"` (debe existir compilado mediante `npm run build` antes de desplegar)
- `assets.binding`: `"ASSETS"`
- `assets.not_found_handling`: `"single-page-application"`
- `assets.run_worker_first`: `["/api/*"]` *(crítico: garantiza que todas las llamadas `/api/*` pasen por `cloudflare/worker.ts` antes de resolverse como SPA)*.

En el panel de **Cloudflare → `vel-core-cloudflare-01` → Settings → Variables and Secrets**:

- Configurar todas las variables de servidor y secretos descritos en el punto 5.

---

## 5. Qué variables o secretos utiliza

*Nunca guardar valores reales de secretos en el repositorio ni en `.env.example`.*

- **Secretos (`Secret`):**
  - `FIREBASE_SERVICE_ACCOUNT` (o alternativamente `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`)
  - `MP_ACCESS_TOKEN`
  - `MP_WEBHOOK_SECRET`
  - `VEL_ACTIVATION_SECRET` (opcional recomendado)
- **Variables de texto (`Environment Variable`):**
  - `FIREBASE_PROJECT_ID` (`proyecto-vel`)
  - `VEL_RELAY_WSS_URL` (`wss://server-vel.onrender.com`)
  - `APP_BASE_URL` (`https://vel-core-cloudflare-01.pb927057.workers.dev`)
  - `VEL_PORTAL_RETURN_URL` (opcional)
  - `BLOGGER_ORIGIN` (opcional si se suman orígenes extra aparte de `https://proyecto-vel.blogspot.com`)
  - `MP_WEBHOOK_MAX_AGE_SECONDS` (opcional, por defecto `172800`)
  - `VITE_VEL_RELAY_WSS_URL` (respaldo opcional)

---

## 6. Cómo se conecta o verifica

1. **Verificar configuración Relay del Worker:**
   - `GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay-config`
   - Resultado esperado: JSON con `configured: true` y `wssUrl: "wss://server-vel.onrender.com"`.
2. **Verificar conexión Worker ↔ Firestore:**
   - `GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/get-pricing`
   - Resultado esperado: JSON con tarifa vigente (no HTML del SPA).
3. **Verificar defensa de `share-target`:**
   - Un `POST /share-target` directo al Worker sin Service Worker debe responder HTTP `405` con código `SHARE_TARGET_REQUIRES_LOCAL_SW`.
4. **Verificar disponibilidad de SPA y PWA:**
   - `https://vel-core-cloudflare-01.pb927057.workers.dev/manifest.json` y `/sw.js` deben servirse con HTTP `200`.

---

## 7. Cómo se actualiza la configuración

- **Cambiar variables o secretos sin tocar código:**
  1. Ir a **Workers & Pages → `vel-core-cloudflare-01` → Settings → Variables and Secrets**.
  2. Editar la variable o secreto y guardar/desplegar la revisión en Cloudflare.
- **Actualizar código de frontend o endpoints:**
  1. Compilar localmente (`npm run build`).
  2. Ejecutar despliegue autorizado mediante Wrangler (`npx wrangler deploy`) o integración conectada con GitHub.

---

## 8. Cómo detectar y resolver errores de conexión

| Síntoma | Causa probable | Resolución |
|---|---|---|
| `/api/*` responde HTML (`index.html`) en lugar de JSON | Falta `run_worker_first: ["/api/*"]` en `wrangler.jsonc` o se subieron solo archivos estáticos sin Worker | Confirmar `wrangler.jsonc` completo y desplegar con `npx wrangler deploy`. |
| HTTP `404` `Ruta de API no encontrada` | Ruta mal escrita o ausente en `WORKER_API_ROUTES` (`cloudflare/worker.ts`) | Verificar que el endpoint esté registrado en `WORKER_API_ROUTES`. |
| Error `503` por configuración pendiente de Firebase o Mercado Pago | Falta `FIREBASE_SERVICE_ACCOUNT`, `MP_ACCESS_TOKEN` o `MP_WEBHOOK_SECRET` en Variables and Secrets | Cargar los secretos faltantes en el panel de Cloudflare Workers y volver a probar. |
| Error CORS desde Blogger | Origen de petición distinto a `OFFICIAL_BLOGGER_ORIGIN` o sin `BLOGGER_ORIGIN` configurado | Verificar `cloudflare/shared/corsBlogger.ts` y configurar `BLOGGER_ORIGIN` sin barra final. |
| Error `500` `Binding ASSETS no configurado` | Faltó el bloque `assets` en `wrangler.jsonc` o no existe `./dist` al desplegar | Ejecutar `npm run build` y asegurar `assets.binding = "ASSETS"` en `wrangler.jsonc`. |
