// Preparar el paquete desde la carpeta original (se usa en el ordenador, con Chrome).
import * as db from './db.js';
import { readZipEntries, readZipEntry, ZipWriter } from './zip.js';
import { processImage, audioInfo, dateFromName, now } from './data.js';

const MIXED = 'solo fotos del móvil para añadir a los montajes';
const IMG = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif'];
const AUD = ['ogg', 'opus', 'mp3', 'm4a', 'aac', 'wav', 'amr', 'oga', 'weba', 'webm'];
const VID = ['mp4', 'avi', 'mov', '3gp', 'mkv', 'wmv', 'm4v', 'mpg', 'mpeg'];
const SYS = ['index', 'ini', 'db', 'ds_store', 'tmp', 'lnk'];
const MIME = { ogg: 'audio/ogg', opus: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', amr: 'audio/amr', weba: 'audio/webm', webm: 'audio/webm' };

const ext = (n) => (n.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
const dirOf = (p) => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);

async function hashText(s, len = 20) {
  const b = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, len);
}
async function hashBlob(blob) {
  const b = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
// "WhatsApp-Audio-2026-08-29-at-12.50.00-_1_.mp3" y "WhatsApp Audio 2026-08-29 at 12.50.00 (1).ogg" -> misma clave
const twinKey = (n) => n.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ---- Elegir carpeta ----
export function canPickDirectory() { return 'showDirectoryPicker' in window; }

export async function pickWithHandle() {
  const handle = await window.showDirectoryPicker({ mode: 'read' });
  const files = [], dirs = [];
  async function walk(h, prefix) {
    for await (const [name, child] of h.entries()) {
      const rel = prefix ? prefix + '/' + name : name;
      if (child.kind === 'directory') { dirs.push(rel); await walk(child, rel); }
      else files.push({ rel, file: await child.getFile() });
    }
  }
  await walk(handle, '');
  return { rootName: handle.name, files, dirs };
}

// Alternativa: <input type="file" webkitdirectory>
export function fromFileList(list) {
  const files = [], dirs = new Set();
  let rootName = '';
  for (const file of list) {
    const parts = file.webkitRelativePath.split('/');
    rootName = parts.shift();
    const rel = parts.join('/');
    files.push({ rel, file });
    let d = dirOf(rel);
    while (d) { dirs.add(d); d = dirOf(d); }
  }
  return { rootName, files, dirs: [...dirs] };
}

// ---- Analizar: decide qué entra y qué no ----
export function analyze(src) {
  const plan = { rootName: src.rootName, dirs: [], photos: [], audios: [], zips: [], skipped: { copies: 0, videos: [], twins: [], system: 0, unknown: [] } };
  const hasRootMixed = src.dirs.includes(MIXED);
  const isCopy = (rel) => {
    const segs = rel.split('/');
    return hasRootMixed && segs.some((s, i) => i > 0 && s === MIXED);
  };
  for (const d of src.dirs) if (!isCopy(d)) plan.dirs.push(d);

  const byDir = new Map();
  for (const f0 of src.files) {
    // Archivos sueltos en la carpeta principal: van a una carpeta propia para no perderlos
    const f = dirOf(f0.rel) ? f0 : { ...f0, rel: 'Archivos sueltos/' + f0.rel };
    if (isCopy(f.rel)) { plan.skipped.copies++; continue; }
    const e = ext(f.rel);
    if (IMG.includes(e)) plan.photos.push(f);
    else if (AUD.includes(e)) { plan.audios.push(f); }
    else if (e === 'zip') plan.zips.push(f);
    else if (VID.includes(e)) plan.skipped.videos.push(f.rel);
    else if (SYS.includes(e) || baseOf(f.rel).startsWith('.')) plan.skipped.system++;
    else plan.skipped.unknown.push(f.rel);
    if (AUD.includes(e)) {
      const d = dirOf(f.rel);
      if (!byDir.has(d)) byDir.set(d, []);
      byDir.get(d).push(f);
    }
  }
  // Audios repetidos: un .mp3 que es copia de un .ogg con el mismo nombre/hora
  const drop = new Set();
  for (const list of byDir.values()) {
    const oggKeys = new Set(list.filter(f => ['ogg', 'opus'].includes(ext(f.rel))).map(f => twinKey(baseOf(f.rel))));
    for (const f of list) if (ext(f.rel) === 'mp3' && oggKeys.has(twinKey(baseOf(f.rel)))) drop.add(f);
  }
  plan.audios = plan.audios.filter(f => !drop.has(f));
  if ([...plan.photos, ...plan.audios, ...plan.zips].some(f => f.rel.startsWith('Archivos sueltos/'))) plan.dirs.push('Archivos sueltos');
  plan.skipped.twins = [...drop].map(f => f.rel);
  return plan;
}

// ---- Procesar y guardar en este equipo ----
export async function run(plan, onProgress) {
  const report = { photosOk: 0, audiosOk: 0, errors: [], fromZips: 0, zipDuplicates: 0, folders: 0 };
  await db.clearAll();

  // Carpetas (también las vacías)
  const folderIds = new Map();
  const allDirs = new Set(plan.dirs);
  for (const f of [...plan.photos, ...plan.audios, ...plan.zips]) { let d = dirOf(f.rel); while (d) { allDirs.add(d); d = dirOf(d); } }
  const sortedDirs = [...allDirs].sort((a, b) => a.split('/').length - b.split('/').length);
  for (const d of sortedDirs) folderIds.set(d, 'f' + await hashText('dir:' + d));
  const folderOps = sortedDirs.map(d => ({ store: 'folders', value: { id: folderIds.get(d), parentId: dirOf(d) ? folderIds.get(dirOf(d)) : '', name: baseOf(d), createdAt: now(), updatedAt: now() } }));
  await db.batch(folderOps);
  report.folders = sortedDirs.length;

  await expandZips(plan, report);
  const total = plan.photos.length + plan.audios.length;

  let done = 0;
  const tick = (label) => onProgress && onProgress(++done, total, label);

  // Fotos (2 a la vez)
  const queue = [...plan.photos];
  async function worker() {
    while (queue.length) {
      const f = queue.shift();
      try {
        const p = await processImage(f.file);
        const id = 'p' + await hashText('file:' + f.rel);
        const name = baseOf(f.rel);
        await db.batch([
          { store: 'blobs', key: id + ':full', value: p.full },
          { store: 'blobs', key: id + ':thumb', value: p.thumb },
          { store: 'items', value: { id, folderId: folderIds.get(dirOf(f.rel)), kind: 'photo', name, date: dateFromName(name, f.file.lastModified), w: p.w, h: p.h, source: f.rel, createdAt: now(), updatedAt: now() } },
        ]);
        report.photosOk++;
      } catch (err) { report.errors.push({ rel: f.rel, why: 'La foto no se puede abrir' }); }
      tick(f.rel);
    }
  }
  await Promise.all([worker(), worker()]);

  // Audios: se comprueba que se pueden reproducir y se guardan tal cual
  for (const f of plan.audios) {
    try {
      const e = ext(f.rel);
      const mime = MIME[e] || f.file.type || 'audio/ogg';
      const blob = new Blob([f.file], { type: mime });
      const info = await audioInfo(blob);
      if (!(info.duration > 0)) throw new Error('vacío');
      const id = 'a' + await hashText('file:' + f.rel);
      const name = baseOf(f.rel);
      await db.batch([
        { store: 'blobs', key: id + ':audio', value: blob },
        { store: 'items', value: { id, folderId: folderIds.get(dirOf(f.rel)), kind: 'audio', name, mime, date: dateFromName(name, f.file.lastModified), duration: info.duration, text: '', textStatus: 'pending', source: f.rel, createdAt: now(), updatedAt: now() } },
      ]);
      report.audiosOk++;
    } catch (err) { report.errors.push({ rel: f.rel, why: 'El audio no se puede reproducir' }); }
    tick(f.rel);
  }
  await db.setMeta('preparedAt', now());
  return report;
}

// Contenido de los .zip de WhatsApp: se saca a la misma carpeta, sin repetir lo que ya está
async function expandZips(plan, report) {
  for (const z of plan.zips) {
    try {
      const d = dirOf(z.rel);
      const siblings = [...plan.photos, ...plan.audios].filter(f => dirOf(f.rel) === d);
      const known = new Set();
      for (const s of siblings) known.add(s.file.size + ':' + await hashBlob(s.file));
      for (const e of await readZipEntries(z.file)) {
        const ex = ext(e.name);
        if (!IMG.includes(ex) && !AUD.includes(ex)) continue;
        const blob = await readZipEntry(z.file, e, MIME[ex] || (ex === 'png' ? 'image/png' : 'image/jpeg'));
        const key = blob.size + ':' + await hashBlob(blob);
        if (known.has(key)) { report.zipDuplicates++; continue; }
        known.add(key);
        const name = baseOf(e.name);
        const file = new File([blob], name, { type: blob.type, lastModified: z.file.lastModified });
        const item = { rel: d + '/' + name, file, fromZip: z.rel };
        IMG.includes(ex) ? plan.photos.push(item) : plan.audios.push(item);
        report.fromZips++;
      }
    } catch (err) { report.errors.push({ rel: z.rel, why: 'No se pudo abrir el .zip' }); }
  }
  plan.zips = [];
}

// Los archivos sueltos de la carpeta principal van a una carpeta con el nombre de la carpeta elegida
const addDir = (rel) => { const d = dirOf(rel); return d === 'Archivos sueltos' ? '' : d; };

// ---- Crear un archivo «para añadir» a partir de una carpeta nueva ----
// No usa ni cambia los datos de la app de este equipo: todo va directo al archivo.
export async function buildAddPackage(plan, { transcribe = false, onProgress } = {}) {
  const report = { photosOk: 0, audiosOk: 0, errors: [], fromZips: 0, zipDuplicates: 0, texts: 0, textError: '' };
  await expandZips(plan, report);
  const zw = new ZipWriter();
  const items = [];
  const total = plan.photos.length + plan.audios.length;
  let done = 0, n = 0;
  const tick = (label) => onProgress && onProgress(++done, total, label);
  for (const f of plan.photos) {
    try {
      const p = await processImage(f.file);
      const k = 'n' + (++n);
      await zw.add(`data/${k}.jpg`, p.full);
      await zw.add(`data/${k}.thumb.jpg`, p.thumb);
      const name = baseOf(f.rel);
      items.push({ k, kind: 'photo', dir: addDir(f.rel), name, date: dateFromName(name, f.file.lastModified), w: p.w, h: p.h });
      report.photosOk++;
    } catch (err) { report.errors.push({ rel: f.rel, why: 'La foto no se puede abrir' }); }
    tick(f.rel);
  }
  let asr = null;
  if (transcribe) asr = await import('./asr.js');
  for (const f of plan.audios) {
    try {
      const e = ext(f.rel);
      const mime = MIME[e] || f.file.type || 'audio/ogg';
      const blob = new Blob([f.file], { type: mime });
      const info = await audioInfo(blob);
      if (!(info.duration > 0)) throw new Error('vacío');
      let text = '';
      if (asr && !report.textError) {
        onProgress && onProgress(done, total, 'Pasando a texto: ' + baseOf(f.rel));
        try { text = (await asr.transcribeBlob(blob)) || ''; if (text) report.texts++; }
        catch (err) { report.textError = err.message || 'error'; }
      }
      const k = 'n' + (++n);
      await zw.add(`data/${k}.${e === 'opus' ? 'ogg' : e}`, blob);
      const name = baseOf(f.rel);
      items.push({ k, kind: 'audio', dir: addDir(f.rel), name, mime, file: `data/${k}.${e === 'opus' ? 'ogg' : e}`, date: dateFromName(name, f.file.lastModified), duration: info.duration, text, textStatus: text ? 'auto' : 'pending' });
      report.audiosOk++;
    } catch (err) { report.errors.push({ rel: f.rel, why: 'El audio no se puede reproducir' }); }
    tick(f.rel);
  }
  const dirs = new Set(plan.dirs);
  for (const it of items) { let d = it.dir; while (d) { dirs.add(d); d = dirOf(d); } }
  const manifest = { app: 'brigadas-acabados', version: 1, kind: 'add', rootName: plan.rootName, createdAt: now(), dirs: [...dirs].sort(), items };
  await zw.add('manifest.json', JSON.stringify(manifest));
  return { blob: zw.finish(), report, manifest };
}
