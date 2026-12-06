# REFERENCIA OFICIAL DE NOMBRES E IDENTIFICADORES — VEL 0.1

Inventario técnico completo y verificado directamente sobre el código fuente actual de **VEL 0.1**. Todo símbolo, ruta, componente, almacén y variable listado aquí existe realmente en el repositorio.

---

## 1. Carpetas y archivos reales del proyecto

### Raíz del proyecto
- `index.html`: entrada HTML de la PWA y gestor de registro/limpieza del Service Worker en preview vs producción.
- `package.json`: scripts (`dev`, `build`, `preview`, `clean`, `lint`, `relay:start`) y dependencias.
- `tsconfig.json`: configuración de TypeScript (`ES2022`, `react-jsx`, `noEmit`).
- `vite.config.ts`: configuración de Vite + React + Tailwind.
- `wrangler.jsonc`: configuración de Cloudflare Workers (`vel-core-cloudflare-01`).
- `firebase.json`: configuración de hosting auxiliar en Firebase.
- `firestore.rules`: reglas de seguridad de Cloud Firestore.
- `metadata.json`: metadatos de la app (`VEL — Sistema de Protección Criptográfica E2EE`).
- `.env.example`: plantilla oficial de variables de entorno (sin valores secretos).
- `MODIFICACIONES_VEL.md`: registro oficial de estado y modificaciones.
- `INDICE_GENERAL.md`: índice maestro de la documentación.
- Documentación organizada en carpetas raíz: `INSTRUCCIONES/`, `CONFIGURACION/`, `SERVICIOS_EXTERNOS/`, `SEGURIDAD/`, `MANTENIMIENTO/`, `DESPLIEGUE/`, `docs/`.
- Archivos históricos/auxiliares en raíz (ver Sección 11): `README.md`, `DEPLOY-NETLIFY.md`, `DEPLOY-GITHUB-NETLIFY.md`, `INFORME-INTEGRACION.txt`, `INFORME-CUATRO-ARCHIVOS.txt`, `entregable-txt/`, `vel-limpio/`, paquetes `.zip`.

### Frontend y lógica cliente (`src/`)
- `src/App.tsx`: componente raíz de pasos 1–4, panel CORE/MÓVIL, cola de envío y bandeja de Share Target.
- `src/main.tsx`: punto de montaje React.
- `src/index.css`: estilos globales con Tailwind CSS 4.
- `src/components/`: `CameraCaptureModal.tsx`, `CallRecordModal.tsx`, `ItemPreviewModal.tsx`, `PWAInstallBanner.tsx`, `SettingsModal.tsx`, `VelLogo.tsx`.
- `src/services/`: `cameraCapture.ts`, `contactsBridge.ts`, `deviceIdentityService.ts`, `firebase.ts`, `firestore.ts`, `outboundShare.ts`, `relayClient.ts`, `shareTargetBridge.ts`, `transferManager.ts`.
- `src/contracts/`: `velContracts.ts`.
- `src/crypto/`: `deviceCrypto.ts`, `fileHash.ts`.
- `src/db/`: `db.ts`, `velLocalStore.ts`.
- `src/hooks/`: `usePWAInstall.ts`.

### PWA (`public/`)
- `public/manifest.json`: manifiesto PWA instalable y declaración `share_target` (`POST /share-target`).
- `public/sw.js`: Service Worker (`vel-static-cache-v7`) y handler local de `/share-target`.
- Iconos: `public/icon.svg`, `public/pwa-192x192.png`, `public/pwa-512x512.png`, `public/pwa-maskable-512x512.png`, `public/apple-touch-icon.png`.

### Backend Cloudflare Workers (`cloudflare/` y `functions/api/`)
- `cloudflare/worker.ts`: router principal de Worker (`WORKER_API_ROUTES`, `/share-target` defensivo `405`, `ASSETS`).
- `cloudflare/shared/`: `corsBlogger.ts`, `deviceAuthService.ts`, `firebaseRest.ts`, `http.ts`, `mercadopago.ts`, `paymentRenewalService.ts`, `pricingService.ts`, `subscriptionAccess.ts`, `types.ts`, `webCrypto.ts`.
- `functions/api/`: `account.ts`, `admin-pricing.ts`, `cancel-subscription.ts`, `create-preference.ts`, `create-subscription.ts`, `device-session.ts`, `download-package.ts`, `get-pricing.ts`, `mercadopago-webhook.ts`, `pairing-confirm.ts`, `payment-webhook.ts`, `register-device.ts`, `relay-config.ts`, `revoke-device.ts`, `verify-device-token.ts`.

### Servidor Relay WebSocket (`server-vel/` y `server-vel-repo/`)
- `server-vel/relay-server.ts`, `server-vel/test-relay.ts`, `server-vel/DEPLOY.md`, `server-vel/contracts/`, `server-vel/crypto/`, `server-vel/shared/`.
- `server-vel-repo/`: paquete standalone listo para Render (`package.json`, `relay-server.ts`, `test-relay.ts`, `DEPLOY.md`, `.env.example`, `tsconfig.json`, `contracts/`, `crypto/`, `shared/`).

### Portal comercial y pruebas (`blogger/`, `test/`, `netlify/`)
- `blogger/vel-contratacion-mercadopago.html`: plantilla HTML/JS oficial para Blogger.
- `test/`: 17 suites (`test-account-integration.ts`, `test-blogger-mercadopago.ts`, `test-camera-capture.ts`, `test-cloudflare-functions.ts`, `test-commercial.ts`, `test-device-identity.ts`, `test-e2ee-encryption.ts`, `test-file-integrity-sha256.ts`, `test-integration-final.ts`, `test-offline-reconnection.ts`, `test-pairing-states-controlled.ts`, `test-relay-e2ee.ts`, `test-replace-mobile.ts`, `test-stage1-core-vault.ts`, `test-stage2-file-transfer.ts`, `test-subscription-access-control.ts`, `test-whatsapp-telephony-integration.ts`).
- `netlify/functions/`: funciones heredadas de la etapa previa en Netlify (no activas en Cloudflare).

---

## 2. Componentes React (`src/components/` y `src/hooks/`)

- `App` (`src/App.tsx`): flujo completo de instalación, selección de rol (`CORE` / `TERMINAL`), emparejamiento, panel diario, captura, recepción Share Target, telefonía y suscripción.
- `VelLogo` (`src/components/VelLogo.tsx`): isotipo oficial de VEL.
- `PWAInstallButton`, `OfflineIndicator`, `SWUpdateBanner` (`src/components/PWAInstallBanner.tsx`): controles de instalación PWA, indicador offline y actualización de Service Worker.
- `SettingsModal` (`src/components/SettingsModal.tsx`): identidad del dispositivo, vínculo comercial, generación de código para móvil nuevo, revocación/desvinculación, cambio controlado de rol y baja de cuenta.
- `ItemPreviewModal` (`src/components/ItemPreviewModal.tsx`): vista previa de notas, fotos, vídeos y archivos, descarga local y botón `COMPARTIR`.
- `CameraCaptureModal` (`src/components/CameraCaptureModal.tsx`): cámara propia en vivo (`MediaRecorder`, foto JPEG y vídeo MP4/WebM con recuperación segura).
- `CallRecordModal` (`src/components/CallRecordModal.tsx`): selector de contactos, `.vcf`, enlaces `tel:` / `wa.me` y registro voluntario de llamadas con adjuntos.
- Hooks (`src/hooks/usePWAInstall.ts`): `usePWAInstall()`, `useOnlineStatus()`.

---

## 3. Servicios, clases y funciones principales

### Servicios frontend (`src/services/`)
- **`deviceIdentityService.ts`:**
  - `loadPersistedDeviceIdentity()`, `setupNewDeviceIdentity()`, `retryPendingDeviceRegistration()`, `syncPersistedDeviceSession()`, `bindSubscriptionPassToExistingDevice()`, `executeControlledRoleChange()`, `registerCommercialAccount()`, `fetchCommercialAccountStatus()`, `bindCommercialAccountToDevice()`, `requestAccountDeactivation()`, `toIdentitySummary()`, `savePendingSubscriptionPass()`, `getPendingSubscriptionPass()`.
  - Constantes: `SUBSCRIPTION_PASS_CONFIG_KEY = 'vel_subscription_pass'`, `ACCOUNT_DELETION_CONFIRM_KEYWORD = 'ELIMINAR CUENTA'`.
- **`relayClient.ts`:**
  - Clase `VelRelayClient` (implementa `RelayClientContract`): conexión WebSocket, autenticación por desafío firmado, `PAIRING_OFFER`/`PAIRING_CLAIM`/`PAIRING_CANCEL`, envío cifrado `RELAY_DATA`, revocación y estado UI.
  - Funciones: `generateNumericPairingCode()`, `getVelConnectionDisplayStatus()`.
- **`transferManager.ts`:**
  - Clase `VelTransferManager`: coordinación de `addNote()`, `addFiles()`, reintentos, recepción fragmentada en CORE y emisión de `item_ack`.
- **`cameraCapture.ts`:**
  - Constantes: `CAMERA_HARD_LIMIT_BYTES` (`100 MB`), `CAMERA_VIDEO_SAFE_LIMIT_BYTES` (`92 MB`), `CAMERA_VIDEO_WARN_BYTES` (`80 MB`), `CAMERA_VIDEO_TIMESLICE_MS` (`1000`), `PREFERRED_VIDEO_MIME_TYPES`.
  - Funciones: `selectSupportedVideoMimeType()`, `normalizeBaseMimeType()`, `extensionForMimeType()`, `buildCameraCaptureFilename()`, `evaluateRecordingSizeBudget()`, `assembleRecoveredVideoBlob()`, `formatCameraDuration()`, `buildPhotoConstraints()`, `buildVideoConstraints()`, `stopMediaStreamTracks()`, `describeCameraError()`, `describeInterruptionReason()`.
- **`shareTargetBridge.ts`:**
  - Funciones: `inspectPendingSharedInbox()`, `commitSharedInboxBatch()`, `discardSharedInboxBatch()`, `inferMimeTypeFromFilename()`, `normalizeSharedTextAndLink()`, `describeShareErrorCode()`, `resetShareTargetBridgeLocksForTests()`.
- **`outboundShare.ts`:**
  - Constante: `OUTBOUND_SHARE_WARNING_TEXT`.
  - Funciones: `getOutboundShareCapabilities()`, `sanitizeOutboundFilename()`, `buildOutboundShareFile()`, `extractFirstShareableUrl()`, `canBrowserShareVaultItem()`, `shareVaultItemOutbound()`.
- **`contactsBridge.ts`:**
  - Funciones: `isContactPickerSupported()`, `normalizePhoneNumber()`, `buildTelUri()`, `buildWhatsAppUri()`, `pickContactsWithPicker()`, `parseVcfContacts()`, `formatCallRecordNote()`.
- **`firebase.ts`:**
  - Instancias: `app`, `auth`, `deviceApp` (`'vel-device-auth'`), `deviceAuth`.
  - Funciones: `ensureDeviceAnonymousSession()`, `getFreshDeviceAuthToken()`, `signOutDeviceAuth()`, `subscribeToDeviceAuthChanges()`, `sendPasswordlessSignInLink()`, `isIncomingPasswordlessSignInLink()`, `getPendingEmailForLink()`, `clearPendingEmailForLink()`, `completePasswordlessSignInLink()`, `logoutUser()`, `subscribeToAuthChanges()`, `getAuthErrorMessage()`.
- **`firestore.ts`:**
  - Instancia `db`; constantes `OFFICIAL_CONTRACT_URL`, `OFFICIAL_CONTRACT_VERSION`, `CURRENT_CONTRACT_VERSION`, `TECHNICAL_ACCOUNTS`.
  - Funciones: `getSubscriberDocument()`, `ensureSubscriberDocument()`, `isDraftContractVersion()`, `getContractAcceptance()`, `isTechnicalAccount()`, `recordContractAcceptance()`, `getFirestoreErrorMessage()`.

### Criptografía y base de datos local (`src/crypto/` y `src/db/`)
- **`src/crypto/deviceCrypto.ts`:** `DEVICE_ID_REGEX`, `generateRandomDeviceId()`, `isValidDeviceIdFormat()`, `computePublicKeyFingerprint()`, `computeFingerprintFromBase64Spki()`, `generateDeviceCryptoMaterial()`, `signTechnicalChallenge()`, `isPrivateKeyProtected()`, `extractPublicKeyBundle()`, `deriveSharedAesGcmKey()`, `encryptAesGcmJson()`, `decryptAesGcmJson()`, `arrayBufferToBase64()`, `base64ToUint8Array()`.
- **`src/crypto/fileHash.ts`:** clase `IncrementalSha256`, `computeSha256Hex()`, `hashBlobIncremental()`, `toExactArrayBuffer()`, `toUint8Array()`.
- **`src/db/velLocalStore.ts`:** constantes `MAX_VEL_FILE_BYTES` (`100 MB`), `VEL_CHUNK_SIZE_BYTES` (`128 KB`); clase `VelLocalStore` e instancia `velLocalStore`; utilidades `classifyFileKind()`, `formatBytesHuman()`, `generateItemId()`, `toItemSummary()`.
- **`src/db/db.ts`:** clase `VelDatabase` e instancia `velDb`; constante `VEL_DB_VERSION = 5`.

### Backend Cloudflare Workers y Relay
- **`cloudflare/shared/deviceAuthService.ts`:** `DEVICE_ID_PATTERN`, `isValidDeviceIdForRole()`, `isValidBase64Spki()`, `computeSha256FingerprintServer()`, `findForbiddenFields()`, `validateDeviceRegistrationPayload()`, `registerDeviceAtomic()`, `getAndRefreshDeviceSessionAtomic()`, `deactivateDeviceForRoleChangeAtomic()`, `bindDeviceSubscriptionAtomic()`, `confirmDevicePairingAtomic()`, `revokeDeviceAuthorizationAtomic()`, `verifyPeerCommunicationAuthorization()`, `ensureSubscriberAccountAtomic()`, `toAccountDeviceSummary()`, `deactivateAccountAndDevicesAtomic()`, `createFirestoreRestDeviceStore()`.
- **`cloudflare/shared/corsBlogger.ts`:** `OFFICIAL_BLOGGER_ORIGIN`, `OFFICIAL_CLOUDFLARE_ORIGIN`, `getAllowedBloggerOrigins()`, `isOriginAllowedForBlogger()`, `buildBloggerCorsHeaders()`.
- **`cloudflare/shared/mercadopago.ts`:** `getMpAccessToken()`, `isMpProduction()`, `createPaymentPreference()`, `verifyMpWebhookSignature()`, `DEFAULT_WEBHOOK_MAX_FUTURE_SKEW_MS`.
- **`cloudflare/shared/pricingService.ts`:** `DEFAULT_PRICING`, `PricingUnavailableError`, `isValidCurrencyCode()`, `getCurrentPricing()`, `initializePricing()`, `updatePricing()`, `getPricingHistory()`.
- **`server-vel/relay-server.ts`:** clase `VelRelayServer` (incluyendo manejo de `AUTH`, `PAIRING_OFFER`, `PAIRING_CLAIM`, `PAIRING_CANCEL`, `RELAY_DATA`, `REVOKE_PEER`, `/health`).

---

## 4. Tipos y estructuras de datos principales (`src/contracts/velContracts.ts`, `src/db/db.ts`, `cloudflare/shared/types.ts`)

- **Roles y estados:** `DeviceRole` (`'CORE' | 'TERMINAL'`), `DeviceRegistrationStatus` (`'pending_local' | 'registered' | 'paired' | 'revoked'`), `LinkStatus` (`'pending' | 'active' | 'revoked'`), `AuthorizationStatus` (`'active' | 'revoked'`), `DevicePermission`, `RelayConnectionState`, `VelItemKind` (`'note' | 'photo' | 'video' | 'file'`), `VelItemSyncStatus` (`'local_only' | 'pending' | 'sending' | 'synced' | 'error'`), `RevocationStatus`.
- **Registros locales y protocolo:** `VelVaultItemRecord`, `VelVaultItemSummary`, `VelIncomingChunkRecord`, `VelSharedInboxFile`, `VelSharedInboxRecord`, `LocalDeviceIdentityRecord`, `DeviceIdentitySummary`, `PublicDeviceKeyBundle`, `PairingSessionContract`, `RelayDataPayload`, `EncryptedRelayPayload`, `RelayDataEnvelope`, `RelayAuthPayload`, `RelayServerConfigResponse`, `SubscriptionRuntimeStatus`.
- **Registros de servidor / Firestore (`cloudflare/shared/types.ts`):** `DeviceRecord`, `DeviceLinkRecord`, `AuthorizationRecord`, `SuscriptorAdminRecord`, `SubscriberStatus`, `CommercialModality` (`'manual_30d' | 'preapproval'`), `AccountDeviceSummary`, `PagoProcesadoRecord`, `PreferenciaPagoRecord`, `PricingConfig`, `PricingHistoryEntry`, `WebhookEventRecord`, `CloudflareEnv`, `CloudflarePagesContext`.
- **Otros tipos de servicio/UI:** `SuscriptorDocument`, `AceptacionContratoDocument` (`src/services/firestore.ts`), `CameraCaptureMode`, `CameraFacingMode`, `VideoInterruptionReason`, `CapturedVelFile`, `RecordingSizeBudget` (`src/services/cameraCapture.ts`), `VelContactEntry`, `CallRecordDirection` (`'entrante' | 'saliente' | 'perdida'`), `CallRecordInput` (`src/services/contactsBridge.ts`).

---

## 5. Base de datos local IndexedDB (`VelLocalDB` v5 en `src/db/db.ts`)

- **Nombre:** `VelLocalDB` | **Versión:** `5` (`VEL_DB_VERSION = 5`)

| Constante | Nombre real del store | `keyPath` | Índices | Uso |
|---|---|---|---|---|
| `STORE_RECORDS` | `records` | `id` | — | Almacén base legado |
| `STORE_IDENTITY` | `device_identity` | `id` | — | Identidad técnica `current` y `CryptoKey` privadas no exportables |
| `STORE_CONFIG` | `device_config` | `key` | — | Preferencias locales, correo pendiente y `vel_subscription_pass` |
| `STORE_AUTHORIZATIONS` | `authorizations_cache` | `authorizationId` | — | Caché local de autorizaciones |
| `STORE_LINKS` | `links_cache` | `linkId` | — | Caché local de vinculaciones |
| `STORE_VAULT_FILES` | `vault_files` | `fileId` | `by_status`, `by_createdAt` | Metadatos de archivos de bóveda |
| `STORE_VAULT_CHUNKS` | `vault_chunks` | `chunkKey` | `by_fileId` | Bloques de archivos de bóveda |
| `STORE_ITEMS` | `vel_items` | `id` | `by_createdAt`, `by_syncStatus` | Bóveda unificada de notas, fotos, vídeos y archivos |
| `STORE_INCOMING_CHUNKS` | `vel_incoming_chunks` | `chunkKey` | `by_itemId` | Fragmentos entrantes temporales durante recepción en CORE |
| `STORE_SHARED_INBOX` | `vel_shared_inbox` | `id` | `by_receivedAt` | Bandeja local temporal (v5) para Web Share Target desde `public/sw.js` |

---

## 6. Endpoints y rutas HTTP/WebSocket

### Rutas registradas en `WORKER_API_ROUTES` (`cloudflare/worker.ts` → `functions/api/*.ts`)
1. `/api/account` (`functions/api/account.ts`)
2. `/api/admin-pricing` (`functions/api/admin-pricing.ts`)
3. `/api/cancel-subscription` (`functions/api/cancel-subscription.ts`)
4. `/api/create-preference` (`functions/api/create-preference.ts`)
5. `/api/create-subscription` (`functions/api/create-subscription.ts`)
6. `/api/device-session` (`functions/api/device-session.ts`)
7. `/api/download-package` (`functions/api/download-package.ts`)
8. `/api/get-pricing` (`functions/api/get-pricing.ts`)
9. `/api/mercadopago-webhook` (`functions/api/mercadopago-webhook.ts`)
10. `/api/pairing-confirm` (`functions/api/pairing-confirm.ts`)
11. `/api/payment-webhook` (`functions/api/payment-webhook.ts`)
12. `/api/register-device` (`functions/api/register-device.ts`)
13. `/api/relay-config` (`functions/api/relay-config.ts`)
14. `/api/revoke-device` (`functions/api/revoke-device.ts`)
15. `/api/verify-device-token` (`functions/api/verify-device-token.ts`)

### Rutas especiales de PWA y Relay
- `POST /share-target`: procesada localmente por `public/sw.js` hacia `vel_shared_inbox`. En `cloudflare/worker.ts`, cualquier `POST` directo responde `405` JSON (`SHARE_TARGET_REQUIRES_LOCAL_SW`).
- `GET /health` (en `server-vel/relay-server.ts`): estado del servidor Relay (`status: "UP"`, `firebaseAdminConfigured`).
- `wss://server-vel.onrender.com`: canal WebSocket de producción del Relay.

---

## 7. Variables de entorno oficiales (`.env.example` y `server-vel/relay-server.ts`)

- **Cloudflare Workers:** `MP_ACCESS_TOKEN` (y respaldo `MERCADOPAGO_ACCESS_TOKEN`), `MP_WEBHOOK_SECRET`, `MP_WEBHOOK_MAX_AGE_SECONDS`, `VEL_ACTIVATION_SECRET`, `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `APP_BASE_URL`, `VEL_PORTAL_RETURN_URL`, `BLOGGER_ORIGIN`, `VEL_RELAY_WSS_URL`, `VITE_VEL_RELAY_WSS_URL`.
- **Render (`server-vel`):** `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT`, `RELAY_ALLOWED_ORIGINS`, `PORT`, `RELAY_PORT`, `RENDER`, `RENDER_SERVICE_ID`.

---

## 8. Servicios externos reales identificados

- **Cloudflare Workers:** proyecto `vel-core-cloudflare-01`, origen `https://vel-core-cloudflare-01.pb927057.workers.dev`.
- **Firebase / Firestore:** proyecto `proyecto-vel`, Auth domain `proyecto-vel.firebaseapp.com`, reglas `firestore.rules`.
- **Render:** Relay WebSocket `wss://server-vel.onrender.com`, salud `https://server-vel.onrender.com/health`.
- **GitHub:** repositorio principal `pb927057-lgtm/vel-core-cloudflare-01`.
- **Blogger:** portal `https://proyecto-vel.blogspot.com` y contrato `https://proyecto-vel.blogspot.com/p/contrato-de-uso.html` (versión `1.2`).
- **Mercado Pago:** API `https://api.mercadopago.com` (Checkout Pro + Webhooks `x-signature`).
- **Netlify (estado legado/histórico):** sitios `legendary-pasca-bf280b.netlify.app` y `proyecto-vel.netlify.app` documentados en archivos históricos `DEPLOY-*.md`.

---

## 9. Textos y botones clave visibles en la interfaz

- **Roles:** `VEL CORE — Teléfono principal (en casa)`, `VEL MÓVIL — Teléfono diario (contigo)`.
- **Emparejamiento y conexión:** `Conecta tu VEL MÓVIL`, `Conecta con tu VEL CORE`, `Conectar con mi CORE`, `CONECTADO con tu VEL MÓVIL`, `CONECTADO con tu VEL CORE`, `CONECTADO al servidor · VEL CORE no está en línea`, `Conectar`.
- **Acciones en panel VEL MÓVIL:** `Cámara VEL`, `Galería`, `Archivo`, `Nueva nota`, `Llamadas`, `Compartir` / `COMPARTIR` (en `ItemPreviewModal`), `Tus copias en VEL CORE` (en CORE).
- **Ajustes y confirmación:** `⚙ Ajustes`, `Generar código para VEL MÓVIL`, `Desvincular VEL MÓVIL actual`, `Ingresar código de mi VEL CORE`, palabra de confirmación `ELIMINAR CUENTA`.

---

## 10. Verificación sobre nombres históricos (`NEXUS` y `README.md` antiguo)

- **Búsqueda verificada de `NEXUS` en el proyecto actual:** se ejecutó inspección directa sobre el código fuente activo (`src/`, `cloudflare/`, `functions/`, `server-vel/`, `blogger/`, `test/`). **No existe ninguna referencia ni identificador llamado `NEXUS` en el código fuente vigente.** Todas las clases, rutas, colecciones y servicios actuales utilizan el nombre **VEL** (`VelDatabase`, `VelLocalStore`, `VelTransferManager`, `VelRelayClient`, `VelRelayServer`, `VEL-CORE-*`, `VEL-MOV-*`, `proyecto-vel`).
- **Documentación histórica de una etapa previa (`README.md`):** el archivo `README.md` presente en la raíz describe una antigua versión nativa Android en Kotlin/Jetpack Compose/Gradle que no forma parte de los archivos fuente actuales (la aplicación real es React/TypeScript PWA + Cloudflare Workers + Render). No debe tomarse como referencia de rutas ni clases actuales.
- **Etapa histórica de Netlify (`netlify/`, `DEPLOY-NETLIFY.md`, `DEPLOY-GITHUB-NETLIFY.md`):** corresponde al alojamiento serverless anterior previo a la migración a `cloudflare/worker.ts` (`vel-core-cloudflare-01`).
