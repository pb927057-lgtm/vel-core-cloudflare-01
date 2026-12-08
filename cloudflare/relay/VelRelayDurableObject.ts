import {
  createFirestoreRestDeviceStore,
  verifyPeerCommunicationAuthorization
} from '../shared/deviceAuthService';
import {
  createFirestoreRestClient,
  hasFirebaseAdminCredentials,
  verifyUserTokenStrict
} from '../shared/firebaseRest';
import { jsonResponse } from '../shared/http';
import {
  resolveLiveSubscriptionStatus,
  verifyPairSubscriptionAccess
} from '../shared/subscriptionAccess';
import type { CloudflareEnv, DeviceRecord, DeviceLinkRecord } from '../shared/types';

interface DurableSocket extends WebSocket {
  serializeAttachment(attachment: unknown): void;
  deserializeAttachment(): unknown;
}

interface WebSocketPairLike {
  0: WebSocket;
  1: DurableSocket;
}

interface HibernatingWebSocket {
  acceptWebSocket(socket: DurableSocket): void;
  getWebSockets(tag?: string): DurableSocket[];
}

interface RelayDurableObjectEnv extends Record<string, unknown> {
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_SERVICE_ACCOUNT?: string;
}

interface SocketAttachment {
  phase: 'challenge' | 'authenticated';
  challenge: string;
  challengeExpiresAt: number;
  deviceId?: string;
  role?: 'CORE' | 'TERMINAL';
  peerDeviceId?: string | null;
  linkId?: string | null;
  firebaseIdToken?: string;
  subscriptionStatus?: Record<string, unknown> | null;
  device?: DeviceRecord;
  link?: DeviceLinkRecord | null;
}

const AUTH_CHALLENGE_TTL_MS = 30_000;
const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_CLOCK_SKEW_MS = 2 * 60_000;
const RELAY_AUTH_DOMAIN = 'VEL-RELAY-AUTH-v1';

function toCloudflareEnv(env: RelayDurableObjectEnv): CloudflareEnv {
  const result: CloudflareEnv = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function sendJson(socket: WebSocket, payload: Record<string, unknown>): void {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    // Socket close/error handlers own cleanup; never persist a failed message.
  }
}

function byteLength(message: string | ArrayBuffer): number {
  return typeof message === 'string' ? utf8(message).byteLength : message.byteLength;
}

export class VelRelayDurableObject {
  private readonly state: HibernatingWebSocket;
  private readonly env: RelayDurableObjectEnv;

  constructor(state: HibernatingWebSocket, env: RelayDurableObjectEnv) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'GET') {
      return jsonResponse(405, { success: false, error: 'Método no permitido.' }, {
        Allow: 'GET',
        'Cache-Control': 'no-store'
      });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse(426, { success: false, error: 'Se requiere conexión WebSocket.' }, {
        Upgrade: 'websocket',
        'Cache-Control': 'no-store'
      });
    }

    const origin = request.headers.get('Origin');
    if (origin) {
      let parsedOrigin: URL;
      try {
        parsedOrigin = new URL(origin);
      } catch {
        return jsonResponse(403, { success: false, error: 'Origen inválido.' });
      }
      if (parsedOrigin.origin !== new URL(request.url).origin) {
        return jsonResponse(403, { success: false, error: 'Origen no autorizado.' });
      }
    }

    const PairConstructor = (globalThis as unknown as { WebSocketPair: new () => WebSocketPairLike }).WebSocketPair;
    const pair = new PairConstructor();
    const client = pair[0];
    const server = pair[1];
    const challengeBytes = crypto.getRandomValues(new Uint8Array(32));
    const challenge = Array.from(challengeBytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const now = Date.now();

    this.state.acceptWebSocket(server);
    server.serializeAttachment({
      phase: 'challenge',
      challenge,
      challengeExpiresAt: now + AUTH_CHALLENGE_TTL_MS
    } satisfies SocketAttachment);

    sendJson(server, {
      type: 'AUTH_CHALLENGE',
      challenge,
      expiresAt: now + AUTH_CHALLENGE_TTL_MS,
      timestamp: now
    });

    return new Response(null, {
      status: 101,
      webSocket: client
    } as ResponseInit & { webSocket: WebSocket });
  }

  async webSocketMessage(socket: DurableSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    if (byteLength(rawMessage) > MAX_MESSAGE_BYTES) {
      sendJson(socket, { type: 'ERROR', error: 'MESSAGE_TOO_LARGE' });
      socket.close(1009, 'Message too large');
      return;
    }

    let message: Record<string, any>;
    try {
      const raw = typeof rawMessage === 'string'
        ? rawMessage
        : new TextDecoder().decode(rawMessage);
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
      message = parsed;
    } catch {
      sendJson(socket, { type: 'ERROR', error: 'INVALID_JSON' });
      return;
    }

    const attachment = socket.deserializeAttachment() as SocketAttachment | null;
    if (!attachment) {
      sendJson(socket, { type: 'AUTH_ERROR', error: 'SESSION_STATE_UNAVAILABLE' });
      socket.close(1011, 'Session state unavailable');
      return;
    }

    if (attachment.phase === 'challenge') {
      if (message.type !== 'AUTH') {
        sendJson(socket, { type: 'AUTH_ERROR', error: 'AUTH_REQUIRED' });
        socket.close(4001, 'Authentication required');
        return;
      }
      await this.authenticate(socket, attachment, message);
      return;
    }

    switch (message.type) {
      case 'PING':
        sendJson(socket, { type: 'PONG', timestamp: Date.now() });
        return;
      case 'RELAY_DATA':
        await this.routeEncryptedData(socket, attachment, message);
        return;
      case 'PAIRING_OFFER':
      case 'PAIRING_CLAIM':
      case 'PAIRING_CONFIRM':
      case 'PAIRING_CANCEL':
        sendJson(socket, {
          type: 'PAIRING_ERROR',
          code: message.code,
          error: 'PAIRING_NOT_AVAILABLE_ON_DURABLE_RELAY',
          message: 'El emparejamiento sigue disponible en el Relay actual. Esta conexión Durable Objects admite temporalmente dispositivos ya emparejados.'
        });
        return;
      case 'REVOKE_DEVICE':
        sendJson(socket, {
          type: 'ERROR',
          error: 'USE_AUTHENTICATED_REVOCATION_API',
          message: 'La revocación debe confirmarse mediante el endpoint autenticado de VEL.'
        });
        return;
      default:
        sendJson(socket, { type: 'ERROR', error: 'UNKNOWN_MESSAGE_TYPE' });
    }
  }

  private async authenticate(
    socket: DurableSocket,
    pending: SocketAttachment,
    message: Record<string, any>
  ): Promise<void> {
    const now = Date.now();
    const deviceId = String(message.deviceId || '').trim();
    const role = message.role === 'CORE' || message.role === 'TERMINAL' ? message.role : null;
    const firebaseIdToken = String(message.firebaseIdToken || '').trim();
    const challenge = String(message.challenge || '');
    const signatureBase64 = String(message.signatureBase64 || '');
    const timestamp = Number(message.timestamp);

    if (
      now > pending.challengeExpiresAt ||
      challenge !== pending.challenge ||
      !deviceId ||
      !role ||
      !firebaseIdToken ||
      !signatureBase64 ||
      !Number.isSafeInteger(timestamp) ||
      Math.abs(now - timestamp) > MAX_CLOCK_SKEW_MS
    ) {
      sendJson(socket, { type: 'AUTH_ERROR', error: 'INVALID_AUTH_PROOF' });
      socket.close(4001, 'Invalid authentication proof');
      return;
    }

    const env = toCloudflareEnv(this.env);
    const tokenCheck = await verifyUserTokenStrict(`Bearer ${firebaseIdToken}`, env);
    if (!tokenCheck.authenticated) {
      sendJson(socket, {
        type: 'AUTH_ERROR',
        error: tokenCheck.reason === 'pending_config' ? 'SERVER_CONFIG_PENDING' : 'INVALID_FIREBASE_TOKEN',
        message: tokenCheck.message
      });
      socket.close(tokenCheck.reason === 'pending_config' ? 4503 : 4001, 'Token verification failed');
      return;
    }

    if (!hasFirebaseAdminCredentials(env)) {
      sendJson(socket, { type: 'AUTH_ERROR', error: 'SERVER_CONFIG_PENDING' });
      socket.close(4503, 'Firestore configuration pending');
      return;
    }

    try {
      const store = createFirestoreRestDeviceStore(createFirestoreRestClient(env));
      const authCheck = await verifyPeerCommunicationAuthorization(store, deviceId);
      const device = authCheck.device;
      if (!device || device.authUid !== tokenCheck.uid || device.role !== role) {
        sendJson(socket, {
          type: 'AUTH_ERROR',
          error: !device ? 'DEVICE_NOT_REGISTERED' : device.authUid !== tokenCheck.uid ? 'AUTH_UID_MISMATCH' : 'ROLE_MISMATCH'
        });
        socket.close(4003, 'Device authorization failed');
        return;
      }

      if (device.status === 'revoked') {
        sendJson(socket, { type: 'AUTH_ERROR', error: 'DEVICE_REVOKED' });
        socket.close(4003, 'Device revoked');
        return;
      }

      if (!device.signingPublicKeySpkiBase64) {
        sendJson(socket, { type: 'AUTH_ERROR', error: 'MISSING_DEVICE_SIGNING_KEY' });
        socket.close(4003, 'Missing signing key');
        return;
      }

      const canonical = `${RELAY_AUTH_DOMAIN}|${challenge}|${deviceId}|${timestamp}`;
      const publicKey = await crypto.subtle.importKey(
        'spki',
        decodeBase64(device.signingPublicKeySpkiBase64).slice().buffer as ArrayBuffer,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      const signatureValid = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        decodeBase64(signatureBase64).slice().buffer as ArrayBuffer,
        utf8(canonical).slice().buffer as ArrayBuffer
      );
      if (!signatureValid) {
        sendJson(socket, { type: 'AUTH_ERROR', error: 'INVALID_SIGNATURE' });
        socket.close(4001, 'Invalid device signature');
        return;
      }

      const activeLink = authCheck.link?.status === 'active' &&
        authCheck.authorization?.status === 'active'
        ? authCheck.link
        : null;
      let peerDeviceId: string | null = null;
      let peerDevice: DeviceRecord | null = null;
      let subscriptionStatus: Record<string, unknown>;

      if (activeLink) {
        peerDeviceId = role === 'CORE' ? activeLink.terminalDeviceId : activeLink.coreDeviceId;
        const peerCheck = await verifyPeerCommunicationAuthorization(store, peerDeviceId);
        peerDevice = peerCheck.device || null;
        if (!peerCheck.authorized || !peerDevice || peerDevice.status === 'revoked') {
          sendJson(socket, { type: 'AUTH_ERROR', error: 'PEER_DEVICE_NOT_AUTHORIZED' });
          socket.close(4003, 'Peer device authorization failed');
          return;
        }
        const pairStatus = await verifyPairSubscriptionAccess(
          store,
          {
            coreSubscriptionUid: role === 'CORE' ? device.subscriptionUid : peerDevice?.subscriptionUid,
            terminalSubscriptionUid: role === 'TERMINAL' ? device.subscriptionUid : peerDevice?.subscriptionUid,
            linkSubscriptionUid: activeLink.subscriptionUid,
            authorizationSubscriptionUid: authCheck.authorization?.subscriptionUid
          },
          new Date(now)
        );
        subscriptionStatus = pairStatus.subscriptionStatus as unknown as Record<string, unknown>;
        if (!pairStatus.ok) {
          sendJson(socket, {
            type: 'AUTH_ERROR',
            error: pairStatus.code || 'SUBSCRIPTION_ACCESS_DENIED',
            message: pairStatus.reason || 'No se pudo validar la suscripción de ambos dispositivos.'
          });
          socket.close(4003, 'Subscription access denied');
          return;
        }
      } else {
        subscriptionStatus = await resolveLiveSubscriptionStatus(
          store,
          device.subscriptionUid || null,
          new Date(now)
        ) as unknown as Record<string, unknown>;
      }

      const paired = Boolean(activeLink && peerDeviceId);
      const link: DeviceLinkRecord | null = activeLink
        ? {
            ...activeLink,
            corePublicKeySpkiBase64:
              activeLink.corePublicKeySpkiBase64 ||
              (role === 'CORE' ? device.publicKeySpkiBase64 : peerDevice?.publicKeySpkiBase64),
            terminalPublicKeySpkiBase64:
              activeLink.terminalPublicKeySpkiBase64 ||
              (role === 'TERMINAL' ? device.publicKeySpkiBase64 : peerDevice?.publicKeySpkiBase64)
          }
        : null;

      const previous = this.findDeviceSocket(deviceId, socket);
      if (previous) {
        try { previous.close(4009, 'Superseded by new connection'); } catch {}
      }

      const authenticated: SocketAttachment = {
        phase: 'authenticated',
        challenge: pending.challenge,
        challengeExpiresAt: pending.challengeExpiresAt,
        deviceId,
        role,
        peerDeviceId,
        linkId: link?.linkId || null,
        subscriptionStatus,
        device,
        link
      };
      socket.serializeAttachment(authenticated);

      const peerOnline = peerDeviceId ? Boolean(this.findDeviceSocket(peerDeviceId, socket)) : false;
      sendJson(socket, {
        type: 'AUTH_SUCCESS',
        deviceId,
        role,
        status: paired ? 'paired' : 'registered',
        activeLinkId: link?.linkId || null,
        pairedPeerDeviceId: peerDeviceId,
        peerOnline,
        subscriptionStatus,
        link: link
          ? {
              linkId: link.linkId,
              coreDeviceId: link.coreDeviceId,
              terminalDeviceId: link.terminalDeviceId,
              corePublicKeySpkiBase64: link.corePublicKeySpkiBase64 || null,
              terminalPublicKeySpkiBase64: link.terminalPublicKeySpkiBase64 || null
            }
          : null,
        timestamp: now
      });

      if (peerOnline && peerDeviceId) {
        const peerSocket = this.findDeviceSocket(peerDeviceId, socket);
        if (peerSocket) sendJson(peerSocket, { type: 'PEER_STATUS', peerDeviceId: deviceId, online: true, timestamp: now });
      }
    } catch (error: any) {
      sendJson(socket, {
        type: 'AUTH_ERROR',
        error: 'SUBSCRIPTION_VERIFICATION_UNAVAILABLE',
        message: error?.message || 'No se pudo verificar la autorización en Firestore.'
      });
      socket.close(4503, 'Authorization verification unavailable');
    }
  }

  private findDeviceSocket(deviceId: string, exclude?: DurableSocket): DurableSocket | null {
    for (const socket of this.state.getWebSockets()) {
      if (socket === exclude) continue;
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      if (
        attachment?.phase === 'authenticated' &&
        attachment.deviceId === deviceId
      ) return socket;
    }
    return null;
  }

  private async routeEncryptedData(
    senderSocket: DurableSocket,
    sender: SocketAttachment,
    message: Record<string, any>
  ): Promise<void> {
    const senderId = String(message.senderId || '').trim();
    const recipientId = String(message.recipientId || '').trim();
    const linkId = String(message.linkId || '').trim();
    const operationId = String(message.operationId || '').trim();
    const payload = message.payload;
    const timestamp = Number(message.timestamp);

    if (
      senderId !== sender.deviceId ||
      !recipientId ||
      recipientId !== sender.peerDeviceId ||
      !linkId ||
      linkId !== sender.linkId ||
      !operationId ||
      !payload ||
      typeof payload !== 'object' ||
      !Number.isSafeInteger(timestamp)
    ) {
      sendJson(senderSocket, { type: 'ERROR', error: 'INVALID_RELAY_DATA', operationId });
      return;
    }

    const peerSocket = this.findDeviceSocket(recipientId, senderSocket);
    if (!peerSocket) {
      sendJson(senderSocket, {
        type: 'DELIVERY_FAILED',
        operationId,
        recipientId,
        reason: 'RECIPIENT_OFFLINE',
        message: 'El otro teléfono no está conectado. No se guardó una cola; vuelve a intentarlo manualmente.'
      });
      return;
    }

    sendJson(peerSocket, {
      type: 'RELAY_DATA',
      senderId,
      recipientId,
      linkId,
      operationId,
      payload,
      timestamp
    });
    sendJson(senderSocket, { type: 'MESSAGE_ROUTED', operationId, recipientId, timestamp: Date.now() });
  }

  async webSocketClose(socket: DurableSocket): Promise<void> {
    const attachment = socket.deserializeAttachment() as SocketAttachment | null;
    if (!attachment?.deviceId) return;
    const peer = attachment.peerDeviceId ? this.findDeviceSocket(attachment.peerDeviceId, socket) : null;
    if (peer) sendJson(peer, { type: 'PEER_STATUS', peerDeviceId: attachment.deviceId, online: false, timestamp: Date.now() });
  }

  async webSocketError(socket: DurableSocket): Promise<void> {
    await this.webSocketClose(socket);
  }
}
