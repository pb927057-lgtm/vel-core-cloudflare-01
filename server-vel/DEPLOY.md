# VEL 0.1 — Despliegue del Servidor Relay WebSocket (`server-vel/relay-server.ts`)

## Por qué el Relay NO corre dentro de Cloudflare Workers HTTP efímeros

Un canal WebSocket persistente para conectar **VEL CORE** y **VEL MÓVIL** en tiempo real requiere un proceso **Node.js persistente** capaz de mantener sockets `wss://` abiertos y pasar datos cifrados de teléfono a teléfono en memoria RAM.

El Relay de VEL es **directo y sin nube para tus archivos**:
- Nunca almacena fotos, videos, notas ni archivos en disco, Firebase ni Render (transporte exclusivo en memoria RAM).
- Autentica cada dispositivo verificando **Firebase ID Token** y las vinculaciones y suscripciones reales en **Cloud Firestore**.
- Si el destinatario está desconectado, no guarda copias en la nube ni crea colas diferidas. MÓVIL informa `RECIPIENT_OFFLINE` y no persiste el contenido; el usuario debe volver a seleccionar o capturar el elemento cuando VEL CORE esté conectado.

---

## Opciones de alojamiento gratuitas / de bajo costo (Node.js + WebSocket WSS)

| Proveedor | Nivel gratuito / costo | Ventajas para VEL | Limitaciones a tener en cuenta |
|---|---|---|---|
| **Render (Web Service - Free Tier)** *(Recomendada para comenzar a costo cero)* | **Gratuito ($0)** | Soporta Node.js, `npm run relay:start`, TLS `wss://` automático, `/health` check y variables de entorno. | Entra en suspensión (*spin down*) tras 15 minutos sin conexiones WebSocket activas; la primera reconexión tras reposo tarda ~30–50 s. |
| **Koyeb (Free Web Service)** | **Gratuito ($0)** | TLS `wss://` nativo y despliegue directo de Node.js. | Límites mensuales de horas/RAM; puede dormir si hay inactividad prolongada según región. |
| **Fly.io (Pay-as-you-go con margen gratuito pequeño)** | Muy bajo costo / margen gratis limitado | Excelente estabilidad de sockets persistentes en regiones cercanas. | Requiere tarjeta para verificar cuenta; facturación si se excede el margen de máquina compartida. |
| **Railway (Trial / Hobby)** | Prueba inicial limitada (~USD 5 crédito) / luego USD 5/mes | Configuración inmediata con `npm run relay:start` y TLS `wss://`. | El saldo gratuito vence al agotarse o tras el período de prueba. |

---

## Variables de entorno requeridas

### A. En el servicio donde alojes el Relay (`server-vel/relay-server.ts`)

| Variable | Obligatoria | Descripción |
|---|---|---|
| `FIREBASE_PROJECT_ID` | Sí | ID del proyecto Firebase (ej. `proyecto-vel`). |
| `FIREBASE_SERVICE_ACCOUNT` | Sí | JSON completo (o en Base64) de la cuenta de servicio de Firebase Admin SDK. Permite verificar ID Tokens y consultar/actualizar `dispositivos`, `vinculaciones`, `autorizaciones` y `suscriptores` en Firestore. |
| `RELAY_ALLOWED_ORIGINS` | Recomendada | Orígenes HTTPS permitidos separados por coma (por defecto en Render admite `https://vel-core-cloudflare-01.pb927057.workers.dev`). |
| `PORT` / `RELAY_PORT` | Automática / Opcional | Render/Railway inyectan `PORT` automáticamente; si no existe, usa `RELAY_PORT` o `8080`. |

- **Comando de instalación (Build):** `npm install`
- **Comando de arranque (Start):** `npm run relay:start`
- **Health Check path:** `/health` (responde HTTP `200` con `status: "UP"` solo cuando Firebase Admin está configurado; si falta configuración responde HTTP `503` con `status: "DEGRADED"`).

### B. En Cloudflare Workers (`vel-core-cloudflare-01`)

| Variable | Obligatoria | Descripción |
|---|---|---|
| `VEL_RELAY_WSS_URL` | Sí | URL pública segura con esquema `wss://` del Relay desplegado (producción actual: `wss://server-vel.onrender.com`, sin barra final). |
| `FIREBASE_SERVICE_ACCOUNT` | Sí | Requerida por los endpoints `/api/*` del Worker (`/api/register-device`, `/api/device-session`, `/api/pairing-confirm`, `/api/revoke-device`, `/api/account`, etc.). |
| `FIREBASE_PROJECT_ID` | Sí | `proyecto-vel`. |

> Nota: La PWA consulta `GET /api/relay-config` al iniciar y utiliza `wss://server-vel.onrender.com` como URL de producción incorporada en el paquete web si el endpoint dinámico no está configurado.

---

## Prueba real con dos teléfonos (Paso a paso)

1. Despliega `server-vel/relay-server.ts` en Render con TLS (`wss://...`) y confirma que `https://server-vel.onrender.com/health` devuelva `{"status":"UP","firebaseAdminConfigured":true,...}`.
2. En Cloudflare Workers (`vel-core-cloudflare-01` → *Variables and Secrets*), configura `VEL_RELAY_WSS_URL=wss://server-vel.onrender.com`, `APP_BASE_URL=https://vel-core-cloudflare-01.pb927057.workers.dev` y `FIREBASE_SERVICE_ACCOUNT`, y despliega el Worker.
3. Verifica en Firebase Console que **Authentication > Sign-in method > Anonymous** y **Email link (passwordless)** estén habilitados, y que `vel-core-cloudflare-01.pb927057.workers.dev` esté en **Authorized domains**.
4. **Teléfono 1 (VEL CORE):** Abre la PWA desde Cloudflare Workers, sigue el Paso 1 para **instalar VEL como app en tu pantalla** y luego ábrela desde su ícono. Elige **VEL CORE**.
5. En **Teléfono 1 (CORE)** verás un **código de 6 dígitos** (válido por 5 minutos).
6. **Teléfono 2 (VEL MÓVIL):** Instala y abre VEL desde su ícono en el segundo teléfono, elige **VEL MÓVIL**, ingresa el código de **6 dígitos** del CORE y pulsa **Conectar** (requiere suscripción activa).
7. Ambos teléfonos quedan conectados de inmediato en **Un solo paso**.
8. Envía una nota, foto, video o archivo desde **VEL MÓVIL**: el contenido saliente permanece solo en memoria RAM durante el envío cifrado y se elimina de esa memoria cuando CORE confirma la recepción. La copia persistente queda únicamente en el almacenamiento local de **VEL CORE**. Si CORE no está conectado, VEL no guarda el contenido ni crea una cola; avisa al usuario para volver a seleccionarlo cuando ambos teléfonos estén conectados. El Web Share Target se mantiene deshabilitado para evitar que el Service Worker guarde archivos compartidos en IndexedDB de MÓVIL.
9. Si borras un elemento en **VEL MÓVIL** (*Borrar de este móvil*), solo se elimina de ese teléfono y se conserva la copia en **VEL CORE**. Desde el icono **⚙ Ajustes** en VEL CORE puedes cambiar o desconectar el VEL MÓVIL vinculado cuando quieras.


---

## Despliegue de reglas Firestore (obligatorio antes de la prueba real)

El archivo fuente de reglas de esta versión es `firestore.rules`, registrado en `firebase.json` y asociado al proyecto `proyecto-vel` mediante `.firebaserc`. **Que el archivo esté en GitHub y pase las comprobaciones estáticas no significa que Firebase ya lo esté aplicando.**

Antes de probar altas, contratos, dispositivos o pagos en el proyecto real, hay que publicar exactamente esas reglas en Firebase:

### Opción A — Firebase Console (sin instalar herramientas)

1. Abrir [Firebase Console](https://console.firebase.google.com/) e ingresar al proyecto **proyecto-vel**.
2. Entrar en **Firestore Database → Rules**.
3. Abrir el archivo `firestore.rules` de esta rama de GitHub y copiar su contenido completo.
4. Reemplazar el contenido del editor de reglas por ese archivo completo.
5. Revisar que las tres reglas de creación comercial/contractual exijan `email_verified == true` y que el bloque final mantenga el rechazo por defecto.
6. Pulsar **Publish** y comprobar que Firebase confirme la publicación.

No habilitar reglas generales como `allow read, write: if true`, ni abrir colecciones comerciales al cliente.

### Opción B — Firebase CLI (si ya está instalada)

Desde la raíz del repositorio, con sesión autorizada en el proyecto:

```bash
firebase deploy --only firestore:rules --project proyecto-vel
```

### Estado de esta entrega

Las reglas están preparadas y validadas estáticamente en la rama `fix/vel-activation-and-ui`, pero **no se ha confirmado su publicación en Firebase**. No declarar lista la prueba real ni fusionar a producción hasta verificar esa publicación.
