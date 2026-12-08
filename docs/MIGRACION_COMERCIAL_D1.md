# Migración comercial de VEL a Cloudflare D1

## Estado de este cambio

Esta rama contiene únicamente el esquema SQL y su documentación. No se ha creado una base D1, no se ha agregado un binding a `wrangler.jsonc`, no se han ejecutado migraciones remotas y no se ha cambiado producción.

Firebase Authentication conserva la identidad de las cuentas. Mercado Pago continúa procesando los cobros. La migración afecta únicamente al almacenamiento comercial que hoy reside en Firestore.

## Inventario Firestore y destino D1

| Firestore actual | Destino D1 | Observaciones |
|---|---|---|
| `suscriptores/{uid}` | `vel_subscribers` | Conserva UID, estado, vencimiento, precio contratado, modalidad y referencias de Mercado Pago. |
| `preferencias_pago/{preferenceId}` | `payment_preferences` | Solo Checkout Pro manual de 30 días. El tipo actual de VEL define estas preferencias como `manual_30d`. |
| `pagos_procesados/{paymentId}` | `processed_payments` | Clave primaria por ID de pago para idempotencia, reversión y recálculo de vigencia. |
| `configuracion_comercial/precios` | `commercial_pricing` | Una fila vigente (singleton). `actualizadoPor` no debe copiarse como correo; guardar UID administrativo si puede resolverse y, si no, `NULL`. |
| `configuracion_comercial/precios/historial/{id}` | `commercial_pricing_history` | Historial de tarifas, fecha y motivo. `actualizadoPor` solo se migra como UID administrativo verificado; los correos heredados se omiten y quedan como `NULL` si no se puede resolver el UID. |
| `suscriptores/{uid}/historial_contratos/{version}` y `aceptaciones_contrato/{uid}` (compatibilidad) | `contract_acceptances` | Fuente principal: historial por versión. La colección raíz es fallback de lectura/compatibilidad y también debe inventariarse al importar; consolidar por UID + versión sin sobrescribir una aceptación histórica válida. Conservar URL, aceptación afirmativa y fecha. |
| `webhook_events/{eventId}` | `payment_webhook_events` | Eventos del circuito histórico Preapproval; no confundir con pagos Checkout Pro. |

No migrar correos electrónicos heredados de los documentos comerciales. La autenticación y el correo de acceso continúan bajo Firebase Auth. No importar datos de dispositivos, enlaces o autorizaciones a estas tablas comerciales.

## Dos circuitos que deben seguir separados

1. **Checkout Pro manual de 30 días:** crea preferencias VEL verificables, registra pagos por ID, acredita 30 días, marca la preferencia como pagada y admite reembolsos/reversiones con recálculo de vencimiento.
2. **Preapproval histórico:** procesa eventos de autorización, pausa, cancelación y pagos recurrentes; actualiza estado, fechas de pago, vencimiento y período de gracia. No debe tratar sus pagos como preferencias Checkout Pro.

El esquema reserva `modalidad_comercial` en el suscriptor para `manual_30d` o `preapproval`. La tabla `payment_preferences` admite únicamente `manual_30d`, de acuerdo con el tipo `PreferenciaPagoRecord` actual.

## Reglas de integridad para el adaptador

- Mantener Firebase UID como clave primaria de suscriptor.
- Usar transacciones D1 para registrar pago, actualizar suscriptor y cerrar preferencia como una sola operación.
- La clave `payment_id` debe impedir acreditar dos veces el mismo pago.
- Las reversiones deben verificar que el pago corresponde al UID y preferencia originales; recalcular la vigencia usando el historial de pagos válidos.
- Registrar cada evento histórico Preapproval de forma idempotente por `event_id`.
- Las modificaciones de tarifa y su fila de historial deben ser atómicas.
- La aceptación contractual se conserva por versión; no sobrescribir aceptaciones de versiones anteriores.
- Al importar contratos, revisar tanto `suscriptores/{uid}/historial_contratos/{version}` como `aceptaciones_contrato/{uid}`. El historial por versión es la fuente principal; el documento raíz es una ruta de compatibilidad consultada cuando falta el historial. Si ambos existen para la misma versión, validar UID, versión, URL oficial, aceptación y fecha; conservar el registro válido y documentar cualquier conflicto en vez de sobrescribirlo.
- No borrar registros financieros por baja de cuenta ni usar cascadas que eliminen historial.
- Fechas se normalizan a ISO 8601 UTC en D1; el importador debe convertir correctamente los Timestamp de Firestore.
- No persistir email ni otros datos personales innecesarios en las tablas comerciales. En particular, `actualizadoPor` de la configuración e historial de tarifas puede contener un correo heredado: nunca copiar ese valor literalmente a `updated_by`; resolverlo a un UID Firebase Auth comprobado o dejar `NULL`, sin incluir el correo en logs o exportaciones de D1.

## Etapas obligatorias

1. **Inventario y ajuste del esquema:** comparar cada lector/escritor Firestore con columnas y restricciones SQL. Esta etapa sigue en revisión.
2. Crear una D1 de desarrollo separada y aplicar allí la migración; no usar producción.
3. Implementar adaptador D1 y pruebas de transacciones, idempotencia, duplicados, reembolsos parciales/totales, renovación manual, Preapproval, cancelación y tarifa.
4. Exportar Firestore e importar a D1 en desarrollo; comparar conteos y conciliar UID, pagos, preferencias, contratos y vencimientos.
5. Ejecutar pruebas de lectura/escritura en paralelo sin cambiar aún la autoridad comercial.
6. Preparar despliegue gradual y reversión. Firestore se conserva hasta que la conciliación y las pruebas estén aprobadas.

## Fuera de alcance de este PR

- No crear D1 ni binding en Cloudflare.
- No ejecutar `wrangler d1 migrations apply` remoto.
- No modificar secretos, variables, Firebase Auth, Firestore rules ni credenciales de Mercado Pago.
- No cambiar webhooks ni endpoints en producción.
- No eliminar ni archivar Firestore.

Este PR prepara la estructura; no constituye todavía la migración de datos ni el cambio de autoridad comercial.
