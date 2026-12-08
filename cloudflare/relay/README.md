# VEL — Relay nativo Cloudflare y transferencia P2P

## Responsabilidades

- Cloudflare Worker recibe la conexión WebSocket y la deriva al Durable Object de la cuenta.
- El identificador de distribución es SHA-256 del `subscriptionUid`; el valor original no se envía en la URL.
- El Durable Object vuelve a calcular el hash después de autenticar el dispositivo y rechaza cualquier discrepancia.
- El Durable Object mantiene presencia y reenvía exclusivamente señalización WebRTC (SDP offer/answer e ICE).
- El contenido de archivos, notas y fragmentos no se retransmite ni se almacena en Cloudflare. El mensaje heredado `RELAY_DATA` se rechaza con `P2P_REQUIRED`.
- Los dos teléfonos negocian un RTCDataChannel ordenado. El contenido mantiene el cifrado AES-256-GCM de VEL y además viaja por DTLS de WebRTC.
- El receptor confirma cada paquete por el canal P2P; el emisor no continúa si no recibe confirmación.

## Distribución y consumo

- Hay un Durable Object por cuenta VEL, no un objeto global compartido por todos los suscriptores.
- Los mensajes estáticos `PING`/`PONG` usan la respuesta automática de WebSocket de Cloudflare para evitar despertar el Durable Object por cada heartbeat.
- La señalización es efímera: no se guarda SDP, ICE ni una cola de mensajes. Si el otro teléfono no está conectado, se informa el fallo y el usuario debe reintentar.
- La distribución por cuenta evita que todos los pares compartan un único objeto caliente. No sustituye una prueba de carga: el objetivo de 500 suscriptores debe validarse con métricas reales antes de abrir la beta.

## Conectividad

- Se configura STUN público para intentar conexión directa entre redes.
- Algunas redes móviles, NAT simétricos o firewalls pueden impedir la conexión directa. En ese caso VEL falla de forma explícita y no envía el contenido a Cloudflare.
- TURN no está activado. Su eventual uso requiere decisión y aprobación de costes antes de configurarlo.

## Seguridad y límites de esta etapa

- El relay exige token Firebase, firma ECDSA del dispositivo, vínculo activo y suscripción vigente.
- La señalización se revalida contra Firestore y solo se envía al dispositivo emparejado.
- La revocación confirmada en el servidor cierra la conexión del móvil si está en línea.
- La bandera `VEL_DURABLE_RELAY_ENABLED` permanece desactivada hasta completar pruebas de runtime.
- El CI valida compilación, tipos y regresiones existentes, pero no reemplaza una prueba real entre dos teléfonos ni una prueba en redes móviles diferentes.
- La implementación no declara disponibilidad de producción ni capacidad demostrada para 500 usuarios hasta completar esas pruebas.
