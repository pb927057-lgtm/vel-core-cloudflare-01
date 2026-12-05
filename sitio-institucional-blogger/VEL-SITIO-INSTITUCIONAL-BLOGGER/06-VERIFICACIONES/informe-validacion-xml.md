# Informe de Validación XML (`vel-plantilla-blogger.xml` / `VEL_01_PLANTILLA_BLOGGER_DEFINITIVA.xml`)

- **Archivo verificado:** `01-PLANTILLA-BLOGGER/vel-plantilla-blogger.xml` (idéntico byte a byte a `VEL_01_PLANTILLA_BLOGGER_DEFINITIVA.xml`)
- **SHA-256:** `cc59950048f29c2f4102c6f4c37a6b7b017987db948f619ce3bd4bf1529f3250`
- **Tamaño:** `121234` bytes (`3397` líneas)
- **Resultado del parser XML (validación estructural con prefijos nativos Blogger `macro`/`mexpr` heredados de `Simple`):** **Válido (etiquetas y bloques bien cerrados)**
- **Elemento raíz:** `{http://www.w3.org/1999/xhtml}html`

## Comprobaciones estructurales reales sobre la plantilla definitiva (base Blogger Simple v2)
- Base preservada del tema original `theme-4527838665192526750.xml`: **Presente** (`b:version='2'`, sin `b:css='false'`)
- Secciones `<b:section>` declaradas: **`12`** (más `7` `<b:section-contents>`)
- Widgets `<b:widget>` declarados: **`14`** (incluyendo `Blog1` íntegro con sus **`23`** `<b:includable>`)
- Total de componentes `<b:includable>`: **`45`**
- Variables de diseño `<Variable>`: **`76`**
- Inclusión `<b:include data='blog' name='all-head-content'/>`: **Presente** (True)
- Condicional corregido `cond='not data:view.isHomepage'` para `.vel-topbar`: **Presente** (True)
- Ausencia de sintaxis no estándar `!data:view.isHomepage`: **Confirmada** (True)
- Estilos VEL integrados en `<style type='text/css'>` con alcance `body:not(#layout)` (incluye `.vel-step--locked` sin animación hover): **Presente** (True)
- Script activo de navegación `#vel-nav` (reconoce los 5 pasos del recorrido y las pantallas auxiliares del Área B) y pie `.vel-footer` autocontenidos: **Presentes** (True)

## Requisito operativo de configuración móvil en Blogger
- Dado que `Blog1` conserva el bloque nativo `<b:if cond='data:mobile'>` -> `mobile-index-post`, **Tema -> Configuración para móviles** debe mantenerse en modo **«Escritorio»** para que `https://proyecto-vel.blogspot.com/?m=1` conserve el renderizado institucional completo de la portada.

*Nota de alcance:* La estructura XML y las etiquetas `b:` / `macro:` están validadas localmente; la compilación definitiva dentro del servidor de Google Blogger se ejecutará únicamente cuando el usuario autorice guardar o restablecer el XML en *Tema*.
