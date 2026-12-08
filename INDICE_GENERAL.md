# Índice general — VEL 0.1

Este índice enumera únicamente documentos que existen en el repositorio y corresponden a la arquitectura actual de VEL 0.1.

## Documentación principal

- [README — estado y arquitectura](./README.md)
- [Manual de usuario](./INSTRUCCIONES/MANUAL_DE_USUARIO_VEL.md)
- [Guía de configuración](./CONFIGURACION/GUIA_DE_CONFIGURACION_VEL.md)
- [Guía de despliegue](./DESPLIEGUE/GUIA_DE_DESPLIEGUE_VEL.md)
- [Guía de mantenimiento y pruebas](./MANTENIMIENTO/GUIA_DE_MANTENIMIENTO_VEL.md)
- [Arquitectura de seguridad](./SEGURIDAD/ARQUITECTURA_DE_SEGURIDAD_VEL.md)
- [Referencia oficial de nombres](./docs/VEL-0.1-REFERENCIA-OFICIAL-DE-NOMBRES.md)

## Relay Cloudflare y pruebas reales

- [Despliegue y prueba de dos teléfonos](./cloudflare/relay/DEPLOY_AND_TEST.md)
- [Diseño del relay Durable Object](./cloudflare/relay/README.md)

## Componentes del proyecto

- src/: aplicación React, componentes, contratos, criptografía, almacenamiento y servicios.
- functions/api/: handlers HTTP utilizados por el Worker.
- cloudflare/: Worker, Durable Object y utilidades de backend.
- public/: manifiesto PWA, iconos y Service Worker.
- test/: pruebas automatizadas.
- blogger/: integración de contratación histórica del portal.
- server-vel/ y server-vel-repo/: código legado del relay anterior; no forman parte del flujo activo P2P de VEL 0.1.

## Estado que no debe darse por verificado

La compilación y las pruebas de GitHub Actions no demuestran que el Worker esté desplegado, que el relay esté habilitado ni que dos teléfonos reales hayan transferido contenido correctamente. Para ese cierre se requiere completar la guía de despliegue y la prueba física.
