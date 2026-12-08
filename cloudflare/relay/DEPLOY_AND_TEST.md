# VEL 0.1 — Despliegue y comprobación del relay Cloudflare

Este documento guía el paso desde el código integrado en `main` hasta las pruebas de funcionamiento real. No presupone que el Worker ya esté desplegado ni que la bandera de activación esté habilitada.

## Arquitectura que debe quedar publicada

- Worker y PWA: `cloudflare/worker.ts` y activos de `dist/`.
- Binding Durable Object: `VEL_RELAY`, clase `VelRelayDurableObject`.
- Migración SQLite: declarada en `wrangler.jsonc`.
- Coordinación: señalización WebRTC, presencia y revocación.
- Transferencia de contenido: RTCDataChannel cifrado directamente entre CORE y MÓVIL.
- Render y el servidor Node.js anterior ya no forman parte de la arquitectura activa.

## Antes de desplegar

1. Comprobar en Cloudflare que el Worker conectado al repositorio sea `vel-core-cloudflare-01`.
2. Confirmar que el proyecto despliega desde la rama `main`.
3. Verificar que el despliegue procesa el binding y la migración Durable Objects de `wrangler.jsonc`.
4. Confirmar que siguen presentes, en el entorno privado del Worker, las credenciales Firebase necesarias. No copiar secretos a GitHub, documentos, mensajes ni capturas.
5. Mantener `VEL_DURABLE_RELAY_ENABLED` desactivada hasta confirmar el despliegue del Worker y preparar una prueba controlada.

## Comprobaciones HTTP iniciales

Con el Worker publicado:

- `GET /api/relay-config`: mientras la bandera esté desactivada debe responder `configured: false` y `DURABLE_RELAY_NOT_READY`.
- `GET /api/relay` sin actualización WebSocket: mientras la bandera esté desactivada debe responder `503 DURABLE_RELAY_NOT_READY`.
- Una vez habilitado en un entorno de prueba, `GET /api/relay` sin WebSocket debe responder `426`, indicando que exige conexión WebSocket.
- El cliente añade el parámetro técnico `shard`, calculado como SHA-256 del UID de suscripción. El Worker distribuye por cuenta y el Durable Object verifica el hash después de autenticar el dispositivo.

No considerar estas respuestas como prueba de transferencia P2P: solo comprueban el estado HTTP y la ruta.

## Prueba controlada con dos teléfonos

Realizarla únicamente después de desplegar el Worker y habilitar la bandera en el entorno de prueba:

1. Abrir VEL CORE en el teléfono que permanecerá en casa.
2. Abrir VEL MÓVIL en el segundo teléfono, con la misma cuenta VEL y suscripción.
3. Comprobar que ambos autentican y aparecen conectados.
4. Generar el código desde CORE e ingresarlo en MÓVIL.
5. Confirmar que el emparejamiento queda persistido y ambos teléfonos muestran el vínculo.
6. Enviar primero una nota pequeña y luego un archivo de prueba.
7. Confirmar la recepción en CORE y comprobar que MÓVIL no conserva una copia persistente.
8. Repetir con CORE en Wi-Fi y MÓVIL en datos móviles.
9. Desconectar uno de los teléfonos durante una prueba y verificar que VEL informa el estado incierto y no crea una cola para envío diferido.
10. Revocar MÓVIL desde CORE y comprobar que el terminal en línea se desconecta y que, al reconectar, el dispositivo revocado es rechazado.

## Qué debe considerarse fallo

- `P2P_NOT_READY`: el canal directo todavía no está abierto; VEL no debe enviar el contenido a Cloudflare.
- `WEBRTC_UNSUPPORTED`: el navegador no ofrece WebRTC; VEL no debe usar el relay como alternativa de contenido.
- Error de autorización o shard: detener la prueba y revisar la cuenta técnica y el vínculo; no modificar Firestore manualmente.
- Si STUN no consigue una ruta directa por NAT o firewall, la transferencia falla de forma explícita. TURN no está configurado y no debe activarse sin aprobación de costes.

## Criterio para declarar lista la aplicación

No declarar VEL lista para producción ni para 500 suscriptores hasta completar:
- Prueba de runtime del Durable Object en Cloudflare.
- Prueba física de dos teléfonos en la misma red y en redes diferentes.
- Transferencia de nota y archivo, confirmación, reconexión y revocación.
- Prueba de carga representativa y revisión de costes.

El CI verde demuestra compilación y regresiones automatizadas; no sustituye estas comprobaciones reales.
