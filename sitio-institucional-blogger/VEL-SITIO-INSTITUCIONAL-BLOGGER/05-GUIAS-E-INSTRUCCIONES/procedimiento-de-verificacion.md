# Procedimiento de Verificación Tras Cargar en Blogger

Ejecuta esta lista de control inmediatamente después de completar los 4 pasos de instalación en `https://proyecto-vel.blogspot.com/`:

## 1. Portada (`https://proyecto-vel.blogspot.com/`)
- [ ] Carga la portada VEL única (sin entradas duplicadas ni título/fecha/caja de comentarios de Blogger).
- [ ] El logotipo SVG, el título `VEL` y el lema *«Tu información. Tu CORE. Tu control.»* se muestran con el fondo azul petróleo/oscuro.
- [ ] La barra superior (`.vel-topbar`) **no** aparece en la portada.
- [ ] Botón `CONTRATAR VEL` dirige a `/p/contratar-vel.html`.
- [ ] Botón `ACCEDER A VEL` dirige a `https://vel-core-cloudflare-01.pb927057.workers.dev/`.
- [ ] No existe botón `AVISOS IMPORTANTES` duplicado en el encabezado; el acceso permanece en la 7.ª tarjeta (`Avisos importantes` -> `/p/avisos-importantes.html`).
- [ ] Las 7 tarjetas abren sus respectivas páginas sin error 404.

## 2. Páginas internas (Área A y Área B)
- [ ] Las 7 páginas restantes (`/p/que-es-vel.html`, `/p/como-funciona-vel.html`, `/p/seguriad-y-privacidad.html`, `/p/ayuda-al-usuario.html`, `/p/suscripciones-y-pagos.html`, `/p/mi-cuenta_0933576604.html`, `/p/avisos-importantes.html`) conservan su contenido actualizado y dirección permanente sin marcas `` ```html ``.
- [ ] Las 6 páginas existentes del Área B (`/p/contratar-vel.html`, `/p/contrato-de-uso.html`, `/p/registro-vel.html`, `/p/pago-vel.html`, `/p/confirmacion-vel.html`, `/p/descarga-vel.html`) fueron editadas en sus registros existentes (sin sufijos `_xx.html`), reflejan el recorrido de 5 pasos (con `/p/confirmacion-vel.html` como verificación auxiliar) y abren con `HTTP 200`.
- [ ] En todas las páginas internas aparece la barra superior `.vel-topbar` y el enlace activo coincide con la sección actual.
- [ ] Todos los enlaces `Inicio`, `Volver` y `Volver a VEL` regresan directamente a `https://proyecto-vel.blogspot.com/`.

## 3. Recorrido de cinco pasos y validaciones en servidor
- [ ] El stepper muestra exactamente 5 pasos en orden consecutivo: `1. Contratar VEL`, `2. Términos y Condiciones`, `3. Registro del suscriptor en la base de datos`, `4. Pago mediante Mercado Pago`, `5. Descargar VEL`.
- [ ] En `/p/contrato-de-uso.html` (Paso 2), el contenido del contrato (`#vel-contrato-texto`) se conserva intacto y la casilla habilita pasar al Paso 3 (`/p/registro-vel.html`).
- [ ] En `/p/registro-vel.html` (Paso 3), el acceso con Firebase Auth Email Link registra en `suscriptores/{uid}` vía `POST /api/account` (`{ action: 'register' }` y `{ action: 'accept_contract', accepted: true }`) sin inventar campos.
- [ ] En `/p/pago-vel.html` (Paso 4), `POST /api/create-preference` inicia Checkout Pro en modalidad `manual_30d` (sin renovación automática) y la confirmación depende únicamente del webhook en el servidor.
- [ ] En `/p/descarga-vel.html` (Paso 5), el botón de descarga permanece bloqueado hasta que `GET /api/download-package?format=json` devuelva `authorized: true`.

## 4. Dispositivos móviles (`?m=1`) y configuración obligatoria
- [ ] Verificar en Blogger **Tema -> Configuración para móviles** que siga activo el modo **«Escritorio»** (obligatorio para conservar el renderizado institucional de la portada en móviles).
- [ ] Abrir `https://proyecto-vel.blogspot.com/` y `/p/contratar-vel.html` desde teléfono o vista móvil del navegador: sin desbordamiento horizontal, botones y tarjetas apilados en una columna y sin `<br />` intrusivos.
