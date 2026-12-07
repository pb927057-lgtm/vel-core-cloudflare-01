// Service Worker para VEL PWA. Cachea solo recursos estáticos; los archivos compartidos se reciben localmente en una bandeja temporal confirmada por el usuario.
// No envía el cuerpo compartido a Cloudflare ni lo guarda en CacheStorage.

const CACHE_NAME = 'vel-static-cache-v9';
const VEL_DB_NAME = 'VelLocalDB';
const VEL_DB_VERSION = 5;
const STORE_SHARED_INBOX = 'vel_shared_inbox';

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

const MAX_VEL_FILE_BYTES = 100 * 1024 * 1024;
const MAX_VEL_TOTAL_SHARE_BYTES = 150 * 1024 * 1024;

function generateShareInboxId() {
  const bytes = new Uint8Array(6);
  if (self.crypto && typeof self.crypto.getRandomValues === 'function') self.crypto.getRandomValues(bytes);
  else for (let i=0;i<bytes.length;i++) bytes[i]=Math.floor(Math.random()*256);
  return `SHARE-${Date.now().toString(36).toUpperCase()}-${Array.from(bytes).map(b=>b.toString(16).padStart(2,'0').toUpperCase()).join('')}`;
}

function inferShareMimeType(fileName, rawType) {
  const type=String(rawType||'').trim();
  if(type && type!=='application/octet-stream') return type;
  const n=String(fileName||'').toLowerCase();
  if(n.endsWith('.opus')) return 'audio/opus';
  if(n.endsWith('.ogg')) return 'audio/ogg';
  if(n.endsWith('.m4a')) return 'audio/mp4';
  if(n.endsWith('.mp3')) return 'audio/mpeg';
  if(n.endsWith('.vcf')) return 'text/vcard';
  if(n.endsWith('.txt')) return 'text/plain;charset=utf-8';
  if(n.endsWith('.zip')) return 'application/zip';
  if(n.endsWith('.pdf')) return 'application/pdf';
  if(n.endsWith('.jpg')||n.endsWith('.jpeg')) return 'image/jpeg';
  if(n.endsWith('.png')) return 'image/png';
  if(n.endsWith('.webp')) return 'image/webp';
  if(n.endsWith('.mp4')) return 'video/mp4';
  if(n.endsWith('.webm')) return 'video/webm';
  return type || 'application/octet-stream';
}

async function putSharedInboxEntryInSw(entry) {
  const db=await openVelDbForShare();
  try {
    await new Promise((resolve,reject)=>{
      let settled=false;
      const fail=(error)=>{if(settled)return;settled=true;reject(error instanceof Error?error:new Error(String(error||'Error escribiendo bandeja compartida.')));};
      const tx=db.transaction(STORE_SHARED_INBOX,'readwrite');
      const store=tx.objectStore(STORE_SHARED_INBOX);
      const read=store.getAll();
      read.onsuccess=()=>{
        const old=Array.isArray(read.result)?read.result:[];
        const duplicate=old.find(item=>item?.dedupeSignature===entry.dedupeSignature && Math.abs((entry.receivedAt||0)-(item.receivedAt||0))<4000);
        if(duplicate)return;
        const put=store.put(entry);
        put.onerror=()=>fail(put.error);
      };
      read.onerror=()=>fail(read.error);
      tx.oncomplete=()=>{if(!settled){settled=true;resolve();}};
      tx.onerror=()=>fail(tx.error);
      tx.onabort=()=>fail(tx.error||new Error('Transacción de bandeja compartida abortada.'));
    });
  } finally { try{db.close();}catch{} }
}

async function handleShareTargetPost(request) {
  try {
    const data=await request.formData();
    const title=String(data.get('title')||'').trim();
    const text=String(data.get('text')||'').trim();
    const url=String(data.get('url')||'').trim();
    const candidates=[];
    const seen=new Set();
    for(const value of data.getAll('media')) {
      if(value && typeof value==='object' && typeof value.arrayBuffer==='function' && !seen.has(value)) {
        seen.add(value); candidates.push(value);
      }
    }
    if(typeof data.entries==='function') {
      for(const [,value] of data.entries()) {
        if(value && typeof value==='object' && typeof value.arrayBuffer==='function' && !seen.has(value)) {
          seen.add(value); candidates.push(value);
        }
      }
    }

    const files=[];
    const errors=[];
    let total=0;
    for(let i=0;i<candidates.length;i++) {
      const file=candidates[i];
      const name=String(file.name||'').trim()||`archivo-compartido-${i+1}`;
      const size=Number.isFinite(file.size)?file.size:0;
      const type=inferShareMimeType(name,file.type);
      if(size<=0){errors.push(`El archivo "${name}" está vacío.`);continue;}
      if(size>MAX_VEL_FILE_BYTES){errors.push(`El archivo "${name}" supera el límite de 100 MB.`);continue;}
      if(total+size>MAX_VEL_TOTAL_SHARE_BYTES){errors.push(`El lote supera el límite de 150 MB al llegar a "${name}".`);break;}
      files.push({name,type,size,blob:file.slice(0,size,type)});
      total+=size;
    }
    if(!files.length&&!title&&!text&&!url&&!errors.length) {
      return Response.redirect(new URL('/?vel_share_error=empty',self.location.origin).toString(),303);
    }
    const receivedAt=Date.now();
    const signature=`${title}|${text}|${url}|${files.map(f=>`${f.name}:${f.size}:${f.type}`).join('|')}|${errors.join(';')}`;
    await putSharedInboxEntryInSw({
      id:generateShareInboxId(),
      status:files.length===0&&!title&&!text&&!url?'error':'pending_review',
      receivedAt,title,text,url,files,totalBytes:total,
      errorMessage:errors.length?errors.join(' '):undefined,
      source:'web_share_target',dedupeSignature:signature
    });
    return Response.redirect(new URL('/?vel_shared=1',self.location.origin).toString(),303);
  } catch(error) {
    console.warn('No se pudo recibir el contenido compartido localmente en VEL:',error);
    return Response.redirect(new URL('/?vel_share_error=local_receive_failed',self.location.origin).toString(),303);
  }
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

async function clearLegacySharedInbox() {
  const db = await openVelDbForShare();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SHARED_INBOX, 'readwrite');
      const store = tx.objectStore(STORE_SHARED_INBOX);
      const req = store.clear();
      req.onerror = () => reject(req.error || new Error('No se pudo limpiar la bandeja compartida heredada.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Error limpiando la bandeja compartida heredada.'));
      tx.onabort = () => reject(tx.error || new Error('Limpieza de bandeja compartida heredada abortada.'));
    });
  } finally {
    try { db.close(); } catch {}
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

  // El POST se procesa exclusivamente en el Service Worker local, nunca en la nube.
  if (url.origin === self.location.origin && url.pathname === '/share-target' && request.method === 'POST') {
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
