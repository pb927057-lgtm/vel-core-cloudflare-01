# Comprobación de Enlaces y Direcciones Reales

Comprobación de todos los enlaces contenidos en la plantilla XML y en los 14 fragmentos HTML (`vel-topbar` oculta en portada mediante `cond='not data:view.isHomepage'`, `5` enlaces en `.vel-topbar`, `3` en `.vel-footer`, todos válidos hacia rutas existentes en `https://proyecto-vel.blogspot.com/` y `https://vel-core-cloudflare-01.pb927057.workers.dev/`).

| Enlace en el paquete | URL de destino real | Estado observado |
| :--- | :--- | :--- |
| `/` | `https://proyecto-vel.blogspot.com/` | HTTP 200 (Existente — editar entrada `incio.`, no crear otra) |
| `/p/avisos-importantes.html` | `https://proyecto-vel.blogspot.com/p/avisos-importantes.html` | HTTP 200 (Existente — editar en su lugar) |
| `/p/ayuda-al-usuario.html` | `https://proyecto-vel.blogspot.com/p/ayuda-al-usuario.html` | HTTP 200 (Existente — editar en su lugar) |
| `/p/como-funciona-vel.html` | `https://proyecto-vel.blogspot.com/p/como-funciona-vel.html` | HTTP 200 (Existente — ya limpia en vivo) |
| `/p/confirmacion-vel.html` | `https://proyecto-vel.blogspot.com/p/confirmacion-vel.html` | HTTP 200 (Existente — pantalla auxiliar de verificación de pago, editar en su lugar) |
| `/p/contratar-vel.html` | `https://proyecto-vel.blogspot.com/p/contratar-vel.html` | HTTP 200 (Existente — Paso 1, editar en su lugar) |
| `/p/contrato-de-uso.html` | `https://proyecto-vel.blogspot.com/p/contrato-de-uso.html` | HTTP 200 (Existente — Paso 2, editar en su lugar) |
| `/p/descarga-vel.html` | `https://proyecto-vel.blogspot.com/p/descarga-vel.html` | HTTP 200 (Existente — Paso 5, editar en su lugar) |
| `/p/mi-cuenta_0933576604.html` | `https://proyecto-vel.blogspot.com/p/mi-cuenta_0933576604.html` | HTTP 200 (Existente — editar en su lugar) |
| `/p/pago-vel.html` | `https://proyecto-vel.blogspot.com/p/pago-vel.html` | HTTP 200 (Existente — Paso 4, editar en su lugar) |
| `/p/que-es-vel.html` | `https://proyecto-vel.blogspot.com/p/que-es-vel.html` | HTTP 200 (Existente — editar en su lugar) |
| `/p/registro-vel.html` | `https://proyecto-vel.blogspot.com/p/registro-vel.html` | HTTP 200 (Existente — Paso 3, editar en su lugar) |
| `/p/seguriad-y-privacidad.html` | `https://proyecto-vel.blogspot.com/p/seguriad-y-privacidad.html` | HTTP 200 (Existente — ya limpia en vivo) |
| `/p/suscripciones-y-pagos.html` | `https://proyecto-vel.blogspot.com/p/suscripciones-y-pagos.html` | HTTP 200 (Existente — editar en su lugar) |
| `https://vel-core-cloudflare-01.pb927057.workers.dev/` | `https://vel-core-cloudflare-01.pb927057.workers.dev/` | Aplicación VEL / Backend Cloudflare Workers |
