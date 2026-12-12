import worker from '../cloudflare/worker';
import { VelRelayDurableObject, toCloudflareEnv as toRelayCloudflareEnv } from '../cloudflare/relay/VelRelayDurableObject';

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

async function testWorkerSharding(): Promise<void> {
  let routedName = '';
  const env = {
    VEL_DURABLE_RELAY_ENABLED: 'true',
    VEL_RELAY: {
      idFromName(name: string) {
        routedName = name;
        return name;
      },
      get(id: unknown) {
        return {
          async fetch() {
            return new Response('routed:' + String(id), { status: 200 });
          }
        };
      }
    }
  };

  const missing = await worker.fetch(
    new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay', {
      headers: { Upgrade: 'websocket' }
    }),
    env
  );
  assert(missing.status === 400, 'Worker rechaza conexiones sin shard de cuenta');

  const shard = 'a'.repeat(64);
  const routed = await worker.fetch(
    new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay?shard=' + shard, {
      headers: { Upgrade: 'websocket' }
    }),
    env
  );
  assert(routed.status === 200, 'Worker deriva la conexión al Durable Object');
  assert(routedName === 'vel-subscription-v1:' + shard, 'Cada suscripción utiliza su propio Durable Object');

  const disabled = await worker.fetch(
    new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/relay?shard=' + shard, {
      headers: { Upgrade: 'websocket' }
    }),
    { VEL_DURABLE_RELAY_ENABLED: 'false', VEL_RELAY: env.VEL_RELAY }
  );
  assert(disabled.status === 503, 'El relay permanece bloqueado si no se activa la bandera');
}

async function testContentNeverRelayed(): Promise<void> {
  const storage = {
    async get() { return undefined; },
    async put() {},
    async delete() { return true; },
    async list() { return new Map(); },
    async setAlarm() {},
    async clearAlarm() {}
  };
  const state = {
    storage,
    acceptWebSocket() {},
    getWebSockets() { return []; },
    setWebSocketAutoResponse() {}
  };
  const relay = new VelRelayDurableObject(state as any, {} as any);
  const sent: string[] = [];
  const socket = {
    deserializeAttachment() {
      return {
        phase: 'authenticated',
        challenge: 'challenge',
        challengeExpiresAt: Date.now() + 10_000,
        deviceId: 'core-device',
        role: 'CORE',
        peerDeviceId: 'mobile-device',
        linkId: 'link-1'
      };
    },
    serializeAttachment() {},
    send(value: string) { sent.push(value); },
    close() {}
  } as any;

  await relay.webSocketMessage(socket, JSON.stringify({
    type: 'RELAY_DATA',
    senderId: 'core-device',
    recipientId: 'mobile-device',
    linkId: 'link-1',
    operationId: 'operation-1',
    payload: { kind: 'e2ee', v: 1, itemId: 'item-1', ivBase64: 'iv', ciphertextBase64: 'ciphertext' },
    timestamp: Date.now()
  }));
  const response = JSON.parse(sent[0] || '{}');
  assert(response.reason === 'P2P_REQUIRED', 'Durable Object rechaza contenido y exige transferencia P2P');

  sent.length = 0;
  await relay.webSocketMessage(socket, 'PING');
  assert(sent[0] === 'PONG', 'Heartbeat estático recibe PONG sin procesar JSON');
}

async function main(): Promise<void> {
  const d1Binding = { prepare() { return {}; } };
  const relayEnv = toRelayCloudflareEnv({
    FIREBASE_PROJECT_ID: 'proyecto-vel',
    VEL_DB: d1Binding
  } as any);
  assert(relayEnv.VEL_DB === d1Binding, 'Relay conserva el binding D1 al adaptar su entorno');
  await testWorkerSharding();
  await testContentNeverRelayed();
  console.log(`\nCloudflare relay tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
