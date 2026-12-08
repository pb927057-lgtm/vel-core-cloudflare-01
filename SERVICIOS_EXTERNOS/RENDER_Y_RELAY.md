# VEL 0.1 — Render Relay retirado de la arquitectura activa

<badge>LEGADO — NO UTILIZAR PARA NUEVAS INSTALACIONES</badge>

Desde la integración del relay nativo Cloudflare y WebRTC (PR #18), Render dejó de formar parte de la arquitectura prevista para VEL.

## Arquitectura activa

- Worker y activos PWA: `cloudflare/worker.ts` y `wrangler.jsonc`.
- Coordinación de conexiones: `cloudflare/relay/VelRelayDurableObject.ts`.
- Cliente de conexión y transferencia: `src/services/relayClient.ts`.
- Los Durable Objects se distribuyen por cuenta VEL mediante un hash técnico del UID de suscripción.
- Cloudflare transporta únicamente señalización WebRTC. Rechaza el contenido con `P2P_REQUIRED`.
- Los archivos, notas y fragmentos viajan por RTCDataChannel cifrado entre CORE y MÓVIL. No se guardan ni se retransmiten en Render o Cloudflare.

La configuración de producción continúa protegida por `VEL_DURABLE_RELAY_ENABLED`. No activar esa variable hasta completar las pruebas de runtime Cloudflare y las pruebas reales entre dos teléfonos.

## Código antiguo conservado

`server-vel-repo/relay-server.ts` y `server-vel/` quedan en el repositorio como código histórico de la etapa anterior. No forman parte del nuevo flujo y no deben desplegarse para nuevas instalaciones.

Los scripts `npm run relay:start` y las instrucciones de este directorio son exclusivamente para pruebas o recuperación del relay antiguo. No configuran ni despliegan el Worker Cloudflare.

## Qué no se ha hecho

- No se ha detenido ni eliminado el servicio de Render desde su panel.
- No se han borrado variables o secretos de Render.
- No se ha cambiado la facturación ni se han contratado servicios.
- No se afirma que el Worker Cloudflare esté desplegado o habilitado en producción.

La retirada de Render aquí significa que el código y la documentación de VEL ya no lo consideran parte de la arquitectura activa; cualquier baja del servicio externo requiere una acción independiente en la cuenta de Render.
