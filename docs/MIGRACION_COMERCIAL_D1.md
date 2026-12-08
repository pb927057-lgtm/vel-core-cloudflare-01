# Migración comercial de VEL a Cloudflare D1

## Estado de este cambio

Esta rama incorpora únicamente el esquema SQL inicial de la futura base comercial D1.

- No se ha agregado un binding D1 a `wrangler.jsonc`.
- No se ha creado ni modificado una base en el panel de Cloudflare.
- No se han ejecutado migraciones en producción.
- No se ha modificado Firebase Authentication ni Firestore.
- No se ha cambiado el flujo existente de Mercado Pago.
- No se han copiado, transformado ni eliminado datos.

## Contenido del esquema

La migración `migrations/0001_commercial_core.sql` prepara tablas para:

- cuentas/suscripciones comerciales (`vel_subscribers`);
- preferencias de pago (`payment_preferences`);
- pagos procesados y control de duplicados (`processed_payments`);
- tarifa vigente e historial (`commercial_pricing`, `commercial_pricing_history`);
- aceptación de términos por versión (`contract_acceptances`);
- eventos recibidos del webhook (`payment_webhook_events`).

Los identificadores de usuario conservan el UID de Firebase Authentication para que la transición no cambie la identidad de las cuentas. Los registros financieros no usan borrado en cascada.

## Próximas etapas obligatorias

1. Revisar el esquema contra todos los lectores y escritores actuales de Firestore, incluidos cancelaciones, reembolsos, renovaciones históricas Preapproval y administración de tarifas.
2. Crear una D1 de desarrollo separada, nunca producción, y aplicar allí la migración.
3. Implementar un adaptador D1 con operaciones transaccionales/atómicas y pruebas de idempotencia del webhook.
4. Ejecutar pruebas de contrato, pago aprobado, duplicado, reembolso, renovación y fallo temporal.
5. Diseñar y validar una exportación/importación de Firestore con conteos y conciliación UID/pago/vencimiento.
6. Solo después de aprobar las pruebas, preparar un despliegue gradual con lectura/escritura controlada y plan de reversión.

No cambiar la fuente de autoridad comercial a D1 hasta completar las etapas anteriores y reconciliar los datos existentes.
