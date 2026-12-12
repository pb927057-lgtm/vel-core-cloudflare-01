/**
 * VEL 0.1 — Inventario comercial Firestore (SOLO LECTURA).
 *
 * Ejecutar desde la raíz del repositorio:
 *   GOOGLE_APPLICATION_CREDENTIALS=/ruta/segura/service-account.json \
 *   FIREBASE_PROJECT_ID=proyecto-vel npm run audit:firestore
 *
 * También admite Application Default Credentials. Nunca imprime UID, correo,
 * nombres, tokens, identificadores de pago ni contenido de documentos.
 * No escribe, actualiza ni elimina datos en Firebase/Firestore.
 */
import { applicationDefault, deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const projectId =
  process.env.FIREBASE_PROJECT_ID ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  process.env.GCLOUD_PROJECT;

if (!projectId) {
  throw new Error('Falta FIREBASE_PROJECT_ID (o GOOGLE_CLOUD_PROJECT).');
}

const app = initializeApp({
  credential: applicationDefault(),
  projectId
});
const db = getFirestore(app);

type Doc = FirebaseFirestore.DocumentData;

function increment(map: Record<string, number>, value: unknown): void {
  const key = typeof value === 'string' && value.trim() ? value.trim() : '(sin valor)';
  map[key] = (map[key] || 0) + 1;
}

function safeDate(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value === 'string') return !Number.isNaN(Date.parse(value));
  if (value && typeof value === 'object' && 'toDate' in value) {
    try { return !Number.isNaN((value as { toDate(): Date }).toDate().getTime()); } catch { return false; }
  }
  return false;
}

async function inspectCollection(
  path: string,
  statusFields: string[] = []
): Promise<Record<string, unknown>> {
  const snapshot = await db.collection(path).get();
  const statusCounts: Record<string, Record<string, number>> = {};
  const fieldCounts: Record<string, number> = {};
  let invalidOrMissingDates = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data() as Doc;
    for (const key of Object.keys(data)) fieldCounts[key] = (fieldCounts[key] || 0) + 1;
    for (const field of statusFields) {
      statusCounts[field] ||= {};
      increment(statusCounts[field], data[field]);
    }
    for (const dateField of ['createdAt', 'updatedAt', 'fechaAlta', 'venceEl', 'fechaUltimoPago',
      'fechaAceptacion', 'dateApproved', 'processedAt', 'receivedAt', 'timestamp']) {
      if (dateField in data && !safeDate(data[dateField])) invalidOrMissingDates++;
    }
  }

  return {
    collection: path,
    documents: snapshot.size,
    statusCounts,
    fieldPresenceCounts: fieldCounts,
    invalidDateValues: invalidOrMissingDates
  };
}

async function main(): Promise<void> {
  const results: Record<string, unknown>[] = [];
  results.push(await inspectCollection('suscriptores', ['estado', 'modalidadComercial']));
  results.push(await inspectCollection('preferencias_pago', ['status']));
  results.push(await inspectCollection('pagos_procesados', ['status', 'reverted']));
  results.push(await inspectCollection('webhook_events', ['processed', 'type']));

  const pricingDoc = await db.doc('configuracion_comercial/precios').get();
  const pricing = pricingDoc.exists ? pricingDoc.data() || {} : null;
  const pricingHistory = await db.collection('configuracion_comercial/precios/historial').get();

  // Collection group query inventories contract history without returning its contents.
  const contracts = await db.collectionGroup('historial_contratos').get();
  const contractVersions: Record<string, number> = {};
  const contractValidity: Record<string, number> = {};
  for (const doc of contracts.docs) {
    const data = doc.data();
    increment(contractVersions, data.versionContrato || doc.id);
    const valid = data.aceptado === true && safeDate(data.fechaAceptacion) &&
      typeof data.urlContrato === 'string' && data.urlContrato.length > 0;
    increment(contractValidity, valid ? 'válido' : 'incompleto_o_inválido');
  }

  const output = {
    report: 'VEL Firestore commercial inventory — read only',
    projectId,
    generatedAt: new Date().toISOString(),
    readOnly: true,
    personalDataIncluded: false,
    collections: results,
    pricing: pricing ? {
      exists: true,
      amountIsValid: Number.isFinite(Number(pricing.monto)) && Number(pricing.monto) > 0,
      currency: typeof pricing.moneda === 'string' ? pricing.moneda : '(sin valor)',
      periodicity: typeof pricing.periodicidad === 'string' ? pricing.periodicidad : '(sin valor)',
      updatedAtPresent: Boolean(pricing.actualizadoEl)
    } : { exists: false },
    pricingHistoryDocuments: pricingHistory.size,
    contractHistory: {
      documents: contracts.size,
      versions: contractVersions,
      validity: contractValidity
    },
    notes: [
      'No se imprimen identificadores ni valores personales.',
      'Las colecciones inexistentes aparecerán con cero documentos.',
      'El informe es un inventario; no autoriza ni ejecuta la migración.',
      'Revisar manualmente los nombres de colecciones si el proyecto usa rutas distintas.'
    ]
  };

  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
  await deleteApp(app);
}

main().catch(async (error) => {
  console.error('Falló el inventario de solo lectura:', error instanceof Error ? error.message : 'error desconocido');
  await deleteApp(app).catch(() => undefined);
  process.exitCode = 1;
});
