# Integración comercial D1 de VEL 0.1

## Entornos y aislamiento

- Worker de producción: `vel-core-cloudflare-01`.
- Worker aislado de desarrollo: `vel-dev-build` (Wrangler `env.dev`).
- Base D1 de desarrollo: `vel-commercial-dev`.
- Database ID de desarrollo: `5b0a680a-8dee-497b-94e2-008aa59de3ee`.
- Binding del entorno nombrado: `VEL_DB`.
- Variable que mantiene solo las escrituras de tarifas bloqueadas en desarrollo: `VEL_D1_PRICING_READ_ONLY=true`.

La configuración D1 está declarada únicamente dentro de `env.dev`. La variable `VEL_D1_PRICING_READ_ONLY=true` bloquea las escrituras de tarifas en ese entorno; los secretos de Mercado Pago y Firebase no están configurados allí. El entorno raíz conserva el nombre `vel-core-cloudflare-01` y no recibe el binding D1 de desarrollo. No se debe reutilizar `vel-commercial-dev` como base comercial de producción.

Los secretos de Cloudflare no se heredan entre entornos. No copiar secretos productivos al Worker de desarrollo.

## Estado de la base de desarrollo

La base `vel-commercial-dev` ya existe y contiene las siete tablas comerciales definidas en `migrations/0001_commercial_core.sql). Se cargó una tarifa inicial de prueba de 500 ARS. Esa tarifa no es el precio comercial definitivo y no debe copiarse a producción.

La migración nueva `migrations/0002_payment_processing_token.sql` agrega tokens de concurrencia para evitar que webhooks simultáneos dupliquen renovaciones o actualizaciones de eventos. El archivo está preparado en el repositorio, pero **todavía no se ha aplicado a ninguna base D1 remota**.

## Código preparado en la rama de integración

La rama `work/d1-commercial-payments` incorpora:

- Lectura y administración de tarifas D1. El entorno de desarrollo permanece protegido contra escrituras mediante `VEL_D1_PRICING_READ_ONLY`.
- Lectura, creación y actualización de registros comerciales de suscriptores en D1.
- Registro de aceptación contractual en `contract_acceptances`.
- Creación de preferencias Checkout Pro en `payment_preferences`.
- Procesamiento de pagos aprobados, duplicados y reversiones en `processed_payments`, mediante un lote D1 atómico y un token de concurrencia.
- Registro de eventos históricos Preapproval en `payment_webhook_events`.
- Consulta del estado comercial desde las rutas de cuenta, sesión de dispositivos, descarga y cancelación.
- Firebase Authentication continúa siendo la autoridad de identidad. Los registros de dispositivos y autorizaciones siguen en Firestore; no forman parte de esta migración comercial.

Cuando el binding D1 está presente, las rutas comerciales preparadas usan D1 como autoridad para esos datos. Cuando no está presente, conservan el comportamiento Firestore existente.

## Validación y límites

- Los controles de integración continua ejecutados hasta la integración de webhooks D1 aprobaron compilación, TypeScript, dry-runs de Wrangler, esquema D1 y pruebas de regresión.
- Los cambios más recientes de administración de tarifas D1 todavía están pendientes de su resultado de CI.
- No se ha desplegado esta rama en Cloudflare.
- No se ha aplicado la migración 0002 en remoto.
- No se han copiado suscriptores, pagos, preferencias ni aceptaciones desde Firestore.
- No se han cambiado secretos, credenciales, pagos ni datos comerciales de producción.
- El Worker principal `vel-core-cloudflare-01` permanece sin cambios.

## Paso posterior para producción

La promoción requiere una base D1 de producción independiente, con su propio Database ID; revisar y conciliar cualquier dato comercial existente; aplicar las migraciones aprobadas; configurar el binding de producción y retirar la protección de solo lectura únicamente en ese entorno. No se debe fusionar ni desplegar hasta contar con autorización expresa.

## Protección ante pagos o webhooks tardíos después de una baja

- Una preferencia Checkout Pro pendiente no puede reactivar una cuenta que ya tiene una baja solicitada o figura cancelada.
- El procesamiento de pagos aprobados vuelve a comprobar esa condición y D1 la aplica también como guarda de escritura para cerrar la carrera entre pago y baja.
- Los webhooks históricos Preapproval no pueden reactivar una cuenta cancelada; la actualización D1 vuelve a comprobar el estado antes de modificar el suscriptor.
- La cancelación automática solo se marca como completada cuando Mercado Pago confirma la operación. Si no hay confirmación, el endpoint devuelve un error reintentable y conserva el estado anterior.
- Estos controles están cubiertos por pruebas automatizadas; no sustituyen pruebas de runtime con D1/Firestore reales ni pruebas de Mercado Pago en entorno controlado.

