# Servicio externo — Cloudflare Workers

Guía vigente de integración y diagnóstico de VEL 0.1. La aplicación activa se sirve desde el Worker de Cloudflare y el contenido personal se transfiere directamente entre teléfonos mediante WebRTC.

## 1. Función de Cloudflare en VEL

El Worker `vel-core-cloudflare-01` cumple estas funciones:

- Sirve los activos compilados de la PWA desde `dist/`.
- Ejecuta las rutas HTTP `/api/*` declaradas en `cloudflare/worker.ts`.
- Ejecuta la señalización, presencia, emparejamiento y revocación mediante el Durable Object `VelRelayDurableObject`.
- Rechaza cualquier intento de transportar notas o archivos por el WebSocket. El contenido viaja exclusivamente por WebRTC DataChannel entre CORE y MÓVIL.
- Rechaza el POST de `/share-target` que llegue al Worker: la recepción de Android debe procesarse en el Service Worker local del teléfono.

Cloudflare no debe almacenar ni retransmitir fotos, vídeos, notas o archivos personales.

## 2. Servicio y dominio

- Worker: `vel-core-cloudflare-01`.
- Dominio: `https://vel-core-cloudflare-01.pb927057.workers.dev`.
- Configuración: `wrangler.jsonc`.
- Entrypoint: `cloudflare/worker.ts`.
- Activos PWA: `dist/`.
- API: `functions/api/` y `cloudflare/shared/`.
- Durable Object: `VelRelayDurableObject`.
- Binding: `VEL_RELAY`.
- Migración SQLite: `v1-vel-relay-sqlite`.

## 3. Configuración declarada en wrangler.jsonc

- `name`: `vel-core-cloudflare-01`.
- `main`: `./cloudflare/worker.ts`.
- `assets.directory`: `./dist`.
- `assets.binding`: `ASSETS`.
- `assets.not_found_handling`: `single-page-application`.
- `assets.run_worker_first`: `["/api/*"]`.
- `durable_objects.bindings`: `VEL_RELAY` → `VelRelayDurableObject`.
- Migración SQLite: `v1-vel-relay-sqlite`.

No reemplazar estos bindings por un servidor Node/Render ni crear una URL WSS externa.

## 4. Variables y secretos

Configurar en Cloudflare → Workers & Pages → `vel-core-cloudflare-01` → Settings → Variables and Secrets.

**Secretos:**
- `FIREBASE_SERVICE_ACCOUNT` (o `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`).
- `MP_ACCESS_TOKEN`.
- `MP_WEBHOOK_SECRET`.
- `VEL_ACTIVATION_SECRET` (si se utiliza).

**Variables de texto:**
- `FIREBASE_PROJECT_ID`: `proyecto-vel`.
- `APP_BASE_URL`: `https://vel-core-cloudflare-01.pb927057.workers.dev`.
- `VEL_PORTAL_RETURN_URL`: URL de retorno del portal comercial.
- `BLOGGER_ORIGIN`: origen adicional del portal, si corresponde.
- `MP_WEBHOOK_MAX_AGE_SECONDS`: opcional; predeterminado `172800`.
- `VEL_DURABLE_RELAY_ENABLED`: control de habilitación del relay; debe permanecer distinto de `true` hasta autorizar y preparar la prueba controlada.

`VEL_RELAY` es un binding Durable Object, no una variable de texto. Las variables heredadas `VEL_RELAY_WSS_URL`, `VITE_VEL_RELAY_WSS_URL`, `RELAY_PORT` y `RELAY_ALLOWED_ORIGINS` no forman parte de la arquitectura activa.

Nunca copiar valores de secretos a GitHub, documentos, mensajes o capturas.

## 5. Verificaciones HTTP

Con el Worker desplegado y el relay todavía deshabilitado:

1. `GET /api/relay-config`: debe responder JSON con `configured: false` y código `DURABLE_RELAY_NOT_READY`.
2. `GET /api/relay` sin WebSocket: debe responder `503 DURABLE_RELAY_NOT_READY`.
3. `GET /api/get-pricing`: debe responder JSON de tarifa vigente si Firebase Admin y la tarifa comercial están configurados.
4. `GET /manifest.json` y `GET /sw.js`: deben entregar los activos PWA.
5. `POST /share-target` directo al Worker: debe responder `405 SHARE_TARGET_REQUIRES_LOCAL_SW`.

Solo después de habilitar el relay en un entorno de prueba, `/api/relay-config` debe entregar `wss://vel-core-cloudflare-01.pb927057.workers.dev/api/relay`; el endpoint sin upgrade WebSocket debe responder `426`.

## 6. Publicación

1. Comprobar que el repositorio conectado sea `pb927057-lgtm/vel-core-cloudflare-01` y la rama `main`.
2. Confirmar en Deployments que el Worker publicó el commit esperado.
3. Verificar binding `VEL_RELAY` y migración SQLite.
4. Confirmar presencia de los secretos necesarios sin revelar sus valores.
5. Mantener el relay deshabilitado hasta completar la prueba controlada descrita en `cloudflare/relay/DEPLOY_AND_TEST.md`.

Integrar un PR en GitHub no demuestra por sí solo que Cloudflare haya publicado el cambio.

## 7. Arquitectura de red y seguridad

- Cloudflare WebSocket: autenticación técnica, presencia, pairing, señalización ICE/SDP y revocación.
- WebRTC DataChannel: contenido cifrado directo entre teléfonos.
- Cifrado de aplicación: AES-256-GCM.
- Protección de transporte: DTLS.
- STUN: configurado en el cliente.
- TURN: no configurado. Si la red impide conexión P2P directa, VEL debe fallar explícitamente; no debe usar el relay como fallback de contenido.

## 8. Diagnóstico

| Síntoma | Qué comprobar |
|---|---|
| `/api/*` devuelve HTML | `assets.run_worker_first` y publicación del Worker |
| `404 Ruta de API no encontrada` | Ruta registrada en `WORKER_API_ROUTES` |
| `503` de Firebase | Variables Firebase Admin y acceso a Firestore |
| `configured: false` en relay-config | Estado de `VEL_DURABLE_RELAY_ENABLED`; no habilitarlo sin prueba autorizada |
| `P2P_NOT_READY` | Canal WebRTC todavía no abierto; no enviar contenido por WebSocket |
| Error de conexión P2P | Probar otra red; TURN no está configurado |

La prueba real con dos teléfonos y la prueba de carga siguen siendo obligatorias antes de declarar VEL lista para producción o para 500 suscriptores.
