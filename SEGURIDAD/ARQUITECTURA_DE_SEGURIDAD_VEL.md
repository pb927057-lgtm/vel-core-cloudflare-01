# Arquitectura de seguridad — VEL 0.1

Este documento describe el diseño presente en el código de VEL 0.1 y distingue sus protecciones de los límites que aún requieren pruebas reales.

## 1. Roles y custodia

- **CORE** es el dispositivo custodio y conserva el contenido personal localmente en IndexedDB.
- **MÓVIL** es el terminal emisor. El contenido seleccionado se mantiene en memoria durante el envío y se elimina al finalizar, incluso si el resultado no puede confirmarse.
- La bandeja Share Target mantiene temporalmente el contenido recibido desde Android para que el usuario lo confirme o descarte. No es una bóveda ni una cola de envío.
- Firebase y Cloudflare guardan identidad y metadatos técnicos/comerciales, no el contenido de fotos, vídeos, notas o archivos.

Si CORE se pierde o se borran sus datos locales, no existe una copia de recuperación en la nube.

## 2. Identidad criptográfica del dispositivo

Código principal: src/crypto/deviceCrypto.ts, src/services/deviceIdentityService.ts y src/db/db.ts.

- Cada instalación genera una identidad técnica propia.
- Las claves privadas ECDH y ECDSA P-256 se generan como no exportables (extractable: false) y se conservan localmente.
- El backend registra claves públicas, huellas, identificadores de dispositivo y metadatos de autorización.
- La autenticación técnica del dispositivo está separada de la sesión comercial del suscriptor.

La no exportabilidad protege las claves frente a exportaciones normales de la API Web Crypto; no elimina los riesgos del sistema operativo, del navegador o de un dispositivo comprometido.

## 3. Emparejamiento y autorización

Código principal: src/services/relayClient.ts, cloudflare/relay/VelRelayDurableObject.ts y cloudflare/shared/deviceAuthService.ts.

- CORE genera un código numérico temporal de seis dígitos, con vigencia de hasta cinco minutos.
- MÓVIL reclama el código y el backend valida los dispositivos y la suscripción.
- La confirmación de la relación se realiza mediante operaciones atómicas en Firestore.
- El Durable Object conserva temporalmente la oferta de emparejamiento y elimina las ofertas vencidas.
- La autorización del vínculo define qué dispositivos pueden conectarse.

## 4. Cifrado y transporte

- La aplicación deriva una clave compartida a partir de ECDH P-256.
- Los mensajes y fragmentos se cifran con AES-256-GCM antes de salir del dispositivo.
- WebRTC DataChannel proporciona un transporte directo protegido por DTLS.
- El WebSocket de Cloudflare se utiliza para autenticación, señalización ICE/SDP, presencia, pairing y revocación.
- El Durable Object rechaza los paquetes de contenido y responde que se requiere P2P.

Cloudflare no recibe el contenido en claro ni actúa como almacenamiento intermedio de archivos.

## 5. Límites de conectividad

- El cliente configura servidores STUN públicos para descubrir rutas de red.
- TURN no está configurado.
- Algunas redes, NAT o firewalls pueden impedir la conexión directa.
- Si el DataChannel no está abierto, VEL debe detener el envío. No debe utilizar el WebSocket como fallback para el contenido.
- El uso de STUN puede revelar al proveedor STUN información de conectividad, incluida la dirección IP pública observada.

## 6. Custodia y transferencia de archivos

Código principal: src/services/transferManager.ts, src/db/velLocalStore.ts y cloudflare/relay/VelRelayDurableObject.ts.

- CORE persiste los archivos recibidos en IndexedDB.
- El máximo actual por archivo es 100 MB.
- Los archivos se dividen en bloques de 128 KB y se verifica SHA-256.
- CORE valida metadatos, tamaño, cantidad e índices de bloques, duplicados y hash final.
- MÓVIL mantiene la copia de trabajo en RAM y la elimina al terminar o al fallar la confirmación.
- No existe cola persistente ni envío diferido en MÓVIL.

Si el emisor no recibe confirmación, el estado puede ser desconocido: el usuario debe revisar CORE antes de volver a seleccionar el contenido.

## 7. Revocación y reemplazo

- CORE puede revocar el móvil vinculado y solicitar el cierre de su sesión.
- Si el móvil está en línea, la revocación puede propagarse en tiempo real.
- Si está desconectado, el estado permanece pendiente o desconocido hasta que el servidor pueda confirmar la revocación.
- El teléfono nuevo genera una identidad y claves propias; no hereda las credenciales del anterior.
- Las copias locales ya guardadas en CORE no se borran por reemplazar el móvil.

## 8. Metadatos y servicios externos

Firestore contiene metadatos técnicos de dispositivos, vínculos, autorizaciones, suscripciones y pagos. Las reglas de seguridad limitan las operaciones del cliente; las operaciones administrativas se ejecutan desde Cloudflare con credenciales privadas.

Los secretos de Firebase Admin y Mercado Pago deben configurarse exclusivamente en el entorno privado de Cloudflare. Nunca incluirlos en el repositorio.

## 9. Protecciones implementadas y límites pendientes

Las pruebas automatizadas cubren build, tipos, APIs, autorización, cifrado, P2P-only, integridad de archivos, limpieza de MÓVIL, desconexión/reconexión y reemplazo.

Aún se requiere:
- Confirmar el despliegue real del Worker y el binding Durable Object.
- Realizar la prueba física con dos teléfonos.
- Probar Wi-Fi y datos móviles, redes con NAT restrictivo y revocación.
- Realizar pruebas de carga antes de ofrecer la aplicación a 500 suscriptores.

No afirmar que VEL está lista para producción basándose únicamente en el CI.
