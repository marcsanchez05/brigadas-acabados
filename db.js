// Almacén local (IndexedDB): carpetas, elementos (fotos y audios), archivos y ajustes.
const DB_NAME = 'brigadas-acabados';
const DB_VERSION = 1;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const f = db.createObjectStore('folders', { keyPath: 'id' });
      f.createIndex('parentId', 'parentId');
      const it = db.createObjectStore('items', { keyPath: 'id' });
      it.createIndex('folderId', 'folderId');
      db.createObjectStore('blobs');
      db.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function done(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('abort'));
  });
}
function rq(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

export async function getAll(store) {
  const db = await openDB();
  return rq(db.transaction(store).objectStore(store).getAll());
}
export async function get(store, key) {
  const db = await openDB();
  return rq(db.transaction(store).objectStore(store).get(key));
}
export async function put(store, value, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key);
  return done(tx);
}
export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return done(tx);
}
export async function count(store) {
  const db = await openDB();
  return rq(db.transaction(store).objectStore(store).count());
}
export async function byIndex(store, index, value) {
  const db = await openDB();
  return rq(db.transaction(store).objectStore(store).index(index).getAll(value));
}
// Varias operaciones en una sola transacción: ops = [{store, op:'put'|'del', value, key}]
export async function batch(ops) {
  const db = await openDB();
  const stores = [...new Set(ops.map(o => o.store))];
  if (!stores.length) return;
  const tx = db.transaction(stores, 'readwrite');
  for (const o of ops) {
    const s = tx.objectStore(o.store);
    if (o.op === 'del') s.delete(o.key);
    else if (o.key !== undefined) s.put(o.value, o.key);
    else s.put(o.value);
  }
  return done(tx);
}
export async function clearAll() {
  const db = await openDB();
  const tx = db.transaction(['folders', 'items', 'blobs', 'meta'], 'readwrite');
  for (const s of ['folders', 'items', 'blobs', 'meta']) tx.objectStore(s).clear();
  return done(tx);
}
export async function getMeta(key, def = null) {
  const v = await get('meta', key);
  return v === undefined ? def : v;
}
export function setMeta(key, value) { return put('meta', value, key); }
