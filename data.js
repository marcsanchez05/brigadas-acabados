// Lógica de datos: carpetas, fotos, audios, copias de seguridad e importación.
import * as db from './db.js';
import { ZipWriter, readZipEntries, readZipEntry } from './zip.js';

export const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
export const now = () => Date.now();
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36));

export function norm(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Fecha a partir del nombre de archivo (WhatsApp, cámara) o de la fecha del archivo.
export function dateFromName(name, fallback) {
  let m = name.match(/(\d{4})-(\d\d)-(\d\d)[ -]at[ -](\d\d)\.(\d\d)\.(\d\d)/i);
  if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  m = name.match(/(?:IMG|VID|PXL)_?(\d{4})(\d\d)(\d\d)_?(\d\d)(\d\d)(\d\d)/i);
  if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  m = name.match(/IMG-(\d{4})(\d\d)(\d\d)-WA(\d+)/i);
  if (m) return new Date(+m[1], m[2] - 1, +m[3]).getTime() + (+m[4]) * 1000;
  m = name.match(/Screenshot_(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)/i);
  if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return fallback || now();
}

export function sortItems(items) {
  return items.sort((a, b) => (a.date - b.date) || collator.compare(a.name, b.name));
}

// ---------- Lectura ----------
export async function listChildren(parentId) {
  const all = await db.byIndex('folders', 'parentId', parentId === null ? '' : parentId);
  // «Por clasificar» siempre la primera; las notas por fecha; el resto por nombre
  return all.sort((a, b) => (b.inbox ? 1 : 0) - (a.inbox ? 1 : 0) || ((a.order ?? Infinity) - (b.order ?? Infinity)) || collator.compare(a.name, b.name));
}
export async function listItems(folderId) {
  return sortItems(await db.byIndex('items', 'folderId', folderId));
}
export async function getFolder(id) { return db.get('folders', id); }
export async function folderPath(id) {
  const path = [];
  let f = id ? await db.get('folders', id) : null;
  while (f) { path.unshift(f); f = f.parentId ? await db.get('folders', f.parentId) : null; }
  return path;
}
export async function getBlob(key) { return db.get('blobs', key); }

// Resumen (n.º subcarpetas, fotos y audios) de todas las carpetas, en una pasada.
export async function summaries() {
  const [folders, items] = await Promise.all([db.getAll('folders'), db.getAll('items')]);
  const s = new Map(folders.map(f => [f.id, { folders: 0, photos: 0, audios: 0 }]));
  for (const f of folders) if (f.parentId && s.has(f.parentId)) s.get(f.parentId).folders++;
  for (const it of items) {
    const x = s.get(it.folderId); if (!x) continue;
    it.kind === 'photo' ? x.photos++ : x.audios++;
  }
  return s;
}

// ---------- Cambios (cada cambio marca updatedAt para las copias "solo lo nuevo") ----------
async function tombstone(ids) {
  const t = await db.getMeta('deleted', []);
  const at = now();
  for (const id of ids) t.push({ id, at });
  await db.setMeta('deleted', t);
}

export async function createFolder(parentId, name) {
  name = (name || '').trim();
  if (!name) throw new Error('Escribe un nombre para la carpeta.');
  const siblings = await listChildren(parentId);
  if (siblings.some(f => norm(f.name) === norm(name))) throw new Error('Ya existe una carpeta con ese nombre aquí.');
  const f = { id: uid(), parentId: parentId || '', name, createdAt: now(), updatedAt: now() };
  await db.put('folders', f);
  return f;
}
export async function renameFolder(id, name) {
  name = (name || '').trim();
  if (!name) throw new Error('Escribe un nombre para la carpeta.');
  const f = await db.get('folders', id);
  const siblings = await listChildren(f.parentId || null);
  if (siblings.some(x => x.id !== id && norm(x.name) === norm(name))) throw new Error('Ya existe una carpeta con ese nombre aquí.');
  f.name = name; f.updatedAt = now();
  await db.put('folders', f);
}
export async function deleteFolderIfEmpty(id) {
  const [kids, items] = await Promise.all([listChildren(id), listItems(id)]);
  if (kids.length || items.length) throw new Error('Solo se puede borrar una carpeta vacía.');
  await db.del('folders', id);
  await tombstone([id]);
}

// Reduce una imagen: devuelve {full, thumb, w, h}. Respeta la orientación de la foto.
export async function processImage(fileOrBlob, maxSide = 1600, thumbSide = 360) {
  const bmp = await createImageBitmap(fileOrBlob, { imageOrientation: 'from-image' });
  try {
    const full = await drawScaled(bmp, maxSide, 0.82);
    const thumb = await drawScaled(bmp, thumbSide, 0.72, true);
    return { full: full.blob, thumb: thumb.blob, w: full.w, h: full.h };
  } finally { bmp.close && bmp.close(); }
}
async function drawScaled(bmp, max, quality, square = false) {
  let sw = bmp.width, sh = bmp.height, sx = 0, sy = 0;
  if (square) { const m = Math.min(sw, sh); sx = (sw - m) / 2; sy = (sh - m) / 2; sw = sh = m; }
  const scale = Math.min(1, max / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  let blob;
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
    blob = await c.convertToBlob({ type: 'image/jpeg', quality });
  } else {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
    blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
  }
  if (!blob) throw new Error('No se pudo procesar la foto.');
  return { blob, w, h };
}

let audioCtx = null;
export async function audioInfo(blob) {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  const buf = await audioCtx.decodeAudioData(await blob.arrayBuffer());
  return { duration: buf.duration };
}

export async function addPhotos(folderId, files, onProgress) {
  const errors = [];
  let i = 0;
  for (const file of files) {
    i++;
    try {
      const p = await processImage(file);
      const id = uid();
      const name = file.name || `Foto ${new Date().toLocaleString('es-ES')}.jpg`;
      await db.batch([
        { store: 'blobs', key: id + ':full', value: p.full },
        { store: 'blobs', key: id + ':thumb', value: p.thumb },
        { store: 'items', value: { id, folderId, kind: 'photo', name, date: dateFromName(name, file.lastModified || now()), w: p.w, h: p.h, createdAt: now(), updatedAt: now() } },
      ]);
    } catch (e) { errors.push(file.name || 'foto'); }
    onProgress && onProgress(i, files.length);
  }
  return errors;
}

// Gira una foto 90° a la derecha (para las que se ven de lado)
export async function rotatePhoto(id) {
  const full = await db.get('blobs', id + ':full');
  if (!full) throw new Error('Foto no encontrada');
  const bmp = await createImageBitmap(full);
  const w = bmp.height, h = bmp.width;
  let blob;
  const draw = (g) => { g.translate(w, 0); g.rotate(Math.PI / 2); g.drawImage(bmp, 0, 0); };
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h); draw(c.getContext('2d'));
    blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  } else {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'));
    blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
  }
  bmp.close && bmp.close();
  const p = await processImage(blob);
  const it = await db.get('items', id);
  Object.assign(it, { w: p.w, h: p.h, blobAt: now(), updatedAt: now() });
  await db.batch([
    { store: 'blobs', key: id + ':full', value: blob },
    { store: 'blobs', key: id + ':thumb', value: p.thumb },
    { store: 'items', value: it },
  ]);
}

export async function addAudio(folderId, blob, duration) {
  const id = uid();
  const d = new Date();
  const name = `Audio ${d.toLocaleDateString('es-ES')} ${d.toLocaleTimeString('es-ES')}`;
  await db.batch([
    { store: 'blobs', key: id + ':audio', value: blob },
    { store: 'items', value: { id, folderId, kind: 'audio', name, mime: blob.type || 'audio/webm', date: now(), duration: duration || 0, text: '', textStatus: 'pending', createdAt: now(), updatedAt: now() } },
  ]);
  return id;
}

export async function updateItem(id, changes) {
  const it = await db.get('items', id);
  Object.assign(it, changes, { updatedAt: now() });
  await db.put('items', it);
  return it;
}

export async function moveItems(ids, folderId) {
  const dest = await db.get('folders', folderId);
  if (!dest) throw new Error('La carpeta de destino no existe.');
  const ops = [];
  for (const id of ids) {
    const it = await db.get('items', id);
    if (!it) continue;
    it.folderId = folderId; it.updatedAt = now();
    if (!dest.batch) delete it.batch; // ya clasificado: «deshacer importación» no lo tocará
    ops.push({ store: 'items', value: it });
  }
  await db.batch(ops);
}

async function isInside(folderId, ancestorId) {
  let f = await db.get('folders', folderId);
  while (f) { if (f.id === ancestorId) return true; f = f.parentId ? await db.get('folders', f.parentId) : null; }
  return false;
}

// Mover una carpeta entera (con todo lo que tiene dentro) a otro sitio
export async function moveFolder(id, newParentId, newName) {
  const f = await db.get('folders', id);
  if (!f) throw new Error('La carpeta no existe.');
  if (newParentId && await isInside(newParentId, id)) throw new Error('No se puede mover una carpeta dentro de sí misma.');
  const parent = newParentId ? await db.get('folders', newParentId) : null;
  const name = (newName || f.name).trim();
  const siblings = await listChildren(newParentId || null);
  if (siblings.some(x => x.id !== id && norm(x.name) === norm(name))) throw new Error('Ya existe una carpeta con ese nombre allí.');
  f.parentId = newParentId || ''; f.name = name; f.updatedAt = now();
  if (!(parent && (parent.inbox || parent.batch))) {
    // Sale de «Por clasificar»: pasa a ser una carpeta normal
    delete f.note; delete f.batch; delete f.order;
    const ops = [];
    for (const it of await db.byIndex('items', 'folderId', id)) if (it.batch) { delete it.batch; it.updatedAt = now(); ops.push({ store: 'items', value: it }); }
    if (ops.length) await db.batch(ops);
  }
  await db.put('folders', f);
}

// Juntar: pasa todo el contenido (fotos, audios y subcarpetas) a otra carpeta y quita la vacía
export async function mergeFolderInto(srcId, targetId) {
  if (srcId === targetId) throw new Error('Es la misma carpeta.');
  if (await isInside(targetId, srcId)) throw new Error('No se puede juntar con una carpeta que está dentro de ella.');
  const items = await db.byIndex('items', 'folderId', srcId);
  await moveItems(items.map(i => i.id), targetId);
  for (const k of await listChildren(srcId)) await moveFolder(k.id, targetId);
  const [left, kids] = await Promise.all([db.byIndex('items', 'folderId', srcId), listChildren(srcId)]);
  if (!left.length && !kids.length) { await db.del('folders', srcId); await tombstone([srcId]); }
  return items.length;
}

// Borrar una nota de «Por clasificar» con lo que tenga (solo notas importadas, nunca carpetas normales)
export async function deleteNote(id) {
  const f = await db.get('folders', id);
  if (!f || !f.note) throw new Error('Solo se pueden borrar así las notas de «Por clasificar».');
  if ((await listChildren(id)).length) throw new Error('Esta nota tiene carpetas dentro.');
  const items = await db.byIndex('items', 'folderId', id);
  await deleteItems(items.map(i => i.id));
  await db.del('folders', id);
  await tombstone([id]);
}

export async function deleteItems(ids) {
  const ops = [];
  for (const id of ids) {
    ops.push({ store: 'items', op: 'del', key: id });
    for (const k of [':full', ':thumb', ':audio']) ops.push({ store: 'blobs', op: 'del', key: id + k });
  }
  await db.batch(ops);
  await tombstone(ids);
}

// ---------- Búsqueda ----------
export async function search(q) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const [folders, items] = await Promise.all([db.getAll('folders'), db.getAll('items')]);
  const byId = new Map(folders.map(f => [f.id, f]));
  const pathOf = (id) => { const p = []; let f = byId.get(id); while (f) { p.unshift(f.name); f = byId.get(f.parentId); } return p; };
  const results = [];
  for (const f of folders) {
    const n = norm(f.name);
    if (words.every(w => n.includes(w))) results.push({ type: 'folder', folder: f, path: pathOf(f.parentId), score: 2 });
  }
  for (const it of items) {
    if (it.kind !== 'audio' || !it.text) continue;
    const t = norm(it.text);
    if (words.every(w => t.includes(w))) {
      const pos = t.indexOf(words[0]);
      const start = Math.max(0, pos - 50);
      const snippet = (start > 0 ? '…' : '') + it.text.slice(start, pos + 90) + (pos + 90 < it.text.length ? '…' : '');
      const f = byId.get(it.folderId);
      if (f) results.push({ type: 'text', folder: f, item: it, snippet, path: pathOf(f.parentId), score: 1 });
    }
  }
  return results.sort((a, b) => (b.score - a.score) || collator.compare(a.folder.name, b.folder.name)).slice(0, 200);
}

// ---------- Copias de seguridad / paquete ----------
// El paquete y las copias usan el mismo formato: un .zip con manifest.json y la carpeta data/.
export async function exportBackup({ onlyNewSince = 0, onProgress } = {}) {
  const [folders, items, deleted] = await Promise.all([db.getAll('folders'), db.getAll('items'), db.getMeta('deleted', [])]);
  const zw = new ZipWriter();
  const files = [];
  const toSend = items.filter(it => !onlyNewSince || (it.blobAt || it.createdAt) > onlyNewSince);
  let i = 0;
  for (const it of toSend) {
    i++;
    if (it.kind === 'photo') {
      const full = await db.get('blobs', it.id + ':full');
      const thumb = await db.get('blobs', it.id + ':thumb');
      if (full) { await zw.add(`data/${it.id}.jpg`, full); files.push(it.id + ':full'); }
      if (thumb) { await zw.add(`data/${it.id}.thumb.jpg`, thumb); files.push(it.id + ':thumb'); }
    } else {
      const a = await db.get('blobs', it.id + ':audio');
      if (a) { await zw.add(`data/${it.id}.${extFor(it.mime)}`, a); files.push(it.id + ':audio'); }
    }
    onProgress && onProgress(i, toSend.length);
  }
  const manifest = {
    app: 'brigadas-acabados', version: 1, kind: onlyNewSince ? 'incremental' : 'full',
    createdAt: now(), since: onlyNewSince || 0, folders, items, deleted, files,
  };
  await zw.add('manifest.json', JSON.stringify(manifest));
  return { blob: zw.finish(), manifest };
}

export function extFor(mime = '') {
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return 'm4a';
  if (mime.includes('wav')) return 'wav';
  return 'webm';
}

// Importa un paquete o copia. Fusiona: lo que ya existe se actualiza, nada se borra salvo lo
// que la copia marca como borrado.
export async function importBackup(file, onProgress) {
  const entries = await readZipEntries(file);
  const byName = new Map(entries.map(e => [e.name, e]));
  const me = byName.get('manifest.json');
  if (!me) throw new Error('Este archivo no es un paquete ni una copia de Brigadas Acabados.');
  const manifest = JSON.parse(await (await readZipEntry(file, me)).text());
  if (manifest.app !== 'brigadas-acabados') throw new Error('Este archivo no es un paquete ni una copia de Brigadas Acabados.');

  const existing = new Map((await db.getAll('items')).map(i => [i.id, i]));
  const ops = [];
  for (const f of manifest.folders) ops.push({ store: 'folders', value: f });
  await db.batch(ops);

  let i = 0, missing = 0;
  const total = manifest.items.length;
  let chunk = [];
  for (const it of manifest.items) {
    i++;
    const old = existing.get(it.id);
    if (old && (old.updatedAt || 0) > (it.updatedAt || 0)) { onProgress && onProgress(i, total); continue; }
    let hasBlob = false;
    if (it.kind === 'photo') {
      const ef = byName.get(`data/${it.id}.jpg`), et = byName.get(`data/${it.id}.thumb.jpg`);
      if (ef) { chunk.push({ store: 'blobs', key: it.id + ':full', value: await readZipEntry(file, ef, 'image/jpeg') }); hasBlob = true; }
      if (et) chunk.push({ store: 'blobs', key: it.id + ':thumb', value: await readZipEntry(file, et, 'image/jpeg') });
    } else {
      const ea = byName.get(`data/${it.id}.${extFor(it.mime)}`);
      if (ea) { chunk.push({ store: 'blobs', key: it.id + ':audio', value: await readZipEntry(file, ea, it.mime || '') }); hasBlob = true; }
    }
    if (hasBlob || old) chunk.push({ store: 'items', value: it });
    else missing++;
    if (chunk.length >= 60) { await db.batch(chunk); chunk = []; }
    onProgress && onProgress(i, total);
  }
  if (chunk.length) await db.batch(chunk);

  const del = [];
  for (const t of manifest.deleted || []) {
    del.push({ store: 'items', op: 'del', key: t.id }, { store: 'folders', op: 'del', key: t.id });
    for (const k of [':full', ':thumb', ':audio']) del.push({ store: 'blobs', op: 'del', key: t.id + k });
  }
  if (del.length) await db.batch(del);
  const known = await db.getMeta('deleted', []);
  const ids = new Set(known.map(t => t.id));
  for (const t of manifest.deleted || []) if (!ids.has(t.id)) known.push(t);
  await db.setMeta('deleted', known);
  return { folders: manifest.folders.length, items: total - missing, missing, kind: manifest.kind };
}

export async function stats() {
  const [folders, items] = await Promise.all([db.count('folders'), db.getAll('items')]);
  return {
    folders, photos: items.filter(i => i.kind === 'photo').length,
    audios: items.filter(i => i.kind === 'audio').length,
    pending: items.filter(i => i.kind === 'audio' && i.textStatus === 'pending').length,
    changedSince: async (t) => items.filter(i => (i.blobAt || i.createdAt) > t || i.updatedAt > t).length,
  };
}

// ================= Añadir una carpeta nueva (archivo «para añadir») =================
// SEGURIDAD: solo crea carpetas e ids nuevos. Nunca cambia, mueve ni borra nada existente.
export async function readManifest(file) {
  const entries = await readZipEntries(file);
  const byName = new Map(entries.map(e => [e.name, e]));
  const me = byName.get('manifest.json');
  if (!me) throw new Error('Este archivo no es un paquete ni una copia de Brigadas Acabados.');
  const manifest = JSON.parse(await (await readZipEntry(file, me)).text());
  if (manifest.app !== 'brigadas-acabados') throw new Error('Este archivo no es un paquete ni una copia de Brigadas Acabados.');
  return { byName, manifest };
}

// Busca una carpeta por su ruta de nombres (sin distinguir mayúsculas ni tildes)
async function findPath(segs) {
  let parent = '';
  let f = null;
  for (const seg of segs) {
    const kids = (await db.byIndex('folders', 'parentId', parent)).filter(k => !k.inbox);
    f = kids.find(k => norm(k.name).trim() === norm(seg).trim());
    if (!f) return null;
    parent = f.id;
  }
  return f;
}
function segsFor(manifest, dir, mode) {
  const segs = dir ? dir.split('/') : [];
  if (mode === 'section' || !segs.length) return [manifest.rootName, ...segs];
  return segs;
}

// Vista previa: qué carpetas ya existen, cuáles se crearán y qué está repetido
export async function planAdd(manifest, mode) {
  const dirs = new Map();
  for (const it of manifest.items) {
    const key = segsFor(manifest, it.dir, mode).join('/');
    if (!dirs.has(key)) dirs.set(key, { segs: segsFor(manifest, it.dir, mode), items: [] });
    dirs.get(key).items.push(it);
  }
  const existing = [], created = [];
  let dupes = 0, photos = 0, audios = 0;
  for (const [key, d] of dirs) {
    const f = await findPath(d.segs);
    if (f) {
      existing.push(key);
      const have = new Set((await db.byIndex('items', 'folderId', f.id)).map(i => i.kind + ':' + norm(i.name)));
      for (const it of d.items) { if (have.has(it.kind + ':' + norm(it.name))) dupes++; else it.kind === 'photo' ? photos++ : audios++; }
    } else {
      created.push(key);
      for (const it of d.items) it.kind === 'photo' ? photos++ : audios++;
    }
  }
  return { existing, created, dupes, photos, audios };
}

export async function importAdd(file, byName, manifest, mode, onProgress) {
  const batch = 'add-' + Date.now().toString(36);
  const cache = new Map();
  async function ensure(segs) {
    let parent = '';
    for (let i = 0; i < segs.length; i++) {
      const key = segs.slice(0, i + 1).join('/');
      if (cache.has(key)) { parent = cache.get(key); continue; }
      const kids = (await db.byIndex('folders', 'parentId', parent)).filter(k => !k.inbox);
      let f = kids.find(k => norm(k.name).trim() === norm(segs[i]).trim());
      if (!f) {
        f = { id: uid(), parentId: parent, name: segs[i], batch, createdAt: now(), updatedAt: now() };
        await db.put('folders', f);
      }
      cache.set(key, f.id); parent = f.id;
    }
    return parent;
  }
  const report = { photos: 0, audios: 0, dupes: 0, folders: 0, batch };
  const before = await db.count('folders');
  let i = 0;
  for (const it of manifest.items) {
    i++;
    const folderId = await ensure(segsFor(manifest, it.dir, mode));
    const have = (await db.byIndex('items', 'folderId', folderId)).some(x => x.kind === it.kind && norm(x.name) === norm(it.name));
    if (have) { report.dupes++; onProgress && onProgress(i, manifest.items.length); continue; }
    const id = uid();
    const base = { id, folderId, kind: it.kind, name: it.name, date: it.date, batch, source: 'add:' + (it.dir ? it.dir + '/' : '') + it.name, createdAt: now(), updatedAt: now() };
    if (it.kind === 'photo') {
      const ef = byName.get(`data/${it.k}.jpg`), et = byName.get(`data/${it.k}.thumb.jpg`);
      if (!ef) { onProgress && onProgress(i, manifest.items.length); continue; }
      const ops = [{ store: 'blobs', key: id + ':full', value: await readZipEntry(file, ef, 'image/jpeg') }];
      if (et) ops.push({ store: 'blobs', key: id + ':thumb', value: await readZipEntry(file, et, 'image/jpeg') });
      ops.push({ store: 'items', value: { ...base, w: it.w, h: it.h } });
      await db.batch(ops); report.photos++;
    } else {
      const ea = byName.get(it.file);
      if (!ea) { onProgress && onProgress(i, manifest.items.length); continue; }
      await db.batch([
        { store: 'blobs', key: id + ':audio', value: await readZipEntry(file, ea, it.mime || 'audio/ogg') },
        { store: 'items', value: { ...base, mime: it.mime, duration: it.duration, text: it.text || '', textStatus: it.textStatus || (it.text ? 'auto' : 'pending') } },
      ]);
      report.audios++;
    }
    onProgress && onProgress(i, manifest.items.length);
  }
  report.folders = (await db.count('folders')) - before;
  await db.setMeta('lastAddImport', { batch, at: now(), photos: report.photos, audios: report.audios, name: manifest.rootName });
  return report;
}

// Deshacer: quita solo lo que se añadió con ese archivo (y las carpetas que creó, si quedan vacías)
export async function undoAdd(batch) {
  const items = (await db.getAll('items')).filter(i => i.batch === batch);
  const ops = [];
  for (const it of items) {
    ops.push({ store: 'items', op: 'del', key: it.id });
    for (const k of [':full', ':thumb', ':audio']) ops.push({ store: 'blobs', op: 'del', key: it.id + k });
  }
  await db.batch(ops);
  const folders = (await db.getAll('folders')).filter(f => f.batch === batch);
  let removed = 0, changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.gone) continue;
      const [its, kids] = await Promise.all([db.byIndex('items', 'folderId', f.id), db.byIndex('folders', 'parentId', f.id)]);
      if (!its.length && !kids.length) { await db.del('folders', f.id); f.gone = true; removed++; changed = true; }
    }
  }
  await db.setMeta('lastAddImport', null);
  return { items: items.length, folders: removed };
}
