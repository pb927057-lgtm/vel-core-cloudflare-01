# Mapa de Navegación Oficial en Blogger

Base del sitio institucional: **`https://proyecto-vel.blogspot.com/`**

## 1. Mapa de direcciones reales

| Área | Sección | Archivo fuente | URL en Blogger | Origen |
| :--- | :--- | :--- | :--- | :--- |
| Portada | Inicio | `00-portada-inicio.html` | `/` (entrada `/2026/11/incio.html`) | Existente |
| Área A | ¿Qué es VEL? | `01-que-es-vel.html` | `/p/que-es-vel.html` | Existente |
| Área A | ¿Cómo funciona VEL? | `02-como-funciona-vel.html` | `/p/como-funciona-vel.html` | Existente |
| Área A | Seguridad y privacidad | `03-seguridad-y-privacidad.html` | `/p/seguriad-y-privacidad.html` | Existente |
| Área A | Ayuda al usuario | `04-ayuda-al-usuario.html` | `/p/ayuda-al-usuario.html` | Existente |
| Área A | Avisos importantes | `05-avisos-importantes.html` | `/p/avisos-importantes.html` | Existente |
| Área B | Paso 1 · Contratar VEL | `06-contratar-vel.html` | `/p/contratar-vel.html` | Existente (editar en su lugar, no recrear) |
| Área B | Paso 2 · Términos y Condiciones | `07-contrato-de-uso.html` | `/p/contrato-de-uso.html` | Existente (editar en su lugar, no recrear) |
| Área B | Paso 3 · Registro del suscriptor en la base de datos | `08-registro-vel.html` | `/p/registro-vel.html` | Existente (editar en su lugar, no recrear) |
| Área B | Paso 4 · Pago mediante Mercado Pago | `09-pago-vel.html` | `/p/pago-vel.html` | Existente (editar en su lugar, no recrear) |
| Área B | Auxiliar · Verificación de pago (webhook) | `10-confirmacion-vel.html` | `/p/confirmacion-vel.html` | Existente (editar en su lugar, no recrear) |
| Área B | Suscripciones y pagos | `11-suscripciones-y-pagos.html` | `/p/suscripciones-y-pagos.html` | Existente |
| Área B | Mi cuenta | `12-mi-cuenta.html` | `/p/mi-cuenta_0933576604.html` | Existente |
| Área B | Paso 5 · Descargar VEL | `13-descarga-vel.html` | `/p/descarga-vel.html` | Existente (editar en su lugar, no recrear) |

> **Configuración móvil obligatoria en Blogger:** Mantener **Tema -> Configuración para móviles** en modo **«Escritorio»** para conservar el renderizado correcto de la portada (`/?m=1`).

## 2. Enlace externo exclusivo a la aplicación VEL

- **Botón `ACCEDER A VEL` en portada (`00-portada-inicio.html`):**
  - Destino: `https://vel-core-cloudflare-01.pb927057.workers.dev/`
  - Ningún otro enlace de la portada, barra superior o tarjetas apunta fuera de Blogger antes de confirmar el pago.

## 3. Botones de retorno (`Inicio` y `Volver`)

- Todos los enlaces **Inicio**, **Volver** y **Volver a VEL** en la plantilla XML y en las 13 páginas internas apuntan explícitamente a `/` (`https://proyecto-vel.blogspot.com/`).
- No se utiliza `history.back()`.
