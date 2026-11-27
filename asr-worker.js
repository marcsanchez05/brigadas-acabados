// Trabajador que pasa audio a texto con Whisper, dentro del propio navegador (sin enviar audios a nadie).
// La primera vez descarga el motor y el modelo (luego quedan guardados y funciona sin internet).
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
let pipe = null, current = '', lib = null;

async function load(model) {
  if (pipe && current === model) return pipe;
  lib = lib || await import(LIB);
  lib.env.allowLocalModels = false;
  let device = 'wasm';
  try { if (self.navigator.gpu && await self.navigator.gpu.requestAdapter()) device = 'webgpu'; } catch {}
  const opts = {
    device,
    dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) self.postMessage({ type: 'download', file: p.file, loaded: p.loaded, total: p.total });
    },
  };
  try {
    pipe = await lib.pipeline('automatic-speech-recognition', model, opts);
  } catch (e) {
    if (device !== 'webgpu') throw e;
    opts.device = 'wasm'; opts.dtype = 'q8';
    pipe = await lib.pipeline('automatic-speech-recognition', model, opts);
  }
  current = model;
  self.postMessage({ type: 'ready', device: opts.device });
  return pipe;
}

self.onmessage = async (ev) => {
  const { id, model, audio } = ev.data;
  try {
    const p = await load(model);
    const out = await p(audio, { language: 'spanish', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
    const text = (Array.isArray(out) ? out.map(o => o.text).join(' ') : out.text || '').replace(/\s+/g, ' ').trim();
    self.postMessage({ type: 'result', id, text });
  } catch (e) {
    self.postMessage({ type: 'error', id, message: String(e && e.message || e) });
  }
};
