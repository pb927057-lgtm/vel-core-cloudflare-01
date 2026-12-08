# Entorno de desarrollo D1 de VEL 0.1

## Objetivo y aislamiento

El entorno comercial de desarrollo utiliza un Worker separado llamado `vel-core-cloudflare-01-dev` y la base D1 `vel-commercial-dev`.

- Worker de producción: `vel-core-cloudflare-01` (sin cambios).
- Worker de desarrollo: `vel-core-cloudflare-01-dev`.
- Binding D1 disponible en desarrollo: `VEL_DB`.
- Base D1: `vel-commercial-dev`.
- Database ID: `5b0a680a-8dee-497b-94e2-008aa59de3ee`.

El binding D1 se declara únicamente dentro de `env.dev`. No se agrega `VEL_DB` al entorno predeterminado de producción. El nombre de Worker distinto evita que el despliegue de desarrollo sustituya al Worker principal.

Wrangler no hereda bindings entre entornos nombrados. Por eso `VEL_RELAY` y su migración Durable Object también se declaran expresamente dentro de `env.dev`. Cloudflare crea el espacio Durable Object del Worker `vel-core-cloudflare-01-dev` separado del espacio del Worker principal; no debe apuntarse al script de producción.

Los secretos de Cloudflare tampoco se heredan. No copiar secretos productivos al Worker de desarrollo. Si una prueba futura necesita Firebase u otro servicio externo, crear secretos de desarrollo separados y con permisos mínimos.

## Estado de la base de desarrollo

La base D1 `vel-commercial-dev` ya fue creada en Cloudflare. En ella se aplicó previamente el esquema comercial de siete tablas y se cargó una tarifa inicial de prueba de 500 ARS:

- `commercial_pricing`: fila singleton de prueba, 500 ARS mensual.
- `commercial_pricing_history`: registro de historial asociado.
- No se cargaron suscriptores ni pagos ficticios.

La tarifa de 500 ARS es exclusivamente de desarrollo. No debe copiarse a producción ni considerarse el precio comercial definitivo.

Antes del primer despliegue del Worker de desarrollo, verificar en la consola D1 que existan las siete tablas definidas en `migrations/0001_commercial_core.sql`. No volver a insertar la tarifa si ya existe.

## Despliegue controlado

Desde un entorno autenticado en Cloudflare, el despliegue de desarrollo se realiza con:

```bash
npx wrangler@4.135.0 deploy --env dev
```

El chequeo local de configuración, sin publicar cambios, es:

```bash
npx wrangler@4.135.0 deploy --dry-run --env dev --outdir /tmp/vel-worker-dev-dry-run
```

El pipeline de GitHub ejecuta este dry-run para validar que Wrangler reconoce el entorno y sus bindings. Un dry-run no crea ni despliega el Worker en Cloudflare.

Después del despliegue real, comprobar el Worker `vel-core-cloudflare-01-dev` en Cloudflare y confirmar que `VEL_DB` apunta al Database ID indicado y que `VEL_RELAY` pertenece al Worker de desarrollo. La comprobación de runtime debe ser de solo lectura antes de habilitar cualquier escritura comercial.

## Límites de seguridad y migración

- El entorno predeterminado sigue siendo `vel-core-cloudflare-01`; no se modifica su configuración ni sus bindings.
- Firestore sigue siendo la autoridad comercial actual.
- Firebase Authentication conserva la identidad de las cuentas.
- Mercado Pago y sus webhooks no cambian.
- No se migran suscriptores, pagos, preferencias ni aceptaciones contractuales.
- No se cambia el servicio de tarifas para leer o escribir en D1 en este paso.
- No se habilitan escrituras D1 desde endpoints comerciales.
- No se despliega producción ni se modifican secretos de Cloudflare.

La siguiente etapa, una vez verificados los bindings en runtime, será implementar y probar un adaptador D1 de lectura controlada. El cambio de autoridad comercial requerirá una etapa independiente, conciliación de datos y aprobación expresa.
