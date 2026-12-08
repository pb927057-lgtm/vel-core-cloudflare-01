import {
  OFFICIAL_PRODUCTION_RELAY_WSS_URL,
  resolveRelayConfigResponse
} from '../src/services/relayClient';
import type { RelayServerConfigResponse } from '../src/contracts/velContracts';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string): void {
  if (condition) {
    passed++;
    console.log(`✓ [PASS] ${label}`);
  } else {
    failed++;
    console.error(`✗ [FAIL] ${label}`);
  }
}

const fallback: RelayServerConfigResponse = {
  configured: false,
  wssUrl: null,
  source: 'none',
  message: 'Relay no verificado; conexión bloqueada.'
};

const disabled: RelayServerConfigResponse = {
  configured: false,
  wssUrl: null,
  source: 'cloudflare_durable_object',
  message: 'El relay propio de Cloudflare todavía no está habilitado.'
};
const disabledResult = resolveRelayConfigResponse(disabled, fallback, false);
assert(disabledResult.configured === false, 'La respuesta explícita de Cloudflare deshabilita la conexión');
assert(disabledResult.wssUrl === null, 'El fallback no restaura una URL cuando Cloudflare deshabilita el relay');
assert(disabledResult.message === disabled.message, 'Se conserva el mensaje operativo del servidor');

const configured = resolveRelayConfigResponse({
  configured: true,
  wssUrl: 'wss://example.workers.dev/api/relay///',
  source: 'cloudflare_durable_object'
}, fallback, false);
assert(configured.configured && configured.wssUrl === 'wss://example.workers.dev/api/relay', 'Se normaliza la URL del relay habilitado');

const preview = resolveRelayConfigResponse({
  configured: true,
  wssUrl: OFFICIAL_PRODUCTION_RELAY_WSS_URL,
  source: 'cloudflare_durable_object'
}, fallback, true);
assert(preview.configured === false && preview.wssUrl === null, 'La vista previa no conecta al relay de producción');

const missingUrl = resolveRelayConfigResponse({
  configured: true,
  wssUrl: null,
  source: 'cloudflare_durable_object'
}, fallback, false);
assert(missingUrl.configured === false && missingUrl.wssUrl === null, 'Una respuesta habilitada sin URL válida permanece bloqueada por defecto');

console.log(`\nRelay configuration gate tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exitCode = 1;
