# Servicio externo — Firebase Authentication y Cloud Firestore

Guía vigente de Firebase en VEL 0.1. Firebase administra identidad y metadatos; no almacena el contenido personal custodiado por CORE.

## 1. Función de Firebase

Proyecto: `proyecto-vel`.

### Firebase Authentication
- Sesión comercial: acceso sin contraseña mediante enlace de correo electrónico (Email Link). El correo permanece en Firebase Authentication como credencial.
- Sesión técnica: autenticación anónima separada por instalación de teléfono (CORE o MÓVIL), utilizada para obtener tokens de identidad del dispositivo.
- El número telefónico o la SIM no autorizan el acceso a VEL.

### Cloud Firestore
Conserva metadatos técnicos y comerciales, entre ellos:
- Dispositivos, claves públicas, huellas y estado de registro.
- Vínculos entre CORE y MÓVIL, autorizaciones y revocaciones.
- Estado de suscripción, historial de aceptación del contrato y precios.
- Preferencias de pago, pagos procesados y eventos de webhook.

No debe almacenar fotos, vídeos, notas, archivos, mensajes, claves privadas ni copias del contenido transferido.

## 2. Acceso al proyecto

1. Abrir Firebase Console: https://console.firebase.google.com/.
2. Seleccionar el proyecto `proyecto-vel`.
3. Revisar Authentication y Firestore sin modificar reglas ni proveedores salvo que exista una tarea aprobada.

## 3. Archivos del repositorio

- Cliente Firebase: `src/services/firebase.ts`.
- Acceso cliente a Firestore: `src/services/firestore.ts`.
- REST/Admin desde Cloudflare: `cloudflare/shared/firebaseRest.ts`.
- Autorización de dispositivos: `cloudflare/shared/deviceAuthService.ts`.
- Precios y suscripciones: `cloudflare/shared/pricingService.ts`, `cloudflare/shared/subscriptionAccess.ts` y handlers `functions/api/*.ts`.
- Reglas: `firestore.rules`.

Los directorios `server-vel/` y `server-vel-repo/` son legado del relay anterior; no forman parte del flujo activo de VEL 0.1.

## 4. Configuración de Authentication

En Authentication → Sign-in method:
- Habilitar Anonymous para la identidad técnica de cada instalación.
- Habilitar Email/Password con Email Link (passwordless) para la cuenta comercial.

En Authentication → Settings → Authorized domains, comprobar los dominios realmente utilizados:
- `vel-core-cloudflare-01.pb927057.workers.dev`.
- `proyecto-vel.blogspot.com`.
- `proyecto-vel.firebaseapp.com`.
- Cualquier dominio personalizado que se haya aprobado para la PWA.

No agregar dominios de preview o terceros a producción sin necesidad.

## 5. Firestore y credenciales de servidor

- Las reglas publicadas deben corresponder al archivo `firestore.rules`.
- Las colecciones de dispositivos, vínculos, autorizaciones, configuración comercial, preferencias de pago y eventos administrativos deben permanecer protegidas contra escritura directa no autorizada desde el cliente.
- El Worker usa `FIREBASE_PROJECT_ID=proyecto-vel` y el secreto `FIREBASE_SERVICE_ACCOUNT` (o las variables alternativas `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`).
- La cuenta de servicio se configura únicamente en Cloudflare Workers → Settings → Variables and Secrets. Nunca subir su JSON o clave privada al repositorio.

## 6. Verificación

- La PWA debe poder iniciar una sesión técnica anónima sin `auth/operation-not-allowed` ni `auth/unauthorized-domain`.
- El acceso comercial debe completarse mediante Email Link.
- `GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/get-pricing` debe responder JSON de tarifa vigente cuando Firebase Admin y la tarifa estén configurados.
- La validación de una sesión o suscripción debe provenir del servidor, no de datos editables por el cliente.

La respuesta de `/api/get-pricing` es una comprobación de acceso a Firestore, no una prueba de transferencia P2P.

## 7. Cambios y mantenimiento

- Revisar cambios de reglas en `firestore.rules` y sus pruebas antes de publicarlos.
- Cambios de proveedores de Authentication y dominios autorizados se realizan desde Firebase Console.
- Si se rota la cuenta de servicio, actualizar el secreto en Cloudflare de forma segura. No compartir su contenido por chat ni en capturas.
- No modificar manualmente documentos de dispositivos, vínculos, suscripciones o pagos para corregir estados de la aplicación.

## 8. Límites

Firebase Email Link en el plan gratuito tiene límites de envío que deben revisarse antes de abrir una beta de cientos de suscriptores. La capacidad comercial y la carga de 500 suscriptores no se consideran validadas por la compilación o las pruebas automatizadas.

La pérdida de CORE o el borrado de sus datos locales no se recupera desde Firebase: los archivos personales no tienen respaldo remoto.
