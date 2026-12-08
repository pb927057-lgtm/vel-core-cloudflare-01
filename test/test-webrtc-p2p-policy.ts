import { VelRelayClient, OFFICIAL_PRODUCTION_RELAY_WSS_URL } from '../src/services/relayClient';
import type { RelayDataPayload } from '../src/contracts/velContracts';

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

async function main(): Promise<void> {
  const originalRtc = (globalThis as any).RTCPeerConnection;
  const sentByWebSocket: string[] = [];
  const sentByDataChannel: string[] = [];
  const identity = {
    deviceId: 'core-test',
    role: 'CORE',
    fingerprint: 'fingerprint-core',
    publicKeySpkiBase64: 'public-key',
    signingPublicKeySpkiBase64: 'signing-key',
    firebaseAuthUid: 'auth-core',
    registrationStatus: 'paired',
    activeLinkId: 'link-test',
    pairedPeerDeviceId: 'mobile-test',
    pairedPeerPublicKeySpkiBase64: 'peer-public-key',
    subscriptionUid: 'subscription-test',
    lastServerError: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const storage = {
    async getIdentity() { return identity; },
    async saveIdentity() {},
    async clearIdentity() {},
    async getConfig() { return null; },
    async setConfig() {},
    async deleteConfig() {},
    async getAuthorization() { return null; },
    async saveAuthorization() {},
    async getLink() { return null; },
    async saveLink() {}
  } as any;

  const client = new VelRelayClient({ storage });
  const socket = {
    readyState: 1,
    send(value: string) { sentByWebSocket.push(value); },
    close() {}
  };
  (client as any).currentIdentity = {
    deviceId: identity.deviceId,
    role: identity.role,
    fingerprint: identity.fingerprint,
    publicKeySpkiBase64: identity.publicKeySpkiBase64,
    signingPublicKeySpkiBase64: identity.signingPublicKeySpkiBase64,
    firebaseAuthUid: identity.firebaseAuthUid,
    registrationStatus: identity.registrationStatus,
    activeLinkId: identity.activeLinkId,
    pairedPeerDeviceId: identity.pairedPeerDeviceId,
    pairedPeerPublicKeySpkiBase64: identity.pairedPeerPublicKeySpkiBase64,
    subscriptionUid: identity.subscriptionUid,
    lastServerError: null,
    createdAt: identity.createdAt,
    updatedAt: identity.updatedAt
  };
  (client as any).state = 'LINKED';
  (client as any).ws = socket;
  (client as any).wssUrl = OFFICIAL_PRODUCTION_RELAY_WSS_URL;
  (client as any).getOrDeriveSharedKey = async () => ({
    aesKey: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    linkId: 'link-test',
    peerDeviceId: 'mobile-test'
  });

  const payload: RelayDataPayload = {
    kind: 'note',
    itemId: 'note-test',
    title: 'Test',
    textContent: 'contenido cifrado de prueba',
    createdAt: Date.now()
  };

  try {
    (globalThis as any).RTCPeerConnection = undefined;
    const unsupported = await client.sendRelayPayload(payload);
    assert(unsupported.reason === 'WEBRTC_UNSUPPORTED', 'Sin WebRTC el cliente bloquea el contenido antes de enviarlo a Cloudflare');
    assert(sentByWebSocket.length === 0, 'Sin WebRTC no se transmite contenido por WebSocket');

    (globalThis as any).RTCPeerConnection = class FakeRTCPeerConnection {};
    const notReady = await client.sendRelayPayload(payload);
    assert(notReady.reason === 'P2P_NOT_READY', 'Con WebRTC pero sin DataChannel abierto, la transferencia se detiene');
    assert(sentByWebSocket.length === 0, 'Si el canal P2P no está listo, no hay fallback de contenido al servidor');

    const dataChannel = {
      readyState: 'open',
      bufferedAmount: 0,
      send(value: string) { sentByDataChannel.push(value); }
    };
    (client as any).peerDataChannel = dataChannel;
    const pending = client.sendRelayPayload(payload, 2_000);
    for (let attempt = 0; attempt < 100 && sentByDataChannel.length === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const envelope = JSON.parse(sentByDataChannel[0] || '{}');
    assert(envelope.type === 'RELAY_DATA' && envelope.payload?.kind === 'e2ee', 'El DataChannel transporta únicamente el sobre cifrado E2EE');
    await (client as any).handlePeerDataMessage(JSON.stringify({
      type: 'P2P_ACK',
      operationId: envelope.operationId
    }));
    const result = await pending;
    assert(result.routed === true, 'El emisor espera y recibe la confirmación del DataChannel');
    assert(sentByWebSocket.length === 0, 'La transferencia P2P no envía contenido por el WebSocket');
  } finally {
    (client as any).abortPendingWaiters('TEST_FINISHED');
    (globalThis as any).RTCPeerConnection = originalRtc;
  }

  console.log(`\nWebRTC P2P policy tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
