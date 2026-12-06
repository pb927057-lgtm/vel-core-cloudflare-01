# SERVICIO EXTERNO — RENDER Y SERVIDOR RELAY

Guía oficial de integración, configuración y diagnóstico del servidor Relay WebSocket en **Render** para **VEL 0.1**.

---

## 1. Para qué se usa en VEL

Render aloja el **servidor Relay WebSocket persistente en Node.js** (`server-vel/relay-server.ts` / `server-vel-repo/relay-server.ts`).

Cloudflare Workers está orientado a peticiones HTTP efímeras, por lo que VEL utiliza Render para mantener sockets `wss://` abiertos en tiempo real entre **VEL CORE** y **VEL MÓVIL**:

- Gestiona el emparejamiento en 1 paso mediante códigos numéricos de 6 dígitos (`PAIRING_OFFER`, `PAIRING_CLAIM`, `PAIRING_CONFIRMED`).
- Autentica cada dispositivo mediante **Firebase ID Token**, firma criptográfica de desafío y validación en **Cloud Firestore**.
- Reenvía paquetes cifrados E2EE (`RELAY_DATA`) **exclusivamente en memoria RAM** de teléfono a teléfono. Nunca guarda fotos, vídeos, notas ni archivos en disco, base de datos ni nube, y notifica `RECIPIENT_OFFLINE` si CORE no está conectado.

---

## 2. Cómo acceder al panel

1. Inicia sesión en **Render Dashboard** (`https://dashboard.render.com/`).
2. Selecciona el **Web Service** correspondiente al Relay de VEL.

---

## 3. Qué proyecto o servicio corresponde exactamente

- **URL de producción WebSocket:** `wss://server-vel.onrender.com`
- **URL de salud HTTP:** `https://server-vel.onrender.com/health`
- **Archivos en el repositorio:**
  - `server-vel/relay-server.ts`, `server-vel/test-relay.ts`, `server-vel/DEPLOY.md`
  - Paquete standalone de despliegue: `server-vel-repo/` (`package.json`, `relay-server.ts`, `contracts/`, `crypto/`, `shared/`, `.env.example`, `tsconfig.json`)
- **Script de ejecución (`package.json`):**
  - En raíz: `"relay:start": "tsx server-vel/relay-server.ts"`
  - En `server-vel-repo/package.json`: `"start": "tsx relay-server.ts"` / `"relay:start": "tsx relay-server.ts"`

---

## 4. Qué configuraciones requiere

En el servicio Web de **Render**:

- **Environment / Runtime:** Node (`>= 20.0.0`)
- **Build Command:** `npm install`
- **Start Command:** `npm run relay:start` (o `npm start` si despliegas desde `server-vel-repo/`)
- **Health Check Path:** `/health`
- **Plan actual documentado en `server-vel/DEPLOY.md`:** Free Tier de Render (*nota operativa:* se suspende tras ~15 minutos sin sockets WebSocket activos; la primera conexión tras reposo tarda entre 30 y 50 segundos).

---

## 5. Qué variables o secretos utiliza

*Nunca incluir valores reales de cuentas de servicio ni tokens de Firebase en el repositorio.*

| Variable | Obligatoria | Función |
|---|---|---|
| `FIREBASE_PROJECT_ID` | Sí | `proyecto-vel` |
| `FIREBASE_SERVICE_ACCOUNT` | Sí | JSON o Base64 de cuenta de servicio Firebase Admin SDK para validar tokens y leer/actualizar `dispositivos`, `vinculaciones`, `autorizaciones` y `suscriptores`. |
| `RELAY_ALLOWED_ORIGINS` | Sí en producción | Orígenes HTTPS permitidos separados por coma (por ejemplo `https://vel-core-cloudflare-01.pb927057.workers.dev`). |
| `PORT` | Automática en Render | Inyectada por Render en tiempo de ejecución. |
| `RELAY_PORT` | Opcional (local) | Puerto de respaldo si no existe `PORT` (por defecto `8080`). |

*Nota de aislamiento:* Las credenciales de **Mercado Pago** (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`) **no deben cargarse en Render**; corresponden únicamente a Cloudflare Workers.

---

## 6. Cómo se conecta o verifica

1. **Prueba HTTP directa:**
   - Abrir `https://server-vel.onrender.com/health`.
   - Respuesta esperada: HTTP `200` JSON con `"status": "UP"` y `"firebaseAdminConfigured": true`.
2. **Prueba desde Cloudflare hacia el cliente:**
   - Verificar que `/api/relay-config` en Cloudflare devuelve `"wssUrl": "wss://server-vel.onrender.com"`.
3. **Prueba en la PWA:**
   - Abrir VEL en dos teléfonos en producción y comprobar que el estado pasa de conectando a **CONECTADO al servidor** y luego a **CONECTADO con tu VEL CORE / VEL MÓVIL**.
4. **Prueba automatizada local del protocolo Relay:**
   - En `server-vel-repo/`: `npm test` (`tsx test-relay.ts`) y pruebas en raíz `test/test-relay-e2ee.ts` / `test/test-pairing-states-controlled.ts`.

---

## 7. Cómo se actualiza la configuración

- **Variables de entorno en Render:**
  1. Ir a **Render Dashboard → Web Service → Environment**.
  2. Modificar o agregar la variable y guardar (*Save Changes*); Render reinicia el servicio automáticamente.
- **Actualización de código del Relay:**
  1. Si se edita `server-vel/relay-server.ts`, sincronizar los archivos equivalentes en `server-vel-repo/` si el repositorio conectado a Render apunta allí.
  2. Tras autorizar el cambio, disparar un nuevo deploy desde Render o mediante push al repositorio conectado.

---

## 8. Cómo detectar y resolver errores de conexión

| Síntoma | Causa probable | Resolución |
|---|---|---|
| Tarda ~30–50 segundos en conectar tras inactividad | Suspensión (*spin down*) del Free Tier de Render | Esperar a que despierte el servicio y pulsar **Conectar** si el intento inicial agotó tiempo. |
| `/health` devuelve `"firebaseAdminConfigured": false` | Falta `FIREBASE_SERVICE_ACCOUNT` o tiene formato inválido | Revisar la variable en Render → Environment y validar que `FIREBASE_PROJECT_ID=proyecto-vel`. |
| WebSocket cierra inmediatamente durante el handshake | El dominio desde donde abres VEL no figura en `RELAY_ALLOWED_ORIGINS` | Añadir el origen exacto HTTPS (`https://vel-core-cloudflare-01.pb927057.workers.dev`) en `RELAY_ALLOWED_ORIGINS`. |
| Mensaje `RECIPIENT_OFFLINE` al enviar desde MÓVIL | El Relay funciona, pero el teléfono CORE no tiene el socket abierto | Abrir VEL en el teléfono CORE hasta ver estado **CONECTADO al servidor** y reintentar el envío en MÓVIL. |
| Error `401` / rechazo de autenticación en socket | Token anónimo caducado, reloj desfasado o dispositivo revocado en Firestore | Verificar estado en `⚙ Ajustes`, refrescar sesión o volver a vincular si el móvil fue revocado. |
