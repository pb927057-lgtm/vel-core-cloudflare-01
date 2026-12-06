# SERVICIO EXTERNO — GITHUB

Guía oficial sobre el papel de **GitHub** en **VEL 0.1**, su estructura de repositorio y las reglas estrictas de seguridad antes de subir cambios.

---

## 1. Para qué se usa en VEL

GitHub funciona como **repositorio fuente de control de versiones** para almacenar el código limpio de VEL 0.1 y servir como origen para despliegues autorizados hacia **Cloudflare Workers** o **Render** (en el caso de `server-vel-repo/`).

*Estado verificado actualmente (`MODIFICACIONES_VEL.md`):* las modificaciones recientes realizadas en el entorno de trabajo existen localmente y **no deben subirse ni hacerse push a GitHub sin autorización expresa**.

---

## 2. Cómo acceder al panel

1. Inicia sesión en **GitHub** (`https://github.com/`).
2. Accede a la cuenta propietaria y abre el repositorio correspondiente dentro de la organización/perfil.

---

## 3. Qué proyecto o servicio corresponde exactamente

- **Repositorio principal identificado en la documentación y configuración del proyecto:** `pb927057-lgtm/vel-core-cloudflare-01`
- **Paquete independiente relacionado con el servidor Relay:** `server-vel-repo/` (pensado para alojar o desplegar el servidor Node.js de Render de forma aislada respecto al frontend/Worker).

---

## 4. Qué configuraciones requiere

1. **Visibilidad recomendada:** repositorio **Private** (privado), según criterio documentado en el proyecto.
2. **Archivo `.gitignore` limpio:**
   - Debe excluir `node_modules/`, `dist/`, `.wrangler/`, `.netlify/`, archivos `.env`, `.env.*` (excepto `.env.example`), y cualquier archivo con claves privadas JSON de Firebase o tokens de Mercado Pago.
3. **Archivos críticos que deben estar presentes en el repositorio principal:**
   - `src/`, `public/`, `cloudflare/`, `functions/api/`, `server-vel/`, `blogger/`, `test/`
   - `index.html`, `package.json`, `tsconfig.json`, `vite.config.ts`, `wrangler.jsonc`, `firestore.rules`, `.env.example`
   - Documentación oficial (`MODIFICACIONES_VEL.md`, `INDICE_GENERAL.md` y carpetas documentales).
4. **Higiene histórica conocida:** en el árbol de trabajo actual coexisten archivos heredados de etapas previas (`.zip`, `netlify/`, `DEPLOY-NETLIFY.md`, `DEPLOY-GITHUB-NETLIFY.md`, `README.md` antiguo de Kotlin). No deben confundirse con el código activo de Cloudflare Workers.

---

## 5. Qué variables o secretos utiliza

- **En el código subido a GitHub:** **CERO secretos**. Nunca subir:
  - `MP_ACCESS_TOKEN`
  - `MP_WEBHOOK_SECRET`
  - `VEL_ACTIVATION_SECRET`
  - `FIREBASE_SERVICE_ACCOUNT` / `FIREBASE_PRIVATE_KEY`
  - Archivos `.env` locales o JSON de Service Account descargados de Firebase.
- **Si se usan GitHub Actions en el futuro (no configuradas actualmente en `.github/workflows`):** cualquier token de despliegue (`CLOUDFLARE_API_TOKEN`) deberá guardarse exclusivamente en **Repository Settings → Secrets and variables → Actions**.

---

## 6. Cómo se conecta o verifica

1. **Antes de preparar un commit/push:**
   - Verificar con `git status` y búsqueda preventiva que no existan secretos ni archivos `.env` rastreados.
   - Ejecutar `npm run lint`, `npx tsc --noEmit`, `npm run build` y las 17 suites de `test/*.ts`.
2. **En GitHub Web:** confirmar la rama principal (`main`), fecha del último commit y que los archivos modificados coincidan con los aprobados en `MODIFICACIONES_VEL.md`.

---

## 7. Cómo se actualiza la configuración

- **Reglas de protección o secretos de CI:** desde **Settings → Branches / Secrets** en GitHub.
- **Actualización de código en el repositorio:** únicamente tras aprobación expresa del responsable del proyecto, registrando la modificación en `MODIFICACIONES_VEL.md`.

---

## 8. Cómo detectar y resolver errores de conexión

| Problema | Causa probable | Solución |
|---|---|---|
| Rechazo de push por archivo grande o secreto detectado (*Push Protection*) | Se intentó incluir `node_modules/`, un `.zip` pesado o un JSON/token accidental | Verificar `.gitignore`, quitar el archivo del índice (`git rm --cached`) y limpiar el historial antes de volver a intentar. |
| Build en Cloudflare/Render falla tras un push | Se omitió `wrangler.jsonc`, `package.json`, `functions/` o `cloudflare/` al subir archivos por navegador | Confirmar que todas las carpetas de código y archivos raíz requeridos estén en la misma revisión del commit. |
| Desfase entre código local y GitHub | Cambios trabajados en el entorno local aún no publicados | Revisar la Sección F de `MODIFICACIONES_VEL.md` antes de fusionar o desplegar. |
