export const OFFICIAL_CONTRACT_VERSION = '1.2';
export const OFFICIAL_CONTRACT_URL = 'https://proyecto-vel.blogspot.com/p/contrato-de-uso.html';

export type SubscriberStatus =
  | 'pendiente_pago'
  | 'activo'
  | 'en_gracia'
  | 'suspendido'
  | 'vencido'
  | 'cancelado';

export type CommercialModality = 'manual_30d' | 'preapproval';

export type DeviceRole = 'CORE' | 'TERMINAL';

export type DeviceRegistrationStatus = 'registered' | 'paired' | 'revoked';

export type LinkStatus = 'pending' | 'active' | 'revoked';

export type AuthorizationStatus = 'active' | 'revoked';

export type DevicePermission =
  | 'RELAY_CONNECT'
  | 'E2EE_SESSION'
  | 'SYNC_STATUS'
  | 'REVOKE_PEER';

export interface DeviceRecord {
  deviceId: string;
  role: DeviceRole;
  authUid: string;
  publicKeySpkiBase64: string;
  signingPublicKeySpkiBase64: string;
  fingerprint: string;
  status: DeviceRegistrationStatus;
  activeLinkId: string | null;
  pairedPeerDeviceId: string | null;
  subscriptionUid?: string | null;
  createdAt: string;
  lastSeenAt: string;
  updatedAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface DeviceLinkRecord {
  linkId: string;
  coreDeviceId: string;
  terminalDeviceId: string;
  coreAuthUid: string;
  terminalAuthUid: string;
  coreFingerprint: string;
  terminalFingerprint: string;
  corePublicKeySpkiBase64?: string;
  terminalPublicKeySpkiBase64?: string;
  subscriptionUid?: string | null;
  status: LinkStatus;
  sasVerified: boolean;
  createdAt: string;
  activatedAt: string | null;
  revokedAt: string | null;
  revokedByDeviceId: string | null;
  revocationReason: string | null;
}

export interface AuthorizationRecord {
  authorizationId: string;
  linkId: string;
  coreDeviceId: string;
  terminalDeviceId: string;
  coreAuthUid: string;
  terminalAuthUid: string;
  subscriptionUid?: string | null;
  status: AuthorizationStatus;
  permissions: DevicePermission[];
  grantedAt: string;
  revokedAt: string | null;
  revokedByDeviceId: string | null;
  lastActivityAt: string;
}

export interface SuscriptorAdminRecord {
  uid: string;
  /** Legacy field: read only for migration; VEL no longer writes account email to Firestore. */
  email?: string;
  estado: SubscriberStatus;
  plan: string | null;
  fechaAlta: any;
  venceEl: string | null;
  modalidadComercial?: CommercialModality | null;
  mpPreapprovalId?: string | null;
  mpPreferenceId?: string | null;
  mpExternalReference?: string | null;
  mpPayerId?: string | null;
  ultimoPagoId?: string | null;
  ultimaTarifaConsultada?: number | null;
  ultimaSolicitudPagoEl?: string | null;
  fechaUltimoPago?: string | null;
  fechaProximoPago?: string | null;
  fechaInicioGracia?: string | null;
  precioContratado?: number | null;
  moneda?: string | null;
  canceladoEl?: string | null;
  bajaSolicitadaEl?: string | null;
  altaCompletadaEl?: string | null;
  ultimoReembolsoEl?: string | null;
  ultimoMotivoReversion?: string | null;
  ultimaActualizacion?: string;
}

export interface AccountDeviceSummary {
  deviceId: string;
  role: DeviceRole;
  status: DeviceRegistrationStatus;
  activeLinkId: string | null;
  pairedPeerDeviceId: string | null;
  lastSeenAt: string;
}

export interface PagoProcesadoRecord {
  paymentId: string;
  uid: string;
  preferenceId?: string | null;
  status: 'approved' | 'reverted';
  reverted?: boolean;
  revertReason?: string | null;
  revertedAt?: string | null;
  transactionAmountRefunded?: number;
  netAmount?: number;
  grantedDays: number;
  paymentMethodId?: string | null;
  paymentTypeId?: string | null;
  transactionAmount: number;
  currencyId: string;
  dateApproved: string;
  appliedAt?: string;
  previousVenceEl: string | null;
  newVenceEl: string;
  processedAt: string;
}

export interface PreferenciaPagoRecord {
  preferenceId: string;
  uid: string;
  /** Legacy field: read only for migration; new payment preferences omit payer email. */
  email?: string;
  amount: number;
  currencyId: string;
  isHistoricalPrice: boolean;
  modalidadComercial: 'manual_30d';
  status: 'created' | 'paid' | 'reverted';
  createdAt: string;
  paymentId?: string | null;
  updatedAt?: string;
}

export interface PricingConfig {
  monto: number;
  moneda: string;
  periodicidad: 'mensual';
  actualizadoEl: string;
  actualizadoPor?: string;
  motivoCambio?: string;
}

export interface PricingHistoryEntry extends PricingConfig {
  id: string;
}

export interface WebhookEventRecord {
  eventId: string;
  receivedAt: string;
  type: string;
  action?: string;
  resourceId: string;
  processed: boolean;
  statusResolved?: string;
  externalReference?: string | null;
}

/**
 * Minimal Cloudflare D1 binding surface used by VEL.
 * Structural typing avoids requiring generated platform types in the app.
 */
export interface D1PreparedStatementBinding {
  bind(...values: unknown[]): D1PreparedStatementBinding;
  first<T = unknown>(columnName?: string): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[]; success: boolean; meta?: unknown }>;
  run<T = unknown>(): Promise<{ results?: T[]; success: boolean; meta?: unknown }>;
}

export interface D1DatabaseBinding {
  prepare(query: string): D1PreparedStatementBinding;
  batch<T = unknown>(statements: D1PreparedStatementBinding[]): Promise<T[]>;
  exec(query: string): Promise<unknown>;
}

/**
 * Worker runtime environment: service bindings are objects, not strings.
 * Keep the original binding values intact when passing env to API handlers.
 */
export interface CloudflareEnv {
  [key: string]: any;
  VEL_DB?: D1DatabaseBinding;
  /** Compatibility alias for the binding currently present in the dev Worker dashboard. */
  D1_DEV_BINDING?: D1DatabaseBinding;
}

export interface CloudflarePagesContext {
  request: Request;
  env: CloudflareEnv;
  params?: Record<string, string | string[]>;
}
