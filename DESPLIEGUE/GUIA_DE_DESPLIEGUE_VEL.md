# GUÍA DE DESPLIEGUE Y PUBLICACIÓN — VEL 0.1

Procedimiento completo y paso a paso para publicar **VEL 0.1** en producción respetando su arquitectura real vigente: **GitHub + Cloudflare Workers (Frontend SPA + `/api/*`) + Render (Relay WebSocket) + Firebase + Blogger**.

*Advertencia operativa:* Ningún despliegue, commit ni push debe ejecutarse sin autorización expresa del responsable del proyecto.

---

## 1. Relación entre GitHub y los entornos publicados

1. **Repositorio fuente principal (`pb927057-lgtm/vel-core-cloudflare-01`):**
   - Contiene la aplicación React/PWA (`src/`, `public/`, `index.html`), el Worker y endpoints (`cloudflare/`, `functions/api/`, `wrangler.jsonc`), las reglas (`firestore.rules`), el portal Blogger (`blogger/`) y las pruebas (`test/`).
   - Al actualizar este repositorio, se prepara la base para publicar hacia **Cloudflare Workers** (`vel-core-cloudflare-01`).
2. **Paquete del servidor Relay (`server-vel-repo/` / `server-vel/`):**
   - El servicio WebSocket en **Render** (`https://server-vel.onrender.com`) se despliega de forma independiente a partir de `server-vel-repo/` (`relay-server.ts` + `package.json`), separado del ciclo HTTP de Cloudflare Workers.
3. **Firebase y Blogger:**
   - `firestore.rules` se actualiza en Firebase Console / Firebase CLI cuando cambian reglas.
   - `blogger/vel-contratacion-mercadopago.html` se copia manualmente en la entrada/página correspondiente de Blogger solo cuando cambia la integración comercial.
4. **Nota sobre Netlify (`netlify/`, `DEPLOY-NETLIFY.md`):**
   - Netlify corresponde a una etapa histórica anterior del proyecto. **No** debe usarse para nuevos despliegues de producción.

---

## 2. Comprobaciones previas obligatorias antes de publicar

Antes de desplegar cualquier cambio, ejecutar en la raíz del proyecto:

```bash
npm install
npm run lint
npx tsc --noEmit
npm run build
for f in test/test-*.ts; do npx tsx "$f" || break; done
```

Confirmar además:
- Que no existan archivos `.env` con secretos ni credenciales dentro del código que se va a subir o compilar.
- Que `wrangler.jsonc` conserve `"main": "./cloudflare/worker.ts"`, `"directory": "./dist"` y `"run_worker_first": ["/api/*"]`.
- Que `public/sw.js` y `src/db/db.ts` coincidan en `VEL_DB_VERSION = 5`.

---

## 3. Cómo publicar el frontend y backend en Cloudflare Workers (`vel-core-cloudflare-01`)

El frontend compilado (`dist/`) y las 15 rutas `/api/*` (`cloudflare/worker.ts` + `functions/api/*.ts`) se publican conjuntamente en un único Worker: **`vel-core-cloudflare-01`**.

### Opción A — Despliegue mediante Wrangler CLI (desde terminal autorizada)

1. Compilar el paquete de producción del frontend:
   ```bash
   npm run build
   ```
   *(Genera `./dist` con `index.html`, assets JS/CSS, `manifest.json` y `sw.js`).*
2. Iniciar sesión en Cloudflare (si es la primera vez en ese equipo):
   ```bash
   npx wrangler login
   ```
3. Verificar que en **Cloudflare Dashboard → Workers & Pages → `vel-core-cloudflare-01` → Settings → Variables and Secrets** estén cargados:
   - `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT`
   - `VEL_RELAY_WSS_URL` (`wss://server-vel.onrender.com`)
   - `APP_BASE_URL` (`https://vel-core-cloudflare-01.pb927057.workers.dev`)
   - `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `VEL_ACTIVATION_SECRET` (para cobros)
4. Publicar Worker + activos estáticos `./dist`:
   ```bash
   npx wrangler deploy
   ```
   *(Wrangler lee `wrangler.jsonc`, sube `./dist` al binding `ASSETS` y publica `cloudflare/worker.ts`).*

### Opción B — Despliegue conectado desde GitHub en Cloudflare

Si Cloudflare Workers está vinculado al repositorio `pb927057-lgtm/vel-core-cloudflare-01`:
1. Subir únicamente código autorizado y limpio a la rama configurada en GitHub.
2. En la configuración de Build del Worker en Cloudflare:
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
3. Verificar en el historial de *Deployments* de Cloudflare que el build finalizó en estado verde (*Success*).

---

## 4. Cómo publicar o actualizar el servidor Relay en Render (`server-vel`)

El servidor Relay se publica únicamente cuando cambian archivos dentro de `server-vel/` o `server-vel-repo/`:

1. Asegurar que `server-vel-repo/` contenga la versión actualizada de `relay-server.ts`, `contracts/`, `crypto/`, `shared/` y `package.json`.
2. Verificar en **Render Dashboard → Web Service → Settings**:
   - **Build Command:** `npm install`
   - **Start Command:** `npm run relay:start` (o `npm start` en `server-vel-repo/`)
   - **Health Check Path:** `/health`
3. Verificar en **Environment**:
   - `FIREBASE_PROJECT_ID=proyecto-vel`
   - `FIREBASE_SERVICE_ACCOUNT` (JSON o Base64 válido)
   - `RELAY_ALLOWED_ORIGINS=https://vel-core-cloudflare-01.pb927057.workers.dev`
4. Ejecutar el despliegue en Render (*Manual Deploy → Deploy latest commit* o deploy automático por rama conectada).

---

## 5. Cómo verificar qué versión está publicada en producción

Después de publicar, realizar estas comprobaciones en orden:

1. **Worker HTTP y configuración Relay:**
   - Abrir `https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay-config`
   - Verificar respuesta HTTP `200` JSON: `{"configured":true,"wssUrl":"wss://server-vel.onrender.com",...}`.
2. **Conexión Worker → Firestore:**
   - Abrir `https://vel-core-cloudflare-01.pb927057.workers.dev/api/get-pricing`
   - Verificar respuesta JSON de tarifa vigente (nunca HTML).
3. **Defensa de Share Target:**
   - Confirmar que `manifest.json` y `sw.js` responden HTTP `200` en la raíz del Worker (`CACHE_NAME = 'vel-static-cache-v7'`).
4. **Salud del Relay en Render:**
   - Abrir `https://server-vel.onrender.com/health`
   - Verificar JSON HTTP `200` con `"status":"UP"` y `"firebaseAdminConfigured":true`.
5. **Prueba funcional mínima en dispositivos reales:**
   - En un teléfono **VEL CORE** y un teléfono **VEL MÓVIL**, confirmar que ambos pasan a estado **CONECTADO**, y si hubo cambios de PWA (como WhatsApp Share Target), probar instalación en Android Chrome y envío real desde WhatsApp.

---

## 6. Cómo actualizar y cómo volver atrás (Rollback)

### Actualización ordinaria

1. Registrar la modificación planificada en `MODIFICACIONES_VEL.md`.
2. Aplicar cambios, probar localmente (`lint`, `build`, `17 suites`) y documentar el resultado.
3. Solicitar autorización y publicar en el orden recomendado:
   - Primero reglas de Firestore o variables nuevas si el código nuevo depende de ellas.
   - Segundo Relay en Render (si hubo cambios en protocolo WebSocket).
   - Tercero Cloudflare Workers (`npm run build` + `npx wrangler deploy`).
   - Cuarto Blogger (solo si cambió `blogger/vel-contratacion-mercadopago.html`).

### Rollback (volver a una versión anterior en caso de fallo grave)

1. **En Cloudflare Workers:**
   - Ir a **Workers & Pages → `vel-core-cloudflare-01` → Deployments**.
   - Localizar la versión estable inmediata anterior y usar **Rollback to this deployment** para restaurar instantáneamente tanto `cloudflare/worker.ts` como los assets `./dist` de esa revisión.
2. **En Render (Relay):**
   - Ir a **Render Dashboard → Events / Deploys**, seleccionar el último despliegue estable y ejecutar **Rollback / Redeploy**.
3. **En GitHub / código local:**
   - Usar `git revert <commit>` sobre el commit problemático (evitando reescribir historia compartida sin coordinación) y documentar el incidente en `MODIFICACIONES_VEL.md`.
4. **Cuidado especial con `IndexedDB` (`VelLocalDB`):**
   - Un navegador que ya abrió `VelLocalDB` versión `5` **no** puede abrir retroactivamente la misma base pidiendo versión `4` (`VersionError`). Por eso nunca debe bajarse `VEL_DB_VERSION` en un rollback; cualquier ajuste debe mantener `VEL_DB_VERSION >= 5`.
