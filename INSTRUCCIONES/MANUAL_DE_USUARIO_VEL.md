# Manual de usuario — VEL 0.1

## 1. Qué es VEL

VEL 0.1 es una aplicación web progresiva (PWA) que se instala desde el navegador del teléfono. Trabaja con dos dispositivos:

- **VEL CORE:** recibe y conserva localmente las notas, fotos, vídeos y archivos.
- **VEL MÓVIL:** captura o selecciona contenido y lo envía directamente a CORE.

VEL 0.1 no es una aplicación Android nativa ni un APK.

## 2. Cómo se conservan los datos

- CORE guarda el contenido recibido en el almacenamiento local del navegador (IndexedDB).
- MÓVIL mantiene el contenido en memoria durante el envío y lo elimina al finalizar. No crea una cola persistente ni envía automáticamente más tarde.
- Si el envío no se confirma, VEL muestra un error o estado desconocido y descarta la copia temporal de MÓVIL. Comprueba primero si el elemento llegó a CORE antes de volver a seleccionarlo.
- El menú Compartir de Android utiliza una bandeja temporal local para mostrarte el contenido recibido y pedir confirmación o descarte. Esa bandeja se limpia después de procesarse.
- Firebase y Cloudflare no almacenan las fotos, vídeos, notas ni archivos personales.

**Importante:** las copias de CORE no tienen respaldo en la nube. Si pierdes CORE o borras los datos del navegador, VEL no puede recuperar esos archivos.

## 3. Instalar VEL

1. En cada teléfono Android, abre Chrome.
2. Visita https://vel-core-cloudflare-01.pb927057.workers.dev.
3. Usa **Instalar aplicación** o **Añadir a pantalla de inicio**, según la opción que muestre Chrome.
4. Abre VEL desde el icono instalado.

La recepción desde WhatsApp y otras aplicaciones mediante el menú Compartir requiere que la PWA esté instalada y que el Service Worker esté activo en el dominio HTTPS oficial.

## 4. Configurar los dos teléfonos

1. En el teléfono que custodiará los datos, elige **VEL CORE**.
2. En el teléfono de uso diario, elige **VEL MÓVIL**.
3. Completa el acceso de cuenta que solicite la aplicación.
4. Mantén ambos teléfonos conectados a Internet durante el emparejamiento.

Cada instalación crea una identidad técnica propia. La identidad y las claves privadas del dispositivo se conservan localmente.

## 5. Emparejar MÓVIL con CORE

1. En CORE, abre la sección de emparejamiento y genera el código temporal.
2. En MÓVIL, introduce el código que aparece en CORE.
3. Confirma la operación y espera el resultado en ambos teléfonos.
4. El código temporal expira a los cinco minutos. Si vence, genera uno nuevo desde CORE.

No compartas el código con otras personas. Si el emparejamiento falla, no intentes resolverlo modificando manualmente Firestore.

## 6. Enviar contenido desde MÓVIL

Con ambos teléfonos conectados y emparejados puedes:

- Crear una nota y enviarla a CORE.
- Capturar una foto o vídeo desde **Cámara VEL**.
- Seleccionar fotos o vídeos de la galería.
- Seleccionar documentos y otros archivos desde el teléfono.
- Recibir contenido desde WhatsApp u otra aplicación mediante **Compartir → VEL**.

El límite actual es de **100 MB por archivo**. La transferencia utiliza bloques de 128 KB y verifica la integridad con SHA-256.

Antes de confirmar un lote recibido desde otra aplicación, revisa los elementos que aparecen en la pantalla de VEL. Puedes confirmar o descartar el lote.

## 7. Conexión y fallos de red

La señalización y el emparejamiento utilizan Cloudflare. El contenido viaja directamente entre los teléfonos mediante WebRTC DataChannel, cifrado con AES-256-GCM y protegido por DTLS.

VEL utiliza STUN, pero no tiene TURN configurado. Por eso algunas redes móviles, routers, NAT o firewalls pueden impedir la conexión directa.

Si aparece un error de conexión:
1. Comprueba que ambos teléfonos tengan Internet.
2. Abre VEL en CORE y MÓVIL.
3. Comprueba que el vínculo siga activo.
4. Vuelve a intentar solo cuando la conexión esté confirmada.
5. Si el estado es desconocido, revisa CORE antes de volver a seleccionar el archivo.

VEL no debe enviar el contenido por Cloudflare como alternativa ni mantener una cola para enviarlo después.

## 8. Administrar el teléfono MÓVIL

Desde los ajustes de CORE puedes revocar el teléfono vinculado o utilizar **Reemplazar teléfono MÓVIL**.

Al reemplazarlo:
- CORE solicita la revocación del móvil anterior.
- El nuevo teléfono debe configurarse y emparejarse con credenciales propias.
- El teléfono anterior no hereda la identidad del nuevo.
- Las copias que ya están guardadas en CORE no se borran.

Si el móvil anterior está desconectado, VEL debe mostrar el estado como pendiente o desconocido hasta que el servidor confirme la revocación. No debe afirmar que se desconectó si no pudo verificarlo.

## 9. Funciones adicionales

- **Registro voluntario de llamadas:** permite introducir manualmente información de una llamada y conservarla en CORE. No significa que VEL lea automáticamente el historial de llamadas del sistema.
- **Compartir desde VEL:** cuando eliges exportar un elemento a WhatsApp u otra aplicación, el contenido sale del entorno protegido de VEL y queda sujeto a las reglas de la aplicación de destino.

## 10. Límites de esta versión

- PWA web; no APK nativo.
- Transferencias directas sujetas a compatibilidad WebRTC y restricciones de red.
- Límite de 100 MB por archivo.
- Sin TURN.
- Sin copia de seguridad remota de los datos de CORE.
- No se ha validado una carga de 500 suscriptores.
- La validación automatizada no sustituye las pruebas reales con dos teléfonos.

## 11. Ayuda rápida

| Situación | Qué comprobar |
|---|---|
| VEL no aparece en el menú Compartir | Instala la PWA desde el dominio HTTPS oficial y comprueba que el Service Worker esté actualizado |
| No aparece el código de emparejamiento | Comprueba el estado de conexión de CORE y que el relay esté desplegado y habilitado para la prueba |
| El código expiró | Genera otro desde CORE; dura cinco minutos |
| No se establece el canal directo | Mantén ambas aplicaciones abiertas y prueba otra red; algunas redes bloquean WebRTC directo |
| El envío no se confirma | Comprueba si el elemento llegó a CORE antes de volver a seleccionarlo |
| La cámara no abre | Revisa los permisos de cámara y micrófono del sitio en el navegador |
| El móvil anterior sigue figurando | Comprueba el estado de revocación; si estaba desconectado, el resultado puede quedar pendiente hasta que vuelva a conectarse |
