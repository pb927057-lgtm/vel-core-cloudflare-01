# Guía de Instalación y Carga en Google Blogger (`proyecto-vel.blogspot.com`)

Esta carpeta (`VEL-SITIO-INSTITUCIONAL-BLOGGER`, entregada en `VEL_02_SITIO_INSTITUCIONAL_COMPLETO.zip`) contiene los archivos definitivos y validados para publicar el sitio institucional completo de **VEL** en **Google Blogger**, sin depender de React, Vite ni servidor Netlify.

> **Estado:** Listo para instalación manual controlada. **No** realizar cambios hasta contar con autorización expresa y haber completado la copia de seguridad del Paso 1.

---

## 1. Copia de seguridad obligatoria y configuración previa

1. Ingresa al panel de administración de Blogger para **`https://proyecto-vel.blogspot.com/`**.
2. Ve a **Tema -> flecha junto a Personalizar -> Hacer copia de seguridad -> Descargar**. Guarda el archivo `.xml` actual en tu equipo.
3. Ve a **Configuración -> Entradas**:
   - En **Número máximo de entradas que se muestran en la página principal**, deja **`1`** (para que la portada sea la única entrada mostrada en `/`).
4. **ADVERTENCIA OBLIGATORIA SOBRE TEMA MÓVIL:**
   - Ve a **Tema -> flecha junto a Personalizar -> Configuración para móviles**.
   - Selecciona y mantén el modo **«Escritorio»** (*Mostrar tema para ordenadores / Escritorio en dispositivos móviles*).
   - **Motivo:** `VEL_01_PLANTILLA_BLOGGER_DEFINITIVA.xml` conserva los componentes nativos de `Blog1` para Blogger; si se activa el tema móvil nativo (`data:mobile`), Blogger sustituirá el diseño institucional de la portada en `?m=1` por un resumen simple (`mobile-index-post`) y dejará la portada móvil sin su presentación institucional.

---

## 2. Orden obligatorio de carga en Blogger (para evitar enlaces rotos o sufijos `_xx.html`)

> **Regla fundamental del editor en TODAS las páginas y en la portada:**
> Cambia siempre a **Vista HTML** (nunca *Vista de redacción*) y, en la barra lateral derecha (**Opciones**), selecciona **"Interpretar HTML escrito"** para evitar que Blogger inserte etiquetas `<br>` dentro de las tarjetas o pasos.

> **Aviso crítico sobre las páginas del Área B (`06`–`10` y `13`):**
> Las **6 páginas de contratación ya existen publicadas en Blogger** (`HTTP 200` en sus URLs definitivas). **NO las borres ni uses «Nueva página» para recrearlas**, ya que Blogger agregaría sufijos numéricos (`_xx.html`) y rompería la navegación. Edita cada una directamente sobre su registro publicado existente.

### Paso A · Actualizar las 6 páginas estáticas ya existentes del Área B (recorrido de 5 pasos + verificación)

Edita **en el mismo registro ya publicado** cada una de estas 6 páginas en **Páginas** (usando **Vista HTML** + **Interpretar HTML escrito**), **sin borrarlas ni crear páginas nuevas**, para conservar exactamente sus URLs permanentes actuales *(el recorrido oficial consta de 5 pasos: 06, 07, 08, 09 y 13; la página 10 se conserva como pantalla auxiliar de verificación de pago)*:

| Orden | Archivo HTML | Página existente en Blogger | URL permanente conservada |
| :--- | :--- | :--- | :--- |
| 1 | `03-PAGINAS-CONTRATACION/06-contratar-vel.html` | Paso 1 · Contratar VEL | `/p/contratar-vel.html` |
| 2 | `03-PAGINAS-CONTRATACION/07-contrato-de-uso.html` | Paso 2 · Términos y Condiciones | `/p/contrato-de-uso.html` |
| 3 | `03-PAGINAS-CONTRATACION/08-registro-vel.html` | Paso 3 · Registro del suscriptor en la base de datos | `/p/registro-vel.html` |
| 4 | `03-PAGINAS-CONTRATACION/09-pago-vel.html` | Paso 4 · Pago mediante Mercado Pago | `/p/pago-vel.html` |
| — | `03-PAGINAS-CONTRATACION/10-confirmacion-vel.html` | Auxiliar · Verificación de pago (webhook) | `/p/confirmacion-vel.html` |
| 5 | `03-PAGINAS-CONTRATACION/13-descarga-vel.html` | Paso 5 · Descargar VEL | `/p/descarga-vel.html` |

*(Si en algún caso excepcional faltara alguna de estas páginas en el panel, créala solo entonces verificando que la URL resultante coincida exactamente con la tabla antes de publicar.)*

### Paso B · Actualizar las otras 7 páginas estáticas ya existentes (sin borrarlas ni recrearlas)

Edita **en el mismo registro existente** cada una de estas 7 páginas actuales (cambia a **Vista HTML** + **Interpretar HTML escrito**) para conservar exactamente sus URLs permanentes actuales *(Nota: `02` y `03` ya se encuentran limpias en Blogger y no requieren pegado salvo verificación; por eso `VEL_03` incluye los 12 archivos que sí reemplazan contenido)*:

| Archivo HTML | Página existente en Blogger | URL permanente conservada |
| :--- | :--- | :--- |
| `02-PAGINAS-INFORMACION/01-que-es-vel.html` | ¿Qué es VEL? | `/p/que-es-vel.html` |
| `02-PAGINAS-INFORMACION/02-como-funciona-vel.html` | ¿Cómo funciona VEL? | `/p/como-funciona-vel.html` |
| `02-PAGINAS-INFORMACION/03-seguridad-y-privacidad.html` | Seguridad y privacidad | `/p/seguriad-y-privacidad.html` |
| `02-PAGINAS-INFORMACION/04-ayuda-al-usuario.html` | Ayuda al usuario | `/p/ayuda-al-usuario.html` |
| `03-PAGINAS-CONTRATACION/11-suscripciones-y-pagos.html` | Suscripciones y pagos | `/p/suscripciones-y-pagos.html` |
| `03-PAGINAS-CONTRATACION/12-mi-cuenta.html` | Mi cuenta | `/p/mi-cuenta_0933576604.html` |
| `02-PAGINAS-INFORMACION/05-avisos-importantes.html` | Avisos importantes | `/p/avisos-importantes.html` |

### Paso C · Actualizar el contenido de la portada existente (`incio.`)

1. Ve a **Entradas** y **edita** la entrada ya existente **`incio.`** (`/2026/11/incio.html`). **No crees una entrada nueva.**
2. En **Vista HTML** + **Interpretar HTML escrito**, reemplaza su contenido por **`02-PAGINAS-INFORMACION/00-portada-inicio.html`** y pulsa **Actualizar**.

### Paso D · Instalar la plantilla XML (`01-PLANTILLA-BLOGGER/vel-plantilla-blogger.xml`)

1. Ve a **Tema -> flecha junto a Personalizar -> Restablecer -> Subir** (o **Editar HTML**) seleccionando `01-PLANTILLA-BLOGGER/vel-plantilla-blogger.xml` (idéntica byte a byte a `VEL_01_PLANTILLA_BLOGGER_DEFINITIVA.xml`).
2. Si usas *Editar HTML*, reemplaza todo el código por el contenido íntegro de esa plantilla XML y pulsa **Guardar**.
   - La plantilla conserva íntegra la arquitectura nativa de Blogger *Simple* (`b:version='2'`, 12 secciones `<b:section>`, 14 widgets, 45 componentes `<b:includable>`, 76 variables) e integra el diseño institucional VEL en `<style type='text/css'>` con alcance `body:not(#layout)`, la barra superior con `cond='not data:view.isHomepage'` y el pie institucional autocontenido.
   - No es necesario subir archivos externos de `04-RECURSOS/` a Blogger: `vel-blogger-estilos.css` es una copia de referencia sincronizada con el CSS embebido en la plantilla y `vel-blogger-contrato.js` es un recurso antiguo no utilizado.
3. Confirma nuevamente que **Tema -> Configuración para móviles** siga en **«Escritorio»**.
4. Comprueba en `https://proyecto-vel.blogspot.com/`:
   - Portada en `/`, los 2 botones principales (`CONTRATAR VEL`, `ACCEDER A VEL` -> `https://vel-core-cloudflare-01.pb927057.workers.dev/`) y las 7 tarjetas (incluyendo `Avisos importantes`), sin barra superior `.vel-topbar` duplicada.
   - Recorrido completo de 5 pasos (`Contratar VEL` -> `Términos y Condiciones` -> `Registro del suscriptor en la base de datos` -> `Pago mediante Mercado Pago` -> `Descargar VEL`), con habilitación del Paso 5 únicamente tras confirmación del pago por webhook.
   - Visualización en escritorio y móvil (`?m=1`).

---

## 3. Cómo recuperar el tema anterior si algo falla

1. Ve a **Tema -> flecha junto a Personalizar -> Restablecer**.
2. Pulsa **Subir** y selecciona el archivo `.xml` de copia de seguridad descargado en el Paso 1.
3. En segundos el blog volverá a la apariencia anterior sin perder entradas ni páginas.
