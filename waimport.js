// Importar fotos y audios de un chat exportado de WhatsApp.
// SEGURIDAD: este módulo SOLO AÑADE. Crea carpetas e ids nuevos dentro de «Por clasificar»
// y nunca modifica ni borra nada que ya existiera en la app.
import * as db from './db.js';
import { readZipEntries, readZipEntry } from './zip.js';
import { processImage, audioInfo, uid, now } from './data.js';

const IMG = ['jpg', 'jpeg', 'png', 'webp', 'heic'];
const AUD = ['opus', 'ogg', 'm4a', 'mp3', 'aac', 'amr', 'wav'];
const MIME = { opus: 'audio/ogg', ogg: 'audio/ogg', m4a: 'audio/mp4', mp3: 'audio/mpeg', aac: 'audio/aac', amr: 'audio/amr', wav: 'audio/wav' };
const ext = (n) => (n.match(/\.([^.\/]+)$/) || [, ''])[1].toLowerCase();
const base = (n) => n.slice(n.lastIndexOf('/') + 1);
export const INBOX_NAME = 'Por clasificar';
const GAP_MIN = 3; // minutos sin mensajes que separan una nota de otra

async function sha256(blob) {
  const b = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

// ---- 1. Leer lo elegido: un .zip o varios archivos sueltos (.txt + fotos + audios) ----
export async function openSource(files) {
  const src = { files: new Map(), chatText: '' }; // nombre -> {size, get(type)}
  for (const f of files) {
    if (ext(f.name) === 'zip') {
      for (const e of await readZipEntries(f)) {
        const n = base(e.name);
        if (!n) continue;
        if (ext(n) === 'txt') { src.chatText += '\n' + await (await readZipEntry(f, e)).text(); continue; }
        src.files.set(n, { size: e.size, get: (type) => readZipEntry(f, e, type) });
      }
    } else if (ext(f.name) === 'txt') {
      src.chatText += '\n' + await f.text();
    } else {
      src.files.set(f.name, { size: f.size, get: async (type) => new Blob([f], { type: type || f.type }) });
    }
  }
  return src;
}

// ---- 2. Fecha y orden de cada foto/audio a partir del texto del chat ----
const LINE = /^‎?\[?(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const FILE_RE = /[\w\-.]+\.(?:jpe?g|png|webp|heic|opus|ogg|m4a|mp3|aac|amr|wav|mp4|3gp|mov|pdf|vcf|docx?|xlsx?)/gi;

function parseChat(text) {
  const refs = new Map(); // nombre -> {t, order}
  let cur = null, order = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(LINE);
    if (m) {
      let y = +m[3]; if (y < 100) y += 2000;
      cur = new Date(y, +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime();
    }
    if (cur === null) continue;
    for (const f of line.match(FILE_RE) || []) {
      const n = f.replace(/^.*\//, '');
      if (!refs.has(n)) refs.set(n, { t: cur, order: order++ });
    }
  }
  return refs;
}
// Si no hay texto del chat: la fecha sale del nombre (IMG-20261014-WA0005.jpg)
function dateFromWaName(n) {
  let m = n.match(/(?:IMG|PTT|AUD|VID|STK|DOC)-(\d{4})(\d\d)(\d\d)-WA(\d+)/i);
  if (m) return { t: new Date(+m[1], m[2] - 1, +m[3], 12, 0, 0).getTime(), seq: +m[4], dayOnly: true };
  m = n.match(/(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)/); // iPhone: 00000012-PHOTO-2026-10-14-10-31-05.jpg
  if (m) return { t: new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(), seq: 0 };
  return null;
}

// Fecha propuesta: lo último que ya está clasificado (de la carpeta original del PC)
export async function suggestedCutoff() {
  const items = await db.getAll('items');
  const orig = items.filter(i => i.source && !String(i.source).startsWith('wa:'));
  const list = orig.length ? orig : items.filter(i => !String(i.source || '').startsWith('wa:'));
  return list.reduce((m, i) => Math.max(m, i.date || 0), 0);
}

// ---- 3. Analizar: qué se importaría (sin guardar nada todavía) ----
export async function analyze(src, cutoff) {
  const refs = parseChat(src.chatText);
  const media = [];
  const skipped = { other: 0, old: 0, noDate: 0 };
  for (const [name, f] of src.files) {
    const e = ext(name);
    const kind = IMG.includes(e) && !/^STK-/i.test(name) ? 'photo' : AUD.includes(e) ? 'audio' : null;
    if (!kind) { skipped.other++; continue; }
    let t, order;
    const r = refs.get(name);
    if (r) { t = r.t; order = r.order; }
    else { const d = dateFromWaName(name); if (!d) { skipped.noDate++; continue; } t = d.t + d.seq; order = 1e9 + d.seq; }
    media.push({ name, kind, t, order, f });
  }
  media.sort((a, b) => (a.t - b.t) || (a.order - b.order));
  const fresh = [];
  for (const m of media) { if (m.t > cutoff) fresh.push(m); else skipped.old++; }

  // Duplicados: audios idénticos a uno que ya está en la app, y fotos del mismo minuto que una ya guardada
  const items = await db.getAll('items');
  const photoMinutes = new Set(items.filter(i => i.kind === 'photo').map(i => Math.floor((i.date || 0) / 60000)));
  const audioHashes = new Set();
  const nearCut = fresh.some(m => m.kind === 'audio');
  if (nearCut) {
    for (const it of items) {
      if (it.kind !== 'audio') continue;
      if (it.hash) { audioHashes.add(it.hash); continue; }
      const b = await db.get('blobs', it.id + ':audio');
      if (b) audioHashes.add(await sha256(b));
    }
  }
  const toImport = [];
  let dupes = 0;
  for (const m of fresh) {
    if (m.kind === 'photo' && photoMinutes.has(Math.floor(m.t / 60000))) { dupes++; continue; }
    if (m.kind === 'audio') {
      m.blob = await m.f.get(MIME[ext(m.name)] || 'audio/ogg');
      m.hash = await sha256(m.blob);
      if (audioHashes.has(m.hash)) { dupes++; continue; }
      audioHashes.add(m.hash);
    }
    toImport.push(m);
  }

  // Agrupar en notas: lo enviado seguido va junto; una foto después de un audio empieza nota nueva
  const groups = [];
  let g = null, prev = null;
  for (const m of toImport) {
    const gap = prev ? (m.t - prev.t) / 60000 : Infinity;
    const newNote = !g || gap > GAP_MIN || (m.kind === 'photo' && prev.kind === 'audio');
    if (newNote) { g = { t: m.t, items: [] }; groups.push(g); }
    g.items.push(m); prev = m;
  }
  return {
    cutoff, groups, totalMedia: media.length, skipped, dupes,
    photos: toImport.filter(m => m.kind === 'photo').length,
    audios: toImport.filter(m => m.kind === 'audio').length,
    hasChatText: refs.size > 0,
  };
}

// ---- 4. Importar: SOLO crea cosas nuevas dentro de «Por clasificar» ----
export async function run(plan, onProgress) {
  const batch = 'wa-' + Date.now().toString(36);
  const report = { photos: 0, audios: 0, errors: [], notes: 0, batch };
  // Carpeta «Por clasificar» (se reutiliza si ya existe)
  const roots = await db.byIndex('folders', 'parentId', '');
  let inbox = roots.find(f => f.inbox);
  if (!inbox) {
    inbox = { id: uid(), parentId: '', name: INBOX_NAME, inbox: true, createdAt: now(), updatedAt: now() };
    await db.put('folders', inbox);
  }
  const total = plan.groups.reduce((s, g) => s + g.items.length, 0);
  let done = 0;
  const createdFolders = [];
  for (const g of plan.groups) {
    const d = new Date(g.t);
    const name = `Nota del ${d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' })} a las ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
    const folder = { id: uid(), parentId: inbox.id, name, note: true, order: g.t, batch, createdAt: now(), updatedAt: now() };
    await db.put('folders', folder);
    createdFolders.push(folder.id);
    report.notes++;
    for (const m of g.items) {
      try {
        const id = uid();
        if (m.kind === 'photo') {
          const p = await processImage(await m.f.get(m.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'));
          await db.batch([
            { store: 'blobs', key: id + ':full', value: p.full },
            { store: 'blobs', key: id + ':thumb', value: p.thumb },
            { store: 'items', value: { id, folderId: folder.id, kind: 'photo', name: m.name, date: m.t, w: p.w, h: p.h, source: 'wa:' + m.name, batch, createdAt: now(), updatedAt: now() } },
          ]);
          report.photos++;
        } else {
          const blob = m.blob || await m.f.get(MIME[ext(m.name)] || 'audio/ogg');
          let duration = 0;
          try { duration = (await audioInfo(blob)).duration; } catch { throw new Error('audio'); }
          await db.batch([
            { store: 'blobs', key: id + ':audio', value: blob },
            { store: 'items', value: { id, folderId: folder.id, kind: 'audio', name: m.name, mime: blob.type || 'audio/ogg', date: m.t, duration, hash: m.hash, text: '', textStatus: 'pending', source: 'wa:' + m.name, batch, createdAt: now(), updatedAt: now() } },
          ]);
          report.audios++;
        }
      } catch (e) { report.errors.push(m.name); }
      onProgress && onProgress(++done, total, m.name);
    }
  }
  // Notas que se quedaron vacías porque todos sus archivos fallaron: se quitan
  for (const fid of createdFolders) {
    const its = await db.byIndex('items', 'folderId', fid);
    if (!its.length) await db.del('folders', fid);
  }
  await db.setMeta('lastWaImport', { batch, at: now(), photos: report.photos, audios: report.audios, notes: report.notes });
  return report;
}

// ---- Deshacer la última importación: quita SOLO lo importado que siga sin clasificar ----
export async function undo(batch) {
  const folders = (await db.getAll('folders')).filter(f => f.batch === batch);
  const fids = new Set(folders.map(f => f.id));
  const items = (await db.getAll('items')).filter(i => i.batch === batch && fids.has(i.folderId));
  const ops = [];
  for (const it of items) {
    ops.push({ store: 'items', op: 'del', key: it.id });
    for (const k of [':full', ':thumb', ':audio']) ops.push({ store: 'blobs', op: 'del', key: it.id + k });
  }
  await db.batch(ops);
  let removedFolders = 0;
  for (const f of folders) {
    const [its, kids] = await Promise.all([db.byIndex('items', 'folderId', f.id), db.byIndex('folders', 'parentId', f.id)]);
    if (!its.length && !kids.length) { await db.del('folders', f.id); removedFolders++; }
  }
  await db.setMeta('lastWaImport', null);
  return { items: items.length, folders: removedFolders };
}
