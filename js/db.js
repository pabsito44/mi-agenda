// =====================================================================
// Mi Agenda — capa de almacenamiento local (IndexedDB)
//
// Diseño preparado para sincronización futura:
//  - Cada registro tiene un id único global (UUID), createdAt y updatedAt.
//  - Los borrados son "suaves": se marca deletedAt (tombstone) en lugar de
//    eliminar, así un futuro servicio de sincronización puede propagarlos.
//  - meta.deviceId identifica a este dispositivo.
//  - Para sincronizar alcanza con enviar los registros con
//    updatedAt > meta.lastSyncAt y aplicar los remotos con la regla
//    "gana el updatedAt más reciente" (ver mergeRecords y js/sync.js).
// =====================================================================

const DB_NAME = 'mi-agenda';
const DB_VERSION = 1;
export const STORES = ['tasks', 'orders'];
export const SCHEMA_VERSION = 1;

let dbPromise = null;

function promisify(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('Este navegador no soporta IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const os = db.createObjectStore(name, { keyPath: 'id' });
          os.createIndex('updatedAt', 'updatedAt');
        }
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Si otra pestaña actualiza la base, cerramos esta conexión.
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('IndexedDB bloqueada por otra pestaña');
  });
  return dbPromise;
}

async function tx(storeNames, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeNames, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; }, reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transacción abortada'));
  });
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export const nowISO = () => new Date().toISOString();

// ---------- Operaciones básicas ----------
export async function getAll(store) {
  return tx([store], 'readonly', (t) => promisify(t.objectStore(store).getAll()));
}

export async function put(store, record) {
  return tx([store], 'readwrite', (t) => promisify(t.objectStore(store).put(record))).then(() => record);
}

export async function putMany(store, records) {
  return tx([store], 'readwrite', (t) => {
    const os = t.objectStore(store);
    for (const r of records) os.put(r);
  });
}

export async function hardDelete(store, id) {
  return tx([store], 'readwrite', (t) => promisify(t.objectStore(store).delete(id)));
}

export async function getMeta(key, fallback = null) {
  const r = await tx(['meta'], 'readonly', (t) => promisify(t.objectStore('meta').get(key)));
  return r ? r.value : fallback;
}

export async function setMeta(key, value) {
  return tx(['meta'], 'readwrite', (t) => promisify(t.objectStore('meta').put({ key, value })));
}

// ---------- Repositorio genérico ----------
export class Repo {
  constructor(store) { this.store = store; }

  async save(data) {
    const now = nowISO();
    const record = {
      ...data,
      id: data.id || uuid(),
      createdAt: data.createdAt || now,
      updatedAt: now,
    };
    await put(this.store, record);
    return record;
  }

  // Borrado suave: va a la papelera.
  async remove(record) {
    return this.save({ ...record, deletedAt: nowISO() });
  }

  async restore(record) {
    const { deletedAt, ...rest } = record;
    return this.save(rest);
  }

  async purge(id) { return hardDelete(this.store, id); }
  async all() { return getAll(this.store); }
}

export const tasksRepo = new Repo('tasks');
export const ordersRepo = new Repo('orders');

// ---------- Copias de seguridad ----------
export async function exportData() {
  const data = { app: 'mi-agenda', schema: SCHEMA_VERSION, exportedAt: nowISO(), deviceId: await getMeta('deviceId') };
  for (const s of STORES) data[s] = await getAll(s);
  data.settings = {
    categories: await getMeta('categories'),
    deliveryMethods: await getMeta('deliveryMethods'),
  };
  return data;
}

export function validateBackup(data) {
  if (!data || typeof data !== 'object') throw new Error('El archivo no es una copia válida.');
  if (data.app !== 'mi-agenda') throw new Error('El archivo no es una copia de Mi Agenda.');
  for (const s of STORES) {
    if (!Array.isArray(data[s])) throw new Error(`La copia no contiene "${s}".`);
    for (const r of data[s]) if (!r || typeof r.id !== 'string') throw new Error('La copia contiene registros dañados.');
  }
  return true;
}

// Regla de fusión: gana el registro con updatedAt más reciente.
export function mergeRecords(local, incoming) {
  const map = new Map(local.map((r) => [r.id, r]));
  const toWrite = [];
  for (const r of incoming) {
    const cur = map.get(r.id);
    if (!cur || (r.updatedAt || '') > (cur.updatedAt || '')) toWrite.push(r);
  }
  return toWrite;
}

export async function importData(data, mode = 'merge') {
  validateBackup(data);
  await createSnapshot('Antes de importar');
  const summary = {};
  for (const s of STORES) {
    if (mode === 'replace') {
      await tx([s], 'readwrite', (t) => promisify(t.objectStore(s).clear()));
      await putMany(s, data[s]);
      summary[s] = data[s].length;
    } else {
      const local = await getAll(s);
      const toWrite = mergeRecords(local, data[s]);
      await putMany(s, toWrite);
      summary[s] = toWrite.length;
    }
  }
  if (data.settings) {
    if (Array.isArray(data.settings.categories)) {
      const cur = (await getMeta('categories')) || [];
      const merged = mode === 'replace' ? data.settings.categories : [...new Set([...cur, ...data.settings.categories])];
      await setMeta('categories', merged);
    }
    if (Array.isArray(data.settings.deliveryMethods)) {
      const cur = (await getMeta('deliveryMethods')) || [];
      const merged = mode === 'replace' ? data.settings.deliveryMethods : [...new Set([...cur, ...data.settings.deliveryMethods])];
      await setMeta('deliveryMethods', merged);
    }
  }
  return summary;
}

// ---------- Instantáneas automáticas (protección contra pérdidas) ----------
const MAX_SNAPSHOTS = 10;

export async function createSnapshot(reason = 'Automática') {
  const data = await exportData();
  const total = STORES.reduce((n, s) => n + data[s].length, 0);
  if (total === 0) return null; // nada que respaldar
  const snap = { id: nowISO(), reason, data, counts: Object.fromEntries(STORES.map((s) => [s, data[s].filter((r) => !r.deletedAt).length])) };
  await put('snapshots', snap);
  // Mantener solo las más recientes
  const all = await listSnapshots();
  for (const old of all.slice(MAX_SNAPSHOTS)) await hardDelete('snapshots', old.id);
  return snap;
}

export async function listSnapshots() {
  const all = await getAll('snapshots');
  return all.sort((a, b) => (a.id < b.id ? 1 : -1));
}

export async function restoreSnapshot(id) {
  const snaps = await getAll('snapshots');
  const snap = snaps.find((s) => s.id === id);
  if (!snap) throw new Error('No se encontró la copia automática.');
  return importData(snap.data, 'replace');
}

export async function maybeDailySnapshot() {
  const last = await getMeta('lastSnapshotAt');
  const day = 24 * 3600 * 1000;
  if (!last || Date.now() - new Date(last).getTime() > day) {
    const s = await createSnapshot('Automática diaria');
    if (s) await setMeta('lastSnapshotAt', nowISO());
  }
}

// Vacía la papelera de elementos borrados hace más de 30 días.
export async function purgeOldTrash(days = 30) {
  const limit = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  for (const s of STORES) {
    const all = await getAll(s);
    for (const r of all) if (r.deletedAt && r.deletedAt < limit) await hardDelete(s, r.id);
  }
}

// Solicita almacenamiento persistente (evita que el navegador borre los datos).
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch (e) { /* no soportado */ }
  return false;
}

export async function isPersisted() {
  try { return !!(navigator.storage && navigator.storage.persisted && await navigator.storage.persisted()); }
  catch { return false; }
}
