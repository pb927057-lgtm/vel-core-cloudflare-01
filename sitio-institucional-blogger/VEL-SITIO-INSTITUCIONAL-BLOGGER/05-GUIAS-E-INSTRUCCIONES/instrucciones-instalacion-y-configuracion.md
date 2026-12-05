# Instrucciones Completas de Instalación y Configuración en Google Blogger

Este documento reúne el procedimiento completo y seguro para instalar la versión definitiva del sitio institucional **VEL** en **`https://proyecto-vel.blogspot.com/`**, conectado al backend oficial en Cloudflare Workers (`https://vel-core-cloudflare-01.pb927057.workers.dev/`).

> **Autorización previa:** No realizar cambios sobre el blog publicado hasta contar con autorización expresa del responsable del proyecto.

---

## 1. Requisitos previos y copia de seguridad obligatoria

1. Inicia sesión en Blogger con la cuenta administradora de `https://proyecto-vel.blogspot.com/`.
2. Ve a **Tema -> flecha junto a Personalizar -> Hacer copia de seguridad -> Descargar**.
3. Guarda el archivo `.xml` descargado en tu equipo con fecha del día (permite revertir al instante si fuera necesario).
4. Ve a **Configuración -> Entradas**:
   - Verifica que **Número máximo de entradas que se muestran en la página principal** esté fijado en **`1`**.
5. **ADVERTENCIA VISIBLE — CONFIGURACIÓN MÓVIL OBLIGATORIA:**
   - Ve a **Tema -> flecha junto a Personalizar -> Configuración para móviles**.
   - Mantén seleccionado el modo **«Escritorio»** (*Mostrar tema para ordenadores en dispositivos móviles*).
   - No actives la plantilla móvil nativa de Blogger: `VEL_01` conserva el bloque `mobile-index-post` dentro de `Blog1` y, si se activa `data:mobile`, Blogger ocultará el diseño institucional completo de la portada en `?m=1`.
6. *(Opcional recomendado)* Guarda una copia local del texto/HTML actual de la entrada `incio.` y de las 13 páginas estáticas actuales antes de editarlas.

---

## 2. Reglas del editor de Blogger (aplicar en TODAS las cargas)

- Usa siempre el botón de cambio de vista en la esquina superior izquierda del editor para trabajar en **Vista HTML** (nunca en *Vista de redacción*).
- En el panel lateral derecho (**Opciones**), selecciona **"Interpretar HTML escrito"** para evitar que Blogger inserte etiquetas `<br />` automáticas entre elementos de cuadrícula o paneles.
- No cambies a *Vista de redacción* antes ni después de pegar el código, porque el editor visual elimina o altera etiquetas `<svg>`, `<input>` y `<script>`.

---

## 3. Orden estricto de carga en Blogger

### Paso 1 · Editar las 6 páginas estáticas ya existentes del Área B (recorrido de 5 pasos + verificación)
Las 6 páginas **ya existen publicadas en Blogger**. Edita cada registro **ya publicado** desde **Páginas** en **Vista HTML** + **Interpretar HTML escrito**, **sin borrarlas ni crear páginas nuevas**, para conservar intactas sus direcciones `/p/...` actuales (evitando sufijos numéricos como `_xx.html`). El recorrido oficial consta de **5 pasos** (`06`, `07`, `08`, `09` y `13`) y conserva `10` como página auxiliar de verificación de pago:

1. *Paso 1 · Contratar VEL* (`/p/contratar-vel.html`, actualmente `CONTRATAR A VEL.`) <- pegar `03-PAGINAS-CONTRATACION/06-contratar-vel.html`
2. *Paso 2 · Términos y Condiciones* (`/p/contrato-de-uso.html`, actualmente `CONTRATO DE USO.`) <- pegar `03-PAGINAS-CONTRATACION/07-contrato-de-uso.html`
3. *Paso 3 · Registro del suscriptor en la base de datos* (`/p/registro-vel.html`, actualmente `REGISTRO VEL.`) <- pegar `03-PAGINAS-CONTRATACION/08-registro-vel.html`
4. *Paso 4 · Pago mediante Mercado Pago* (`/p/pago-vel.html`, actualmente `PAGO VEL.`) <- pegar `03-PAGINAS-CONTRATACION/09-pago-vel.html`
5. *Auxiliar · Verificación de pago por webhook* (`/p/confirmacion-vel.html`, actualmente `CONFIRMACION VEL.`) <- pegar `03-PAGINAS-CONTRATACION/10-confirmacion-vel.html`
6. *Paso 5 · Descargar VEL* (`/p/descarga-vel.html`, actualmente `DESCARGA VEL.`) <- pegar `03-PAGINAS-CONTRATACION/13-descarga-vel.html`

### Paso 2 · Actualizar las otras 7 páginas estáticas ya existentes (sin borrarlas ni recrearlas)
Edita cada página **ya publicada** para conservar intacto su enlace permanente actual *(Nota: `02` y `03` ya se encuentran limpias en Blogger; las 12 actualizaciones pendientes están agrupadas en `VEL_03_PAGINAS_HTML_PARA_ACTUALIZAR.zip`)*:

- *¿Qué es VEL?* (`/p/que-es-vel.html`) <- `02-PAGINAS-INFORMACION/01-que-es-vel.html`
- *¿Cómo funciona VEL?* (`/p/como-funciona-vel.html`) <- `02-PAGINAS-INFORMACION/02-como-funciona-vel.html`
- *Seguridad y privacidad* (`/p/seguriad-y-privacidad.html`) <- `02-PAGINAS-INFORMACION/03-seguridad-y-privacidad.html`
- *Ayuda al usuario* (`/p/ayuda-al-usuario.html`) <- `02-PAGINAS-INFORMACION/04-ayuda-al-usuario.html`
- *Avisos importantes* (`/p/avisos-importantes.html`) <- `02-PAGINAS-INFORMACION/05-avisos-importantes.html`
- *Suscripciones y pagos* (`/p/suscripciones-y-pagos.html`) <- `03-PAGINAS-CONTRATACION/11-suscripciones-y-pagos.html`
- *Mi cuenta* (`/p/mi-cuenta_0933576604.html`) <- `03-PAGINAS-CONTRATACION/12-mi-cuenta.html`

### Paso 3 · Actualizar la portada existente (`incio.`)
1. Ve a **Entradas** y edita la entrada ya existente **`incio.`** (`/2026/11/incio.html`).
2. **No crees una segunda entrada.**
3. En **Vista HTML** + **Interpretar HTML escrito**, pega `02-PAGINAS-INFORMACION/00-portada-inicio.html` y pulsa **Actualizar**.

### Paso 4 · Instalar la plantilla XML (`01-PLANTILLA-BLOGGER/vel-plantilla-blogger.xml`)
1. Ve a **Tema -> flecha junto a Personalizar -> Restablecer -> Subir** (o **Editar HTML**).
2. Carga el contenido íntegro de `01-PLANTILLA-BLOGGER/vel-plantilla-blogger.xml` (idéntica a `VEL_01_PLANTILLA_BLOGGER_DEFINITIVA.xml`) y pulsa **Guardar**.
3. Verifica después de guardar que **Tema -> Configuración para móviles** siga en **«Escritorio»**.
4. Todos los estilos CSS, el logotipo SVG, la barra superior y los scripts necesarios están autocontenidos en la plantilla XML y en los fragmentos HTML; `04-RECURSOS/vel-blogger-estilos.css` es una copia de referencia sincronizada y `04-RECURSOS/vel-blogger-contrato.js` es un recurso antiguo no utilizado, por lo que no hace falta subir archivos CSS ni JS externos.

---

## 4. Recuperación inmediata ante cualquier fallo

Si al guardar el XML o revisar el blog notas cualquier problema:
1. Ve a **Tema -> flecha junto a Personalizar -> Restablecer -> Subir**.
2. Selecciona el archivo `.xml` descargado en la sección 1.
3. En segundos el blog volverá a la versión previa sin perder entradas ni páginas.
