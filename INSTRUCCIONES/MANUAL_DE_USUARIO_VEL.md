# MANUAL DE USUARIO Y OPERACIÓN — VEL 0.1

Guía completa, práctica y paso a paso para instalar, configurar, conectar y usar **VEL 0.1** en el día a día. Está redactada con lenguaje claro y corresponde exactamente a las funciones implementadas en el proyecto actual.

---

## 1. Qué es VEL y cuál es su finalidad

**VEL** es una aplicación web instalable (**PWA**) pensada para proteger y centralizar información personal importante (fotos, vídeos, notas, documentos, archivos recibidos desde WhatsApp y registros voluntarios de llamadas o contactos) sin depender de almacenamiento personal en la nube.

Su principio central es simple:

- Tus archivos, notas y capturas **no se guardan en Firebase, Cloudflare ni Render**.
- La información personal viaja cifrada de extremo a extremo (**E2EE**) directamente de un teléfono a otro mediante una conexión temporal en memoria RAM y queda custodiada localmente en tu dispositivo principal (**VEL CORE**).
- Si deseas liberar espacio en el teléfono que llevas en la calle (**VEL MÓVIL**), puedes borrar el elemento del móvil sin perder la copia guardada en **VEL CORE**.

---

## 2. Diferencias entre VEL CORE y VEL MÓVIL

VEL funciona con **dos dispositivos** que cumplen roles distintos y complementarios:

| Aspecto | VEL CORE (`CORE`) | VEL MÓVIL (`TERMINAL`) |
|---|---|---|
| **Función principal** | Teléfono custodio y bóveda local (idealmente en casa o lugar seguro). | Teléfono de uso diario que llevas contigo. |
| **Qué crea o captura** | Puede crear notas locales (`Nueva nota`) y recibe todas las copias enviadas desde VEL MÓVIL. | Captura fotos y vídeos con `Cámara VEL`, importa galería/archivos, crea notas, recibe archivos desde WhatsApp/Android y registra llamadas/contactos en `Llamadas`. |
| **Custodia de copias** | Conserva la copia definitiva en su almacenamiento local (`IndexedDB`). | Conserva los elementos hasta que decides enviarlos o borrarlos del móvil. |
| **Qué pasa al borrar un elemento** | Pregunta `¿Eliminar permanentemente esta copia de VEL CORE?` y la borra de forma definitiva de CORE. | Pregunta `¿Borrar de este móvil? La copia que ya enviaste a VEL CORE seguirá intacta.` |
| **Emparejamiento** | Genera el **código de 6 dígitos** (válido por 5 minutos) para vincular el móvil. | Ingresa el **código de 6 dígitos** mostrado por VEL CORE y pulsa `Conectar con mi CORE`. |
| **Ajustes exclusivos** | Cambiar o desvincular el VEL MÓVIL actual (`Cambiar dispositivo`) sin perder copias locales de CORE. | Ingresar un código nuevo de CORE cuando necesites revincular o dar de baja tu acceso comercial. |

---

## 3. Arquitectura y funcionamiento general (explicado sencillo)

1. **En cada teléfono (navegador / PWA):**
   - La interfaz funciona localmente en tu navegador como aplicación instalada (`VEL`).
   - Cada instalación genera su propia identidad criptográfica dentro de la base local del navegador (`IndexedDB`, base `VelLocalDB`). Esa identidad identifica de forma única si el teléfono es `VEL-CORE-...` o `VEL-MOV-...`.
2. **Canal de transmisión directo (Relay WebSocket en Render):**
   - Cuando ambos teléfonos están abiertos y conectados, se comunican por WebSocket seguro (`wss://server-vel.onrender.com`).
   - El servidor Relay **solo verifica identidades autorizadas y pasa paquetes ya cifrados en memoria RAM**. Si VEL CORE está apagado o desconectado, el Relay no guarda tus fotos ni crea colas en la nube: el elemento queda como *Pendiente* en VEL MÓVIL para reintentarlo cuando VEL CORE vuelva a conectarse.
3. **Servicios de control y suscripción (Cloudflare Workers + Firebase):**
   - Los endpoints en Cloudflare (`https://vel-core-cloudflare-01.pb927057.workers.dev/api/*`) y la base Firestore (`proyecto-vel`) gestionan únicamente metadatos técnicos de registro, vinculación, autorizaciones y estado comercial de la suscripción. Nunca reciben tus notas, fotos, vídeos ni archivos.
4. **Portal de contratación y contrato (Blogger + Mercado Pago):**
   - La suscripción se contrata desde el portal web oficial en Blogger (`https://proyecto-vel.blogspot.com`) previa aceptación del contrato oficial vigente (versión `1.2`) y pago con Mercado Pago.

---

## 4. Suscripciones y contratación

El emparejamiento y la transmisión hacia VEL CORE requieren una cuenta comercial con **suscripción activa**.

### Cómo contratar o activar tu suscripción

1. **Qué hacer y dónde:** Abre el portal oficial en Blogger (`https://proyecto-vel.blogspot.com`), sección de acceso / contratación VEL.
2. **Paso de identificación:** Ingresa tu correo electrónico y solicita el enlace de acceso sin contraseña.
3. **Qué ocurre:** Firebase Authentication envía un enlace de inicio de sesión a tu correo. Haz clic en ese enlace desde el mismo navegador para validar tu cuenta comercial.
4. **Aceptación del contrato oficial:** En la misma pantalla verás el enlace al contrato oficial vigente (`https://proyecto-vel.blogspot.com/p/contrato-de-uso.html`, versión `1.2`). Marca la aceptación para continuar. El sistema registra la aceptación en Firestore antes de habilitar el pago.
5. **Pago con Mercado Pago:** Selecciona el botón de suscripción/pago para abrir **Mercado Pago Checkout Pro** y completar la operación.
6. **Resultado esperado:** Cuando Mercado Pago confirma el pago mediante webhook en Cloudflare, tu ficha pasa a estado activo por **30 días**, se habilita el botón **Entrar a VEL** y puedes vincular tu cuenta a tus dispositivos (ya sea mediante enlace con pase temporal `vel_pass` o iniciando sesión con tu correo dentro de `⚙ Ajustes` / Paso 2).

### Estados posibles de la suscripción dentro de VEL

- **Activa:** Puedes vincular CORE y MÓVIL, conectarte al Relay y transferir notas y archivos.
- **Período de gracia / Pendiente:** Si está por vencer o vencida, VEL muestra un aviso claro (`Suscripción requerida para conectar y enviar` o `Suscripción mensual vencida`) y bloquea nuevas vinculaciones o envíos hasta regularizar el pago.
- **Cancelada / Cuenta dada de baja:** Las copias ya guardadas dentro de **VEL CORE** **no se borran**; permanecen en el almacenamiento local del teléfono CORE, aunque se revocan las vinculaciones activas en el servidor.

---

## 5. Configuración inicial paso a paso

Antes de emparejar tus teléfonos, sigue estos pasos en cada uno (primero en **Teléfono 1 — VEL CORE**, luego en **Teléfono 2 — VEL MÓVIL**):

### Paso 1: Instalar VEL como aplicación (PWA)

1. **Dónde hacerlo:** En Chrome (Android) o Safari (iOS), abre la URL oficial de VEL en producción (`https://vel-core-cloudflare-01.pb927057.workers.dev`).
   - *Nota importante:* No uses direcciones locales ni vistas previas de desarrollo para uso real ni para compartir desde WhatsApp, ya que en esos entornos el Service Worker se desactiva automáticamente.
2. **Qué hacer:**
   - En **Android (Chrome):** Toca el botón de instalación mostrado en el Paso 1 de VEL o abre el menú del navegador (`⋮`) y elige **Instalar aplicación** / **Agregar a la pantalla principal**.
   - En **iPhone/iPad (Safari):** Toca **Compartir** (cuadrado con flecha) y selecciona **Agregar a inicio**.
3. **Resultado esperado:** Aparece el ícono **VEL** en la pantalla de inicio de tu teléfono. Ábrelo desde ese ícono para trabajar en modo independiente (`standalone`).

### Paso 2: Elegir el rol del teléfono y asociar tu cuenta

1. **Dónde hacerlo:** En la pantalla inicial de VEL (Paso 2), cuando el dispositivo todavía no tiene identidad creada.
2. **Qué hacer:**
   - En el teléfono que quedará resguardando las copias, selecciona **VEL CORE — Teléfono principal (en casa)**.
   - En el teléfono que llevarás contigo cada día, selecciona **VEL MÓVIL — Teléfono diario (contigo)**.
   - Inicia sesión con tu correo electrónico (mediante enlace mágico sin contraseña) o utiliza el acceso con pase de suscripción recibido desde el portal Blogger si ingresaste desde allí.
3. **Resultado esperado:** VEL crea la identidad criptográfica local del dispositivo (`VEL-CORE-...` o `VEL-MOV-...`) en `IndexedDB`, la registra en el servidor y avanza al Paso 3 (emparejamiento) o directamente al panel principal si ya estaba vinculado.

---

## 6. Emparejamiento de dispositivos (1 solo paso)

Necesitas tener ambos teléfonos encendidos y con conexión a internet al mismo tiempo durante unos segundos.

### En VEL CORE (Teléfono 1)

1. **Dónde hacerlo:** En el Paso 3 (**Conecta tu VEL MÓVIL**) o dentro de **⚙ Ajustes → Generar código para VEL MÓVIL** si estás vinculando un nuevo móvil.
2. **Qué hacer:** Espera a que aparezca el **código numérico de 6 dígitos** en pantalla (o pulsa generar si expiró). El código dura **5 minutos**.
3. **Resultado esperado:** En pantalla se muestra el código de 6 dígitos y el estado queda esperando la conexión del móvil.

### En VEL MÓVIL (Teléfono 2)

1. **Dónde hacerlo:** En el Paso 3 (**Conecta con tu VEL CORE**).
2. **Qué hacer:** Escribe el **código de 6 dígitos** que ves en VEL CORE y pulsa **Conectar con mi CORE**.
3. **Resultado esperado:** Ambos dispositivos validan la operación en tiempo real sobre el Relay y confirman la vinculación en Firestore. En segundos pasan al **Paso 4 (Panel diario)** mostrando el indicador verde **CONECTADO con tu VEL CORE** / **CONECTADO con tu VEL MÓVIL**.

---

## 7. Uso diario y funcionamiento de todas las funciones disponibles

Una vez vinculados, tanto CORE como MÓVIL trabajan desde el **Panel diario** (Paso 4).

### 7.1. Barra de estado y conexión

- **Dónde mirar:** Parte superior del Panel diario.
- **Estados habituales:**
  - **CONECTADO con tu VEL CORE / VEL MÓVIL:** Ambos teléfonos están en línea y listos para transmitir de inmediato.
  - **CONECTADO al servidor · VEL CORE no está en línea:** Tu móvil tiene internet, pero el teléfono CORE está cerrado, sin red o en reposo.
  - **Conectar (botón manual):** Si estabas sin internet o el Relay se suspendió por inactividad (en el plan gratuito de Render el primer despertar tarda ~30 a 50 segundos), pulsa **Conectar** para restablecer el canal.

### 7.2. Cámara propia de VEL (`Cámara VEL`) en VEL MÓVIL

Permite sacar fotos o grabar vídeos sin que pasen por la carpeta `DCIM` ni por la galería del sistema del teléfono.

1. **Dónde hacerlo:** Panel de **VEL MÓVIL** → botón **Cámara VEL**.
2. **Qué hacer para foto:**
   - Acepta los permisos de cámara cuando el navegador los pida.
   - Selecciona el modo **Foto**, alterna cámara trasera/frontal si lo necesitas y pulsa el botón de captura.
   - Revisa la vista previa y confirma guardar.
3. **Qué hacer para vídeo:**
   - Selecciona el modo **Vídeo** (también pedirá permiso de micrófono si grabas audio).
   - Pulsa iniciar grabación. Ten en cuenta el límite técnico de **100 MB por archivo** (la cámara muestra aviso preventivo a los **80 MB** y detiene automáticamente de forma segura al acercarse a **92 MB** para proteger la memoria del teléfono).
   - Si cambias de app o apagas la pantalla mientras grabas, VEL intenta recuperar los fragmentos ya capturados hasta ese instante sin generar archivos vacíos.
4. **Resultado esperado:** La foto o vídeo se guarda directamente en el `IndexedDB` de VEL MÓVIL y se envía cifrado a VEL CORE mediante el flujo estándar de transferencia (`addFiles()`). Nunca aparece en la galería pública ni en `DCIM`.

### 7.3. Galería, Archivo y Nueva nota

- **Galería (VEL MÓVIL):**
  - *Dónde:* Botón **Galería**.
  - *Qué hacer:* Elige una o varias fotos/vídeos ya existentes en el teléfono.
  - *Resultado esperado:* Se copian a `IndexedDB` (máximo **100 MB** por archivo) y se encolan para cifrado y envío a VEL CORE.
- **Archivo (VEL MÓVIL):**
  - *Dónde:* Botón **Archivo**.
  - *Qué hacer:* Selecciona documentos PDF, TXT, ZIP, audios o cualquier archivo local de hasta **100 MB**.
  - *Resultado esperado:* Queda almacenado en `IndexedDB` con verificación de integridad **SHA-256** y listo para transmitirse a CORE.
- **Nueva nota (VEL MÓVIL y VEL CORE):**
  - *Dónde:* Botón **Nueva nota**.
  - *Qué hacer:* Escribe título/contenido y pulsa **Guardar y enviar** (en MÓVIL) o **Guardar en VEL CORE** (en CORE).
  - *Resultado esperado:* Se guarda localmente y, si estás en MÓVIL con CORE en línea, se copia cifrada a VEL CORE.

### 7.4. Integración con WhatsApp y menú Compartir de Android

VEL incluye **recepción** desde WhatsApp/Android y **envío voluntario** hacia WhatsApp u otras apps.

#### A. Recibir desde WhatsApp hacia VEL (Web Share Target privado)

*Requisito previo obligatorio:* La PWA de **VEL** debe estar **instalada en Android** desde el dominio de producción HTTPS (`vel-core-cloudflare-01.pb927057.workers.dev`).

1. **Dónde hacerlo:** Dentro de **WhatsApp** (o la app de origen en Android), selecciona una o varias fotos, vídeos, documentos, notas de voz (`.opus`, `.ogg`, `.m4a`, `.mp3`), tarjetas de contacto (`.vcf`), textos, enlaces o un chat exportado (`.txt` o `.zip`).
2. **Qué hacer:**
   - Toca el ícono **Compartir** de Android.
   - Elige **VEL** en la lista de aplicaciones destino.
   - VEL se abre automáticamente y muestra una pantalla de confirmación con el detalle de lo recibido (cantidad de archivos, tamaño total hasta **150 MB** por lote y **100 MB** por archivo, o nota de texto/enlace).
   - Elige **Confirmar y guardar/enviar** (o **Descartar** si no quieres incorporarlo).
3. **Resultado esperado:**
   - El Service Worker guarda temporalmente lo compartido en la bandeja local `vel_shared_inbox` de `IndexedDB` **sin enviarlo a Cloudflare ni a `CacheStorage`**.
   - Tras tu confirmación, los archivos y notas pasan a la bóveda local de VEL MÓVIL, se cifran y se envían hacia VEL CORE; luego la bandeja temporal se limpia automáticamente.

#### B. Enviar desde VEL hacia WhatsApp u otras aplicaciones (`COMPARTIR`)

1. **Dónde hacerlo:** Toca cualquier elemento de la lista en VEL MÓVIL o VEL CORE para abrir su vista previa (`ItemPreviewModal`), y pulsa el botón **COMPARTIR**.
2. **Qué hacer:**
   - Aparecerá un aviso obligatorio explicando que el archivo o nota **saldrá del entorno cifrado E2EE de VEL** al entregarse a otra aplicación.
   - Confirma si estás de acuerdo.
   - Si tu navegador admite compartir archivos nativamente (`Web Share API`), se abrirá el selector del sistema para elegir WhatsApp u otra app. Si el dispositivo o formato no lo admite, VEL ofrece descargar una copia local para que puedas adjuntarla manualmente.
3. **Resultado esperado:** El destinatario recibe el elemento únicamente cuando tú lo autorizas de forma manual y consciente.

### 7.5. Telefonía voluntaria, contactos y registro de llamadas (`Llamadas`)

Por seguridad y arquitectura de navegador PWA, VEL **no lee automáticamente tu historial de llamadas del sistema ni graba llamadas en segundo plano**. Todo registro es **100 % voluntario**.

1. **Dónde hacerlo:** Panel de **VEL MÓVIL** → botón **Llamadas** (abre `CallRecordModal`).
2. **Qué puedes hacer dentro de este módulo:**
   - **Seleccionar contacto:** Usa el selector del navegador (`Seleccionar contacto del teléfono` si tu Chrome Android lo soporta), importa un archivo de contacto `.vcf` o escribe manualmente nombre y teléfono.
   - **Iniciar llamada o chat:** Pulsa los botones rápidos para abrir el marcador telefónico (`tel:...`) o un chat directo de WhatsApp (`https://wa.me/...`) con confirmación previa.
   - **Registrar una llamada hacia CORE:** Elige el tipo (`Saliente`, `Entrante` o `Perdida`), añade duración aproximada, notas de la conversación y, si lo deseas, adjunta archivos o notas de voz relacionadas (hasta **100 MB** cada uno).
3. **Resultado esperado:** VEL guarda y envía a VEL CORE una **nota estructurada** con fecha/hora, contacto, dirección y resumen, junto con cualquier archivo adjunto cifrado E2EE.

### 7.6. Gestión de copias, vista previa y borrado

- **Filtros por tipo:** En el listado principal puedes filtrar entre **Todo**, **Notas**, **Fotos**, **Vídeos** y **Archivos**.
- **Vista previa:** Toca cualquier elemento para leer la nota completa, ver la fotografía, reproducir el vídeo o descargar/compartir el documento.
- **Reintento manual de pendientes:** Si en VEL MÓVIL quedaron elementos como *Pendiente* o *Error* porque CORE estaba desconectado, reconecta ambos equipos y pulsa el botón de reintentar/enviar del elemento o de la cola.
- **Borrado seguro por rol:**
  - Borrar en **VEL MÓVIL** solo libera espacio en el móvil; **la copia en VEL CORE permanece intacta**.
  - Borrar en **VEL CORE** elimina definitivamente la copia del dispositivo custodio.

---

## 8. Ajustes, cambio de móvil y revocación

1. **Dónde hacerlo:** Pulsa el ícono de engranaje (**⚙ Ajustes**) arriba a la derecha.
2. **Qué puedes consultar o hacer:**
   - Ver el identificador técnico del dispositivo (`VEL-CORE-...` o `VEL-MOV-...`), huella pública y estado de la suscripción.
   - **En VEL CORE — Cambiar o desvincular VEL MÓVIL:** Genera un código para vincular un móvil nuevo o revoca el móvil anterior. Al revocarlo, el móvil viejo pierde autorización en el Relay y en Firestore y **no recibe copias de lo que ya está guardado en VEL CORE**.
   - **Cambiar rol del dispositivo:** Disponible de forma controlada cuando necesitas reconfigurar un teléfono.
   - **Dar de baja la cuenta comercial:** Requiere escribir la palabra de confirmación `ELIMINAR CUENTA`; cancela renovaciones en el servidor y revoca dispositivos vinculados **sin borrar las copias locales que ya residen en VEL CORE**.

---

## 9. Resolución de problemas frecuentes

| Síntoma | Causa más probable | Qué hacer paso a paso |
|---|---|---|
| **VEL no aparece al tocar Compartir en WhatsApp** | Estás usando una pestaña web sin instalar o una URL preview (`localhost` / `*.run.app`), o falta actualizar la PWA instalada. | Abre `https://vel-core-cloudflare-01.pb927057.workers.dev` en Chrome Android, desinstala copias viejas si las hubiera, instala la app desde el Paso 1 y espera que tome la última versión del Service Worker. |
| **El envío queda en estado «Pendiente» y no llega a CORE** | VEL CORE está cerrado, con la pantalla bloqueada en segundo plano o sin internet. | Abre VEL en el teléfono CORE, espera a que muestre `CONECTADO con tu VEL MÓVIL` y vuelve a intentar el envío en MÓVIL. |
| **Demora 30–50 segundos en conectar tras un tiempo sin uso** | El servidor Relay gratuito en Render entra en suspensión tras ~15 minutos sin sockets abiertos. | Mantén ambos teléfonos abiertos 40 segundos o pulsa **Conectar** cuando termine de despertar el servidor. |
| **Aviso «Suscripción requerida» o «Suscripción mensual vencida»** | La suscripción expiró, está pendiente de pago o no fue vinculada en `⚙ Ajustes`. | Ingresa a `https://proyecto-vel.blogspot.com` para verificar/renovar el pago y luego verifica tu correo en VEL. |
| **Error «El archivo supera el límite de 100 MB»** | El archivo o vídeo grabado excede el máximo soportado por `VelLocalStore` (`100 MB`). | Divide archivos grandes o graba vídeos en tramos más cortos (Cámara VEL corta de forma segura antes de `92 MB`). |
| **No abre la cámara o el micrófono en `Cámara VEL`** | Permiso denegado en Android/navegador o el dispositivo no tiene cámara disponible. | Ve a Configuración de Chrome → Permisos del sitio → Cámara y Micrófono para `vel-core-cloudflare-01.pb927057.workers.dev` y habilítalos. |
| **No aparece el botón de selector de contactos en `Llamadas`** | El navegador actual (por ejemplo escritorio o iOS Safari) no implementa Contact Picker API. | Usa las alternativas integradas dentro del mismo modal: **Importar archivo .vcf** o **Ingreso manual**. |
