# Guía de configuración — VEL 0.1

## 1. Estructura vigente

- Aplicación: React + TypeScript + Vite en src/ y public/.
- Backend: Cloudflare Worker vel-core-cloudflare-01, entrypoint cloudflare/worker.ts.
- Assets: directorio dist/, binding ASSETS.
- Relay de señalización: Durable Object VelRelayDurableObject, binding VEL_RELAY.
- Datos técnicos y comerciales: Firebase Authentication y Firestore, proyecto proyecto-vel.
- Transferencia de contenido: WebRTC DataChannel directo entre teléfonos.

Los directorios server-vel/ y server-vel-repo/ pertenecen al relay anterior. No configurar Render como transporte activo de VEL 0.1.

## 2. Requisitos de desarrollo

- Node.js 24.
- npm 10.
- Acceso al repositorio GitHub pb927057-lgtm/vel-core-cloudflare-01.

Comandos:

~~~bash
npm ci
npm run dev
npm run lint
npm run build
~~~

## 3. Firebase

Proyecto: proyecto-vel.

Archivos relacionados:
- .firebaserc
- firebase.json
- firestore.rules
- src/services/firebase.ts
- cloudflare/shared/firebaseRest.ts

La configuración web de Firebase del frontend identifica el proyecto y no es una clave privada. La cuenta de servicio Firebase Admin es un secreto: debe permanecer exclusivamente en el entorno privado del Worker.

Variables y secretos de Worker:
- FIREBASE_PROJECT_ID: proyecto-vel.
- FIREBASE_SERVICE_ACCOUNT: secreto de cuenta de servicio; nunca copiarlo a GitHub, código, documentos o capturas.

No modificar manualmente colecciones de dispositivos, vínculos o autorizaciones para corregir un emparejamiento.

## 4. Cloudflare Worker

Configuración declarada en wrangler.jsonc:
- name: vel-core-cloudflare-01.
- main: ./cloudflare/worker.ts.
- Assets: ./dist, binding ASSETS.
- Durable Object binding: VEL_RELAY → VelRelayDurableObject.
- Migración SQLite: v1-vel-relay-sqlite.

Variable de control:
- VEL_DURABLE_RELAY_ENABLED: variable de entorno no secreta. El Worker solo habilita el endpoint cuando su valor es exactamente true.

**No habilitar esta variable en producción como parte de una configuración rutinaria.** Primero confirmar el despliegue, el binding y la migración; después realizar una prueba controlada de dos teléfonos y obtener autorización explícita.

Cuando la variable no está habilitada:
- GET /api/relay-config debe responder configured: false.
- GET /api/relay debe responder 503 DURABLE_RELAY_NOT_READY.
- La PWA debe permanecer desconectada del relay. No debe usar una URL predeterminada para saltarse ese estado.

## 5. Transferencia WebRTC

- Señalización y presencia: WebSocket del Worker/Durable Object.
- Contenido: WebRTC DataChannel directo.
- Cifrado de aplicación: AES-256-GCM.
- Protección del transporte WebRTC: DTLS.
- ICE: STUN público configurado en src/services/relayClient.ts.
- TURN: no configurado.

Si una red impide la ruta directa, VEL debe detener la transferencia. No añadir TURN ni servicios de terceros sin aprobación de costes y cambios de arquitectura.

## 6. Límites operativos actuales

- Tamaño máximo de archivo: 100 MB.
- Tamaño de bloque: 128 KB.
- Integridad: SHA-256.
- CORE conserva el contenido en IndexedDB.
- MÓVIL usa memoria temporal durante el envío y descarta el contenido si no puede confirmar el resultado.
- Share Target tiene una bandeja local temporal de confirmación.

## 7. Pagos y portal

La integración de cuenta y pagos utiliza handlers bajo functions/api/, utilidades en cloudflare/shared/ y el archivo de integración blogger/vel-contratacion-mercadopago.html.

Las credenciales privadas de Mercado Pago y los secretos de webhook se configuran únicamente en Cloudflare. No introducir valores reales en archivos versionados. No cambiar precios, modalidad de suscripción ni facturación sin autorización.

## 8. Verificación posterior a la configuración

1. Confirmar que el Worker apunta al repositorio y rama esperados.
2. Confirmar que el último despliegue corresponde al commit que se quiere probar.
3. Comprobar el endpoint /api/get-pricing sin revelar secretos.
4. Comprobar /api/relay-config y respetar el resultado configured.
5. Mantener el relay deshabilitado hasta preparar la prueba física descrita en cloudflare/relay/DEPLOY_AND_TEST.md.
