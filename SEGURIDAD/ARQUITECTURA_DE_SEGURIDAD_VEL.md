# ARQUITECTURA DE SEGURIDAD — VEL 0.1

Documento técnico que explica el modelo real de seguridad de **VEL 0.1**, diferenciando de forma estricta las protecciones **ya implementadas y verificadas en código** de los límites de plataforma o elementos **previstos / pendientes**.

---

## 1. Identidad de dispositivos

### Implementado actualmente

- **Generación criptográfica local en cada navegador (`src/crypto/deviceCrypto.ts`):**
  - Al configurar un teléfono como `VEL CORE` (`CORE`) o `VEL MÓVIL` (`TERMINAL`), `generateDeviceCryptoMaterial()` genera dos pares de claves mediante Web Crypto API:
    - Par **ECDH P-256** (`deriveKey`) para negociación de clave compartida.
    - Par **ECDSA P-256 + SHA-256** (`sign` / `verify`) para firmar desafíos técnicos de sesión y autenticación.
  - Ambas claves privadas se crean con **`extractable = false`** (`isPrivateKeyProtected()`), por lo que ni la propia aplicación ni JavaScript pueden exportarlas fuera de `IndexedDB`.
- **Identificadores técnicos y huella (`src/crypto/deviceCrypto.ts`, `cloudflare/shared/deviceAuthService.ts`):**
  - Formato estricto `VEL-CORE-[A-Z0-9]{12}` o `VEL-MOV-[A-Z0-9]{12}` (`DEVICE_ID_PATTERN`).
  - Huella pública (`fingerprint`) calculada por SHA-256 sobre la clave pública SPKI en Base64.
- **Aislamiento de autenticación Firebase (`src/services/firebase.ts`):**
  - La identidad del dispositivo usa una instancia aislada (`vel-device-auth`, autenticación anónima), separada de la sesión comercial (`[DEFAULT]`, Email Link) para no mezclar ni sobrescribir UIDs.

---

## 2. Emparejamiento y autorizaciones

### Implementado actualmente

- **Emparejamiento simple en 1 paso (`src/services/relayClient.ts`, `server-vel/relay-server.ts`, `functions/api/pairing-confirm.ts`):**
  - CORE genera un código numérico aleatorio de **6 dígitos** (`generateNumericPairingCode()`) con vigencia limitada (`PAIRING_OFFER` de 5 minutos en memoria del Relay).
  - MÓVIL reclama el código (`PAIRING_CLAIM`).
  - El servidor verifica en ambos extremos: suscripción activa compartida, ausencia de campos prohibidos y consistencia de claves públicas.
  - La confirmación (`confirmDevicePairingAtomic()` en `cloudflare/shared/deviceAuthService.ts`) es **atómica** en Firestore: actualiza `dispositivos/{coreId}`, `dispositivos/{movId}` y crea los documentos `vinculaciones/{linkId}` y `autorizaciones/{authorizationId}` con permisos explícitos (`RELAY_CONNECT`, `E2EE_SESSION`, `SYNC_STATUS`, `REVOKE_PEER`).
- **Prevención de condiciones de carrera (`server-vel/relay-server.ts` y `test/test-pairing-states-controlled.ts`):**
  - Si CORE cancela, expira la oferta o genera una nueva oferta antes de completar, las reclamaciones previas son rechazadas sin dejar vínculos parciales en Firestore.

---

## 3. Cifrado y transferencias E2EE

### Implementado actualmente

- **Cifrado de extremo a extremo (`src/crypto/deviceCrypto.ts`, `src/services/relayClient.ts`):**
  - Cada par vinculado deriva una clave simétrica compartida **AES-GCM de 256 bits** (`deriveSharedAesGcmKey()`) mediante ECDH entre su clave privada local no exportable y la clave pública SPKI de su par.
  - Cada mensaje `RELAY_DATA` viaja encapsulado en `EncryptedRelayPayload` (`kind: 'e2ee'`, `v: 1`, `ivBase64` aleatorio de 12 bytes y `ciphertextBase64`).
  - Ni el Relay de Render ni Cloudflare tienen acceso a las claves privadas ni pueden descifrar el contenido.
- **Verificación de integridad binaria sin saturar memoria (`src/crypto/fileHash.ts`, `src/db/velLocalStore.ts`, `src/services/transferManager.ts`):**
  - Antes de fragmentar un archivo (hasta `100 MB`), `hashBlobIncremental()` calcula su resumen **SHA-256** por ventanas de lectura de `512 KB`.
  - La transferencia fragmenta en bloques de `128 KB` (`VEL_CHUNK_SIZE_BYTES`) y VEL CORE recalcula y verifica el SHA-256 al ensamblar el archivo recibido antes de confirmar `item_ack`.
- **Transporte sin almacenamiento intermedio (`server-vel/relay-server.ts`):**
  - El Relay solo opera sobre TLS (`wss://`), valida origen permitido (`RELAY_ALLOWED_ORIGINS`), verifica firma de desafío ECDSA (`AUTH`) y reenvía mensajes en RAM. Si CORE está desconectado responde `RECIPIENT_OFFLINE` sin guardar copias en disco ni nube.
- **Protección de la recepción desde WhatsApp / Android (`public/sw.js` + `cloudflare/worker.ts`):**
  - `POST /share-target` es interceptado localmente por `public/sw.js` y escrito directamente en `VelLocalDB` (`vel_shared_inbox`) sin tocar `CacheStorage`.
  - Si un navegador intenta enviar `POST /share-target` directamente al servidor sin Service Worker activo, `cloudflare/worker.ts` responde inmediatamente HTTP `405` (`SHARE_TARGET_REQUIRES_LOCAL_SW`) **sin leer el cuerpo de la petición**, evitando fuga accidental de archivos compartidos hacia Cloudflare.
- **Aviso explícito al compartir hacia afuera (`src/services/outboundShare.ts` + `src/components/ItemPreviewModal.tsx`):**
  - El botón `COMPARTIR` exige confirmación del usuario advirtiendo (`OUTBOUND_SHARE_WARNING_TEXT`) que el elemento saldrá del entorno cifrado E2EE de VEL al enviarse a WhatsApp u otra app.

---

## 4. Custodia local en VEL CORE y separación de roles

### Implementado actualmente

- **Almacenamiento exclusivo en el navegador del dispositivo (`src/db/db.ts`, `src/db/velLocalStore.ts`):**
  - Notas, fotos, vídeos (incluyendo los capturados por `Cámara VEL` sin pasar por `DCIM`), documentos y registros de llamadas viven en `VelLocalDB` (`IndexedDB`, almacén `vel_items`).
- **Reglas estrictas de borrado (`src/App.tsx`, `src/services/transferManager.ts`):**
  - Borrar en `VEL MÓVIL` elimina únicamente el registro local del móvil; la copia recibida en `VEL CORE` permanece intacta.
  - Borrar en `VEL CORE` elimina de forma definitiva la copia local del custodio.
- **Cámara propia aislada de galería (`src/services/cameraCapture.ts`, `src/components/CameraCaptureModal.tsx`):**
  - Las capturas de foto/vídeo se escriben en `Blob` dentro de IndexedDB sin invocar descargas automáticas ni guardarse en `DCIM`, reduciendo la exposición a copias automáticas de galería del sistema operativo.

---

## 5. Firestore y datos permitidos

### Implementado actualmente (`firestore.rules` y `cloudflare/shared/deviceAuthService.ts`)

- **Filtro activo contra contenido personal (`findForbiddenFields()`):**
  - Los endpoints de registro y vinculación rechazan payloads que contengan campos personales prohibidos (como contenido, mensajes, archivos, claves privadas, etc.).
- **Reglas de seguridad (`firestore.rules`):**
  - `dispositivos/*`, `vinculaciones/*`, `autorizaciones/*`: el cliente solo puede leer su propio documento (`allow get`) y **tiene totalmente prohibido** listar, crear, modificar o borrar (`allow list, create, update, delete: if false`). Solo el backend autenticado con cuenta de servicio escribe allí.
  - `suscriptores/{uid}`: el cliente solo puede crear su ficha inicial estricta (`estado == 'pendiente_pago'`, `plan == null`, `venceEl == null`, `fechaAlta == request.time`, usuario no anónimo) y leer su propio documento. Toda actualización comercial posterior (pagos, activación, gracia, cancelación) queda bloqueada al cliente (`allow update, delete: if false`) y reservada al servidor.
  - `suscriptores/{uid}/historial_contratos/1.2` y `aceptaciones_contrato/{uid}`: inmutables (`allow update, delete: if false`), solo versión `1.2`, URL oficial y bloqueo explícito contra `TECHNICAL_ACCOUNTS` (`soporte@vel.com`, `admin@vel.com`, `pb927057@gmail.com`).
  - Colecciones administrativas/financieras (`configuracion_comercial`, `preferencias_pago`, `pagos_procesados`, `webhook_events`): `allow read, write: if false` para cualquier cliente; acceso exclusivo desde servidor Cloudflare.

---

## 6. Protección de secretos y firmas de pago

### Implementado actualmente

- **Separación cliente vs servidor:** ningún secreto (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `VEL_ACTIVATION_SECRET`, `FIREBASE_SERVICE_ACCOUNT`) existe en `src/`, `public/`, `blogger/` ni `dist/`.
- **Validación HMAC en webhooks de Mercado Pago (`cloudflare/shared/mercadopago.ts`):**
  - `verifyMpWebhookSignature()` verifica firma HMAC-SHA256 del encabezado `x-signature` con comparación en tiempo constante (`timingSafeEqualBytes`) y ventana temporal máxima (`MP_WEBHOOK_MAX_AGE_SECONDS`).
- **Pases firmados `vel_pass` (`cloudflare/shared/subscriptionAccess.ts`):**
  - Firmados con HMAC en servidor y validados por `/api/account` o `/api/device-session`.
- **CORS sin comodín (`cloudflare/shared/corsBlogger.ts`):**
  - Nunca usa `Access-Control-Allow-Origin: *`; restringe el acceso al origen oficial de Blogger y del propio portal Cloudflare.

---

## 7. Revocación y reemplazo de dispositivos

### Implementado actualmente (`functions/api/revoke-device.ts`, `src/components/SettingsModal.tsx`)

- Desde **VEL CORE → ⚙ Ajustes**, el usuario puede revocar/desvincular su **VEL MÓVIL** o generar un nuevo código de reemplazo.
- La revocación actualiza de forma atómica `autorizaciones`, `vinculaciones` y `dispositivos` en Firestore y notifica al Relay en tiempo real si el par está en línea.
- **Garantías verificadas (`test/test-replace-mobile.ts`):**
  - El móvil revocado pierde de inmediato permiso para autenticarse o transmitir sobre el Relay.
  - Las copias guardadas en **VEL CORE** permanecen intactas y **no se reenvían automáticamente** a un móvil nuevo.
- **Baja de cuenta comercial (`DELETE /api/account`):**
  - Exige confirmación explícita (`ELIMINAR CUENTA`), cancela suscripción comercial y revoca dispositivos en Firestore preservando intactos los datos locales ya guardados en VEL CORE.

---

## 8. Recuperación, errores de conexión y aspectos previstos / límites

### Implementado en recuperación y resiliencia

- **Reconexión manual y reintento explícito:** si falla la red o CORE está desconectado, los elementos quedan en MÓVIL como `pending` o `error` en IndexedDB (`test/test-offline-reconnection.ts`) sin pérdida local.
- **Recuperación segura de grabaciones interrumpidas (`src/components/CameraCaptureModal.tsx`):** ante paso a segundo plano o errores de `MediaRecorder`, rescata únicamente fragmentos efectivamente emitidos por el navegador sin inventar bytes ni producir archivos vacíos.
- **Respaldo de entrada compartida:** si `vel_shared_inbox` falla o el usuario cancela, `discardSharedInboxBatch()` limpia los registros temporales de IndexedDB sin contaminar `vel_items`.

### Limitaciones de plataforma y elementos NO implementados (estado real)

Es fundamental distinguir lo que **no existe** o depende del navegador/sistema operativo:

1. **Sin respaldo en la nube de claves privadas ni bóveda:**
   - Si el navegador del teléfono **VEL CORE** sufre un borrado completo de datos del sitio (*Clear site data*), desinstalación destructiva o pérdida física del equipo sin copia previa del usuario, **no existe recuperación desde Firebase/Cloudflare** porque las claves `CryptoKey` no son exportables y no hay copias de datos personales en la nube.
2. **Sin bloqueo biométrico o PIN nativo propio dentro de la PWA:**
   - VEL depende de la seguridad de bloqueo del propio teléfono (huella/PIN del sistema Android/iOS). No implementa actualmente una pantalla de PIN secundaria propia dentro de la app.
3. **Sin lectura automática de llamadas del sistema ni grabación encubierta de llamadas (`MODIFICACIONES_VEL.md`):**
   - Por diseño ético, privacidad y restricciones estándar PWA, VEL no lee `CallLog` de Android ni graba audio de llamadas telefónicas en segundo plano; `Llamadas` es estrictamente voluntario.
4. **Higiene pendiente en el repositorio (ver `MODIFICACIONES_VEL.md`):**
   - Existen aún en el repositorio archivos históricos heredados (`README.md` antiguo, `netlify/`, `.zip`) y la validación física final de WhatsApp Share Target en Android HTTPS tras publicar la versión vigente sigue marcada como pendiente.
