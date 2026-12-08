import {
  confirmDevicePairingAtomic,
  createFirestoreRestDeviceStore,
  revokeDeviceAuthorizationAtomic,
  verifyPeerCommunicationAuthorization,
  type DeviceTransactionContext,
  type DeviceTransactionStore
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

interface DurableStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T = unknown>(options?: { prefix?: string }): Promise<Map<string, T>>;
  setAlarm(timestamp: number): Promise<void>;
  clearAlarm(): Promise<void>;
}

interface HibernatingWebSocket {
  acceptWebSocket(socket: DurableSocket): void;
  getWebSockets(tag?: string): DurableSocket[];
  storage: DurableStorage;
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
  subscriptionStatus?: Record<string, unknown> | null;
  authUid?: string;
  fingerprint?: string;
  publicKeySpkiBase64?: string;
  subscriptionUid?: string | null;
}

interface PairingOffer {
  code: string;
  linkId: string;
  coreDeviceId: string;
  coreAuthUid: string;
  coreFingerprint: string;
  corePublicKeySpkiBase64: string;
  expectedCoreActiveLinkId: string | null;
  expiresAt: number;
  status: 'OFFERING' | 'CLAIMING' | 'CONFIRMING';
  claimerDeviceId?: string;
}

const AUTH_CHALLENGE_TTL_MS = 30_000;
const MAX_PAIRING_TTL_MS = 5 * 60_000;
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
  private readonly pairingOffers = new Map<string, PairingOffer>();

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
      case 'PEER_SIGNAL':
        await this.routePeerSignal(socket, attachment, message);
        return;
      case 'RELAY_DATA':
        await this.routeEncryptedData(socket, attachment, message);
        return;
      case 'PAIRING_OFFER':
        await this.handlePairingOffer(socket, attachment, message);
        return;
      case 'PAIRING_CLAIM':
        await this.handlePairingClaim(socket, attachment, message);
        return;
      case 'PAIRING_CANCEL':
        await this.handlePairingCancel(socket, attachment, message);
        return;
      case 'PAIRING_CONFIRM':
        sendJson(socket, {
          type: 'PAIRING_ERROR',
          code: message.code,
          error: 'SAS_FLOW_NOT_SUPPORTED',
          message: 'VEL utiliza el emparejamiento simplificado con confirmación atómica del servidor.'
        });
        return;
      case 'REVOKE_DEVICE':
        await this.handleRevokeDevice(socket, attachment, message);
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
        authUid: tokenCheck.uid,
        fingerprint: device.fingerprint,
        publicKeySpkiBase64: device.publicKeySpkiBase64,
        subscriptionUid: device.subscriptionUid || null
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

  private getDeviceStore(): DeviceTransactionStore {
    return createFirestoreRestDeviceStore(createFirestoreRestClient(toCloudflareEnv(this.env)));
  }

  private async getPairingOffer(code: string): Promise<PairingOffer | null> {
    const inMemory = this.pairingOffers.get(code);
    if (inMemory) return inMemory;
    const stored = await this.state.storage.get<PairingOffer>('pair:' + code);
    if (stored) this.pairingOffers.set(code, stored);
    return stored || null;
  }

  private async savePairingOffer(offer: PairingOffer): Promise<void> {
    this.pairingOffers.set(offer.code, offer);
    await this.state.storage.put('pair:' + offer.code, offer);
    const allOffers = await this.state.storage.list<PairingOffer>({ prefix: 'pair:' });
    const nextExpiry = Math.min(...Array.from(allOffers.values()).map((item) => item.expiresAt));
    if (Number.isFinite(nextExpiry)) await this.state.storage.setAlarm(nextExpiry);
  }

  private async deletePairingOffer(code: string): Promise<void> {
    this.pairingOffers.delete(code);
    await this.state.storage.delete('pair:' + code);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const offers = await this.state.storage.list<PairingOffer>({ prefix: 'pair:' });
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const [key, offer] of offers.entries()) {
      if (!offer || offer.expiresAt <= now) {
        await this.state.storage.delete(key);
        this.pairingOffers.delete(offer?.code || key.slice(5));
      } else {
        nextExpiry = Math.min(nextExpiry, offer.expiresAt);
      }
    }
    if (Number.isFinite(nextExpiry)) await this.state.storage.setAlarm(nextExpiry);
    else await this.state.storage.clearAlarm();
  }

  private async confirmPairingOfferAtomic(
    store: DeviceTransactionStore,
    offer: PairingOffer,
    terminal: SocketAttachment,
    isStillValid: () => boolean
  ) {
    return store.runTransaction(async (ctx) => {
      if (!isStillValid()) {
        return {
          ok: false as const,
          statusCode: 409,
          code: 'OFFER_NO_LONGER_VALID',
          reason: 'La oferta de emparejamiento ya no está vigente.'
        };
      }

      const coreInTransaction = await ctx.getDevice(offer.coreDeviceId);
      if (
        coreInTransaction &&
        coreInTransaction.activeLinkId &&
        coreInTransaction.activeLinkId !== offer.linkId &&
        coreInTransaction.activeLinkId !== offer.expectedCoreActiveLinkId
      ) {
        return {
          ok: false as const,
          statusCode: 409,
          code: 'STALE_PAIRING_OFFER',
          reason: 'Ya existe una vinculación más reciente en VEL CORE; esta oferta quedó obsoleta.'
        };
      }
      const terminalInTransaction = await ctx.getDevice(terminal.deviceId || '');
      if (
        terminalInTransaction &&
        terminalInTransaction.activeLinkId &&
        terminalInTransaction.activeLinkId !== offer.linkId
      ) {
        const existingTerminalLink = await ctx.getLink(terminalInTransaction.activeLinkId);
        if (existingTerminalLink && existingTerminalLink.status === 'active') {
          return {
            ok: false as const,
            statusCode: 409,
            code: 'TERMINAL_ALREADY_PAIRED',
            reason: 'Este VEL MÓVIL ya tiene un vínculo activo.'
          };
        }
      }

      class OfferNoLongerValidAbort extends Error {}
      const ensureOfferValid = () => {
        if (!isStillValid()) throw new OfferNoLongerValidAbort();
      };
      const guardedContext: DeviceTransactionContext = {
        ...ctx,
        createDevice: (record) => { ensureOfferValid(); return ctx.createDevice(record); },
        updateDevice: (deviceId, patch) => { ensureOfferValid(); return ctx.updateDevice(deviceId, patch); },
        createLink: ctx.createLink ? (record) => { ensureOfferValid(); return ctx.createLink!(record); } : undefined,
        updateLink: ctx.updateLink ? (linkId, patch) => { ensureOfferValid(); return ctx.updateLink!(linkId, patch); } : undefined,
        createAuthorization: ctx.createAuthorization ? (record) => { ensureOfferValid(); return ctx.createAuthorization!(record); } : undefined,
        updateAuthorization: ctx.updateAuthorization ? (authorizationId, patch) => { ensureOfferValid(); return ctx.updateAuthorization!(authorizationId, patch); } : undefined
      };
      const guardedStore: DeviceTransactionStore = {
        ...store,
        runTransaction: async <T>(fn: (inner: DeviceTransactionContext) => Promise<T>): Promise<T> => fn(guardedContext)
      };
      try {
        return await confirmDevicePairingAtomic(guardedStore, offer.coreAuthUid, {
          linkId: offer.linkId,
          coreDeviceId: offer.coreDeviceId,
          terminalDeviceId: terminal.deviceId || '',
          corePublicKeySpkiBase64: offer.corePublicKeySpkiBase64,
          terminalPublicKeySpkiBase64: terminal.publicKeySpkiBase64,
          sasVerified: true
        }, new Date());
      } catch (error) {
        if (error instanceof OfferNoLongerValidAbort) {
          return {
            ok: false as const,
            statusCode: 409,
            code: 'OFFER_NO_LONGER_VALID',
            reason: 'La oferta dejó de estar vigente antes de confirmar el vínculo.'
          };
        }
        throw error;
      }
    });
  }

  private async handlePairingOffer(socket: DurableSocket, sender: SocketAttachment, message: Record<string, any>): Promise<void> {
    const code = String(message.code || '').trim().toUpperCase();
    if (sender.role !== 'CORE' || !sender.deviceId || !sender.authUid) {
      sendJson(socket, { type: 'PAIRING_ERROR', code, error: 'UNAUTHORIZED_ACTION', message: 'Solo VEL CORE puede generar un código.' });
      return;
    }
    if (code.length < 4 || code.length > 32) {
      sendJson(socket, { type: 'PAIRING_ERROR', error: 'INVALID_CODE', message: 'Código de conexión inválido.' });
      return;
    }
    const store = this.getDeviceStore();
    const coreCheck = await verifyPeerCommunicationAuthorization(store, sender.deviceId);
    if (!coreCheck.authorized || !coreCheck.device || coreCheck.device.role !== 'CORE') {
      sendJson(socket, { type: 'PAIRING_ERROR', code, error: 'DEVICE_NOT_ELIGIBLE', message: 'VEL CORE no está habilitado para emparejar.' });
      return;
    }
    const subscription = await resolveLiveSubscriptionStatus(store, coreCheck.device.subscriptionUid || null, new Date());
    if (!subscription.active) {
      sendJson(socket, {
        type: 'PAIRING_ERROR',
        code,
        error: subscription.verification === 'unavailable' ? 'SUBSCRIPTION_VERIFICATION_UNAVAILABLE' : 'SUBSCRIPTION_REQUIRED',
        message: subscription.reason || 'Se requiere una suscripción activa para generar un código.',
        subscriptionStatus: subscription
      });
      return;
    }
    const previous = await this.getPairingOffer(code);
    if (previous && previous.expiresAt > Date.now() && previous.coreDeviceId !== sender.deviceId) {
      sendJson(socket, { type: 'PAIRING_ERROR', code, error: 'CODE_ALREADY_IN_USE', message: 'El código temporal ya está en uso. Genera uno nuevo.' });
      return;
    }
    if (previous) await this.deletePairingOffer(code);
    const requestedExpiry = Number(message.expiresAt || 0);
    const now = Date.now();
    const expiresAt = requestedExpiry > now && requestedExpiry <= now + MAX_PAIRING_TTL_MS ? requestedExpiry : now + MAX_PAIRING_TTL_MS;
    const offer: PairingOffer = {
      code,
      linkId: 'LNK-' + crypto.randomUUID().toUpperCase(),
      coreDeviceId: sender.deviceId,
      coreAuthUid: sender.authUid,
      coreFingerprint: sender.fingerprint || '',
      corePublicKeySpkiBase64: sender.publicKeySpkiBase64 || '',
      expectedCoreActiveLinkId: coreCheck.device.activeLinkId || null,
      expiresAt,
      status: 'OFFERING'
    };
    await this.savePairingOffer(offer);
    sendJson(socket, { type: 'PAIRING_OFFER_REGISTERED', code, linkId: offer.linkId, expiresAt, timestamp: now });
  }

  private async handlePairingClaim(socket: DurableSocket, sender: SocketAttachment, message: Record<string, any>): Promise<void> {
    const code = String(message.code || '').trim().toUpperCase();
    if (sender.role !== 'TERMINAL' || !sender.deviceId || !sender.publicKeySpkiBase64) {
      sendJson(socket, { type: 'PAIRING_ERROR', code, error: 'UNAUTHORIZED_ACTION', message: 'Solo VEL MÓVIL puede ingresar el código de CORE.' });
      return;
    }
    const offer = await this.getPairingOffer(code);
    if (!offer) {
      sendJson(socket, { type: 'PAIRING_ERROR', code, error: 'OFFER_NOT_FOUND', message: 'El código no existe o ya expiró. Genera uno nuevo en VEL CORE.' });
      return;
    }
    if (Date.now() > offer.expiresAt) {
      await this.deletePairingOffer(code);
      sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'OFFER_EXPIRED', message: 'Este código expiró. Genera uno nuevo en VEL CORE.' });
      return;
    }
    if (offer.status !== 'OFFERING') {
      sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'OFFER_ALREADY_CLAIMED', message: 'Este código ya está siendo utilizado.' });
      return;
    }
    const coreSocket = this.findDeviceSocket(offer.coreDeviceId);
    if (!coreSocket) {
      await this.deletePairingOffer(code);
      sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'CORE_UNAVAILABLE', message: 'Tu VEL CORE no está en línea.' });
      return;
    }
    offer.status = 'CLAIMING';
    offer.claimerDeviceId = sender.deviceId;
    await this.savePairingOffer(offer);
    const store = this.getDeviceStore();
    try {
      const [coreCheck, terminalCheck] = await Promise.all([
        verifyPeerCommunicationAuthorization(store, offer.coreDeviceId),
        verifyPeerCommunicationAuthorization(store, sender.deviceId)
      ]);
      if (!coreCheck.authorized || !coreCheck.device || !terminalCheck.authorized || !terminalCheck.device) {
        await this.deletePairingOffer(code);
        sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'DEVICE_NOT_ELIGIBLE', message: 'Alguno de los teléfonos fue desvinculado o no está habilitado.' });
        return;
      }
      const pairStatus = await verifyPairSubscriptionAccess(store, {
        coreSubscriptionUid: coreCheck.device.subscriptionUid,
        terminalSubscriptionUid: terminalCheck.device.subscriptionUid
      }, new Date());
      if (!pairStatus.ok || !pairStatus.subscriptionUid) {
        offer.status = 'OFFERING';
        await this.savePairingOffer(offer);
        sendJson(socket, {
          type: 'PAIRING_ERROR',
          code,
          linkId: offer.linkId,
          error: pairStatus.code || 'SUBSCRIPTION_REQUIRED',
          message: pairStatus.reason || 'Ambos teléfonos deben tener una suscripción activa de la misma cuenta.',
          subscriptionStatus: pairStatus.subscriptionStatus
        });
        return;
      }
      const currentCoreSocket = this.findDeviceSocket(offer.coreDeviceId);
      if (!currentCoreSocket || currentCoreSocket !== coreSocket || this.findDeviceSocket(sender.deviceId) !== socket) {
        await this.deletePairingOffer(code);
        sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'PEER_DISCONNECTED', message: 'Uno de los teléfonos se desconectó antes de completar el emparejamiento.' });
        return;
      }
      offer.status = 'CONFIRMING';
      await this.savePairingOffer(offer);
      const outcome = await this.confirmPairingOfferAtomic(
        store,
        offer,
        sender,
        () =>
          this.pairingOffers.get(code) === offer &&
          offer.status === 'CONFIRMING' &&
          Date.now() <= offer.expiresAt &&
          this.findDeviceSocket(offer.coreDeviceId) === coreSocket &&
          this.findDeviceSocket(sender.deviceId || '') === socket
      );
      const stillConnected = this.findDeviceSocket(offer.coreDeviceId) === coreSocket && this.findDeviceSocket(sender.deviceId) === socket;
      if (!outcome.ok || !outcome.link || !outcome.authorization || !stillConnected) {
        await this.deletePairingOffer(code);
        sendJson(socket, {
          type: 'PAIRING_ERROR',
          code,
          linkId: offer.linkId,
          error: outcome.code || 'PEER_DISCONNECTED',
          message: outcome.reason || 'No se pudo completar el emparejamiento porque una conexión se interrumpió.'
        });
        return;
      }
      await this.deletePairingOffer(code);
      const coreAttachment = coreSocket.deserializeAttachment() as SocketAttachment;
      const terminalAttachment = socket.deserializeAttachment() as SocketAttachment;
      coreSocket.serializeAttachment({ ...coreAttachment, peerDeviceId: sender.deviceId, linkId: outcome.link.linkId } satisfies SocketAttachment);
      socket.serializeAttachment({ ...terminalAttachment, peerDeviceId: offer.coreDeviceId, linkId: outcome.link.linkId } satisfies SocketAttachment);
      const confirmed = {
        type: 'PAIRING_CONFIRMED',
        code,
        link: outcome.link,
        authorization: outcome.authorization,
        subscriptionStatus: outcome.subscriptionStatus || pairStatus.subscriptionStatus,
        peerOnline: true,
        timestamp: Date.now()
      };
      sendJson(coreSocket, confirmed);
      sendJson(socket, confirmed);
      sendJson(coreSocket, { type: 'PEER_STATUS', peerDeviceId: sender.deviceId, online: true, timestamp: Date.now() });
    } catch (error: any) {
      offer.status = 'OFFERING';
      await this.savePairingOffer(offer);
      sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'PAIRING_VERIFICATION_UNAVAILABLE', message: error?.message || 'No se pudo verificar el emparejamiento.' });
    }
  }

  private async handlePairingCancel(socket: DurableSocket, sender: SocketAttachment, message: Record<string, any>): Promise<void> {
    const code = String(message.code || '').trim().toUpperCase();
    const offer = await this.getPairingOffer(code);
    if (!offer) {
      sendJson(socket, { type: 'PAIRING_CANCELLED', code, reason: 'OFFER_NOT_FOUND', timestamp: Date.now() });
      return;
    }
    if (offer.status === 'CONFIRMING') {
      sendJson(socket, { type: 'PAIRING_ERROR', code, linkId: offer.linkId, error: 'PAIRING_CONFIRMATION_IN_PROGRESS', message: 'La confirmación ya está en curso.' });
      return;
    }
    if (sender.deviceId !== offer.coreDeviceId && sender.deviceId !== offer.claimerDeviceId) {
      sendJson(socket, { type: 'PAIRING_ERROR', code, error: 'UNAUTHORIZED_ACTION', message: 'No participas en esta sesión de emparejamiento.' });
      return;
    }
    await this.deletePairingOffer(code);
    const cancelled = { type: 'PAIRING_CANCELLED', code, linkId: offer.linkId, reason: String(message.reason || 'CANCELLED'), timestamp: Date.now() };
    sendJson(socket, cancelled);
    const peerId = sender.deviceId === offer.coreDeviceId ? offer.claimerDeviceId : offer.coreDeviceId;
    const peerSocket = peerId ? this.findDeviceSocket(peerId, socket) : null;
    if (peerSocket) sendJson(peerSocket, cancelled);
  }

  private async handleRevokeDevice(socket: DurableSocket, sender: SocketAttachment, message: Record<string, any>): Promise<void> {
    if (sender.role !== 'CORE' || !sender.deviceId || !sender.authUid) {
      sendJson(socket, { type: 'ERROR', error: 'UNAUTHORIZED_ACTION', message: 'Solo VEL CORE puede desvincular un móvil.' });
      return;
    }
    const coreId = String(message.coreId || sender.deviceId).trim();
    const targetTerminalId = message.targetTerminalId ? String(message.targetTerminalId).trim() : null;
    if (coreId !== sender.deviceId) {
      sendJson(socket, { type: 'ERROR', error: 'IDENTITY_MISMATCH' });
      return;
    }
    const outcome = await revokeDeviceAuthorizationAtomic(this.getDeviceStore(), sender.authUid, {
      coreDeviceId: sender.deviceId,
      targetTerminalId,
      reason: String(message.reason || 'Desvinculado por el usuario desde VEL CORE').trim()
    }, new Date());
    if (!outcome.ok) {
      sendJson(socket, { type: 'ERROR', error: outcome.code || 'REVOKE_FAILED', message: outcome.reason || 'No se pudo completar la desvinculación.' });
      return;
    }
    const revokedId = outcome.revokedTerminalId || targetTerminalId;
    let disconnectedLive = false;
    if (revokedId) {
      const terminalSocket = this.findDeviceSocket(revokedId);
      if (terminalSocket) {
        disconnectedLive = true;
        sendJson(terminalSocket, { type: 'REVOCATION_NOTICE', message: 'Este móvil fue desvinculado desde VEL CORE.', timestamp: Date.now() });
        try { terminalSocket.close(4003, 'Revoked by CORE'); } catch {}
      }
    }
    const current = socket.deserializeAttachment() as SocketAttachment;
    socket.serializeAttachment({ ...current, peerDeviceId: null, linkId: null } satisfies SocketAttachment);
    sendJson(socket, {
      type: 'REVOCATION_CONFIRMED',
      targetTerminalId: revokedId,
      revokedLinkId: outcome.revokedLinkId || null,
      persistedInFirestore: true,
      disconnectedLive,
      timestamp: Date.now()
    });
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

  private async routePeerSignal(
    senderSocket: DurableSocket,
    sender: SocketAttachment,
    message: Record<string, any>
  ): Promise<void> {
    const senderId = String(message.senderId || '').trim();
    const recipientId = String(message.recipientId || '').trim();
    const linkId = String(message.linkId || '').trim();
    const signal = message.signal;
    const timestamp = Number(message.timestamp);
    if (
      senderId !== sender.deviceId ||
      !recipientId ||
      recipientId !== sender.peerDeviceId ||
      !linkId ||
      linkId !== sender.linkId ||
      !signal ||
      typeof signal !== 'object' ||
      !['offer', 'answer', 'ice'].includes(String(signal.kind || '')) ||
      !Number.isSafeInteger(timestamp) ||
      Math.abs(Date.now() - timestamp) > 60_000
    ) {
      sendJson(senderSocket, { type: 'ERROR', error: 'INVALID_PEER_SIGNAL' });
      return;
    }
    if (
      (signal.kind === 'offer' || signal.kind === 'answer') &&
      (!signal.description || typeof signal.description.sdp !== 'string' || signal.description.sdp.length > 100_000)
    ) {
      sendJson(senderSocket, { type: 'ERROR', error: 'INVALID_PEER_DESCRIPTION' });
      return;
    }
    if (
      signal.kind === 'ice' &&
      (!signal.candidate || typeof signal.candidate !== 'object' ||
        typeof signal.candidate.candidate !== 'string' ||
        signal.candidate.candidate.length > 4_096)
    ) {
      sendJson(senderSocket, { type: 'ERROR', error: 'INVALID_ICE_CANDIDATE' });
      return;
    }

    try {
      const store = this.getDeviceStore();
      const auth = await verifyPeerCommunicationAuthorization(store, senderId, recipientId);
      if (!auth.authorized || !auth.link || auth.link.linkId !== linkId) {
        sendJson(senderSocket, { type: 'ERROR', error: auth.reasonCode || 'PAIRING_NOT_ACTIVE' });
        return;
      }
      const pairStatus = await verifyPairSubscriptionAccess(store, {
        coreSubscriptionUid: auth.device?.subscriptionUid,
        terminalSubscriptionUid: auth.peerDevice?.subscriptionUid,
        linkSubscriptionUid: auth.link.subscriptionUid,
        authorizationSubscriptionUid: auth.authorization?.subscriptionUid
      }, new Date());
      if (!pairStatus.ok) {
        sendJson(senderSocket, {
          type: 'ERROR',
          error: pairStatus.code || 'SUBSCRIPTION_REQUIRED',
          message: pairStatus.reason || 'Suscripción no válida para negociar la conexión directa.'
        });
        return;
      }
    } catch {
      sendJson(senderSocket, {
        type: 'ERROR',
        error: 'PEER_SIGNAL_AUTH_UNAVAILABLE',
        message: 'No se pudo verificar la autorización para la conexión directa.'
      });
      return;
    }

    const peerSocket = this.findDeviceSocket(recipientId, senderSocket);
    if (!peerSocket) {
      sendJson(senderSocket, {
        type: 'ERROR',
        error: 'PEER_OFFLINE',
        message: 'El otro teléfono no está conectado; no se guardó la señalización.'
      });
      return;
    }
    sendJson(peerSocket, {
      type: 'PEER_SIGNAL',
      senderId,
      recipientId,
      linkId,
      signal,
      timestamp: Date.now()
    });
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

    let authorizationCheck;
    try {
      const store = this.getDeviceStore();
      authorizationCheck = await verifyPeerCommunicationAuthorization(store, senderId, recipientId);
      if (!authorizationCheck.authorized || !authorizationCheck.link || authorizationCheck.link.linkId !== linkId) {
        if (authorizationCheck.reasonCode === 'DEVICE_REVOKED') {
          sendJson(senderSocket, { type: 'REVOCATION_NOTICE', message: 'Este dispositivo fue desvinculado en VEL CORE.', timestamp: Date.now() });
          senderSocket.close(4003, 'Device revoked');
          return;
        }
        sendJson(senderSocket, {
          type: 'DELIVERY_FAILED',
          operationId,
          recipientId,
          reason: authorizationCheck.reasonCode || 'UNAUTHORIZED',
          message: 'No existe autorización activa entre ambos teléfonos.'
        });
        return;
      }
      const pairStatus = await verifyPairSubscriptionAccess(store, {
        coreSubscriptionUid: authorizationCheck.device?.subscriptionUid,
        terminalSubscriptionUid: authorizationCheck.peerDevice?.subscriptionUid,
        linkSubscriptionUid: authorizationCheck.link.subscriptionUid,
        authorizationSubscriptionUid: authorizationCheck.authorization?.subscriptionUid
      }, new Date());
      if (!pairStatus.ok) {
        sendJson(senderSocket, { type: 'SUBSCRIPTION_STATUS', subscriptionStatus: pairStatus.subscriptionStatus, timestamp: Date.now() });
        sendJson(senderSocket, {
          type: 'DELIVERY_FAILED',
          operationId,
          recipientId,
          reason: pairStatus.code || 'SUBSCRIPTION_EXPIRED',
          message: pairStatus.reason || 'No se pudo validar una suscripción activa para ambos teléfonos.'
        });
        return;
      }
    } catch {
      sendJson(senderSocket, {
        type: 'DELIVERY_FAILED',
        operationId,
        recipientId,
        reason: 'SUBSCRIPTION_VERIFICATION_UNAVAILABLE',
        message: 'No se pudo comprobar la autorización en este momento. Reintenta manualmente.'
      });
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
    for (const offer of this.pairingOffers.values()) {
      if (offer.coreDeviceId === attachment.deviceId && offer.status !== 'CONFIRMING') {
        await this.deletePairingOffer(offer.code);
      }
    }
  }

  async webSocketError(socket: DurableSocket): Promise<void> {
    await this.webSocketClose(socket);
  }
}
