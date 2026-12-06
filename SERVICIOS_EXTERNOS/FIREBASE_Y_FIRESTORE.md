# SERVICIO EXTERNO — FIREBASE Y CLOUD FIRESTORE

Guía oficial de integración, configuración y diagnóstico de **Firebase Authentication** y **Cloud Firestore** en **VEL 0.1**.

---

## 1. Para qué se usa en VEL

En VEL 0.1, Firebase cumple exclusivamente funciones de **autenticación** y **control administrativo/técnico**. Nunca almacena fotos, vídeos, notas, archivos, mensajes ni claves privadas.

- **Firebase Authentication (`proyecto-vel`):**
  - **Instancia comercial (`[DEFAULT]` en `src/services/firebase.ts`):** acceso sin contraseña mediante enlace de correo electrónico (*Email Link*) para cuentas de suscriptor. El correo se mantiene en Firebase Authentication como credencial de acceso.
  - **Instancia técnica de dispositivo (`vel-device-auth` en `src/services/firebase.ts`):** autenticación anónima aislada por instalación de teléfono (`VEL CORE` o `VEL MÓVIL`) para emitir ID Tokens sin sobrescribir la sesión comercial.
- **Cloud Firestore (`proyecto-vel`, reglas en `firestore.rules`):**
  - Almacena únicamente metadatos técnicos de dispositivos (`dispositivos`), vínculos (`vinculaciones`), autorizaciones (`autorizaciones`), ficha comercial de suscripción (`suscriptores`), aceptación inmutable del contrato (`suscriptores/{uid}/historial_contratos/1.2` y `aceptaciones_contrato`), precios (`configuracion_comercial`), preferencias (`preferencias_pago`), pagos (`pagos_procesados`) y eventos webhook (`webhook_events`).
  - Los documentos de Firestore no guardan el correo del titular: `suscriptores` y `preferencias_pago` se identifican por UID y referencias de pago. El correo autenticado se entrega a Mercado Pago cuando hace falta, pero VEL no lo conserva en esos documentos.

---

## 2. Cómo acceder al panel

1. Inicia sesión en **Firebase Console** (`https://console.firebase.google.com/`) con la cuenta administradora del proyecto.
2. Selecciona el proyecto en la pantalla principal.

---

## 3. Qué proyecto o servicio corresponde exactamente

- **Project ID:** `proyecto-vel`
- **Auth Domain cliente:** `proyecto-vel.firebaseapp.com`
- **Messaging Sender ID:** `606785327115`
- **App ID web:** `1:606785327115:web:22e0f143078f6dbdd9f70e`
- **Archivos del repositorio que interactúan con este servicio:**
  - Cliente: `src/services/firebase.ts`, `src/services/firestore.ts`.
  - Servidor Cloudflare: `cloudflare/shared/firebaseRest.ts`, `cloudflare/shared/deviceAuthService.ts`, `cloudflare/shared/pricingService.ts`, `functions/api/*.ts`.
  - Servidor Relay Render: `server-vel/relay-server.ts` (mediante `firebase-admin`).
  - Reglas y hosting auxiliar: `firestore.rules`, `firebase.json`.

---

## 4. Qué configuraciones requiere

1. **Authentication → Sign-in method:**
   - Habilitar proveedor **Anonymous** (necesario para la instancia `vel-device-auth`).
   - Habilitar proveedor **Email/Password → Email link (passwordless sign-in)** (necesario para acceso sin contraseña de clientes).
2. **Authentication → Settings → Authorized domains:**
   - Deben figurar los dominios reales desde donde se abre la PWA o el portal comercial:
     - `vel-core-cloudflare-01.pb927057.workers.dev`
     - `proyecto-vel.blogspot.com`
     - `proyecto-vel.firebaseapp.com`
     - (y cualquier dominio personalizado o preview que se utilice para pruebas autorizadas).
3. **Firestore Database → Rules:**
   - Deben estar publicadas exactamente las reglas de `firestore.rules` (bloqueo de listado masivo, protección de creación comercial e inmutabilidad de contrato `1.2`, bloqueo total al cliente sobre `dispositivos`, `vinculaciones`, `autorizaciones`, `configuracion_comercial`, `preferencias_pago`, `pagos_procesados` y `webhook_events`).
4. **IAM / Cuenta de servicio:**
   - Generar una clave JSON de **Service Account** de Firebase Admin SDK (nunca subirla al repositorio) para que Cloudflare Workers y Render puedan verificar tokens y escribir colecciones restringidas.

---

## 5. Qué variables o secretos utiliza

*Nota: No incluir jamás el valor real del JSON ni de la clave privada en archivos del proyecto.*

- **Configuración pública del SDK cliente (`src/services/firebase.ts`):** `apiKey`, `authDomain`, `projectId`, `messagingSenderId`, `appId` (son identificadores públicos del proyecto cliente, protegidos por reglas de Firestore y dominios autorizados).
- **Variables privadas en Cloudflare Workers y Render:**
  - `FIREBASE_PROJECT_ID` (`proyecto-vel`)
  - `FIREBASE_SERVICE_ACCOUNT` (JSON completo o codificado en Base64 de la cuenta de servicio)
  - Opcionalmente en Cloudflare Workers si no se usa el JSON completo: `FIREBASE_CLIENT_EMAIL` y `FIREBASE_PRIVATE_KEY`.

---

## 6. Cómo se conecta o verifica

1. **Verificación de autenticación y backend en Cloudflare:**
   - `GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/get-pricing`: si devuelve JSON de tarifa (y no error `503` de credenciales faltantes), el Worker está leyendo Firestore correctamente con la cuenta de servicio.
2. **Verificación desde el Relay en Render:**
   - `GET https://server-vel.onrender.com/health`: confirmar `"status": "UP"` y `"firebaseAdminConfigured": true`.
3. **Verificación desde la PWA:**
   - Al elegir rol (`VEL CORE` o `VEL MÓVIL`), verificar que la sesión anónima técnica se inicia sin error `auth/operation-not-allowed` ni `auth/unauthorized-domain`.

---

## 7. Cómo se actualiza la configuración

- **Reglas de Firestore:**
  1. Editar `firestore.rules` localmente solo con autorización expresa y revisar permisos en `test/`.
  2. Publicar las reglas desde Firebase Console (pestaña *Firestore Database → Rules*) o mediante Firebase CLI (`firebase deploy --only firestore:rules` en un entorno autenticado).
- **Dominios autorizados o métodos de acceso:** se actualizan directamente en **Firebase Console → Authentication → Settings / Sign-in method** sin necesidad de recompilar el código.
- **Rotación de cuenta de servicio:** si se revoca la clave privada en Google Cloud / Firebase, actualizar `FIREBASE_SERVICE_ACCOUNT` tanto en **Cloudflare Workers** como en **Render**.

---

## 8. Cómo detectar y resolver errores de conexión

| Error observado | Causa probable | Resolución |
|---|---|---|
| `permission-denied` al aceptar contrato o crear ficha comercial | Faltan las reglas de `firestore.rules` en Firebase Console, se usó sesión anónima en vez de Email Link, o la cuenta es una cuenta técnica bloqueada (`TECHNICAL_ACCOUNTS`) | Verificar reglas publicadas desde `firestore.rules` y confirmar sesión no anónima ni reservada. |
| `auth/unauthorized-domain` | El dominio actual no está en **Authorized domains** de Firebase Auth | Agregar el hostname exacto (`vel-core-cloudflare-01.pb927057.workers.dev` o `proyecto-vel.blogspot.com`) en Authentication → Settings. |
| `auth/operation-not-allowed` | Proveedor **Anonymous** o **Email link** deshabilitado | Activar ambos métodos en Authentication → Sign-in method. |
| `firebaseAdminConfigured: false` en `/health` o error `503` de Firebase Admin en Cloudflare | Falta `FIREBASE_SERVICE_ACCOUNT` o tiene formato JSON/Base64 inválido | Reimportar la variable en Cloudflare Workers / Render cuidando saltos de línea `\n` en la clave privada o usando Base64 limpio. |
