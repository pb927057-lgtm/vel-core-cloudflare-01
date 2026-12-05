/*
 * RECURSO ANTIGUO NO UTILIZADO (LEGADO)
 * -------------------------------------
 * Este archivo NO está referenciado por VEL_01_PLANTILLA_BLOGGER_DEFINITIVA.xml
 * ni por ninguno de los 14 fragmentos HTML definitivos.
 *
 * Fue reemplazado por los scripts inline autocontenidos integrados directamente
 * en las páginas 07-contrato-de-uso.html, 08-registro-vel.html, 09-pago-vel.html,
 * 10-confirmacion-vel.html y 13-descarga-vel.html (las cuales utilizan el selector
 * #vel-aviso-contrato en lugar de #vel-aviso-contrato-previo).
 *
 * Se conserva únicamente como referencia histórica dentro de 04-RECURSOS/ y NO debe
 * subirse ni enlazarse en Blogger.
 * Lógica original de sesión: no autentica cuentas, no procesa pagos ni otorga permisos de descarga.
 */
(function () {
  var STORAGE_KEY = 'vel_contrato_aceptado';
  var checkbox = document.getElementById('vel-contrato-check');
  var btnBloqueado = document.getElementById('vel-contrato-bloqueado');
  var btnContinuar = document.getElementById('vel-contrato-continuar');
  var estadoTexto = document.getElementById('vel-contrato-fecha');

  function syncContractUI(accepted) {
    if (!btnBloqueado || !btnContinuar) return;
    if (accepted) {
      btnBloqueado.style.display = 'none';
      btnContinuar.style.display = 'inline-block';
      if (estadoTexto) {
        estadoTexto.textContent =
          'Lectura aceptada en esta sesión (' + new Date().toLocaleString() + ').';
        estadoTexto.style.display = 'block';
      }
    } else {
      btnBloqueado.style.display = 'inline-block';
      btnContinuar.style.display = 'none';
      if (estadoTexto) {
        estadoTexto.textContent = '';
        estadoTexto.style.display = 'none';
      }
    }
  }

  if (checkbox) {
    var saved = sessionStorage.getItem(STORAGE_KEY) === '1';
    checkbox.checked = saved;
    syncContractUI(saved);

    checkbox.addEventListener('change', function () {
      var isChecked = Boolean(checkbox.checked);
      if (isChecked) {
        sessionStorage.setItem(STORAGE_KEY, '1');
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
      syncContractUI(isChecked);
    });
  }

  var avisoPrevio = document.getElementById('vel-aviso-contrato-previo');
  var estadoContratoSesion = document.getElementById('vel-estado-contrato-sesion');
  if (avisoPrevio || estadoContratoSesion) {
    var acceptedInSession = sessionStorage.getItem(STORAGE_KEY) === '1';
    if (avisoPrevio) {
      avisoPrevio.style.display = acceptedInSession ? 'none' : 'block';
    }
    if (estadoContratoSesion) {
      estadoContratoSesion.textContent = acceptedInSession
        ? 'Leído y aceptado'
        : 'Sin aceptar';
    }
  }
})();
