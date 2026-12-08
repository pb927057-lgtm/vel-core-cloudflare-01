# SERVICIO EXTERNO — BLOGGER Y MERCADO PAGO

Guía oficial de integración, configuración y diagnóstico del portal institucional en **Blogger** y la pasarela de cobros en **Mercado Pago** para **VEL 0.1**.

---

## 1. Para qué se usan en VEL

- **Blogger (`https://proyecto-vel.blogspot.com`):**
  - Funciona como portal público de información legal, contratación, gestión comercial y entrada autorizada de clientes a la PWA de VEL.
  - Aloja el bloque HTML/JS oficial definido en `blogger/vel-contratacion-mercadopago.html` y la página legal del contrato oficial vigente (`https://proyecto-vel.blogspot.com/p/contrato-de-uso.html`, versión `1.2`).
- **Mercado Pago (Checkout Pro y Webhooks):**
  - Procesa los cobros de suscripción mensual de 30 días de VEL (`manual_30d`, con compatibilidad histórica de cancelación `preapproval`).
  - Notifica al backend de Cloudflare (`/api/payment-webhook` y compatibilidad `/api/mercadopago-webhook`) con firma HMAC-SHA256 (`x-signature`) para activar, renovar o revertir automáticamente la suscripción en Firestore.

---

## 2. Cómo acceder a los paneles

- **Blogger:** acceder a `https://www.blogger.com/` con la cuenta propietaria del blog `proyecto-vel`.
- **Mercado Pago Developers / Cuenta Vendedor:** acceder a `https://www.mercadopago.com/` (panel de cuenta vendedor y sección **Tus integraciones / Developers** para credenciales y webhooks).

---

## 3. Qué proyectos o servicios corresponden exactamente

- **Portal Blogger:** `https://proyecto-vel.blogspot.com`
- **Contrato oficial vigente:** `https://proyecto-vel.blogspot.com/p/contrato-de-uso.html` (`OFFICIAL_CONTRACT_VERSION = '1.2'`)
- **Plantilla en el repositorio:** `blogger/vel-contratacion-mercadopago.html`
- **Endpoints de Cloudflare Workers conectados al portal y cobros:**
  - `/api/get-pricing` y `/api/admin-pricing`
  - `/api/account` (`GET`, `POST` registro/aceptación de contrato, `DELETE` baja de cuenta)
  - `/api/create-preference` (y compatibilidad `/api/create-subscription`)
  - `/api/payment-webhook` (y compatibilidad `/api/mercadopago-webhook`)
  - `/api/download-package` (entrega enlace con pase `vel_pass` si la suscripción está activa o en gracia)
  - `/api/cancel-subscription`
- **Módulos compartidos en Cloudflare:** `cloudflare/shared/corsBlogger.ts`, `cloudflare/shared/mercadopago.ts`, `cloudflare/shared/pricingService.ts`, `cloudflare/shared/paymentRenewalService.ts`, `cloudflare/shared/subscriptionAccess.ts`.

---

## 4. Qué configuraciones requiere

### En Blogger

1. Publicar una página estática en la ruta `/p/contrato-de-uso.html` con el texto vigente de la versión `1.2`.
2. Insertar el contenido de `blogger/vel-contratacion-mercadopago.html` en la página/entrada de contratación, verificando que:
   - `data-vel-base` y `DEFAULT_VEL_BASE` apunten a `https://vel-core-cloudflare-01.pb927057.workers.dev`.
   - Contenga la configuración pública del SDK web de Firebase (`proyecto-vel`) para autenticar por Email Link al cliente.
3. Agregar `proyecto-vel.blogspot.com` en **Firebase Console → Authentication → Settings → Authorized domains**.

### En Mercado Pago

1. Tener aplicación creada en **Tus integraciones** con credenciales de producción (`APP_USR-...`) o pruebas según el entorno.
2. Configurar **Webhooks** apuntando al endpoint del Worker:
   - `https://vel-core-cloudflare-01.pb927057.workers.dev/api/payment-webhook`
   - Evento principal: **Pagos (`payment`)**.
3. Copiar la clave secreta de firma de Webhook (`x-signature`) hacia Cloudflare Workers.

### En Firestore (`configuracion_comercial/precios`)

- Debe existir configurado el precio vigente (o inicializarlo mediante `/api/admin-pricing`), ya que `get-pricing` valida su disponibilidad en Firestore antes de generar preferencias de cobro.

---

## 5. Qué variables o secretos utiliza

*Todos los secretos de Mercado Pago residen exclusivamente en Cloudflare Workers; nunca en `blogger/vel-contratacion-mercadopago.html` ni en `src/`. Render no forma parte de la arquitectura activa.*

| Variable (en Cloudflare Workers) | Tipo | Uso exacto |
|---|---|---|
| `MP_ACCESS_TOKEN` | Secret | Access Token del vendedor para crear preferencias en `api.mercadopago.com/checkout/preferences` y consultar pagos. |
| `MP_WEBHOOK_SECRET` | Secret | Clave secreta para verificar firma HMAC-SHA256 del encabezado `x-signature` en `/api/payment-webhook`. |
| `MP_WEBHOOK_MAX_AGE_SECONDS` | Env | Tolerancia máxima de antigüedad de firma webhook (predeterminado `172800` = 48 h). |
| `VEL_ACTIVATION_SECRET` | Secret | Clave para firmar pases temporales `vel_pass` emitidos por `/api/download-package`. |
| `VEL_PORTAL_RETURN_URL` | Env | URL de retorno (`back_urls`) tras completar/cancelar el pago en Mercado Pago. |
| `BLOGGER_ORIGIN` | Env | Orígenes CORS adicionales si el blog utiliza dominio distinto a `https://proyecto-vel.blogspot.com`. |

---

## 6. Cómo se conecta o verifica

1. Abrir `https://proyecto-vel.blogspot.com` en el navegador y verificar en consola/red que `GET https://vel-core-cloudflare-01.pb927057.workers.dev/api/get-pricing` responda HTTP `200` con monto y moneda sin bloqueo CORS.
2. Iniciar sesión con Email Link en el portal Blogger y verificar que aparece el estado de alta (`/api/account`) y la aceptación de contrato `1.2`.
3. Verificar que al iniciar un pago se genera una preferencia de Mercado Pago (`init_point` `https://...`) vinculada al `uid` de Firebase (`external_reference`).
4. Verificar pruebas automatizadas locales de la integración: `test/test-blogger-mercadopago.ts` y `test/test-commercial.ts`.

---

## 7. Cómo se actualiza la configuración

- **Cambio de tarifa mensual:** actualizar mediante el flujo administrativo `/api/admin-pricing` (`cloudflare/shared/pricingService.ts`), nunca hardcodeando precios en Blogger.
- **Cambio de contrato:** requiere coordinar `OFFICIAL_CONTRACT_VERSION`, `OFFICIAL_CONTRACT_URL`, `firestore.rules`, `src/services/firestore.ts`, `cloudflare/shared/types.ts` y `blogger/vel-contratacion-mercadopago.html` (no cambiar un solo archivo de forma aislada porque el sistema exige coincidencia estricta de versión `1.2`).
- **Rotación de credenciales Mercado Pago:** actualizar `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` en Cloudflare Workers y verificar que los webhooks respondan HTTP `200`.

---

## 8. Cómo detectar y resolver errores de conexión

| Error observado | Causa probable | Resolución |
|---|---|---|
| Bloqueo CORS en el navegador dentro de Blogger | Dominio de Blogger modificado (por ejemplo dominio propio `.com` o subdominio distinto) | Añadir el origen exacto en `BLOGGER_ORIGIN` dentro de Cloudflare Workers (o revisar `cloudflare/shared/corsBlogger.ts`). |
| Error `503` al consultar tarifa en Blogger | No existe el documento `configuracion_comercial/precios` o falta credencial Firebase en el Worker | Verificar `FIREBASE_SERVICE_ACCOUNT` en Cloudflare y asegurar configuración inicial de tarifa. |
| Error `No se pudo registrar la aceptación del contrato` antes de pagar | Cuenta anónima, cuenta técnica reservada (`soporte@vel.com`, `admin@vel.com`, `pb927057@gmail.com`) o versión/URL distinta a `1.2` | Ingresar con correo de cliente real por Email Link y verificar que `firestore.rules` vigentes estén publicadas. |
| El usuario pagó en Mercado Pago pero VEL sigue «pendiente_pago» | Webhook rechazado por firma `MP_WEBHOOK_SECRET` incorrecta, URL de notificación errónea o `MP_ACCESS_TOKEN` faltante | Revisar en Mercado Pago el historial de notificaciones Webhook, confirmar `MP_WEBHOOK_SECRET` y `APP_BASE_URL` en Cloudflare Workers. |
| Botón «Entrar a VEL» no habilitado tras el pago | El webhook aún no completó o la sesión en Blogger no se actualizó | Recargar estado en el portal Blogger para consultar `/api/download-package?format=json` y confirmar estado `activa`. |
