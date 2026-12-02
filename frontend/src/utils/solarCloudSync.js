/**
 * MRS SOLAR CLOUD - Offline Cache & Cross-Device Auto-Sync Manager
 * Uses IndexedDB (with localStorage fallback) strictly keyed per authenticated account.
 * Synchronizes solar generation telemetry seamlessly between Web Browser & Android App (MRSSolarApp/1.0).
 */

const DB_NAME = 'mrs_solar_cloud_db';
const DB_VERSION = 1;
const SNAPSHOT_STORE = 'snapshots';
const QUEUE_STORE = 'pending_queue';
const LS_PREFIX = 'solar_cloud_v1_';

export function detectDevicePlatform() {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const isAndroidBridge = typeof window !== 'undefined' && Boolean(window.AndroidBridge);
  const isAndroidUa = /MRSSolarApp/i.test(navigator.userAgent || '');
  return (isAndroidBridge || isAndroidUa) ? 'Android App' : 'Web Browser';
}

export function getScopedCacheKey(user, targetCustomerId = '') {
  if (!user) return null;
  const role = user.role || 'customer';
  if (role === 'customer') {
    const cid = user.customerId || user.username || 'self';
    return `${LS_PREFIX}cust_${cid}`;
  }
  const suffix = targetCustomerId || 'fleet';
  return `${LS_PREFIX}${role}_${suffix}`;
}

function openCloudDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB unavailable'));
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'cacheKey' });
      }
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        const qStore = db.createObjectStore(QUEUE_STORE, { keyPath: 'localId' });
        qStore.createIndex('cacheKey', 'cacheKey', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function saveCloudSnapshot(cacheKey, data) {
  if (!cacheKey || !data) return;
  const record = {
    cacheKey,
    data,
    cachedAt: new Date().toISOString()
  };

  try {
    const db = await openCloudDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
      tx.objectStore(SNAPSHOT_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    try {
      localStorage.setItem(`${cacheKey}_snap`, JSON.stringify(record));
    } catch {}
  }
}

export async function getCloudSnapshot(cacheKey) {
  if (!cacheKey) return null;
  try {
    const db = await openCloudDb();
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
      const req = tx.objectStore(SNAPSHOT_STORE).get(cacheKey);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (result) return result;
  } catch {}

  try {
    const raw = localStorage.getItem(`${cacheKey}_snap`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function enqueuePendingReading(cacheKey, reading) {
  if (!cacheKey || !reading) return null;
  const entry = {
    localId: `OFF_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    cacheKey,
    reading: {
      ...reading,
      syncedFromOffline: true,
      devicePlatform: detectDevicePlatform(),
      recordedAt: reading.recordedAt || new Date().toISOString()
    },
    queuedAt: new Date().toISOString()
  };

  try {
    const db = await openCloudDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readwrite');
      tx.objectStore(QUEUE_STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    try {
      const raw = localStorage.getItem(`${cacheKey}_queue`);
      const arr = raw ? JSON.parse(raw) : [];
      arr.push(entry);
      localStorage.setItem(`${cacheKey}_queue`, JSON.stringify(arr));
    } catch {}
  }

  return entry;
}

export async function getPendingReadings(cacheKey) {
  if (!cacheKey) return [];
  try {
    const db = await openCloudDb();
    const list = await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readonly');
      const idx = tx.objectStore(QUEUE_STORE).index('cacheKey');
      const req = idx.getAll(cacheKey);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (Array.isArray(list)) return list;
  } catch {}

  try {
    const raw = localStorage.getItem(`${cacheKey}_queue`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function removePendingReadings(cacheKey, localIds = []) {
  if (!cacheKey || !Array.isArray(localIds) || localIds.length === 0) return;
  const idSet = new Set(localIds);

  try {
    const db = await openCloudDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readwrite');
      const store = tx.objectStore(QUEUE_STORE);
      for (const id of idSet) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}

  try {
    const raw = localStorage.getItem(`${cacheKey}_queue`);
    if (raw) {
      const filtered = JSON.parse(raw).filter(item => !idSet.has(item.localId));
      localStorage.setItem(`${cacheKey}_queue`, JSON.stringify(filtered));
    }
  } catch {}
}

/**
 * Purges cached solar snapshots & offline queue on logout so private customer data is never exposed to a subsequent user.
 */
export async function clearAllSolarCloudCaches() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LS_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch {}

  try {
    const db = await openCloudDb();
    await new Promise((resolve) => {
      const tx = db.transaction([SNAPSHOT_STORE, QUEUE_STORE], 'readwrite');
      tx.objectStore(SNAPSHOT_STORE).clear();
      tx.objectStore(QUEUE_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {}
}
