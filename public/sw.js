// Service Worker para VEL PWA — Almacena EXCLUSIVAMENTE recursos estáticos de la interfaz.
// PROHIBIDO: No almacenar respuestas de API, tokens, mensajes, claves ni datos personales.
// Los datos personales residen únicamente en el almacenamiento IndexedDB local de cada teléfono.

const CACHE_NAME = 'vel-static-cache-v7';
const VEL_DB_NAME = 'VelLocalDB';
const VEL_DB_VERSION = 5;
const STORE_SHARED_INBOX = 'vel_shared_inbox';
const MAX_VEL_FILE_BYTES = 100 * 1024 * 1024; // 100 MB por archivo
const MAX_VEL_TOTAL_SHARE_BYTES = 150 * 1024 * 1024; // 150 MB máximo por lote compartido

// Activos estáticos esenciales de la interfaz
const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png'
];

function isSensitiveOrDynamicPath(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/share-target' ||
    pathname.endsWith('.zip')
  );
}

function generateShareInboxId() {
  const bytes = new Uint8Array(6);
  if (self.crypto && typeof self.crypto.getRandomValues === 'function') {
    self.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
  return `SHARE-${Date.now().toString(36).toUpperCase()}-${hex}`;
}

function inferShareMimeType(fileName, rawType) {
  const cleaned = String(rawType || '').trim();
  if (cleaned && cleaned !== 'application/octet-stream') return cleaned;
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.opus')) return 'audio/opus';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.vcf')) return 'text/vcard';
  if (lower.endsWith('.txt')) return 'text/plain;charset=utf-8';
  if (lower.endsWith('.zip')) return 'application/zip';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  return 'application/octet-stream';
}

function openVelDbForShare() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en el Service Worker.'));
      return;
    }

    let settled = false;
    let blockedTimer = null;
    const clearTimers = () => {
      if (blockedTimer !== null) {
        clearTimeout(blockedTimer);
        blockedTimer = null;
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(err instanceof Error ? err : new Error(String(err || 'Error abriendo IndexedDB.')));
    };

    let req;
    try {
      req = indexedDB.open(VEL_DB_NAME, VEL_DB_VERSION);
    } catch (err) {
      fail(err);
      return;
    }

    req.onerror = () => fail(req.error || new Error('No se pudo abrir VelLocalDB desde el Service Worker.'));
    req.onblocked = () => {
      if (blockedTimer === null) {
        blockedTimer = setTimeout(() => {
          fail(new Error('La base de datos local está bloqueada por otra pestaña de VEL.'));
        }, 1200);
      }
    };

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      const tx = event.target.transaction;
      try {
        if (!db.objectStoreNames.contains('records')) {
          db.createObjectStore('records', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('device_identity')) {
          db.createObjectStore('device_identity', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('device_config')) {
          db.createObjectStore('device_config', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('authorizations_cache')) {
          db.createObjectStore('authorizations_cache', { keyPath: 'authorizationId' });
        }
        if (!db.objectStoreNames.contains('links_cache')) {
          db.createObjectStore('links_cache', { keyPath: 'linkId' });
        }
        if (!db.objectStoreNames.contains('vault_files')) {
          const filesStore = db.createObjectStore('vault_files', { keyPath: 'fileId' });
          filesStore.createIndex('by_status', 'status', { unique: false });
          filesStore.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('vault_chunks')) {
          const chunksStore = db.createObjectStore('vault_chunks', { keyPath: 'chunkKey' });
          chunksStore.createIndex('by_fileId', 'fileId', { unique: false });
        }
        if (!db.objectStoreNames.contains('vel_items')) {
          const itemsStore = db.createObjectStore('vel_items', { keyPath: 'id' });
          itemsStore.createIndex('by_createdAt', 'createdAt', { unique: false });
          itemsStore.createIndex('by_syncStatus', 'syncStatus', { unique: false });
        }
        if (!db.objectStoreNames.contains('vel_incoming_chunks')) {
          const incStore = db.createObjectStore('vel_incoming_chunks', { keyPath: 'chunkKey' });
          incStore.createIndex('by_itemId', 'itemId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SHARED_INBOX)) {
          const sharedStore = db.createObjectStore(STORE_SHARED_INBOX, { keyPath: 'id' });
          sharedStore.createIndex('by_receivedAt', 'receivedAt', { unique: false });
        }
      } catch (upgradeErr) {
        try {
          if (tx) tx.abort();
        } catch {}
        fail(upgradeErr);
      }
    };

    req.onsuccess = () => {
      if (settled) {
        try {
          req.result.close();
        } catch {}
        return;
      }
      settled = true;
      clearTimers();
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {}
      };
      resolve(db);
    };
  });
}

async function putSharedInboxEntryInSw(entry) {
  const db = await openVelDbForShare();
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err || 'Error escribiendo bandeja compartida.')));
      };

      const tx = db.transaction(STORE_SHARED_INBOX, 'readwrite');
      const store = tx.objectStore(STORE_SHARED_INBOX);

      // Prevención de duplicación inmediata si el navegador reintenta exactamente el mismo payload en < 4 s
      const readReq = store.getAll();
      readReq.onsuccess = () => {
        const existing = Array.isArray(readReq.result) ? readReq.result : [];
        const duplicate = existing.find(
          (item) =>
            item &&
            item.dedupeSignature &&
            entry.dedupeSignature &&
            item.dedupeSignature === entry.dedupeSignature &&
            Math.abs((entry.receivedAt || 0) - (item.receivedAt || 0)) < 4000
        );
        if (duplicate) {
          return;
        }
        const putReq = store.put(entry);
        putReq.onerror = () => fail(putReq.error);
      };
      readReq.onerror = () => fail(readReq.error);

      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error);
      tx.onabort = () => fail(tx.error || new Error('Transacción de bandeja compartida abortada.'));
    });
  } finally {
    try {
      db.close();
    } catch {}
  }
}

async function handleShareTargetPost(request) {
  try {
    const formData = await request.formData();
    const title = String(formData.get('title') || '').trim();
    const text = String(formData.get('text') || '').trim();
    const sharedUrl = String(formData.get('url') || '').trim();

    const rawCandidates = [];
    const seenObjects = new Set();
    if (typeof formData.getAll === 'function') {
      for (const item of formData.getAll('media')) {
        if (item && typeof item === 'object' && typeof item.arrayBuffer === 'function') {
          seenObjects.add(item);
          rawCandidates.push(item);
        }
      }
    }
    if (typeof formData.entries === 'function') {
      for (const [, value] of formData.entries()) {
        if (
          value &&
          typeof value === 'object' &&
          typeof value.arrayBuffer === 'function' &&
          !seenObjects.has(value)
        ) {
          seenObjects.add(value);
          rawCandidates.push(value);
        }
      }
    }

    const validFiles = [];
    const validationErrors = [];
    let totalBytes = 0;

    for (let i = 0; i < rawCandidates.length; i++) {
      const candidate = rawCandidates[i];
      const fileName = String(candidate.name || '').trim() || `archivo-compartido-${i + 1}`;
      const size = Number.isFinite(candidate.size) ? candidate.size : 0;
      const mimeType = inferShareMimeType(fileName, candidate.type);

      if (size <= 0) {
        validationErrors.push(`El archivo "${fileName}" está vacío y no puede recibirse.`);
        continue;
      }
      if (size > MAX_VEL_FILE_BYTES) {
        validationErrors.push(
          `El archivo "${fileName}" supera el límite máximo permitido de 100 MB.`
        );
        continue;
      }
      if (totalBytes + size > MAX_VEL_TOTAL_SHARE_BYTES) {
        validationErrors.push(
          `El lote compartido supera el límite seguro de memoria de 150 MB al llegar a "${fileName}".`
        );
        break;
      }

      const blobCopy =
        typeof candidate.slice === 'function'
          ? candidate.slice(0, size, mimeType)
          : candidate;

      totalBytes += size;
      validFiles.push({
        name: fileName,
        type: mimeType,
        size,
        blob: blobCopy
      });
    }

    if (validFiles.length === 0 && !title && !text && !sharedUrl && validationErrors.length === 0) {
      return Response.redirect(new URL('/?vel_share_error=empty', self.location.origin).toString(), 303);
    }

    const now = Date.now();
    const fileSignature = validFiles.map((f) => `${f.name}:${f.size}:${f.type}`).join('|');
    const dedupeSignature = `${title}|${text}|${sharedUrl}|${fileSignature}|${validationErrors.join(';')}`;

    const entry = {
      id: generateShareInboxId(),
      status: validFiles.length === 0 && !title && !text && !sharedUrl ? 'error' : 'pending_review',
      receivedAt: now,
      title,
      text,
      url: sharedUrl,
      files: validFiles,
      totalBytes,
      errorMessage: validationErrors.length > 0 ? validationErrors.join(' ') : undefined,
      source: 'web_share_target',
      dedupeSignature
    };

    await putSharedInboxEntryInSw(entry);
    return Response.redirect(new URL('/?vel_shared=1', self.location.origin).toString(), 303);
  } catch (err) {
    console.error('Error procesando Web Share Target localmente en SW:', err);
    return Response.redirect(
      new URL('/?vel_share_error=local_receive_failed', self.location.origin).toString(),
      303
    );
  }
}

function isViteDevModulePath(pathname, search) {
  return (
    pathname.startsWith('/src/') ||
    pathname.startsWith('/@') ||
    pathname.startsWith('/node_modules/') ||
    (typeof search === 'string' && search.includes('t='))
  );
}

function isPreviewOrDevHost(hostname) {
  const normalized = (hostname || '').toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '[::1]' ||
    /^ais-(dev|pre)-.*\.run\.app$/i.test(normalized) ||
    normalized.endsWith('.scf.usercontent.goog')
  );
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  if (isPreviewOrDevHost(self.location.hostname)) {
    return;
  }
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('Precache parcial de activos estáticos VEL:', err);
      });
    })
  );
});

self.addEventListener('activate', (event) => {
  if (isPreviewOrDevHost(self.location.hostname)) {
    event.waitUntil(
      caches
        .keys()
        .then((cacheNames) =>
          Promise.all(
            cacheNames
              .filter((name) => /^vel-static-cache-/i.test(name))
              .map((name) => caches.delete(name))
          )
        )
        .then(() => self.registration.unregister().catch(() => false))
    );
    return;
  }

  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (isPreviewOrDevHost(self.location.hostname)) {
    return;
  }

  const request = event.request;
  const url = new URL(request.url);

  // Recepción local obligatoria de Web Share Target (antes de filtrar métodos distintos de GET)
  if (
    url.origin === self.location.origin &&
    url.pathname === '/share-target' &&
    request.method === 'POST'
  ) {
    event.respondWith(handleShareTargetPost(request));
    return;
  }

  if (request.method !== 'GET') {
    return;
  }

  // Nunca interceptar ni almacenar solicitudes autenticadas
  if (request.headers && request.headers.get('Authorization')) {
    return;
  }

  // Nunca interceptar orígenes externos (Firebase, Mercado Pago, Blogger, WSS)
  if (url.origin !== self.location.origin) {
    return;
  }

  // Nunca interceptar ni cachear módulos de desarrollo Vite (Preview)
  if (isViteDevModulePath(url.pathname, url.search)) {
    return;
  }

  // Nunca interceptar ni cachear endpoints de backend ni descargas ZIP
  if (isSensitiveOrDynamicPath(url.pathname)) {
    return;
  }

  // Navegación SPA: Network-First para recibir actualizaciones, con fallback a shell estático
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(() => {
          return caches.match('/index.html').then((cached) => cached || caches.match('/'));
        })
    );
    return;
  }

  // Activos estáticos exclusivamente (JS, CSS, imágenes, fuentes, manifest.json)
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const networkFetch = fetch(request)
        .then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200) {
            return networkResponse;
          }

          const contentType = (networkResponse.headers.get('content-type') || '').toLowerCase();
          const isAllowedStatic =
            contentType.includes('javascript') ||
            contentType.includes('text/css') ||
            contentType.includes('image/') ||
            contentType.includes('font/') ||
            contentType.includes('application/manifest+json') ||
            url.pathname === '/manifest.json' ||
            url.pathname.startsWith('/assets/');

          // Nunca cachear respuestas application/json de datos ni blobs privados
          if (isAllowedStatic && !contentType.includes('application/json')) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, responseToCache));
          }

          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || networkFetch;
    })
  );
});
