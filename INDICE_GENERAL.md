# ÍNDICE GENERAL DE DOCUMENTACIÓN — VEL 0.1

Punto central de navegación para toda la documentación técnica, operativa, comercial, de seguridad y de control de cambios de **VEL 0.1**. Todos los documentos reflejan fielmente el código y los servicios reales vigentes en el proyecto.

---

## 1. Documentos principales en la raíz

- **[MODIFICACIONES_VEL.md](./MODIFICACIONES_VEL.md):** Documento oficial de control de cambios, estado del proyecto, reglas obligatorias de protección del código, historial cronológico (`001` en adelante) y lista de pendientes. **Lectura obligatoria antes y después de cualquier modificación.**
- **[INDICE_GENERAL.md](./INDICE_GENERAL.md):** Este índice maestro de navegación documental.

---

## 2. Carpetas de documentación oficial

### `INSTRUCCIONES/` — Manuales de usuario y operación cotidiana
Explicaciones en lenguaje común y paso a paso para instalar, configurar, emparejar y utilizar VEL 0.1 cada día.
- **[Manual completo de usuario y operación de VEL 0.1](./INSTRUCCIONES/MANUAL_DE_USUARIO_VEL.md):** Qué es VEL, diferencias entre VEL CORE y VEL MÓVIL, arquitectura general, suscripción y contratación, configuración inicial, emparejamiento, Cámara VEL, Galería/Archivo/Notas, integración con WhatsApp (recepción y envío), telefonía voluntaria (`Llamadas`), gestión/borrado de copias y resolución de problemas.

### `CONFIGURACION/` — Configuración técnica del proyecto
Guías técnicas detalladas con rutas exactas de archivos para preparar e integrar el entorno completo de VEL.
- **[Guía técnica de configuración de VEL 0.1](./CONFIGURACION/GUIA_DE_CONFIGURACION_VEL.md):** Preparación del proyecto, dependencias (`package.json`, `server-vel-repo/package.json`), variables de entorno (`.env.example`), base local `VelLocalDB` versión `5`, configuración del frontend PWA (`index.html`, `manifest.json`, `sw.js`, `firebase.ts`), backend Cloudflare Workers (`wrangler.jsonc`, `cloudflare/worker.ts`), Relay (`server-vel/relay-server.ts`), conexión entre componentes y recuperación ante errores de configuración.

### `SERVICIOS_EXTERNOS/` — Guías independientes por servicio externo
Cada documento cubre propósito en VEL, acceso al panel, identificador exacto, configuraciones requeridas, variables/secretos (sin valores reales), verificación, actualización y diagnóstico de errores.
- **[Firebase y Cloud Firestore](./SERVICIOS_EXTERNOS/FIREBASE_Y_FIRESTORE.md):** Proyecto `proyecto-vel`, doble instancia de Auth (`[DEFAULT]` + `vel-device-auth`), colecciones permitidas y `firestore.rules`.
- **[Cloudflare Workers](./SERVICIOS_EXTERNOS/CLOUDFLARE_WORKERS.md):** Worker `vel-core-cloudflare-01`, activos SPA (`./dist`), 15 endpoints `/api/*` y bloqueo defensivo de `/share-target`.
- **[Render y servidor Relay](./SERVICIOS_EXTERNOS/RENDER_Y_RELAY.md):** WebSocket persistente `wss://server-vel.onrender.com`, salud `/health`, autenticación y transporte RAM sin nube.
- **[GitHub](./SERVICIOS_EXTERNOS/GITHUB.md):** Repositorio fuente `pb927057-lgtm/vel-core-cloudflare-01`, paquete `server-vel-repo/` y reglas de limpieza sin secretos.
- **[Netlify (estado histórico / legado)](./SERVICIOS_EXTERNOS/NETLIFY.md):** Aclaración sobre la etapa previa en `netlify/functions/` frente al entorno activo actual en Cloudflare Workers.
- **[Blogger y Mercado Pago](./SERVICIOS_EXTERNOS/BLOGGER_Y_MERCADO_PAGO.md):** Portal `https://proyecto-vel.blogspot.com`, contrato versión `1.2`, CORS estricto, Checkout Pro y validación HMAC de webhooks.

### `SEGURIDAD/` — Modelo criptográfico, privacidad y límites reales
- **[Arquitectura de seguridad de VEL 0.1](./SEGURIDAD/ARQUITECTURA_DE_SEGURIDAD_VEL.md):** Identidad no exportable (`ECDH`/`ECDSA`), emparejamiento atómico, cifrado `AES-GCM 256` + `SHA-256`, protección local de `/share-target`, custodia en VEL CORE, reglas estrictas de Firestore, protección de secretos, revocación de móviles, recuperación ante fallos y separación explícita entre protecciones implementadas y limitaciones de plataforma.

### `MANTENIMIENTO/` — Pruebas, diagnóstico y recuperación
- **[Guía de mantenimiento de VEL 0.1](./MANTENIMIENTO/GUIA_DE_MANTENIMIENTO_VEL.md):** Reglas previas, ejecución de `lint`, `tsc`, `build` y las 17 suites `test/*.ts`, actualización segura de dependencias, diagnóstico por capas, copias de seguridad y recuperación tras fallos.

### `DESPLIEGUE/` — Publicación, verificación y rollback
- **[Guía de despliegue de VEL 0.1](./DESPLIEGUE/GUIA_DE_DESPLIEGUE_VEL.md):** Relación GitHub ↔ entornos publicados, despliegue unificado en Cloudflare Workers (`wrangler.jsonc`), actualización del Relay en Render, verificación de versiones en producción, actualización ordenada y procedimiento de rollback.

### `docs/` — Referencia oficial de nombres técnicos
- **[Referencia oficial de nombres e identificadores — VEL 0.1](./docs/VEL-0.1-REFERENCIA-OFICIAL-DE-NOMBRES.md):** Catálogo completo de carpetas, archivos, componentes React, servicios, clases, funciones, tipos TypeScript, almacenes de `VelLocalDB` v5, rutas `/api/*`, variables de entorno, servicios externos, textos UI y verificación histórica sobre `NEXUS` y `README.md`.

---

## 3. Nota sobre archivos históricos heredados en la raíz

En el directorio raíz del proyecto permanecen algunos archivos de etapas anteriores que **no deben confundirse con las guías vigentes**:
- `README.md`: corresponde a una etapa histórica nativa Android (Kotlin/Gradle) no presente en el código actual.
- `DEPLOY-NETLIFY.md`, `DEPLOY-GITHUB-NETLIFY.md` y la carpeta `netlify/`: corresponden a la etapa anterior previa a Cloudflare Workers.
- `server-vel/DEPLOY.md`: guía técnica original del servidor Relay (complementaria y coherente con `SERVICIOS_EXTERNOS/RENDER_Y_RELAY.md`).
