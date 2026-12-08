# VEL 0.1 — Render y servidor Relay

Guía operativa del relay WebSocket que usa actualmente la PWA. Este documento describe el código del repositorio; **no confirma por sí solo qué configuración tiene guardada el servicio en el panel de Render**.

## Implementación que debe ejecutarse

La implementación activa para las pruebas de VEL 0.1 es:

- Archivo: `server-vel-repo/relay-server.ts`
- Paquete standalone: `server-vel-repo/package.json`
- Pruebas del protocolo: `server-vel-repo/test-relay.ts`
- Script desde la raíz del repositorio: `npm run relay:start`, definido en el `package.json` raíz y dirigido a `server-vel-repo/relay-server.ts`.

`server-vel/relay-server.ts` es una implementación heredada distinta. No debe confundirse con el relay que ejecutan el script raíz y las pruebas E2E actuales.

## Configuración de Render

Hay dos formas coherentes de configurar el servicio. La configuración que realmente está guardada en Render debe comprobarse en el Dashboard antes de cambiarla.

### Opción A — Repositorio completo como Root Directory

- Root Directory: vacío (raíz del repositorio)
- Runtime: Node.js 20 o superior
- Build Command: `npm install`
- Start Command: `npm run relay:start`
- Health Check Path: `/health`

El script raíz inicia `server-vel-repo/relay-server.ts`.

### Opción B — Subdirectorio standalone como Root Directory

- Root Directory: `server-vel-repo`
- Runtime: Node.js 20 o superior
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

En esta opción Render instala las dependencias del paquete standalone y ejecuta su `relay-server.ts`.

**No mezclar las opciones:** si Root Directory es `server-vel-repo`, no usar el script raíz `npm run relay:start`; si Root Directory está vacío, no asumir que el paquete standalone se instala como directorio raíz.

## Variables de entorno

Configurar en Render, sin incluir valores secretos en GitHub:

| Variable | Uso |
|---|---|
| `FIREBASE_PROJECT_ID` | Identificador del proyecto Firebase: `proyecto-vel` |
| `FIREBASE_SERVICE_ACCOUNT` | Credencial de servicio Firebase Admin para validar tokens y acceder a Firestore |
| `RELAY_ALLOWED_ORIGINS` | Orígenes HTTPS permitidos; incluir el origen real de la PWA |
| `PORT` | Puerto que Render inyecta automáticamente |

No cargar credenciales de Mercado Pago en el relay. Esas credenciales pertenecen al Worker de Cloudflare.

## Verificaciones después de un despliegue autorizado

1. Abrir `https://server-vel.onrender.com/health`; comprobar HTTP 200 y que Firebase Admin figure configurado.
2. Consultar `https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay-config`; debe devolver `configured: true` y la URL WSS esperada.
3. Abrir la PWA en dos teléfonos y verificar autenticación, emparejamiento y conexión.
4. Transferir un archivo de prueba y confirmar recepción en CORE.
5. Desconectar CORE y comprobar que MÓVIL informa que el destinatario no está disponible, sin almacenar ni poner en cola el contenido.

Una compilación o CI verde no sustituye estas verificaciones en el servicio desplegado ni la prueba física con dos teléfonos.

## Límites y seguridad

- El relay transporta datos cifrados en memoria; no debe persistir contenido de archivos, SDP ni candidatos ICE.
- No habilitar el relay experimental de Durable Objects ni cambiar el endpoint del cliente como parte de una actualización del relay Render.
- No modificar secretos, facturación, plan, variables, Root Directory ni desplegar producción sin autorización explícita.
- No se ha confirmado desde este repositorio si Render tiene Auto-Deploy habilitado, qué commit está activo ni qué Root Directory/Build Command/Start Command tiene configurados. Verificar esos datos en Render antes de cualquier despliegue.
