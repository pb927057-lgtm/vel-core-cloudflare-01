# Guía de despliegue — VEL 0.1

## 1. Arquitectura que se publica

El repositorio pb927057-lgtm/vel-core-cloudflare-01 contiene la PWA y el backend Cloudflare. La publicación prevista se realiza en el Worker vel-core-cloudflare-01, con assets dist/ y entrypoint cloudflare/worker.ts.

Firebase (proyecto-vel) conserva autenticación y metadatos técnicos/comerciales. El contenido personal no se publica en Firebase ni en Cloudflare: se conserva en CORE y se transfiere directamente por WebRTC DataChannel.

Los servicios y carpetas server-vel/ y server-vel-repo/ son legado del relay anterior. No se deben usar como ruta activa de transferencia.

## 2. Antes de publicar

1. Confirmar que el cambio está integrado en main.
2. Revisar que GitHub Actions haya terminado con success.
3. No publicar secretos en el repositorio.
4. Confirmar que Cloudflare está conectado al repositorio y rama correctos.
5. No habilitar VEL_DURABLE_RELAY_ENABLED durante el despliegue inicial.

## 3. Publicación desde Cloudflare

En Cloudflare Dashboard:

1. Abrir Workers & Pages.
2. Seleccionar vel-core-cloudflare-01.
3. Revisar el historial de Deployments.
4. Confirmar que el último despliegue corresponde al SHA de main que se desea publicar y que terminó correctamente.
5. En Settings → Bindings, comprobar el binding Durable Object VEL_RELAY y la migración SQLite declarada en wrangler.jsonc.
6. En Settings → Variables and Secrets, comprobar la presencia de FIREBASE_PROJECT_ID y del secreto FIREBASE_SERVICE_ACCOUNT. No abrir ni copiar el valor del secreto.

No asumir que integrar un PR en GitHub significa que Cloudflare ya publicó el cambio. Verificar el Deployment en el panel.

## 4. Comprobaciones HTTP iniciales

Con el Worker publicado y el relay aún deshabilitado:

- GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay-config: debe indicar configured: false y DURABLE_RELAY_NOT_READY.
- GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay: debe responder 503 con DURABLE_RELAY_NOT_READY.
- GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/get-pricing: comprobar que la API responde JSON según la configuración comercial existente.

Estas comprobaciones no demuestran una transferencia P2P.

## 5. Activación controlada del relay

Solo en un entorno de prueba y con autorización explícita:

1. Confirmar el Worker desplegado y el binding Durable Object.
2. Confirmar que Firebase Admin puede autenticar y consultar los metadatos necesarios.
3. Establecer VEL_DURABLE_RELAY_ENABLED=true en el entorno de prueba.
4. Volver a consultar /api/relay-config; debe entregar la URL WSS del mismo Worker.
5. Consultar /api/relay sin upgrade WebSocket; debe responder 426, indicando que requiere WebSocket.
6. Continuar con la prueba física de dos teléfonos.

No habilitar en producción hasta completar y revisar las pruebas.

## 6. Prueba física obligatoria

Seguir los pasos de cloudflare/relay/DEPLOY_AND_TEST.md:
- Emparejar CORE y MÓVIL.
- Enviar una nota.
- Enviar un archivo pequeño y comprobar su integridad.
- Probar Wi-Fi y datos móviles.
- Desconectar y reconectar.
- Revocar y reemplazar el móvil.
- Confirmar que MÓVIL no conserva copias persistentes ni envía contenido por el relay.

## 7. Criterio de finalización

No declarar VEL lista para producción hasta:
- Deployment Cloudflare verificado.
- API y Durable Object operativos.
- Prueba real con dos teléfonos completada.
- Prueba de carga representativa realizada.
- Costes y límites revisados.

La meta de 500 suscriptores no está validada por el CI ni por la compilación.
