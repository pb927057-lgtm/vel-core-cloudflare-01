# VEL 0.1 — PWA para dos teléfonos

VEL 0.1 es una aplicación web progresiva (PWA) instalable en teléfonos compatibles. Este repositorio contiene la aplicación React/TypeScript, el Cloudflare Worker, la configuración de Firebase y las pruebas automatizadas. No contiene una compilación Android nativa ni un APK.

## Roles

- **VEL CORE:** teléfono custodio. Guarda localmente los archivos y notas recibidos en IndexedDB.
- **VEL MÓVIL:** teléfono de uso diario. Prepara el contenido en memoria durante el envío y lo elimina al terminar. No mantiene una bóveda persistente de contenido personal.

## Arquitectura vigente

| Componente | Responsabilidad |
|---|---|
| PWA (src/, public/) | Interfaz, captura, selección, notas, instalación y operaciones del usuario |
| Cloudflare Worker (cloudflare/worker.ts) | API, autenticación técnica, configuración, emparejamiento y acceso al Durable Object |
| Durable Object VEL_RELAY | Señalización WebRTC, presencia, emparejamiento y revocación; no transporta contenido personal |
| WebRTC DataChannel | Transferencia directa entre CORE y MÓVIL |
| Firebase Auth / Firestore | Identidad autenticada y metadatos técnicos/comerciales; no guarda fotos, vídeos, notas ni archivos |
| IndexedDB de CORE | Custodia local del contenido personal |

El contenido de las transferencias se cifra en la aplicación con AES-256-GCM y viaja por un canal WebRTC DataChannel protegido por DTLS. Cloudflare se utiliza para señalización y control, no como almacén ni como ruta alternativa para el contenido. El Durable Object rechaza los paquetes de contenido que intenten pasar por el WebSocket.

## Reglas operativas importantes

- MÓVIL no conserva una cola persistente ni realiza envíos diferidos.
- Si no se confirma el envío, VEL informa el error o estado desconocido y descarta la copia temporal de MÓVIL. El usuario debe comprobar CORE antes de volver a seleccionar el contenido.
- La recepción desde el menú Compartir de Android utiliza una bandeja local temporal para que el usuario confirme o descarte el lote.
- Los archivos tienen un límite actual de 100 MB y se transfieren en bloques de 128 KB con verificación SHA-256.
- WebRTC utiliza servidores STUN públicos. No hay TURN configurado: ciertas redes, NAT o firewalls pueden impedir una conexión directa. En ese caso la transferencia debe fallar explícitamente; no se envía el contenido por el relay.
- Las copias de CORE son locales. Si se pierde el teléfono o se borran los datos del navegador, Firebase y Cloudflare no pueden recuperar esos archivos.
- VEL 0.1 es una PWA, no un APK Android.
- No se ha demostrado capacidad para 500 suscriptores concurrentes. Hace falta una prueba de carga y revisión de costes.

## Estado del relay Cloudflare

El Worker incorpora el binding Durable Object y su migración SQLite en wrangler.jsonc. El relay permanece bloqueado mientras VEL_DURABLE_RELAY_ENABLED no sea exactamente true. La API GET /api/relay-config informa configured: false en ese estado y la aplicación respeta esa respuesta sin intentar una conexión alternativa.

No habilitar la variable en producción hasta:
1. Confirmar el despliegue del commit esperado en Cloudflare.
2. Verificar el binding VEL_RELAY y la migración Durable Object.
3. Preparar un entorno y una prueba controlada con dos teléfonos.
4. Autorizar expresamente la activación.

Guía: [Despliegue y prueba real del relay](./cloudflare/relay/DEPLOY_AND_TEST.md).

## Desarrollo y comprobaciones

Requisitos: Node.js 24 y npm 10.

~~~bash
npm ci
npm run dev
npm run lint
npm run build
~~~

La validación de GitHub Actions ejecuta además auditoría de dependencias, dry-run de Cloudflare Worker y pruebas de regresión de API, transferencia CORE-only, cámara, Share Target, desconexión/reconexión, E2EE, WebRTC, pairing, suscripción y reemplazo del móvil.

Las pruebas automatizadas no sustituyen el despliegue ni la prueba física. No declarar VEL lista para producción hasta comprobar la versión publicada y completar una prueba real de dos teléfonos.

## Documentación vigente

- [Manual de usuario](./INSTRUCCIONES/MANUAL_DE_USUARIO_VEL.md)
- [Configuración](./CONFIGURACION/GUIA_DE_CONFIGURACION_VEL.md)
- [Despliegue](./DESPLIEGUE/GUIA_DE_DESPLIEGUE_VEL.md)
- [Mantenimiento y pruebas](./MANTENIMIENTO/GUIA_DE_MANTENIMIENTO_VEL.md)
- [Arquitectura de seguridad](./SEGURIDAD/ARQUITECTURA_DE_SEGURIDAD_VEL.md)
- [Índice general](./INDICE_GENERAL.md)
