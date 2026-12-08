# Referencia técnica de nombres — VEL 0.1

Este documento describe los nombres y rutas de la implementación actual. La aplicación activa es una PWA React/TypeScript con backend Cloudflare y transferencia directa P2P.

## 1. Arquitectura actual

- **Frontend PWA:** React, TypeScript y Vite en src/ y public/.
- **Backend/API:** Cloudflare Worker en cloudflare/worker.ts y handlers en functions/api/.
- **Señalización:** Durable Object VelRelayDurableObject, binding VEL_RELAY.
- **Transporte de contenido:** WebRTC DataChannel directo entre CORE y MÓVIL.
- **Autenticación y metadatos:** Firebase Authentication y Firestore, proyecto proyecto-vel.
- **Custodia personal:** IndexedDB local de VEL CORE.

El WebSocket de Cloudflare gestiona autenticación, presencia, pairing, señalización WebRTC y revocación. No transporta notas ni fragmentos de archivos. El Durable Object rechaza contenido con P2P_REQUIRED.

## 2. Directorios principales

- src/App.tsx: flujo principal, selección de rol, pairing, panel, cámara, notas, Share Target, llamadas voluntarias y ajustes.
- src/components/: modales, cámara, vista previa, ajustes, instalación PWA y logotipo.
- src/contracts/velContracts.ts: tipos y contratos de datos.
- src/crypto/: criptografía de dispositivo y hash de archivos.
- src/db/: IndexedDB, identidad técnica y almacenamiento local de elementos.
- src/services/: Firebase, identidad de dispositivo, relay/signaling, transferencias, cámara, contactos y Share Target.
- functions/api/: endpoints HTTP de cuenta, dispositivos, pairing, revocación, precios y pagos.
- cloudflare/worker.ts: router HTTP, assets, endpoint relay y Durable Object binding.
- cloudflare/shared/: autenticación, Firestore REST, autorización, pagos, CORS, criptografía y tipos.
- cloudflare/relay/VelRelayDurableObject.ts: señalización, presencia, pairing y revocación.
- public/: manifest PWA, iconos y Service Worker.
- test/: suites de regresión automatizadas.
- blogger/: integración de portal de contratación.
- server-vel/ y server-vel-repo/: implementación histórica del relay anterior; no forma parte del flujo activo P2P.

## 3. Servicios y clases principales

### Frontend

- App: flujo de instalación, elección CORE/MÓVIL, pairing, pantalla principal y ajustes.
- VelRelayClient: conexión WebSocket de señalización, autenticación de dispositivo, pairing, estado, WebRTC DataChannel y revocación.
- VelTransferManager: preparación de notas y archivos, envío P2P, recepción exclusiva en CORE, validación y limpieza de MÓVIL.
- VelLocalStore: persistencia local de contenido en CORE y metadatos locales.
- CameraCaptureModal: captura de fotos y vídeos.
- CallRecordModal: registro voluntario/manual de llamadas.
- SettingsModal: cuenta, estado, revocación y reemplazo de MÓVIL.

### Backend Cloudflare

- Worker: cloudflare/worker.ts.
- Durable Object: VelRelayDurableObject.
- Device auth: cloudflare/shared/deviceAuthService.ts.
- Firebase REST: cloudflare/shared/firebaseRest.ts.
- Subscription access: cloudflare/shared/subscriptionAccess.ts.
- Pricing/payment helpers: cloudflare/shared/pricingService.ts, mercadopago.ts y paymentRenewalService.ts.

## 4. Rutas HTTP principales

El Worker registra estas rutas:
- /api/account
- /api/admin-pricing
- /api/cancel-subscription
- /api/create-preference
- /api/create-subscription
- /api/device-session
- /api/download-package
- /api/get-pricing
- /api/mercadopago-webhook
- /api/pairing-confirm
- /api/payment-webhook
- /api/register-device
- /api/relay-config
- /api/revoke-device
- /api/verify-device-token

Ruta WebSocket: /api/relay.
Ruta especial Share Target: /share-target, atendida localmente por el Service Worker. El Worker rechaza POST directo a esa ruta para evitar recibir el cuerpo del contenido compartido.

## 5. Protocolo y límites actuales

- Identidad: claves ECDH/ECDSA P-256 no exportables.
- Cifrado de aplicación: AES-256-GCM.
- Transporte de contenido: WebRTC DataChannel con DTLS.
- Señalización: WebSocket seguro con Cloudflare Durable Object.
- STUN: servidores públicos configurados en src/services/relayClient.ts.
- TURN: no configurado.
- Tamaño máximo por archivo: 100 MB.
- Bloque de transferencia: 128 KB.
- Integridad: SHA-256.
- CORE persiste el contenido; MÓVIL lo mantiene temporalmente en RAM durante el envío.
- Share Target utiliza una bandeja local temporal de confirmación.

## 6. Configuración de entorno

- Firebase: FIREBASE_PROJECT_ID y secreto FIREBASE_SERVICE_ACCOUNT en el entorno privado del Worker.
- Relay: VEL_DURABLE_RELAY_ENABLED controla la habilitación del Durable Object. El relay permanece bloqueado salvo que el valor sea exactamente true.
- Pagos: credenciales privadas de Mercado Pago y secretos webhook se guardan únicamente como secretos del Worker.

No documentar ni copiar valores reales de secretos.

## 7. Pruebas y estado de publicación

GitHub Actions ejecuta auditoría de dependencias, build, dry-run Worker, TypeScript y pruebas de regresión para API, relay, P2P-only, integridad, cámara, Share Target, offline/reconnect, E2EE, pairing, suscripción y reemplazo.

Un CI verde no demuestra:
- que Cloudflare haya publicado el último commit;
- que el Durable Object esté habilitado en producción;
- que dos teléfonos reales puedan conectarse y transferir archivos;
- que VEL soporte 500 suscriptores.

La verificación final requiere Deployment confirmado, prueba física de dos teléfonos y prueba de carga.
