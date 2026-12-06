# GUÍA TÉCNICA DE CONFIGURACIÓN — VEL 0.1

Este documento detalla la configuración técnica real de **VEL 0.1** indicando los archivos exactos del repositorio, dependencias, variables de entorno, almacenamiento local, frontend, backend y recuperación ante errores de configuración.

---

## 1. Preparación del proyecto y requisitos previos

- **Runtime requerido:** Node.js `>= 20.0.0` (recomendado Node.js 22 LTS) y `npm`.
- **Archivos de manifiesto y compilación en la raíz:**
  - `package.json`: scripts principales y dependencias de frontend, Worker y pruebas.
  - `tsconfig.json`: configuración de TypeScript (`target: ES2022`, `module: ESNext`, `jsx: react-jsx`, `noEmit: true`).
  - `vite.config.ts`: configuración de Vite para construir el SPA en `dist/`.
  - `wrangler.jsonc`: configuración de Cloudflare Workers (`vel-core-cloudflare-01`, entrypoint `./cloudflare/worker.ts`, assets `./dist`).
  - `firebase.json` y `firestore.rules`: configuración de reglas de Firestore y hosting estático auxiliar.
  - `.env.example`: plantilla oficial de variables de entorno (sin secretos reales).

---

## 2. Instalación y verificación de dependencias

En la raíz del proyecto (`package.json`), ejecutar:

```bash
npm install
```

### Dependencias principales en raíz (`package.json`)

- **Interfaz y compilación:** `react` (`^19.0.1`), `react-dom` (`^19.0.1`), `vite` (`^8.3.0`), `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `lucide-react`, `motion`, `typescript`, `tsx`, `esbuild`.
- **Servicios e integración:** `firebase` (`^13.2.0` en cliente), `firebase-admin` (`^13.10.0`), `ws` (`^8.22.0`), `dotenv`, `express`.
- *Nota sobre `@google/genai` y `express` en `package.json`:* forman parte de la plantilla base del entorno, pero los endpoints activos de producción de VEL 0.1 operan sobre `cloudflare/worker.ts` + `functions/api/*.ts` y el Relay standalone `server-vel/relay-server.ts` sin llamadas a modelos de IA.

### Dependencias del paquete independiente del Relay (`server-vel-repo/package.json`)

Cuando el servidor Relay se aloja de forma separada en Render desde `server-vel-repo/`, utiliza su propio `package.json` con:
- `firebase-admin`, `ws`, `dotenv`, `tsx` (en `dependencies`), `typescript`, `@types/node`, `@types/ws` (en `devDependencies`), y motor `node >= 20.0.0`.

---

## 3. Variables de entorno (`.env.example`)

Ningún secreto debe escribirse en `src/`, `public/`, `blogger/`, `dist/` ni confirmarse en Git. Todas las credenciales sensibles se configuran exclusivamente en los paneles de **Cloudflare Workers** y **Render**.

### A. Variables de servidor en Cloudflare Workers (`vel-core-cloudflare-01`)

| Variable | Tipo | Obligatoria | Función exacta |
|---|---|---|---|
| `MP_ACCESS_TOKEN` | Secret | Sí (pagos) | Access Token privado de vendedor en Mercado Pago (`APP_USR-...` en producción). Usado por `cloudflare/shared/mercadopago.ts`. |
| `MP_WEBHOOK_SECRET` | Secret | Sí (webhooks) | Clave secreta HMAC-SHA256 para validar el encabezado `x-signature` en `/api/payment-webhook` y `/api/mercadopago-webhook`. |
| `MP_WEBHOOK_MAX_AGE_SECONDS` | Env | Opcional | Antigüedad máxima permitida del timestamp `ts` de webhooks (por defecto `172800` = 48 horas). |
| `VEL_ACTIVATION_SECRET` | Secret | Recomendada | Clave dedicada para firmar pases temporales `vel_pass` (`cloudflare/shared/subscriptionAccess.ts`). Si falta, deriva de `MP_WEBHOOK_SECRET` o clave de servicio. |
| `FIREBASE_PROJECT_ID` | Env | Sí | Identificador del proyecto Firebase (`proyecto-vel`). |
| `FIREBASE_SERVICE_ACCOUNT` | Secret | Sí | JSON completo o Base64 de la cuenta de servicio Firebase Admin para autenticar peticiones REST de `cloudflare/shared/firebaseRest.ts`. |
| `FIREBASE_CLIENT_EMAIL` | Secret | Alternativa | Correo de cuenta de servicio si no se usa `FIREBASE_SERVICE_ACCOUNT` completo. |
| `FIREBASE_PRIVATE_KEY` | Secret | Alternativa | Clave privada PEM de cuenta de servicio si no se usa `FIREBASE_SERVICE_ACCOUNT` completo. |
| `APP_BASE_URL` | Env | Recomendada | URL base del Worker (`https://vel-core-cloudflare-01.pb927057.workers.dev`), usada para callbacks y CORS propio. |
| `VEL_PORTAL_RETURN_URL` | Env | Opcional | URL de retorno tras checkout de Mercado Pago. |
| `BLOGGER_ORIGIN` | Env | Opcional | Orígenes CORS adicionales permitidos aparte de `https://proyecto-vel.blogspot.com` (`cloudflare/shared/corsBlogger.ts`). |
| `VEL_RELAY_WSS_URL` | Env | Sí | URL pública segura del Relay (`wss://server-vel.onrender.com`), entregada por `GET /api/relay-config`. |
| `VITE_VEL_RELAY_WSS_URL` | Env | Opcional | Respaldo leído por `/api/relay-config` o en tiempo de build de Vite (`vite build`). |

### B. Variables del servidor Relay en Render (`server-vel/relay-server.ts`)

| Variable | Obligatoria | Función exacta |
|---|---|---|
| `FIREBASE_PROJECT_ID` | Sí | `proyecto-vel` |
| `FIREBASE_SERVICE_ACCOUNT` | Sí | JSON o Base64 de cuenta de servicio para `firebase-admin` (verifica tokens y lee/actualiza `dispositivos`, `vinculaciones`, `autorizaciones`, `suscriptores`). |
| `RELAY_ALLOWED_ORIGINS` | Sí en prod | Lista separada por comas de orígenes HTTPS permitidos para el handshake WebSocket (ejemplo: `https://vel-core-cloudflare-01.pb927057.workers.dev`). |
| `PORT` / `RELAY_PORT` | Automática / Opcional | Render inyecta `PORT`; si no existe, usa `RELAY_PORT` o `8080`. |

---

## 4. Configuración de base de datos local e IndexedDB (`src/db/db.ts` y `src/db/velLocalStore.ts`)

VEL almacena toda la información sensible de usuario y las claves privadas del dispositivo exclusivamente en el navegador mediante **IndexedDB**.

- **Nombre de la base:** `VelLocalDB`
- **Versión vigente:** `5` (`VEL_DB_VERSION = 5`)
- **Almacenes (`objectStores`) vigentes:**
  1. `records` (`keyPath: 'id'`) — almacén legado base.
  2. `device_identity` (`keyPath: 'id'`) — identidad técnica `current` con claves `CryptoKey` ECDH P-256 y ECDSA P-256 no exportables.
  3. `device_config` (`keyPath: 'key'`) — configuración local persistente (incluyendo correo pendiente de Email Link o `vel_subscription_pass`).
  4. `authorizations_cache` (`keyPath: 'authorizationId'`) — caché local de autorización activa.
  5. `links_cache` (`keyPath: 'linkId'`) — caché local del vínculo activo.
  6. `vault_files` (`keyPath: 'fileId'`, índices `by_status`, `by_createdAt`).
  7. `vault_chunks` (`keyPath: 'chunkKey'`, índice `by_fileId`).
  8. `vel_items` (`keyPath: 'id'`, índices `by_createdAt`, `by_syncStatus`) — bóveda unificada actual para notas, fotos, vídeos y archivos.
  9. `vel_incoming_chunks` (`keyPath: 'chunkKey'`, índice `by_itemId`) — reensamblaje temporal en CORE durante transferencias por fragmentos de `128 KB`.
  10. `vel_shared_inbox` (`keyPath: 'id'`, índice `by_receivedAt`) — introducido en la **versión 5** para recibir en local `POST /share-target` desde `public/sw.js` hasta que el usuario confirme en `src/App.tsx`.

- **Límites configurados en código:**
  - `MAX_VEL_FILE_BYTES = 100 * 1024 * 1024` (`100 MB` por archivo, `src/db/velLocalStore.ts`).
  - `VEL_CHUNK_SIZE_BYTES = 128 * 1024` (`128 KB` por fragmento sobre WebSocket).
  - `CAMERA_VIDEO_SAFE_LIMIT_BYTES = 92 * 1024 * 1024` (`92 MB` en `src/services/cameraCapture.ts`).
  - `MAX_VEL_TOTAL_SHARE_BYTES = 150 * 1024 * 1024` (`150 MB` por lote compartido en `public/sw.js` y `src/services/shareTargetBridge.ts`).

---

## 5. Configuración del frontend y PWA

1. **`index.html`:**
   - Configura título, metadatos PWA (`manifest.json`, iconos, `theme-color: #0B1220`).
   - Ejecuta el detector de entorno: **desregistra `/sw.js` y limpia caches `vel-static-cache-*` en `localhost`, `127.0.0.1`, `[::1]`, `ais-(dev|pre)-*.run.app` y `*.scf.usercontent.goog`**, registrando `/sw.js` únicamente en producción real HTTPS.
2. **`public/manifest.json`:**
   - Define `start_url: "/"`, `display: "standalone"` y el bloque `share_target` (`action: "/share-target"`, `method: "POST"`, `enctype: "multipart/form-data"`, campo de archivos `media`).
3. **`public/sw.js`:**
   - Caché estática `CACHE_NAME = 'vel-static-cache-v7'`.
   - Excluye explícitamente `/api/*`, `/share-target` y `.zip` de `CacheStorage`.
   - Intercepta `POST /share-target`, extrae título/texto/enlace/archivos, abre `VelLocalDB` v5 y escribe en `vel_shared_inbox`, redirigiendo al usuario con `303` hacia `/?share_received=1` (o error controlado).
4. **`src/services/firebase.ts`:**
   - Contiene la configuración pública del proyecto Firebase `proyecto-vel` (`apiKey`, `authDomain`, `projectId`, `messagingSenderId`, `appId` — datos públicos del SDK cliente web).
   - Mantiene dos instancias separadas: `[DEFAULT]` (suscriptor comercial por Email Link) y `vel-device-auth` (autenticación anónima técnica de dispositivo).
5. **Resolución de URL del Relay en `src/App.tsx`:**
   - Al iniciar, la app consulta `GET /api/relay-config`.
   - Si no recibe una URL válida del servidor, usa `import.meta.env.VITE_VEL_RELAY_WSS_URL` y como último respaldo de producción `wss://server-vel.onrender.com`.

---

## 6. Configuración del backend (Cloudflare Workers y Relay)

### Backend HTTP en Cloudflare Workers (`wrangler.jsonc` + `cloudflare/worker.ts`)

- `wrangler.jsonc` define:
  - `name`: `"vel-core-cloudflare-01"`
  - `main`: `"./cloudflare/worker.ts"`
  - `compatibility_date`: `"2025-05-01"`
  - `assets`: `{ "directory": "./dist", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/api/*"] }`
- `cloudflare/worker.ts` atiende exactamente:
  - Las 15 rutas registradas en `WORKER_API_ROUTES` (`/api/*`), delegando a `functions/api/*.ts`.
  - Protección defensiva en `/share-target`: si una petición `POST` llega al servidor porque el Service Worker no interceptó, responde `405` JSON (`SHARE_TARGET_REQUIRES_LOCAL_SW`) **sin leer ni almacenar el cuerpo multipart**.
  - El resto de rutas se sirven desde `env.ASSETS.fetch(request)`.

### Servidor Relay WebSocket (`server-vel/relay-server.ts`)

- Escucha HTTP (endpoint `/health`) y WebSocket (`ws`) en el mismo puerto (`PORT` / `RELAY_PORT`).
- Valida el origen del handshake contra `RELAY_ALLOWED_ORIGINS`.
- Autentica el socket exigiendo `firebaseIdToken`, `deviceId`, firma de desafío criptográfico (`signatureBase64`) y verificación en Firestore mediante `firebase-admin`.

---

## 7. Cómo se conectan todos los componentes entre sí

1. **Blogger (`proyecto-vel.blogspot.com`) → Cloudflare Worker (`/api/account`, `/api/get-pricing`, `/api/create-preference`, `/api/download-package`):** mediante `fetch` con Firebase ID Token Bearer autorizado por `cloudflare/shared/corsBlogger.ts`.
2. **Mercado Pago → Cloudflare Worker (`/api/payment-webhook`):** notificación POST firmada con `x-signature` que actualiza el documento en Firestore (`suscriptores/{uid}`).
3. **PWA (`src/`) → Cloudflare Worker (`/api/*`):** en el mismo origen (`vel-core-cloudflare-01.pb927057.workers.dev`), para registrar dispositivo, obtener sesión, confirmar emparejamiento, verificar suscripción, revocar dispositivo y consultar `/api/relay-config`.
4. **PWA (`src/services/relayClient.ts`) → Render (`wss://server-vel.onrender.com`):** túnel WebSocket persistente para intercambio de códigos de 6 dígitos (`PAIRING_*`) y paquetes cifrados `RELAY_DATA`.

---

## 8. Recuperación ante errores de configuración

| Error detectado | Archivo / Panel involucrado | Solución paso a paso |
|---|---|---|
| `/api/*` devuelve HTML del SPA en vez de JSON | `wrangler.jsonc` | Verificar que `run_worker_first: ["/api/*"]` y `main: "./cloudflare/worker.ts"` estén presentes y redesplegar con `npx wrangler deploy`. |
| Error `500` o falta de credenciales Firebase Admin en `/api/*` | Panel de Cloudflare Workers → *Variables and Secrets* | Revisar que `FIREBASE_SERVICE_ACCOUNT` (o `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) y `FIREBASE_PROJECT_ID=proyecto-vel` estén definidos correctamente sin saltos de línea rotos. |
| Error CORS desde Blogger | `cloudflare/shared/corsBlogger.ts` y variable `BLOGGER_ORIGIN` | Confirmar que el dominio de Blogger coincida con `https://proyecto-vel.blogspot.com` o agregar el dominio exacto en `BLOGGER_ORIGIN` sin barra final ni `*`. |
| WebSocket rechazado por origen en Render | `server-vel/relay-server.ts` y variable `RELAY_ALLOWED_ORIGINS` | Incluir el origen exacto HTTPS del frontend (por ejemplo `https://vel-core-cloudflare-01.pb927057.workers.dev`) en `RELAY_ALLOWED_ORIGINS`. |
| Error de versión o bloqueo de `VelLocalDB` | `src/db/db.ts` y `public/sw.js` | Verificar que no queden pestañas viejas abiertas bloqueando `onupgradeneeded` (cerrar todas las pestañas de VEL y reabrir una sola para completar la migración a `v5`). |
| Caché vieja de interfaz en navegador | `public/sw.js` e `index.html` | En producción, esperar el aviso de actualización de SW o pulsar recargar cuando aparece `SWUpdateBanner`; en desarrollo/preview verificar que la URL sea host preview donde el SW se desregistra solo. |
