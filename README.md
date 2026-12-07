# VEL 0.1 — Aplicación web progresiva (PWA)

VEL 0.1 se desarrolla actualmente como una aplicación web progresiva (PWA) instalable desde el navegador en teléfonos compatibles. La arquitectura activa utiliza dos dispositivos:

- **VEL CORE:** dispositivo principal que recibe y conserva los datos personales.
- **VEL MÓVIL:** terminal remoto que envía información a CORE y elimina su copia temporal al recibir confirmación de guardado.

> Este repositorio contiene la aplicación web/PWA y el Worker de Cloudflare. No debe interpretarse como una compilación Android nativa ni como evidencia de que exista un APK instalable.

## Arquitectura desplegada

| Componente | Repositorio / servicio | Función |
|---|---|---|
| Aplicación PWA y API | Este repositorio; Cloudflare Worker `vel-core-cloudflare-01` | Interfaz web, identidad, sesiones, emparejamiento, configuración y API |
| Datos técnicos | Firebase Authentication y Firestore, proyecto `proyecto-vel` | Identidad autenticada y metadatos técnicos de dispositivos, vínculos, autorizaciones y suscripciones |
| Relay WebSocket | Repositorio `pb927057-lgtm/server-vel`; Render `server-vel` | Transporte en tiempo real entre CORE y MÓVIL |
| Custodia personal | Almacenamiento local de VEL CORE | Fotos, vídeos, notas y archivos recibidos |

La información personal debe permanecer en CORE. El Relay no debe guardar contenido de mensajes o archivos en disco, logs ni nube. Firestore no es un almacén de fotos, vídeos, notas ni archivos.

## Principios de funcionamiento

- CORE es el destino de custodia de los datos personales.
- MÓVIL conserva únicamente una copia temporal durante un envío y la elimina tras confirmación de CORE.
- Si no se puede confirmar la entrega, VEL informa el fallo o estado desconocido; no debe crear una cola persistente ni enviar automáticamente más tarde.
- El Relay valida tokens, dispositivos, vínculo, autorización y suscripción antes de enrutar datos.
- La revocación y el reemplazo del móvil se gestionan desde CORE. Si no hay conexión, el estado debe mostrarse como pendiente o desconocido hasta obtener confirmación.
- La activación de una suscripción depende de la confirmación válida del proveedor de pagos y del webhook; el retorno del navegador no activa por sí solo el servicio.

## Desarrollo local de la PWA

Requisitos: Node.js 24 y npm 10 o compatible con el lockfile.

```bash
npm ci
npm run dev
```

El servidor de desarrollo de Vite se inicia en el puerto 3000.

Comprobaciones locales:

```bash
npm run lint
npm run build
```

La salida de producción se genera en `dist/`. El despliegue activo se realiza mediante la integración de Cloudflare con GitHub y la configuración del Worker definida en `wrangler.jsonc`.

## Pruebas automatizadas

La validación de GitHub Actions ejecuta, entre otras, estas comprobaciones:

- Instalación reproducible de dependencias y auditoría de seguridad.
- Compilación de producción y paquete Worker en modo dry-run.
- Comprobación TypeScript.
- Validación de manifiesto PWA, service worker y reglas Firebase.
- Pruebas de regresión de API Cloudflare.
- Transferencia de archivos con CORE como custodio.
- Desconexión y reconexión.
- Cifrado de extremo a extremo y autorización del Relay.
- Emparejamiento, control de suscripción, revocación y reemplazo del móvil.

Las pruebas automatizadas incluyen servicios simulados. Que pasen no demuestra por sí solo que los servicios de producción o dos teléfonos físicos estén conectados correctamente. La verificación final requiere comprobar los endpoints desplegados y realizar una prueba real entre CORE y MÓVIL.

## Configuración de producción

### Cloudflare Worker

Configurar en el entorno del Worker, no en archivos versionados:

- `FIREBASE_PROJECT_ID`: identificador del proyecto Firebase.
- `FIREBASE_SERVICE_ACCOUNT`: credencial de servicio Firebase Admin, guardada como secreto.
- `VEL_RELAY_WSS_URL`: URL WSS del Relay desplegado en Render.
- Credenciales y secreto de webhook del proveedor de pagos, cuando se habilite el flujo comercial.

### Render Relay

Repositorio: `pb927057-lgtm/server-vel`.

- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Variables de entorno requeridas:

- `FIREBASE_PROJECT_ID`
- `FIREBASE_SERVICE_ACCOUNT` (secreto; nunca incluir su contenido en Git)
- `RELAY_ALLOWED_ORIGINS` (orígenes autorizados de la PWA)

El endpoint `/health` informa si el proceso está activo y el resultado de una lectura de diagnóstico de Firestore. `firebaseAdminConfigured: true` solo indica que hay credenciales configuradas; para confirmar lectura real, `firestoreReadConnectivity` debe mostrar `CONNECTED`.

## Instalación en teléfonos

1. Abrir la URL pública de VEL en el navegador del teléfono.
2. Utilizar la opción del navegador **Instalar aplicación** o **Añadir a pantalla de inicio**, si está disponible.
3. Instalar/añadir VEL en ambos teléfonos.
4. Configurar uno como **VEL CORE** y el otro como **VEL MÓVIL**.
5. Completar el emparejamiento desde CORE y confirmar que ambos dispositivos aparecen conectados.

La PWA no equivale a una aplicación Android nativa. Una futura versión APK requeriría un proyecto y un proceso de compilación Android específicos, que no se dan por existentes en esta etapa.
