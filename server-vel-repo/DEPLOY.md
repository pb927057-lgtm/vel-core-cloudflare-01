# VEL 0.1 — Paquete standalone del servidor Relay

Este directorio contiene la implementación del relay que ejecutan las pruebas actuales:

- Servidor: `relay-server.ts`
- Pruebas: `test-relay.ts`
- Paquete: `package.json`
- Node.js: versión 20 o superior

## Configuración Render cuando Root Directory = `server-vel-repo`

- Build Command: `npm install`
- Start Command: `npm start` (equivalente a `npm run relay:start`)
- Health Check Path: `/health`

Si Render utiliza la raíz del repositorio como Root Directory, esta guía no aplica directamente: usar `npm install` y `npm run relay:start` desde la raíz, cuyo script inicia este mismo archivo.

## Variables de entorno

| Variable | Obligatoria | Descripción |
|---|---|---|
| `FIREBASE_PROJECT_ID` | Sí | `proyecto-vel` |
| `FIREBASE_SERVICE_ACCOUNT` | Sí | Credencial JSON o Base64 de Firebase Admin SDK |
| `RELAY_ALLOWED_ORIGINS` | Según entorno | Lista separada por comas de orígenes HTTPS permitidos |
| `PORT` | En Render | Puerto inyectado por la plataforma |

No guardar credenciales reales en este directorio ni en GitHub. Las credenciales de Mercado Pago no pertenecen al proceso relay.

## Pruebas locales

Desde este directorio:

```bash
npm install
npm run build
npm test
```

## Verificación de producción

Tras un despliegue autorizado, comprobar `/health`, `/api/relay-config` desde la PWA y completar una prueba real de conexión y transferencia entre CORE y MÓVIL.

El repositorio no permite conocer la configuración efectiva del servicio Render. Confirmar en el Dashboard su Root Directory, comandos, variables, commit desplegado y política de Auto-Deploy antes de modificar o reiniciar el servicio.

La implementación heredada `server-vel/relay-server.ts` es distinta; no sustituirla ni desplegarla por confusión con este paquete.
