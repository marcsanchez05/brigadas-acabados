// Cola de transcripción: va pasando a texto los audios pendientes, de uno en uno.
import * as db from './db.js';
import { updateItem } from './data.js';

export const MODELS = {
  normal: { id: 'onnx-community/whisper-base', label: 'Normal (más rápido, ~80 MB)' },
  alta: { id: 'onnx-community/whisper-small', label: 'Mejor calidad (más lento, ~250 MB)' },
};

let worker = null, running = false, stopFlag = false;
const waiters = new Map();
const listeners = new Set();
export const status = { state: 'idle', done: 0, total: 0, message: '', download: null, currentId: null };

function emit() { for (const l of listeners) l({ ...status }); }
export function onStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'download') {
      status.download = { file: m.file, pct: Math.round(m.loaded / m.total * 100) };
      status.message = 'Descargando el motor de texto (solo la primera vez)…'; emit();
    } else if (m.type === 'ready') { status.download = null; emit(); }
    else if (waiters.has(m.id)) {
      const w = waiters.get(m.id); waiters.delete(m.id);
      m.type === 'result' ? w.resolve(m.text) : w.reject(new Error(m.message));
    }
  };
  worker.onerror = (e) => {
    for (const w of waiters.values()) w.reject(new Error(e.message || 'Error del motor de texto'));
    waiters.clear(); worker = null;
  };
  return worker;
}

async function decodeTo16k(blob) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const tmp = new (window.AudioContext || window.webkitAudioContext)();
  let buf;
  try { buf = await tmp.decodeAudioData(await blob.arrayBuffer()); } finally { tmp.close && tmp.close(); }
  const len = Math.max(1, Math.ceil(buf.duration * 16000));
  const off = new Ctx(1, len, 16000);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const r = await off.startRendering();
  return r.getChannelData(0);
}

export async function defaultModel() {
  const saved = await db.getMeta('asrModel', null);
  if (saved) return saved;
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  return mobile ? 'normal' : 'alta';
}

export async function transcribeOne(item) {
  const blob = await db.get('blobs', item.id + ':audio');
  if (!blob) throw new Error('Audio no encontrado');
  return transcribeBlob(blob, item.id);
}
export async function transcribeBlob(blob, tag = 'x') {
  const audio = await decodeTo16k(blob);
  const model = MODELS[await defaultModel()].id;
  const w = getWorker();
  const id = tag + ':' + Date.now() + ':' + Math.random();
  const p = new Promise((resolve, reject) => waiters.set(id, { resolve, reject }));
  w.postMessage({ id, model, audio }, [audio.buffer]);
  return p;
}

export async function pendingList(onlyNew = false) {
  const items = await db.getAll('items');
  return items.filter(i => i.kind === 'audio' && i.textStatus === 'pending' && (!onlyNew || !i.source));
}

// Procesa todos los pendientes. onEach(item) se llama tras cada audio terminado.
export async function runQueue(onEach, { onlyNew = false } = {}) {
  if (running) return;
  running = true; stopFlag = false;
  try {
    const list = await pendingList(onlyNew);
    status.state = 'running'; status.done = 0; status.total = list.length; status.message = ''; emit();
    for (const it of list) {
      if (stopFlag) break;
      status.currentId = it.id; emit();
      try {
        const text = await transcribeOne(it);
        const fresh = await db.get('items', it.id);
        if (fresh && fresh.textStatus === 'pending') {
          const upd = await updateItem(it.id, { text: text || '', textStatus: text ? 'auto' : 'empty' });
          onEach && onEach(upd);
        }
      } catch (e) {
        status.state = 'error';
        const net = !navigator.onLine || /fetch|network|import|load/i.test(e.message || '');
        status.message = net
          ? 'No se pudo descargar el motor de texto. La primera vez hace falta internet (mejor con wifi). Inténtalo de nuevo más tarde.'
          : 'No se pudo pasar a texto este audio (' + e.message + '). Inténtalo de nuevo más tarde.';
        emit();
        return;
      }
      status.done++; emit();
    }
    status.state = 'idle'; status.currentId = null; status.message = ''; emit();
  } finally { running = false; status.currentId = null; }
}
export function stopQueue() { stopFlag = true; }
export function isRunning() { return running; }
