# GUÍA DE MANTENIMIENTO — VEL 0.1

Procedimientos técnicos oficiales para mantener, probar, diagnosticar, respaldar y recuperar **VEL 0.1** sin comprometer funciones existentes ni romper la compatibilidad entre frontend, PWA, Cloudflare Workers, Firestore y Relay.

---

## 1. Reglas previas obligatorias antes de mantener o tocar el proyecto

1. Consultar `MODIFICACIONES_VEL.md` (Sección A, D y F) y `docs/VEL-0.1-REFERENCIA-OFICIAL-DE-NOMBRES.md` antes de modificar cualquier archivo.
2. Respetar la regla de aislamiento: no alterar `src/db/velLocalStore.ts`, el protocolo E2EE ni la cámara propia si la tarea de mantenimiento no los afecta directamente.
3. No modificar `VEL_DB_VERSION` (`src/db/db.ts` y `public/sw.js` deben coincidir siempre en `5`) salvo migración planificada y probada.
4. No desplegar ni hacer push sin autorización expresa del responsable.

---

## 2. Cómo verificar tipos, lint, compilación y pruebas automáticas

Toda intervención de mantenimiento debe aprobar **todas** las verificaciones locales desde la raíz del proyecto (`/app/applet`):

### A. Verificación de TypeScript y lint (`package.json`)

```bash
npm run lint
npx tsc --noEmit
```

*(Nota: en `package.json`, el script `"lint"` ejecuta `tsc --noEmit` sobre el proyecto).*

### B. Verificación de compilación de producción (`dist/`)

```bash
npm run build
```

Verifica que `vite build` genere `dist/` sin errores. *(Aviso conocido: el chunk principal de JS supera `500 kB` y Vite muestra una advertencia informativa de tamaño; no bloquea el build).*

### C. Ejecución de las 17 suites automáticas (`test/*.ts`)

Todas las pruebas se ejecutan con `npx tsx`:

| Suite (`test/`) | Qué verifica exactamente |
|---|---|
| `test/test-device-identity.ts` | Identidad técnica `VEL-CORE-*` / `VEL-MOV-*`, claves `CryptoKey`, `deviceAuthService` y registro. |
| `test/test-e2ee-encryption.ts` | Derivación ECDH P-256 y cifrado/descifrado AES-GCM 256. |
| `test/test-file-integrity-sha256.ts` | Hash incremental `IncrementalSha256` y `hashBlobIncremental()`. |
| `test/test-stage1-core-vault.ts` | Apertura y migración IndexedDB `VelLocalDB` v4 → v5, preservación de almacenes y notas. |
| `test/test-stage2-file-transfer.ts` | Fragmentación de archivos en bloques de `128 KB`, límites `100 MB` y transferencia completa. |
| `test/test-camera-capture.ts` | Servicio `cameraCapture.ts`, límites 80/92/100 MB y recuperación de `CameraCaptureModal.tsx`. |
| `test/test-whatsapp-telephony-integration.ts` | `manifest.json`, `sw.js`, defensa `/share-target` en Worker, `shareTargetBridge`, `outboundShare` y `contactsBridge`. |
| `test/test-pairing-states-controlled.ts` | Máquina de estados de emparejamiento 1-paso y cancelación/expiración sin vínculos huérfanos. |
| `test/test-relay-e2ee.ts` | Protocolo WebSocket del Relay, verificación de firmas y transmisión E2EE en memoria. |
| `test/test-offline-reconnection.ts` | Estados `pending`/`error` sin pérdida local y reintentos al reconectar CORE. |
| `test/test-replace-mobile.ts` | Revocación/reemplazo de móvil desde CORE y preservación aislada de copias locales. |
| `test/test-account-integration.ts` | Endpoints `/api/account` y ciclo de alta/contrato/baja comercial. |
| `test/test-blogger-mercadopago.ts` | CORS Blogger, contrato `1.2`, preferencias Checkout Pro y webhooks. |
| `test/test-cloudflare-functions.ts` | Endpoints HTTP `/api/*` y router `cloudflare/worker.ts`. |
| `test/test-commercial.ts` | Precios dinámicos Firestore (`pricingService`), suscripciones y pases `vel_pass`. |
| `test/test-subscription-access-control.ts` | Bloqueo de acceso por vencimiento, período de gracia y reactivación. |
| `test/test-integration-final.ts` | Flujo integrado integral extremo a extremo de VEL 0.1. |

Ejemplo de ejecución secuencial de todas las suites:

```bash
for f in test/test-*.ts; do echo "=== $f ==="; npx tsx "$f" || break; done
```

Adicionalmente, para el paquete standalone del Relay en `server-vel-repo/`:

```bash
npx tsx server-vel/test-relay.ts
```

---

## 3. Cómo actualizar dependencias de forma segura

1. **Auditar qué paquete requiere actualización** (`package.json` en raíz y `server-vel-repo/package.json` si aplica al Relay).
2. **Mantener compatibilidad clave:**
   - Verificar que `firebase` (cliente) y `firebase-admin` (Relay) sigan siendo compatibles con Node.js `>= 20.0.0`.
   - Verificar que `cloudflare/worker.ts` y `cloudflare/shared/*` **no** importen paquetes exclusivos de Node.js que no soporta Cloudflare Workers (por eso Cloudflare usa `cloudflare/shared/firebaseRest.ts` y Web Crypto en lugar de `firebase-admin`).
3. **Instalar con cuidado y validar:**
   - Ejecutar `npm install <paquete>` únicamente cuando sea necesario.
   - Ejecutar de inmediato `npm run lint`, `npx tsc --noEmit`, `npm run build` y las **17 suites** de `test/*.ts`.
   - Documentar el cambio en `MODIFICACIONES_VEL.md`.

---

## 4. Cómo diagnosticar errores por capa

1. **Capa UI / PWA (`src/` + `public/sw.js`):**
   - Abrir DevTools del navegador → pestañas **Console**, **Application → Service Workers**, **Application → IndexedDB (`VelLocalDB`)**.
   - Comprobar si está en host preview (`ais-*.run.app` o `localhost`), donde `index.html` desregistra intencionalmente el Service Worker.
   - Comprobar versión `5` y existencia de los 10 almacenes en `VelLocalDB`.
2. **Capa API / Cloudflare Workers (`cloudflare/worker.ts` + `functions/api/*`):**
   - Probar `GET /api/relay-config` y `GET /api/get-pricing` directamente en navegador o `curl`.
   - Revisar en Cloudflare Dashboard → **Workers & Pages → `vel-core-cloudflare-01` → Logs (Real-time logs)** si ocurre error `500` o `503`.
3. **Capa Relay WebSocket (`server-vel/relay-server.ts`):**
   - Probar `GET https://server-vel.onrender.com/health`.
   - Revisar en Render Dashboard → **Logs** errores de `FIREBASE_SERVICE_ACCOUNT`, `RELAY_ALLOWED_ORIGINS` o `RECIPIENT_OFFLINE`.
4. **Capa Firebase / Firestore (`firestore.rules`):**
   - Verificar que las reglas publicadas en Firebase Console coincidan línea por línea con `firestore.rules`.
   - Revisar en Firebase Authentication que **Anonymous** y **Email link** estén activos y que los dominios autorizados estén completos.

---

## 5. Copias de seguridad (qué respaldar y dónde)

### A. Respaldo del código y configuración del proyecto (sin secretos)

- Mantener respaldo versionado en GitHub (`pb927057-lgtm/vel-core-cloudflare-01`) o copia local de los archivos fuente (`src/`, `public/`, `cloudflare/`, `functions/`, `server-vel/`, `server-vel-repo/`, `blogger/`, `test/`, archivos raíz de config y documentación).
- **Respaldo de secretos operativos fuera del código:** guardar las copias de `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `VEL_ACTIVATION_SECRET` y el JSON de la cuenta de servicio de Firebase únicamente en un gestor de contraseñas seguro o bóveda offline cifrada del administrador, **nunca en GitHub ni en `.txt` dentro del proyecto**.

### B. Respaldo de datos personales del usuario en VEL CORE

- Dado que VEL CORE custodia las copias localmente en `IndexedDB` y no las sube a la nube, los usuarios que deseen respaldo externo de elementos críticos deben descargar o exportar periódicamente sus archivos importantes desde `ItemPreviewModal` hacia un medio de almacenamiento físico confiable.

---

## 6. Procedimiento de recuperación tras fallos

| Escenario de fallo | Procedimiento de recuperación |
|---|---|
| **Fallo tras una modificación de código** | Revisar `MODIFICACIONES_VEL.md`, revertir únicamente los archivos modificados en la intervención fallida y validar con `npm run lint`, `npm run build` y las 17 suites `test/*.ts`. |
| **Desincronización del Service Worker en clientes** | Confirmar `CACHE_NAME` actualizado en `public/sw.js` y verificar que no se cacheen rutas `/api/*`, `/share-target` ni `.zip`. En el teléfono afectado, cerrar todas las pestañas de VEL y recargar para activar el nuevo Worker (`SKIP_WAITING`). |
| **Caída o suspensión del Relay en Render** | Comprobar `https://server-vel.onrender.com/health`. Si estuvo dormido (Free Tier), aguardar 30–50 s o hacer *Manual Deploy / Restart* desde Render Dashboard. |
| **Pérdida accidental de un secreto en Cloudflare o Render** | Reemitir el secreto en el panel origen (Mercado Pago o IAM de Firebase), cargarlo nuevamente en Variables/Secrets de Cloudflare y/o Render y verificar `/api/get-pricing` + `/health`. |
| **Bloqueo de IndexedDB al abrir la app** | Cerrar todas las pestañas o instancias abiertas de la PWA de VEL en ese teléfono y volver a abrir una sola ventana para completar el acceso o actualización de versión `5`. |
