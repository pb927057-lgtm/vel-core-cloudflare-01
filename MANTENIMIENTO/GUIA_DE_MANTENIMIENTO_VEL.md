# Guía de mantenimiento y pruebas — VEL 0.1

## 1. Reglas de mantenimiento

- Trabajar sobre el repositorio pb927057-lgtm/vel-core-cloudflare-01.
- No empezar una reconstrucción ni reemplazar módulos completos sin una causa comprobada.
- Mantener la arquitectura CORE-only y la transferencia directa P2P.
- No almacenar contenido personal en Firebase, Cloudflare, relay ni MÓVIL.
- No habilitar TURN, servicios pagos ni cambiar secretos sin autorización.
- No declarar que un despliegue o una prueba física se completó sin evidencia.

## 2. Comprobaciones locales

Requisitos: Node.js 24 y npm 10.

~~~bash
npm ci
npm run lint
npm run build
~~~

Pruebas principales ejecutadas por GitHub Actions:
- test/test-cloudflare-functions.ts
- test/test-cloudflare-relay.ts
- test/test-relay-config-gate.ts
- test/test-stage2-file-transfer.ts
- test/test-camera-capture.ts
- test/test-whatsapp-telephony-integration.ts
- test/test-offline-reconnection.ts
- test/test-relay-e2ee.ts
- test/test-webrtc-p2p-policy.ts
- server-vel-repo/test-relay.ts
- test/test-pairing-states-controlled.ts
- test/test-subscription-access-control.ts
- test/test-subscription-grace.ts
- test/test-replace-mobile.ts

La validación CI incluye además auditoría de dependencias, dry-run de Cloudflare Worker, TypeScript y comprobaciones de PWA/Firebase.

## 3. Diagnóstico por capas

### PWA
- Confirmar que se instala desde el dominio HTTPS oficial.
- Revisar consola del navegador y estado del Service Worker.
- Verificar permisos de cámara/micrófono cuando se use Cámara VEL.

### API Cloudflare
- Confirmar el Deployment y el commit en el panel.
- Revisar respuestas HTTP de /api/get-pricing y /api/relay-config.
- No exponer valores de variables ni secretos en capturas.

### Durable Object / señalización
- Mientras el relay no esté habilitado, /api/relay-config debe informar configured: false y /api/relay debe responder 503.
- Con el relay habilitado en un entorno de prueba, /api/relay sin WebSocket debe responder 426.
- Revisar logs sin registrar ni copiar contenido personal.

### Transferencia P2P
- Confirmar que el DataChannel está abierto antes de enviar.
- Si WebRTC no está disponible o no logra una ruta directa, VEL debe fallar sin enviar contenido por WebSocket.
- STUN está configurado; TURN no.
- MÓVIL no debe conservar contenido en IndexedDB ni crear una cola diferida.

## 4. Prueba funcional con dos teléfonos

1. Instalar la PWA en dos teléfonos Android.
2. Configurar uno como CORE y otro como MÓVIL.
3. Iniciar sesión y emparejar.
4. Enviar una nota y comprobar su presencia en CORE.
5. Enviar un archivo pequeño y verificar SHA-256.
6. Probar una red Wi-Fi y otra conexión móvil.
7. Desconectar uno de los teléfonos y comprobar que no se crea una cola persistente.
8. Reconectar y probar una transferencia nueva.
9. Revocar el móvil desde CORE.
10. Comprobar que el móvil revocado no puede volver a conectarse.
11. Reemplazarlo y emparejar un teléfono nuevo con una identidad propia.

## 5. Límites y recuperación

- Los archivos tienen un máximo de 100 MB y se envían en bloques de 128 KB.
- Si el estado de una transferencia queda desconocido, comprobar CORE antes de volver a seleccionar el contenido.
- CORE guarda los datos localmente. No hay recuperación remota si se pierde el dispositivo o se borra IndexedDB.
- La carpeta server-vel/ y server-vel-repo/ es legado; no debe reactivarse como fallback de contenido.
- La capacidad para 500 suscriptores requiere pruebas de carga y revisión de coste independientes.

## 6. Incidentes de configuración

- No modificar Firestore manualmente para reparar vínculos.
- No copiar secretos Firebase o Mercado Pago a tickets, chats, commits o capturas.
- No cambiar facturación, precios, secretos, bindings, variables de producción ni servicios externos sin autorización.
- Ante errores de autorización, pairing o revocación, conservar el estado incierto y revisar logs técnicos sin datos personales.
