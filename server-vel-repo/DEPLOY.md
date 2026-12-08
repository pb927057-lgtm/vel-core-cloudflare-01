# Servidor Relay antiguo — archivo histórico

<badge>LEGADO — NO DESPLEGAR PARA LA ARQUITECTURA ACTUAL DE VEL</badge>

Este paquete pertenece a la etapa anterior en la que VEL utilizaba un servidor WebSocket independiente. Se conserva para consulta técnica y recuperación histórica, pero ya no es el relay previsto para VEL 0.1.

## Arquitectura que lo reemplaza

- Cloudflare Worker: `cloudflare/worker.ts`
- Durable Object: `cloudflare/relay/VelRelayDurableObject.ts`
- Cliente: `src/services/relayClient.ts`
- Documentación activa: `cloudflare/relay/README.md`

Cloudflare autentica los dispositivos y coordina la señalización WebRTC. El contenido se transmite por RTCDataChannel cifrado directamente entre VEL CORE y VEL MÓVIL. El Durable Object rechaza mensajes de contenido; no almacena archivos ni mantiene colas.

## Sobre este paquete antiguo

- `relay-server.ts`: implementación WebSocket anterior.
- `test-relay.ts`: pruebas del protocolo anterior.
- `package.json`: dependencias del servidor histórico.

No ejecutar `npm start` ni `npm run relay:start` para desplegar el relay actual. Esos comandos solo arrancan el servidor antiguo.

## Migración a Cloudflare

El Worker usa el binding `VEL_RELAY` y la migración SQLite declarados en `wrangler.jsonc`. La bandera `VEL_DURABLE_RELAY_ENABLED` permanece desactivada hasta que se completen pruebas reales de runtime y de dos teléfonos. No activar TURN, facturación ni servicios pagos sin aprobación expresa.

Conservar este directorio no significa que Render siga siendo necesario ni que su servicio externo esté activo.
