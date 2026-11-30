// Brigadas Acabados — aplicación principal
import * as db from './db.js';
import * as data from './data.js';
import * as asr from './asr.js';

const VERSION = '1.3.0';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const main = $('#main');
const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);

const FOLDER_SVG = '<svg class="ico" viewBox="0 0 34 28" aria-hidden="true"><path d="M2 5a3 3 0 0 1 3-3h8l3 3h13a3 3 0 0 1 3 3v15a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z" fill="#e9c46a" stroke="#b8952f" stroke-width="1.5"/></svg>';

// ---------------- Utilidades ----------------
function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.round(s);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function fmtSize(b) {
  if (b > 1e9) return (b / 1e9).toFixed(1).replace('.', ',') + ' GB';
  if (b > 1e6) return Math.round(b / 1e6) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}
function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
function summaryText(s) {
  if (!s) return '';
  const parts = [];
  if (s.folders) parts.push(plural(s.folders, 'carpeta', 'carpetas'));
  if (s.photos) parts.push(plural(s.photos, 'foto', 'fotos'));
  if (s.audios) parts.push(plural(s.audios, 'audio', 'audios'));
  return parts.join(' · ') || 'Vacía';
}
function highlight(text, q) {
  const words = data.norm(q).split(/\s+/).filter(Boolean);
  let out = esc(text);
  for (const w of words) {
    const n = data.norm(text);
    const i = n.indexOf(w);
    if (i >= 0) {
      const orig = text.substr(i, w.length);
      out = out.replace(esc(orig), '<mark>' + esc(orig) + '</mark>');
    }
  }
  return out;
}
let toastTimer = null;
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (action ? ` <button>${esc(action.label)}</button>` : '');
  if (action) t.querySelector('button').onclick = () => { t.classList.remove('show'); action.onClick(); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 9000 : 3200);
}

// Direcciones de las fotos en memoria (se liberan al cambiar de pantalla)
let urls = [];
function blobUrl(blob) { const u = URL.createObjectURL(blob); urls.push(u); return u; }
function releaseUrls() { for (const u of urls) URL.revokeObjectURL(u); urls = []; }

// ---------------- Ventanas (modales) ----------------
let modalResolve = null;
function openModal(html, onMount) {
  $('#modal').innerHTML = html;
  $('#modal-back').hidden = false;
  onMount && onMount($('#modal'));
  return new Promise(r => { modalResolve = r; });
}
function closeModal(value) {
  if ($('#modal-back').hidden) return;
  $('#modal-back').hidden = true;
  $('#modal').innerHTML = '';
  const r = modalResolve; modalResolve = null;
  r && r(value);
}
$('#modal-back').addEventListener('click', (e) => { if (e.target.id === 'modal-back' && !$('#modal').dataset.locked) closeModal(null); });

function confirmBox(title, text, okLabel = 'Aceptar', danger = false) {
  return openModal(`<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
    <div class="foot"><button class="btn" data-a="no">Cancelar</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-a="ok">${esc(okLabel)}</button></div>`,
  (m) => { m.querySelector('[data-a=no]').onclick = () => closeModal(false); m.querySelector('[data-a=ok]').onclick = () => closeModal(true); });
}
function promptBox(title, value = '', okLabel = 'Guardar', placeholder = '') {
  return openModal(`<h3>${esc(title)}</h3><input type="text" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off">
    <div class="small" data-err style="color:var(--danger)"></div>
    <div class="foot"><button class="btn" data-a="no">Cancelar</button><button class="btn btn-primary" data-a="ok">${esc(okLabel)}</button></div>`,
  (m) => {
    const inp = m.querySelector('input');
    setTimeout(() => { inp.focus(); inp.select(); }, 50);
    const ok = () => { if (!inp.value.trim()) { m.querySelector('[data-err]').textContent = 'Escribe un nombre.'; return; } closeModal(inp.value.trim()); };
    m.querySelector('[data-a=no]').onclick = () => closeModal(null);
    m.querySelector('[data-a=ok]').onclick = ok;
    inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  });
}
function menuBox(title, options) {
  return openModal(`<h3>${esc(title)}</h3><div class="stack">${options.map((o, i) =>
    `<button class="btn ${o.danger ? 'btn-danger' : ''}" data-i="${i}" ${o.disabled ? 'disabled' : ''}>${esc(o.label)}</button>`).join('')}
    <button class="btn" data-i="-1" style="justify-content:center">Cancelar</button></div>`,
  (m) => m.querySelectorAll('[data-i]').forEach(b => b.onclick = () => closeModal(+b.dataset.i)))
    .then(i => (i !== null && i >= 0 ? options[i] : null));
}
// Ventana de progreso que no se puede cerrar
function progressBox(title, text = '') {
  openModal(`<h3>${esc(title)}</h3><p data-t>${esc(text)}</p><div class="progress"><div data-b></div></div><div class="small" data-s></div>`);
  $('#modal').dataset.locked = '1';
  return {
    set(done, total, label) {
      const b = $('#modal [data-b]'); if (!b) return;
      b.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
      $('#modal [data-s]').textContent = total ? `${done} de ${total}` + (label ? ' · ' + label : '') : (label || '');
    },
    text(t) { const e = $('#modal [data-t]'); if (e) e.textContent = t; },
    close() { delete $('#modal').dataset.locked; closeModal(null); },
  };
}

// ---------------- Navegación (con el botón "atrás" de Android) ----------------
let state = { view: 'home' };
function stateFromHash() {
  const h = location.hash.slice(1);
  const p = new URLSearchParams(h);
  if (p.get('f')) return { view: 'folder', id: p.get('f') };
  if (p.has('ajustes')) return { view: 'settings' };
  if (p.has('preparar')) return { view: 'prep' };
  if (p.has('whatsapp')) return { view: 'wa' };
  if (p.has('anadir')) return { view: 'addprep' };
  return { view: 'home' };
}
function hashFor(s) {
  if (s.view === 'folder') return '#f=' + encodeURIComponent(s.id);
  if (s.view === 'settings') return '#ajustes';
  if (s.view === 'prep') return '#preparar';
  if (s.view === 'wa') return '#whatsapp';
  if (s.view === 'addprep') return '#anadir';
  return '#';
}
function go(s, replace = false) {
  if (replace) history.replaceState(s, '', hashFor(s)); else history.pushState(s, '', hashFor(s));
  render(s);
}
window.addEventListener('popstate', (e) => {
  if (!$('#modal-back').hidden && !$('#modal').dataset.locked) closeModal(null);
  const s = e.state || stateFromHash();
  if (!$('#viewer').hidden) {
    closeViewerUI();
    if (!s.viewer && s.view === state.view && s.id === state.id) return; // solo se cierra la foto
  }
  if (s.viewer) { history.back(); return; }
  render(s);
});

function setBar({ left = '', title = '', right = '' }) {
  $('#bar-left').innerHTML = left;
  $('#bar-title').innerHTML = title;
  $('#bar-right').innerHTML = right;
}
function back() {
  if (history.state && history.length > 1 && history.state.view !== 'home') history.back();
  else go({ view: 'home' }, true);
}

async function render(s) {
  state = s;
  releaseUrls();
  if (s.view !== 'folder') stopPlayer(true);
  if (!s.keepScroll) window.scrollTo(0, 0);
  try {
    if (s.view === 'folder') await renderFolder(s.id, s.keepScroll);
    else if (s.view === 'settings') await renderSettings();
    else if (s.view === 'prep') await renderPrep();
    else if (s.view === 'wa') await renderWa();
    else if (s.view === 'addprep') await renderAddPrep();
    else await renderHome();
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="card"><h3>Algo ha fallado</h3><p>${esc(e.message)}</p><button class="btn btn-primary" onclick="location.hash='';location.reload()">Volver al inicio</button></div>`;
  }
}

// ---------------- Inicio ----------------
let searchQ = '';
async function renderHome() {
  setBar({
    title: `<img src="icons/icon-192.png" alt=""><span class="t">Brigadas Acabados</span>`,
    right: `<button class="bar-btn" id="b-settings" aria-label="Ajustes">⚙ Ajustes</button>`,
  });
  $('#b-settings').onclick = () => go({ view: 'settings' });

  const total = await db.count('folders');
  if (!total && !(await db.getMeta('startedEmpty', false))) return renderWelcome();

  main.innerHTML = `
    <div class="search"><input id="q" type="search" placeholder="Buscar máquina o palabra…" value="${esc(searchQ)}" enterkeyhint="search" autocomplete="off"><button class="clear" id="q-clear" aria-label="Borrar búsqueda" ${searchQ ? '' : 'hidden'}>✕</button></div>
    <div id="home-body"></div>
    <div id="backup-line"></div>`;
  const q = $('#q');
  let timer = null;
  q.oninput = () => {
    searchQ = q.value; $('#q-clear').hidden = !searchQ;
    clearTimeout(timer); timer = setTimeout(renderHomeBody, 220);
  };
  q.onkeydown = (e) => { if (e.key === 'Enter') q.blur(); };
  $('#q-clear').onclick = () => { searchQ = ''; q.value = ''; $('#q-clear').hidden = true; renderHomeBody(); };
  await renderHomeBody();
  renderBackupLine();
}

async function renderHomeBody() {
  const body = $('#home-body'); if (!body) return;
  if (searchQ.trim()) {
    const res = await data.search(searchQ);
    if (!res.length) { body.innerHTML = `<div class="empty">No se ha encontrado nada con «${esc(searchQ)}».</div>`; return; }
    body.innerHTML = `<h2 class="sec">${plural(res.length, 'resultado', 'resultados')}</h2><div class="list">${res.map((r, i) => `
      <button class="row" data-i="${i}">${FOLDER_SVG}<div class="txt">
        <div class="name">${highlight(r.folder.name, searchQ)}</div>
        ${r.path.length ? `<div class="sub">${esc(r.path.join(' › '))}</div>` : ''}
        ${r.type === 'text' ? `<div class="snippet">🔊 ${highlight(r.snippet, searchQ)}</div>` : ''}
      </div><span class="chev">›</span></button>`).join('')}</div>`;
    body.querySelectorAll('.row').forEach(b => b.onclick = () => go({ view: 'folder', id: res[+b.dataset.i].folder.id }));
    return;
  }
  const [roots, sums] = await Promise.all([data.listChildren(null), data.summaries()]);
  body.innerHTML = `<h2 class="sec"><span>Secciones</span><button class="toggle" id="new-root">＋ Nueva carpeta</button></h2>
    ${roots.length ? `<div class="list">${roots.map(f => folderRow(f, sums.get(f.id))).join('')}</div>`
    : `<div class="empty">Todavía no hay carpetas. Pulsa «＋ Nueva carpeta» o importa tus máquinas desde Ajustes.</div>`}`;
  bindFolderRows(body);
  $('#new-root').onclick = async () => {
    const name = await promptBox('Nueva carpeta', '', 'Crear', 'Nombre de la sección');
    if (!name) return;
    try { const f = await data.createFolder(null, name); toast('Carpeta creada'); go({ view: 'folder', id: f.id }); }
    catch (e) { toast(e.message); }
  };
}

function folderRow(f, s) {
  if (f.inbox) return `<button class="row inbox" data-id="${esc(f.id)}"><span class="ico" style="font-size:24px;text-align:center">📥</span><div class="txt"><div class="name">${esc(f.name)}</div><div class="sub">${s && s.folders ? plural(s.folders, 'nota pendiente', 'notas pendientes') : 'Nada pendiente'}</div></div><span class="chev">›</span></button>`;
  return `<button class="row" data-id="${esc(f.id)}">${FOLDER_SVG}<div class="txt"><div class="name">${esc(f.name)}</div><div class="sub">${esc(summaryText(s))}</div></div><span class="chev">›</span></button>`;
}
function bindFolderRows(root) {
  root.querySelectorAll('.row[data-id]').forEach(b => b.onclick = () => go({ view: 'folder', id: b.dataset.id }));
}

async function renderBackupLine() {
  const el = $('#backup-line'); if (!el) return;
  const last = await db.getMeta('lastBackupAt', 0);
  const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
  const old = days === null || days >= 7;
  el.innerHTML = `<div class="backup-line ${old ? 'old' : ''}"><span>${last ? `Última copia: ${days === 0 ? 'hoy' : days === 1 ? 'ayer' : 'hace ' + days + ' días'}` : 'Aún no has hecho ninguna copia de seguridad'}</span><button class="btn" id="b-backup">Hacer copia</button></div>`;
  $('#b-backup').onclick = backupFlow;
}

function renderWelcome() {
  main.innerHTML = `<div class="welcome">
    <img src="icons/icon-512.png" alt="">
    <h2 style="margin:6px 0">Bienvenido a Brigadas Acabados</h2>
    <p>Para empezar, mete aquí tus máquinas.</p>
    <div class="card"><h3>En el móvil</h3><p>Si ya tienes el archivo del paquete (Brigadas-Acabados-…zip) en el móvil:</p>
      <button class="btn btn-primary btn-block" id="w-import">📥 Importar mis máquinas</button></div>
    <div class="card"><h3>En el ordenador</h3><p>Para crear el paquete a partir de la carpeta de fotos y audios:</p>
      <button class="btn btn-block" id="w-prep">🗂 Preparar paquete desde carpeta</button></div>
    <button class="btn btn-block" id="w-empty">Empezar con la app vacía</button>
  </div>`;
  $('#w-import').onclick = importFlow;
  $('#w-prep').onclick = () => go({ view: 'prep' });
  $('#w-empty').onclick = async () => { await db.setMeta('startedEmpty', true); render({ view: 'home' }); };
}

// ---------------- Carpeta / máquina ----------------
let folderCtx = null; // { id, photos, audios, selecting, selected:Set }
async function renderFolder(id, keepScroll) {
  const folder = await data.getFolder(id);
  if (!folder) { go({ view: 'home' }, true); return; }
  const [path, kids, items, sums, showText] = await Promise.all([
    data.folderPath(folder.parentId || null), data.listChildren(id), data.listItems(id), data.summaries(), db.getMeta('showText', true)]);
  const photos = items.filter(i => i.kind === 'photo');
  const audios = items.filter(i => i.kind === 'audio');
  const prevSel = folderCtx && folderCtx.id === id && keepScroll ? folderCtx : null;
  folderCtx = { id, folder, photos, audios, selecting: prevSel ? prevSel.selecting : false, selected: prevSel ? prevSel.selected : new Set(), showText };

  setBar({ left: `<button class="bar-btn" id="b-back">◀ Volver</button>`, title: `<span class="t">${esc(folder.name)}</span>`,
    right: `<button class="bar-btn" id="b-home" aria-label="Inicio">⌂ Inicio</button>` });
  $('#b-back').onclick = back;
  $('#b-home').onclick = () => go({ view: 'home' });

  const crumbs = path.length ? `<div class="crumbs">${path.map(p => `<button data-id="${esc(p.id)}">${esc(p.name)}</button>`).join(' › ')} ›</div>` : '';
  main.innerHTML = `${crumbs}<h1 class="ftitle">${esc(folder.name)}</h1>
    <div id="f-classify"></div>
    <div id="f-actions"></div>
    ${kids.length ? `<h2 class="sec">Carpetas (${kids.length})</h2><div class="list">${kids.map(f => folderRow(f, sums.get(f.id))).join('')}</div>` : ''}
    ${photos.length ? `<h2 class="sec">Fotos (${photos.length})</h2><div class="grid" id="grid">${photos.map((p, i) => `<button class="tile" data-i="${i}" aria-label="Foto ${i + 1}"><img alt="" data-id="${esc(p.id)}"><span class="chk" hidden>✓</span></button>`).join('')}</div>` : ''}
    ${audios.length ? `<h2 class="sec"><span>Audios (${audios.length})</span><button class="toggle ${showText ? 'on' : ''}" id="t-text">${showText ? '✓ Texto visible' : 'Ver texto'}</button></h2><ol class="audios" id="audios"></ol>` : ''}
    ${!kids.length && !items.length ? `<div class="empty">Esta carpeta está vacía.<br>Pulsa «＋ Añadir» para meter fotos, audios o carpetas.</div>` : ''}`;
  main.querySelectorAll('.crumbs [data-id]').forEach(b => b.onclick = () => go({ view: 'folder', id: b.dataset.id }));
  bindFolderRows(main);
  renderActions();
  loadThumbs();
  if (photos.length) $('#grid').addEventListener('click', onTileClick);
  if (audios.length) {
    renderAudioList();
    $('#t-text').onclick = async () => {
      folderCtx.showText = !folderCtx.showText; await db.setMeta('showText', folderCtx.showText);
      const t = $('#t-text'); t.classList.toggle('on', folderCtx.showText); t.textContent = folderCtx.showText ? '✓ Texto visible' : 'Ver texto';
      renderAudioList();
    };
  }
  setupPlayer(audios);
  updateSelectionUI();
  renderClassify(folder, kids, items);
}

// ---------------- Clasificar lo importado de WhatsApp ----------------
async function inboxNotes(inboxId) { return (await data.listChildren(inboxId)).filter(f => f.note); }
async function renderClassify(folder, kids, items) {
  const box = $('#f-classify'); if (!box) return;
  if (folder.inbox) {
    const notes = kids.filter(k => k.note);
    const pend = (await db.getAll('items')).filter(i => i.kind === 'audio' && i.textStatus === 'pending' && String(i.source || '').startsWith('wa:')).length;
    box.innerHTML = `<div class="card"><h3>📥 Por clasificar</h3>
      <p>${notes.length ? `Hay ${plural(notes.length, 'nota', 'notas')} de WhatsApp sin clasificar. Ábrelas una a una y decide dónde va cada una.` : '¡Todo clasificado! 👍'}</p>
      ${notes.length ? `<button class="btn btn-primary btn-block" id="c-start">▶ Empezar a clasificar</button>` : ''}
      ${pend ? `<button class="btn btn-block" id="c-asr" style="margin-top:8px">📝 Pasar a texto sus audios (${pend}) · mejor con wifi</button>` : ''}</div>`;
    if ($('#c-start')) $('#c-start').onclick = () => go({ view: 'folder', id: notes[0].id });
    if ($('#c-asr')) $('#c-asr').onclick = () => { startAutoText(true); toast('Pasando a texto… puedes seguir usando la app.'); };
    return;
  }
  if (!folder.note) { box.innerHTML = ''; return; }
  const notes = await inboxNotes(folder.parentId);
  const pos = notes.findIndex(n => n.id === folder.id);
  box.innerHTML = `<div class="card" style="border:2px solid var(--accent)"><h3>¿Dónde va esta nota?</h3>
    <p class="small">Nota ${pos + 1} de ${notes.length} por clasificar. Mira las fotos y escucha el audio.</p>
    <div class="stack" style="display:flex;flex-direction:column;gap:8px">
      <button class="btn btn-primary" id="c-exist">✅ A una máquina que ya existe</button>
      <button class="btn btn-primary" id="c-new">🆕 Es una máquina nueva</button>
      <div class="btn-row"><button class="btn" id="c-skip">⏭ Dejar para luego</button><button class="btn" id="c-del" style="color:var(--danger)">🗑 No sirve</button></div>
    </div></div>`;
  const next = async () => {
    const list = await inboxNotes(folder.parentId);
    const after = list.find(n => (n.order ?? 0) > (folder.order ?? 0) && n.id !== folder.id) || list.find(n => n.id !== folder.id);
    stopPlayer(true);
    if (after) go({ view: 'folder', id: after.id }, true);
    else { toast('¡Todo clasificado! 👍'); go({ view: 'folder', id: folder.parentId }, true); }
  };
  $('#c-skip').onclick = next;
  $('#c-del').onclick = async () => {
    if (!(await confirmBox('¿Borrar esta nota?', `Se borrarán sus ${plural(items.length, 'archivo', 'archivos')}. Úsalo solo si no es de una máquina (fotos personales, repetidas…).`, 'Sí, borrar', true))) return;
    await data.deleteNote(folder.id); toast('Nota borrada'); next();
  };
  $('#c-exist').onclick = async () => {
    const dest = await pickFolderModal('¿A qué máquina va?', null, { okLabel: 'Añadir aquí', excludeId: folder.parentId });
    if (!dest) return;
    const path = await data.folderPath(dest);
    if (!(await confirmBox('¿Añadir a esta máquina?', `${plural(items.length, 'archivo', 'archivos')} → ${path.map(p => p.name).join(' › ')}`, 'Sí, añadir'))) return;
    try { await data.mergeFolderInto(folder.id, dest); toast('Añadido a «' + path[path.length - 1].name + '»', { label: 'Ver', onClick: () => go({ view: 'folder', id: dest }) }); next(); }
    catch (e) { toast(e.message); }
  };
  $('#c-new').onclick = async () => {
    const parent = await pickFolderModal('¿En qué sección va la máquina nueva?', null, { okLabel: 'Ponerla aquí', allowRoot: true, excludeId: folder.parentId });
    if (parent === null) return;
    const name = await promptBox('Nombre de la máquina', '', 'Guardar', 'Por ejemplo: bogies nave 2');
    if (!name) return;
    try { await data.moveFolder(folder.id, parent || null, name); toast('Máquina «' + name + '» creada', { label: 'Ver', onClick: () => go({ view: 'folder', id: folder.id }) }); next(); }
    catch (e) { toast(e.message); }
  };
}

function loadThumbs() {
  const imgs = [...main.querySelectorAll('.tile img[data-id]')];
  const load = async (img) => {
    const id = img.dataset.id; img.removeAttribute('data-id');
    const b = await data.getBlob(id + ':thumb') || await data.getBlob(id + ':full');
    if (b) img.src = blobUrl(b);
  };
  if (!('IntersectionObserver' in window)) { imgs.forEach(load); return; }
  const io = new IntersectionObserver((ents) => ents.forEach(e => { if (e.isIntersecting) { io.unobserve(e.target); load(e.target); } }), { rootMargin: '400px' });
  imgs.forEach(i => io.observe(i));
}

function renderActions() {
  const box = $('#f-actions'); if (!box) return;
  const c = folderCtx;
  if (c.selecting) {
    box.innerHTML = `<div class="selbar"><div class="count" id="sel-count"></div>
      <div class="btn-row"><button class="btn" id="s-all">Todas</button><button class="btn btn-primary" id="s-move">Mover a…</button><button class="btn btn-danger" id="s-del">Borrar</button><button class="btn" id="s-cancel">Cancelar</button></div></div>`;
    $('#s-all').onclick = () => {
      const all = [...c.photos, ...c.audios];
      if (c.selected.size === all.length) c.selected.clear(); else all.forEach(x => c.selected.add(x.id));
      updateSelectionUI();
    };
    $('#s-cancel').onclick = () => { c.selecting = false; c.selected.clear(); renderActions(); updateSelectionUI(); };
    $('#s-move').onclick = movePhotosFlow;
    $('#s-del').onclick = deletePhotosFlow;
  } else {
    box.innerHTML = `<div class="actions"><button class="btn btn-primary" id="a-add">＋ Añadir</button>
      <button class="btn" id="a-sel" ${c.photos.length || c.audios.length ? '' : 'disabled'}>Seleccionar</button>
      <button class="btn" id="a-more">⋯ Más</button></div>`;
    $('#a-add').onclick = addFlow;
    $('#a-sel').onclick = () => { c.selecting = true; renderActions(); updateSelectionUI(); toast('Toca las fotos y audios que quieras mover o borrar'); };
    $('#a-more').onclick = folderMenu;
  }
}
function updateSelectionUI() {
  const c = folderCtx; if (!c) return;
  main.querySelectorAll('.tile').forEach(t => {
    const p = c.photos[+t.dataset.i];
    const sel = c.selecting && c.selected.has(p.id);
    t.classList.toggle('sel', sel);
    const chk = t.querySelector('.chk'); chk.hidden = !c.selecting; chk.textContent = sel ? '✓' : '';
  });
  main.querySelectorAll('.audio').forEach(li => {
    const a = c.audios[+li.dataset.i]; if (!a) return;
    const sel = c.selecting && c.selected.has(a.id);
    li.classList.toggle('sel', sel);
    const chk = li.querySelector('.a-chk'); if (chk) { chk.hidden = !c.selecting; chk.textContent = sel ? '✓' : ''; }
  });
  const n = $('#sel-count');
  if (n) n.textContent = c.selected.size ? selText(c) + ' seleccionados' : 'Toca las fotos y audios para seleccionarlos';
  const mv = $('#s-move'), dl = $('#s-del');
  if (mv) mv.disabled = dl.disabled = !c.selected.size;
}
function selText(c) {
  const ph = c.photos.filter(p => c.selected.has(p.id)).length, au = c.audios.filter(a => c.selected.has(a.id)).length;
  return [ph ? plural(ph, 'foto', 'fotos') : '', au ? plural(au, 'audio', 'audios') : ''].filter(Boolean).join(' y ');
}
function onTileClick(e) {
  const t = e.target.closest('.tile'); if (!t) return;
  const c = folderCtx, i = +t.dataset.i;
  if (c.selecting) {
    const id = c.photos[i].id;
    c.selected.has(id) ? c.selected.delete(id) : c.selected.add(id);
    updateSelectionUI();
  } else openViewer(i);
}

function renderAudioList() {
  const ol = $('#audios'); if (!ol) return;
  const c = folderCtx;
  const pending = asr.status.currentId;
  ol.innerHTML = c.audios.map((a, i) => {
    let textHtml = '';
    if (c.showText) {
      if (a.text) textHtml = `<div class="a-text">${esc(a.text)}</div>`;
      else if (a.textStatus === 'pending') textHtml = `<div class="a-text none">${pending === a.id ? '⏳ Pasando a texto…' : 'Pendiente de pasar a texto.'}</div>`;
      else textHtml = `<div class="a-text none">Este audio no tiene texto. Puedes escribirlo con «⋯ → Corregir texto».</div>`;
    }
    return `<li class="audio ${player.index === i && player.folderId === c.id ? 'playing' : ''}" data-i="${i}">
      <div class="a-head"><span class="a-chk" hidden></span><button class="a-play" aria-label="Escuchar audio ${i + 1}">${player.index === i && player.folderId === c.id && !player.audio.paused ? '⏸' : '▶'}</button>
      <div class="a-info"><div class="a-title">Audio ${i + 1}${a.textStatus === 'edited' ? '<span class="chip">texto corregido</span>' : ''}</div><div class="a-sub">${fmtTime(a.duration)} · ${fmtDate(a.date)}</div></div>
      <button class="a-more" aria-label="Opciones del audio ${i + 1}">⋯</button></div>${textHtml}</li>`;
  }).join('');
  ol.querySelectorAll('.audio').forEach(li => {
    const i = +li.dataset.i;
    const play = () => (player.index === i && player.folderId === c.id) ? togglePlay() : playIndex(i);
    // En modo «Seleccionar», tocar el audio lo marca/desmarca
    const toggleSel = () => { const id = c.audios[i].id; c.selected.has(id) ? c.selected.delete(id) : c.selected.add(id); updateSelectionUI(); };
    li.querySelector('.a-play').onclick = () => c.selecting ? toggleSel() : play();
    li.querySelector('.a-info').onclick = () => c.selecting ? toggleSel() : play();
    li.querySelector('.a-chk').onclick = toggleSel;
    li.querySelector('.a-more').onclick = () => audioMenu(i);
  });
  updateSelectionUI();
}

async function audioMenu(i) {
  const a = folderCtx.audios[i];
  const opt = await menuBox(`Audio ${i + 1}`, [
    { label: '✏️ Corregir texto', k: 'edit' },
    { label: '🔄 Volver a pasar a texto', k: 'redo' },
    { label: '📦 Mover este audio a otra carpeta', k: 'mv' },
    { label: '🗑 Borrar este audio', k: 'del', danger: true },
  ]);
  if (!opt) return;
  if (opt.k === 'edit') {
    const txt = await openModal(`<h3>Texto del audio ${i + 1}</h3><textarea>${esc(a.text || '')}</textarea>
      <div class="foot"><button class="btn" data-a="no">Cancelar</button><button class="btn btn-primary" data-a="ok">Guardar</button></div>`,
    (m) => { m.querySelector('[data-a=no]').onclick = () => closeModal(null); m.querySelector('[data-a=ok]').onclick = () => closeModal(m.querySelector('textarea').value); });
    if (txt === null) return;
    await data.updateItem(a.id, { text: txt.trim(), textStatus: txt.trim() ? 'edited' : 'empty' });
    toast('Texto guardado'); refreshFolder();
  } else if (opt.k === 'mv') {
    const dest = await pickFolderModal('Mover el audio a…', folderCtx.folder.parentId || null);
    if (!dest || dest === folderCtx.id) return;
    if (player.folderId === folderCtx.id) stopPlayer(false);
    await data.moveItems([a.id], dest);
    toast('Audio movido', { label: 'Ir allí', onClick: () => go({ view: 'folder', id: dest }) }); refreshFolder();
  } else if (opt.k === 'redo') {
    if (a.textStatus === 'edited' && !(await confirmBox('¿Volver a pasar a texto?', 'Se perderán las correcciones que hiciste a mano.', 'Sí, volver a pasar'))) return;
    await data.updateItem(a.id, { text: '', textStatus: 'pending' });
    refreshFolder(); startAutoText(true);
  } else if (opt.k === 'del') {
    if (!(await confirmBox('¿Borrar este audio?', 'Se borrará el audio y su texto. No se puede deshacer.', 'Sí, borrar', true))) return;
    if (player.folderId === folderCtx.id) stopPlayer(true);
    await data.deleteItems([a.id]);
    toast('Audio borrado'); refreshFolder();
  }
}

async function refreshFolder() {
  if (state.view !== 'folder') return;
  const y = window.scrollY;
  await render({ view: 'folder', id: state.id, keepScroll: true });
  window.scrollTo(0, y);
}

async function folderMenu() {
  const c = folderCtx;
  const pend = c.audios.filter(a => a.textStatus === 'pending').length;
  const opt = await menuBox(c.folder.name, [
    { label: '📁 Nueva carpeta dentro de esta', k: 'new' },
    { label: '✏️ Cambiar el nombre', k: 'ren' },
    ...(!c.folder.inbox ? [{ label: '📦 Mover esta carpeta a otro sitio', k: 'mv' }, { label: '🔗 Juntar con otra carpeta (pasar todo su contenido)', k: 'merge' }] : []),
    ...(pend ? [{ label: `📝 Pasar a texto los audios pendientes (${pend})`, k: 'asr' }] : []),
    { label: '🗑 Borrar esta carpeta (solo si está vacía)', k: 'del', danger: true },
  ]);
  if (!opt) return;
  try {
    if (opt.k === 'new') {
      const name = await promptBox('Nueva carpeta', '', 'Crear', 'Nombre de la carpeta');
      if (name) { const f = await data.createFolder(c.id, name); toast('Carpeta creada'); go({ view: 'folder', id: f.id }); }
    } else if (opt.k === 'ren') {
      const name = await promptBox('Cambiar el nombre', c.folder.name, 'Guardar');
      if (name && name !== c.folder.name) { await data.renameFolder(c.id, name); toast('Nombre cambiado'); refreshFolder(); }
    } else if (opt.k === 'mv') {
      const dest = await pickFolderModal(`Mover «${c.folder.name}» a…`, null, { allowRoot: true, excludeId: c.id });
      if (dest === null) return;
      const path = dest ? await data.folderPath(dest) : [];
      if (!(await confirmBox('¿Mover la carpeta?', `«${c.folder.name}» con todo su contenido → ${path.length ? path.map(p => p.name).join(' › ') : 'Inicio (como sección)'}`, 'Sí, mover'))) return;
      await data.moveFolder(c.id, dest || null); toast('Carpeta movida'); refreshFolder();
    } else if (opt.k === 'merge') {
      const dest = await pickFolderModal(`Juntar «${c.folder.name}» con…`, null, { okLabel: 'Juntar aquí', excludeId: c.id });
      if (!dest) return;
      const path = await data.folderPath(dest);
      if (!(await confirmBox('¿Juntar las carpetas?', `Todo lo de «${c.folder.name}» pasará a «${path[path.length - 1].name}» y «${c.folder.name}» desaparecerá.`, 'Sí, juntar'))) return;
      await data.mergeFolderInto(c.id, dest); toast('Carpetas juntadas'); go({ view: 'folder', id: dest }, true);
    } else if (opt.k === 'asr') { startAutoText(true); toast('Pasando a texto…'); }
    else if (opt.k === 'del') {
      if (!(await confirmBox('¿Borrar esta carpeta?', `«${c.folder.name}» está vacía y se borrará.`, 'Sí, borrar', true))) return;
      await data.deleteFolderIfEmpty(c.id); toast('Carpeta borrada'); back();
    }
  } catch (e) { toast(e.message); }
}

// ---------- Añadir ----------
async function addFlow() {
  const opt = await menuBox('Añadir a «' + folderCtx.folder.name + '»', [
    { label: '📷 Hacer una foto', k: 'cam' },
    { label: '🖼 Elegir fotos de la galería', k: 'gal' },
    { label: '🎤 Grabar un audio', k: 'rec' },
    { label: '📁 Nueva carpeta aquí dentro', k: 'dir' },
  ]);
  if (!opt) return;
  if (opt.k === 'cam') pickFiles($('#in-camera')).then(addPhotosFromFiles);
  if (opt.k === 'gal') pickFiles($('#in-gallery')).then(addPhotosFromFiles);
  if (opt.k === 'rec') recordFlow();
  if (opt.k === 'dir') {
    const name = await promptBox('Nueva carpeta', '', 'Crear', 'Nombre de la carpeta');
    if (name) { try { const f = await data.createFolder(folderCtx.id, name); toast('Carpeta creada'); go({ view: 'folder', id: f.id }); } catch (e) { toast(e.message); } }
  }
}
function pickFiles(input) {
  return new Promise((resolve) => {
    input.value = '';
    input.onchange = () => resolve([...input.files]);
    input.click();
  });
}
async function addPhotosFromFiles(files) {
  if (!files.length) return;
  const pb = progressBox('Guardando fotos…');
  const errs = await data.addPhotos(folderCtx.id, files, (d, t) => pb.set(d, t));
  pb.close();
  toast(errs.length ? `Se guardaron ${files.length - errs.length}. No se pudo abrir: ${errs.join(', ')}` : plural(files.length, 'foto guardada', 'fotos guardadas'));
  refreshFolder();
}

async function recordFlow() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('Este móvil no permite grabar desde la app.'); return; }
  pausePlayer();
  let stream = null, rec = null, chunks = [], startAt = 0, tm = null, blob = null, previewUrl = null;
  const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
  const cleanup = () => { clearInterval(tm); if (stream) stream.getTracks().forEach(t => t.stop()); if (previewUrl) URL.revokeObjectURL(previewUrl); };
  const result = await openModal(`<div class="rec"><h3>Grabar audio</h3>
    <div class="timer" id="r-time">0:00</div>
    <button class="big-rec" id="r-btn">● Grabar</button>
    <p class="small" id="r-hint">Pulsa para empezar a grabar.</p>
    <div id="r-review" hidden><audio id="r-audio" controls></audio></div>
    <div class="foot"><button class="btn" data-a="no">Cancelar</button><button class="btn" id="r-redo" hidden>Repetir</button><button class="btn btn-primary" id="r-save" disabled>Guardar</button></div></div>`,
  (m) => {
    const btn = m.querySelector('#r-btn');
    m.querySelector('[data-a=no]').onclick = () => { if (rec && rec.state === 'recording') rec.stop(); closeModal(null); };
    m.querySelector('#r-save').onclick = () => closeModal('save');
    m.querySelector('#r-redo').onclick = () => {
      blob = null; m.querySelector('#r-review').hidden = true; m.querySelector('#r-save').disabled = true; m.querySelector('#r-redo').hidden = true;
      btn.hidden = false; m.querySelector('#r-time').textContent = '0:00'; m.querySelector('#r-hint').textContent = 'Pulsa para empezar a grabar.';
    };
    btn.onclick = async () => {
      if (rec && rec.state === 'recording') { rec.stop(); return; }
      try { stream = stream || await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch { m.querySelector('#r-hint').textContent = 'No hay permiso para usar el micrófono. Actívalo en los ajustes del móvil.'; return; }
      chunks = [];
      rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        clearInterval(tm);
        blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(blob);
        const au = m.querySelector('#r-audio'); if (!au) return;
        au.src = previewUrl;
        m.querySelector('#r-review').hidden = false; m.querySelector('#r-save').disabled = false; m.querySelector('#r-redo').hidden = false;
        btn.hidden = true; btn.classList.remove('stop'); btn.textContent = '● Grabar';
        m.querySelector('#r-hint').textContent = 'Escúchalo si quieres y pulsa «Guardar».';
      };
      rec.start(1000); startAt = Date.now();
      btn.classList.add('stop'); btn.textContent = '■ Parar';
      m.querySelector('#r-hint').innerHTML = '<span class="dot"></span>Grabando… pulsa «Parar» al terminar.';
      tm = setInterval(() => { const t = $('#r-time'); if (t) t.textContent = fmtTime((Date.now() - startAt) / 1000); }, 300);
    };
  });
  const dur = (Date.now() - startAt) / 1000;
  if (result === 'save' && blob && blob.size) {
    let duration = dur;
    try { duration = (await data.audioInfo(blob)).duration || dur; } catch {}
    await data.addAudio(folderCtx.id, blob, duration);
    toast('Audio guardado');
    refreshFolder();
    startAutoText();
  }
  cleanup();
}

// ---------- Mover y borrar fotos ----------
async function pickFolderModal(title, startId, opts = {}) {
  let cur = startId || null;
  const { allowRoot = false, excludeId = null, okLabel = 'Mover aquí' } = opts;
  const draw = async (m) => {
    const [path, kids0] = await Promise.all([cur ? data.folderPath(cur) : [], data.listChildren(cur)]);
    const kids = kids0.filter(f => f.id !== excludeId);
    m.querySelector('.picker-path').textContent = 'Estás en: ' + (path.length ? path.map(p => p.name).join(' › ') : 'Inicio (secciones)');
    m.querySelector('.list').innerHTML = (cur ? `<button class="row" data-up="1"><span class="chev">‹</span><div class="txt"><div class="name">Subir un nivel</div></div></button>` : '') +
      (kids.length ? kids.map(f => `<button class="row" data-id="${esc(f.id)}">${FOLDER_SVG}<div class="txt"><div class="name">${esc(f.name)}</div></div><span class="chev">›</span></button>`).join('')
        : `<div class="row" style="cursor:default"><div class="txt sub">No hay carpetas dentro.</div></div>`);
    m.querySelectorAll('.row[data-id]').forEach(b => b.onclick = () => { cur = b.dataset.id; draw(m); });
    const up = m.querySelector('[data-up]');
    if (up) up.onclick = async () => { const f = await data.getFolder(cur); cur = f.parentId || null; draw(m); };
    m.querySelector('[data-a=ok]').disabled = !cur && !allowRoot;
  };
  return openModal(`<div class="picker"><h3>${esc(title)}</h3><div class="picker-path"></div><div class="list"></div>
    <div class="foot" data-newrow><button class="btn" data-a="new">＋ Nueva carpeta aquí</button></div>
    <div class="foot"><button class="btn" data-a="no">Cancelar</button><button class="btn btn-primary" data-a="ok">${esc(okLabel)}</button></div></div>`,
  (m) => {
    draw(m);
    m.querySelector('[data-a=no]').onclick = () => closeModal(null);
    m.querySelector('[data-a=ok]').onclick = () => closeModal(cur || (allowRoot ? '' : null));
    m.querySelector('[data-a=new]').onclick = () => {
      const row = m.querySelector('[data-newrow]');
      row.innerHTML = `<input type="text" placeholder="Nombre de la carpeta nueva" style="flex:2 1 0"><button class="btn btn-primary" data-a="mk">Crear</button>`;
      const inp = row.querySelector('input'); inp.focus();
      const mk = async () => {
        if (!inp.value.trim()) return;
        try {
          const f = await data.createFolder(cur, inp.value); cur = f.id;
          row.innerHTML = `<span class="small okline">Carpeta «${esc(f.name)}» creada. Ya estás dentro.</span>`;
          draw(m);
        } catch (e) { toast(e.message); }
      };
      row.querySelector('[data-a=mk]').onclick = mk;
      inp.onkeydown = (e) => { if (e.key === 'Enter') mk(); };
    };
  });
}
async function movePhotosFlow() {
  const c = folderCtx; const ids = [...c.selected]; if (!ids.length) return;
  const what = selText(c);
  const dest = await pickFolderModal(`Mover ${what} a…`, c.folder.parentId || null, { excludeId: c.id });
  if (!dest) return;
  if (dest === c.id) { toast('Ya están en esta carpeta'); return; }
  const destPath = await data.folderPath(dest);
  if (!(await confirmBox('¿Mover?', `${what} → ${destPath.map(p => p.name).join(' › ')}`, 'Sí, mover'))) return;
  if (player.folderId === c.id && c.audios.some(a => c.selected.has(a.id))) stopPlayer(false);
  await data.moveItems(ids, dest);
  c.selecting = false; c.selected.clear();
  toast(`Movido: ${what}`, { label: 'Ir allí', onClick: () => go({ view: 'folder', id: dest }) });
  refreshFolder();
}
async function deletePhotosFlow() {
  const c = folderCtx; const ids = [...c.selected]; if (!ids.length) return;
  const what = selText(c);
  if (!(await confirmBox(`¿Borrar ${what}?`, 'No se puede deshacer.', 'Sí, borrar', true))) return;
  if (player.folderId === c.id && c.audios.some(a => c.selected.has(a.id))) stopPlayer(false);
  await data.deleteItems(ids);
  c.selecting = false; c.selected.clear();
  toast('Borrado: ' + what); refreshFolder();
}

// ---------------- Visor de fotos ----------------
const viewer = { i: 0, zoom: 1, url: null };
async function openViewer(i) {
  viewer.i = i; viewer.zoom = 1;
  $('#viewer').hidden = false;
  history.pushState({ ...state, viewer: true }, '', location.hash);
  await showPhoto();
}
async function showPhoto() {
  const c = folderCtx; const p = c.photos[viewer.i]; if (!p) return;
  $('#v-count').textContent = `Foto ${viewer.i + 1} de ${c.photos.length}`;
  $('#v-prev').disabled = viewer.i === 0;
  $('#v-next').disabled = viewer.i === c.photos.length - 1;
  setZoom(1);
  const b = await data.getBlob(p.id + ':full') || await data.getBlob(p.id + ':thumb');
  if (viewer.url) URL.revokeObjectURL(viewer.url);
  viewer.url = b ? URL.createObjectURL(b) : '';
  $('#v-img').src = viewer.url;
}
function setZoom(z) {
  viewer.zoom = z;
  const st = $('#v-stage'), img = $('#v-img');
  st.classList.toggle('zoomed', z > 1);
  img.style.width = z > 1 ? (z * 100) + '%' : '';
  $('#v-zoom').textContent = z === 1 ? '＋ Ampliar' : z === 2 ? '＋ Más' : '－ Normal';
  if (z > 1) requestAnimationFrame(() => { st.scrollLeft = (st.scrollWidth - st.clientWidth) / 2; st.scrollTop = (st.scrollHeight - st.clientHeight) / 2; });
}
function closeViewerUI() {
  $('#viewer').hidden = true;
  if (viewer.rotated) { viewer.rotated = false; setTimeout(refreshFolder, 0); }
  if (viewer.url) { URL.revokeObjectURL(viewer.url); viewer.url = null; }
  $('#v-img').removeAttribute('src');
}
$('#v-close').onclick = () => { if (history.state && history.state.viewer) history.back(); else closeViewerUI(); };
$('#v-prev').onclick = () => { if (viewer.i > 0) { viewer.i--; showPhoto(); } };
$('#v-next').onclick = () => { if (viewer.i < folderCtx.photos.length - 1) { viewer.i++; showPhoto(); } };
$('#v-rot').onclick = async () => {
  const p = folderCtx.photos[viewer.i]; if (!p) return;
  $('#v-rot').disabled = true;
  try { await data.rotatePhoto(p.id); viewer.rotated = true; await showPhoto(); }
  catch (e) { toast('No se pudo girar: ' + e.message); }
  $('#v-rot').disabled = false;
};
$('#v-zoom').onclick = () => setZoom(viewer.zoom === 1 ? 2 : viewer.zoom === 2 ? 3 : 1);
(() => {
  const st = $('#v-stage'); let x0 = null, y0 = 0, t0 = 0, multi = false, lastTap = 0;
  st.addEventListener('touchstart', (e) => { multi = e.touches.length > 1; if (e.touches.length === 1) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now(); } }, { passive: true });
  st.addEventListener('touchend', (e) => {
    if (multi || x0 === null || viewer.zoom > 1 || (window.visualViewport && visualViewport.scale > 1.05)) { x0 = null; return; }
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - t0 < 700) (dx < 0 ? $('#v-next') : $('#v-prev')).click();
    else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) { if (Date.now() - lastTap < 320) setZoom(viewer.zoom === 1 ? 2 : 1); lastTap = Date.now(); }
    x0 = null;
  }, { passive: true });
  st.addEventListener('dblclick', () => setZoom(viewer.zoom === 1 ? 2 : 1));
  document.addEventListener('keydown', (e) => {
    if ($('#viewer').hidden) return;
    if (e.key === 'ArrowRight') $('#v-next').click();
    if (e.key === 'ArrowLeft') $('#v-prev').click();
    if (e.key === 'Escape') $('#v-close').click();
  });
})();

// ---------------- Reproductor (sigue sonando mientras miras las fotos) ----------------
const player = { audio: new Audio(), list: [], index: -1, folderId: null, url: null };
player.audio.preload = 'auto';
function setupPlayer(audios) {
  const same = player.folderId === folderCtx.id;
  player.list = audios;
  if (!same) { stopPlayer(false); player.folderId = folderCtx.id; player.index = audios.length ? 0 : -1; if (audios.length) loadIndex(0, false); }
  else if (player.index >= audios.length) { stopPlayer(false); player.folderId = folderCtx.id; player.index = audios.length ? 0 : -1; if (audios.length) loadIndex(0, false); }
  showPlayerBar(audios.length > 0);
  updatePlayerUI();
}
function showPlayerBar(show) {
  $('#player').hidden = !show;
  document.documentElement.style.setProperty('--player-h', show ? $('#player').offsetHeight + 'px' : '0px');
}
async function loadIndex(i, autoplay) {
  const a = player.list[i]; if (!a) return;
  player.index = i;
  const blob = await data.getBlob(a.id + ':audio');
  if (player.url) URL.revokeObjectURL(player.url);
  player.url = blob ? URL.createObjectURL(blob) : '';
  player.audio.src = player.url;
  player.audio.load();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: `Audio ${i + 1} · ${folderCtx ? folderCtx.folder.name : ''}`, artist: 'Brigadas Acabados', artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] });
  }
  if (autoplay) { try { await player.audio.play(); } catch (e) { toast('No se pudo reproducir este audio'); } }
  updatePlayerUI();
}
function playIndex(i) { loadIndex(i, true); }
async function togglePlay() {
  if (player.index < 0) return;
  if (player.audio.paused) { try { await player.audio.play(); } catch { toast('No se pudo reproducir este audio'); } }
  else player.audio.pause();
}
function pausePlayer() { if (!player.audio.paused) player.audio.pause(); }
function stopPlayer(hide) {
  player.audio.pause();
  player.audio.removeAttribute('src'); player.audio.load();
  if (player.url) { URL.revokeObjectURL(player.url); player.url = null; }
  player.index = -1; player.folderId = null;
  if (hide) showPlayerBar(false);
}
function updatePlayerUI() {
  const n = player.list.length, i = player.index;
  $('#p-label').textContent = n ? `Audio ${i + 1} de ${n}` : '';
  $('#p-prev').disabled = i <= 0;
  $('#p-next').disabled = i >= n - 1;
  $('#p-play').textContent = player.audio.paused ? '▶ Escuchar' : '⏸ Pausa';
  const d = player.audio.duration, t = player.audio.currentTime;
  const known = isFinite(d) && d > 0 ? d : (player.list[i] && player.list[i].duration) || 0;
  $('#p-time').textContent = `${fmtTime(t)} / ${fmtTime(known)}`;
  if (!seeking) $('#p-seek').value = known ? Math.round(t / known * 1000) : 0;
  main.querySelectorAll('.audio').forEach(li => {
    const on = +li.dataset.i === i && player.folderId === (folderCtx && folderCtx.id);
    li.classList.toggle('playing', on);
    const b = li.querySelector('.a-play'); if (b) b.textContent = on && !player.audio.paused ? '⏸' : '▶';
  });
}
let seeking = false;
$('#p-play').onclick = togglePlay;
$('#p-prev').onclick = () => { if (player.index > 0) playIndex(player.index - 1); };
$('#p-next').onclick = () => { if (player.index < player.list.length - 1) playIndex(player.index + 1); };
$('#p-seek').addEventListener('input', () => { seeking = true; });
$('#p-seek').addEventListener('change', () => {
  const d = isFinite(player.audio.duration) && player.audio.duration > 0 ? player.audio.duration : (player.list[player.index] || {}).duration || 0;
  if (d) player.audio.currentTime = $('#p-seek').value / 1000 * d;
  seeking = false;
});
for (const ev of ['play', 'pause', 'timeupdate', 'loadedmetadata', 'durationchange']) player.audio.addEventListener(ev, updatePlayerUI);
player.audio.addEventListener('ended', () => {
  if (player.index < player.list.length - 1) playIndex(player.index + 1);
  else { player.audio.currentTime = 0; updatePlayerUI(); }
});
player.audio.addEventListener('error', () => { if (player.audio.getAttribute('src')) toast('Este audio no se puede reproducir'); });
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', togglePlay);
  navigator.mediaSession.setActionHandler('pause', togglePlay);
  navigator.mediaSession.setActionHandler('previoustrack', () => $('#p-prev').click());
  navigator.mediaSession.setActionHandler('nexttrack', () => $('#p-next').click());
}
window.addEventListener('resize', () => { if (!$('#player').hidden) showPlayerBar(true); });

// ---------------- Paso a texto automático ----------------
let lastAsrKey = '';
asr.onStatus((s) => {
  const key = s.state + '|' + s.currentId + '|' + s.done;
  if (key !== lastAsrKey && state.view === 'folder' && folderCtx) { lastAsrKey = key; renderAudioListSoft(); }
  const box = $('#asr-status');
  if (box) box.innerHTML = asrStatusHtml(s);
  if (s.state === 'error' && s.message) toast(s.message);
});
function asrStatusHtml(s) {
  if (s.download) return `Descargando el motor de texto… ${s.download.pct}%`;
  if (s.state === 'running') return `Pasando a texto: ${s.done} de ${s.total}`;
  if (s.state === 'error') return esc(s.message);
  return '';
}
let softTimer = null;
function renderAudioListSoft() { clearTimeout(softTimer); softTimer = setTimeout(async () => {
  if (state.view !== 'folder' || !folderCtx) return;
  const items = await data.listItems(folderCtx.id);
  folderCtx.audios = items.filter(i => i.kind === 'audio');
  player.list = folderCtx.audios;
  renderAudioList(); updatePlayerUI();
}, 150); }
async function startAutoText(force = false) {
  if (!force && !(await db.getMeta('autoText', true))) return;
  if (!navigator.onLine && !(await db.getMeta('asrReady', false))) return;
  if (asr.isRunning()) return;
  // Automático: solo los audios grabados en la app. Los del paquete, solo si se pide (pueden ser muchos).
  asr.runQueue(async () => { await db.setMeta('asrReady', true); }, { onlyNew: !force });
}

// ---------------- Copias de seguridad ----------------
async function backupFlow() {
  const last = await db.getMeta('lastBackupAt', 0);
  const items = await db.getAll('items');
  const changed = last ? items.filter(i => i.createdAt > last || i.updatedAt > last).length : items.length;
  const opt = await menuBox('Copia de seguridad', [
    { label: `💾 Copia completa (todo)`, k: 'full' },
    { label: last ? `➕ Solo lo nuevo desde el ${fmtDate(last)} (${plural(changed, 'cambio', 'cambios')})` : '➕ Solo lo nuevo (haz antes una completa)', k: 'inc', disabled: !last },
  ]);
  if (!opt) return;
  const pb = progressBox('Preparando la copia…', 'No cierres la app.');
  let res;
  try { res = await data.exportBackup({ onlyNewSince: opt.k === 'inc' ? last : 0, onProgress: (d, t) => pb.set(d, t) }); }
  catch (e) { pb.close(); toast(e.message === 'ZIP_TOO_BIG' ? 'La copia completa es demasiado grande; usa «Solo lo nuevo».' : 'No se pudo crear la copia: ' + e.message); return; }
  pb.close();
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const fname = `Brigadas-Acabados-${opt.k === 'inc' ? 'copia-nuevo' : 'copia-completa'}-${stamp}.zip`;
  const file = new File([res.blob], fname, { type: 'application/zip' });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const done = async () => { await db.setMeta('lastBackupAt', res.manifest.createdAt); toast('Copia guardada'); renderBackupLine(); };
  const ok = await openModal(`<h3>Copia lista (${fmtSize(res.blob.size)})</h3>
    <div class="stack">
      <button class="btn" data-a="dl">⬇️ Guardar en el teléfono (Descargas)</button>
      ${canShare ? '<button class="btn" data-a="sh">📤 Enviar a Google Drive u otra app</button>' : ''}
      <div data-msg></div>
      <button class="btn" data-a="no" style="justify-content:center">Cerrar</button>
    </div>`, (m) => {
    m.querySelector('[data-a=no]').onclick = () => closeModal(false);
    m.querySelector('[data-a=dl]').onclick = () => { downloadBlob(res.blob, fname); closeModal(true); };
    const sh = m.querySelector('[data-a=sh]');
    if (sh) sh.onclick = () => {
      // share() debe llamarse directamente al tocar el botón
      navigator.share({ files: [file], title: fname }).then(() => closeModal(true)).catch((e) => {
        if (e.name === 'AbortError') return;
        sh.remove();
        m.querySelector('[data-msg]').innerHTML = `<div class="note">Este móvil no deja enviar la copia directamente. Pulsa <b>«Guardar en el teléfono»</b> y después, en la app de Google Drive: <b>＋ → Subir</b> → Descargas → elige el archivo <b>${esc(fname)}</b>.</div>`;
      });
    };
  });
  if (ok) await done();
}
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function importFlow() {
  const [file] = await pickFiles($('#in-import'));
  if (!file) return;
  let info;
  try { info = await data.readManifest(file); }
  catch (e) { toast(e.message === 'NOT_ZIP' ? 'Ese archivo no es un paquete .zip válido.' : e.message); return; }
  if (info.manifest.kind === 'add') return addImportFlow(file, info);
  const pb = progressBox('Importando tus máquinas…', 'Puede tardar unos minutos. No cierres la app.');
  try {
    const r = await data.importBackup(file, (d, t) => pb.set(d, t));
    pb.close();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await openModal(`<h3>✅ Importación terminada</h3><p>${plural(r.folders, 'carpeta', 'carpetas')} y ${plural(r.items, 'archivo', 'archivos')}.</p>
      ${r.missing ? `<div class="note">${plural(r.missing, 'elemento no venía', 'elementos no venían')} en este archivo (es normal si es una copia «solo lo nuevo»: importa antes la copia completa).</div>` : ''}
      <div class="foot"><button class="btn btn-primary" data-a="ok">Ver mis máquinas</button></div>`, (m) => m.querySelector('[data-a=ok]').onclick = () => closeModal(true));
    go({ view: 'home' }, true);
    startAutoText();
  } catch (e) {
    pb.close();
    toast(e.message === 'NOT_ZIP' ? 'Ese archivo no es un paquete .zip válido.' : e.message);
  }
}

async function addImportFlow(file, { byName, manifest }) {
  const roots = (await data.listChildren(null)).filter(f => !f.inbox).map(f => data.norm(f.name));
  const tops = [...new Set(manifest.items.map(i => i.dir.split('/')[0]).filter(Boolean))];
  let mode = tops.some(t => roots.includes(data.norm(t))) ? 'merge' : 'section';
  const draw = async (m) => {
    const p = await data.planAdd(manifest, mode);
    const list = (arr) => arr.slice(0, 40).map(x => `<li>${esc(x.split('/').join(' › '))}</li>`).join('') + (arr.length > 40 ? `<li>… y ${arr.length - 40} más</li>` : '');
    m.querySelector('[data-body]').innerHTML = `
      <p><b>${plural(p.photos, 'foto', 'fotos')}</b> y <b>${plural(p.audios, 'audio', 'audios')}</b> nuevos.${p.dupes ? ` <span class="small">(${plural(p.dupes, 'archivo ya estaba', 'archivos ya estaban')} y no se repite${p.dupes === 1 ? '' : 'n'})</span>` : ''}</p>
      ${p.existing.length ? `<p class="small"><b>Se añadirán dentro de ${plural(p.existing.length, 'carpeta que ya tienes', 'carpetas que ya tienes')}:</b></p><ul class="small">${list(p.existing)}</ul>` : ''}
      ${p.created.length ? `<p class="small"><b>Se crearán ${plural(p.created.length, 'carpeta nueva', 'carpetas nuevas')}:</b></p><ul class="small">${list(p.created)}</ul>` : ''}`;
    m.querySelector('[data-a=ok]').disabled = !(p.photos + p.audios);
  };
  const ok = await openModal(`<h3>Añadir «${esc(manifest.rootName)}»</h3>
    <p class="small">Solo se añade. No se cambia, mueve ni borra nada de lo que ya tienes.</p>
    <div class="stack" style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px">
      <label style="display:flex;gap:10px;align-items:flex-start"><input type="radio" name="am" value="merge" ${mode === 'merge' ? 'checked' : ''} style="width:22px;height:22px;flex:0 0 auto"> <span>Repartirlo en mis carpetas (si se llaman igual, va dentro)</span></label>
      <label style="display:flex;gap:10px;align-items:flex-start"><input type="radio" name="am" value="section" ${mode === 'section' ? 'checked' : ''} style="width:22px;height:22px;flex:0 0 auto"> <span>Ponerlo todo junto en una sección «${esc(manifest.rootName)}»</span></label>
    </div>
    <div data-body><p>Comprobando…</p></div>
    <div class="foot"><button class="btn" data-a="no">Cancelar</button><button class="btn btn-primary" data-a="ok">Añadir</button></div>`,
  (m) => {
    draw(m);
    m.querySelectorAll('input[name=am]').forEach(r => r.onchange = () => { mode = r.value; m.querySelector('[data-body]').innerHTML = '<p>Comprobando…</p>'; draw(m); });
    m.querySelector('[data-a=no]').onclick = () => closeModal(false);
    m.querySelector('[data-a=ok]').onclick = () => closeModal(true);
  });
  if (!ok) return;
  const pb = progressBox('Añadiendo…', 'No cierres la app.');
  try {
    const r = await data.importAdd(file, byName, manifest, mode, (d, t) => pb.set(d, t));
    pb.close();
    await openModal(`<h3>✅ Añadido</h3><p>${plural(r.photos, 'foto', 'fotos')} y ${plural(r.audios, 'audio', 'audios')}${r.folders ? `, ${plural(r.folders, 'carpeta nueva', 'carpetas nuevas')}` : ''}.</p>
      ${r.dupes ? `<p class="small">${plural(r.dupes, 'archivo ya estaba', 'archivos ya estaban')} y no se ha repetido.</p>` : ''}
      <p class="small">Si algo no te convence: Ajustes → «Deshacer lo último añadido».</p>
      <div class="foot"><button class="btn btn-primary" data-a="ok">Ver mis máquinas</button></div>`, (m) => m.querySelector('[data-a=ok]').onclick = () => closeModal(true));
    go({ view: 'home' }, true);
  } catch (e) { pb.close(); toast('No se pudo añadir: ' + e.message); }
}

// ---------------- Ajustes ----------------
async function renderSettings() {
  setBar({ left: `<button class="bar-btn" id="b-back">◀ Volver</button>`, title: `<span class="t">Ajustes</span>` });
  $('#b-back').onclick = back;
  const lastWa = await db.getMeta('lastWaImport', null);
  const lastAdd = await db.getMeta('lastAddImport', null);
  const [st, autoText, model, last, est] = await Promise.all([data.stats(), db.getMeta('autoText', true), asr.defaultModel(), db.getMeta('lastBackupAt', 0),
    navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : Promise.resolve(null)]);
  main.innerHTML = `
  <div class="card"><h3>Copias de seguridad</h3>
    <p class="small">${last ? 'Última copia: ' + fmtDate(last) : 'Aún no has hecho ninguna copia.'} Guarda la copia en tu ordenador o en Google Drive por si pierdes el móvil.</p>
    <div class="stack" style="display:flex;flex-direction:column;gap:8px">
      <button class="btn btn-primary" id="s-backup">💾 Hacer copia de seguridad</button>
      <button class="btn" id="s-import">📥 Importar paquete o recuperar una copia</button>
    </div></div>
  <div class="card"><h3>Añadir una carpeta nueva</h3>
    <p class="small">Para fotos y audios que ya tengáis ordenados en una carpeta del ordenador. En el ordenador se crea un archivo «para añadir»; luego se importa en el móvil con «Importar paquete». Solo añade: no cambia nada de lo que ya hay.</p>
    <button class="btn btn-primary btn-block" id="s-addprep">🗂 Crear archivo para añadir (en el ordenador)</button>
    ${lastAdd ? `<button class="btn btn-block" id="s-add-undo" style="margin-top:8px">↩️ Deshacer lo último añadido («${esc(lastAdd.name)}», ${fmtDate(lastAdd.at)})</button>` : ''}</div>
  <div class="card"><h3>Fotos y audios de WhatsApp</h3>
    <p class="small">Añade lo que aún no está en la app desde el chat exportado. Solo añade: no cambia nada de lo que ya tienes.</p>
    <button class="btn btn-primary btn-block" id="s-wa">💬 Importar chat de WhatsApp</button>
    ${lastWa ? `<button class="btn btn-block" id="s-wa-undo" style="margin-top:8px">↩️ Deshacer la última importación (${fmtDate(lastWa.at)})</button>` : ''}</div>
  <div class="card"><h3>Pasar audios a texto</h3>
    <p class="small">Se hace en el propio aparato. La primera vez necesita internet para descargar el motor de texto; después funciona sin conexión.</p>
    <label style="display:flex;gap:10px;align-items:center;min-height:44px"><input type="checkbox" id="s-auto" ${autoText ? 'checked' : ''} style="width:24px;height:24px"> Pasar a texto automáticamente los audios nuevos</label>
    <label class="small" for="s-model">Calidad:</label>
    <select id="s-model" style="width:100%;min-height:44px;border:1px solid var(--line);border-radius:8px;padding:0 8px;background:#fff">
      ${Object.entries(asr.MODELS).map(([k, m]) => `<option value="${k}" ${k === model ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
    </select>
    <p style="margin-top:10px">${st.pending ? plural(st.pending, 'audio pendiente', 'audios pendientes') : 'No hay audios pendientes.'}</p>
    <div id="asr-status" class="small"></div>
    ${st.pending ? `<button class="btn btn-block" id="s-asr">📝 Pasar a texto ahora los pendientes</button>` : ''}
  </div>
  <div class="card"><h3>Preparar paquete (en el ordenador)</h3>
    <p class="small">Crea el archivo para el móvil a partir de la carpeta original de fotos y audios.</p>
    <button class="btn btn-block" id="s-prep">🗂 Preparar paquete desde carpeta</button></div>
  <div class="card"><h3>Información</h3>
    <p>${plural(st.folders, 'carpeta', 'carpetas')} · ${plural(st.photos, 'foto', 'fotos')} · ${plural(st.audios, 'audio', 'audios')}</p>
    ${est ? `<p class="small">Espacio usado por la app: ${fmtSize(est.usage || 0)}</p>` : ''}
    <p class="small">Brigadas Acabados · versión ${VERSION}</p>
    <button class="btn btn-block" id="s-wipe" style="color:var(--danger)">Borrar todo de este aparato…</button></div>`;
  $('#asr-status').innerHTML = asrStatusHtml(asr.status);
  $('#s-backup').onclick = backupFlow;
  $('#s-import').onclick = importFlow;
  $('#s-prep').onclick = () => go({ view: 'prep' });
  $('#s-wa').onclick = () => go({ view: 'wa' });
  $('#s-addprep').onclick = () => go({ view: 'addprep' });
  if ($('#s-add-undo')) $('#s-add-undo').onclick = async () => {
    if (!(await confirmBox('¿Deshacer lo último añadido?', `Se quitará lo que se añadió de «${lastAdd.name}». Lo que había antes NO se toca.`, 'Sí, deshacer', true))) return;
    const r = await data.undoAdd(lastAdd.batch);
    toast(`Quitados ${plural(r.items, 'archivo', 'archivos')}`); render({ view: 'settings' });
  };
  if ($('#s-wa-undo')) $('#s-wa-undo').onclick = async () => {
    if (!(await confirmBox('¿Deshacer la importación?', 'Se quitará lo importado de WhatsApp que siga en «Por clasificar». Lo que ya hayas clasificado y todo lo que había antes NO se toca.', 'Sí, deshacer', true))) return;
    const wa = await import('./waimport.js');
    const r = await wa.undo(lastWa.batch);
    toast(`Quitados ${plural(r.items, 'archivo', 'archivos')}`); render({ view: 'settings' });
  };
  $('#s-auto').onchange = (e) => db.setMeta('autoText', e.target.checked);
  $('#s-model').onchange = (e) => db.setMeta('asrModel', e.target.value);
  if ($('#s-asr')) $('#s-asr').onclick = () => { startAutoText(true); toast('Pasando a texto… puedes seguir usando la app.'); };
  $('#s-wipe').onclick = async () => {
    if (!(await confirmBox('¿Borrar todo?', 'Se borrarán todas las carpetas, fotos, audios y textos de ESTE aparato. Haz antes una copia si la necesitas.', 'Continuar', true))) return;
    const w = await promptBox('Escribe BORRAR para confirmar', '', 'Borrar todo');
    if ((w || '').trim().toUpperCase() !== 'BORRAR') return;
    stopPlayer(true); await db.clearAll(); toast('Todo borrado'); go({ view: 'home' }, true);
  };
}

// ---------------- Importar chat de WhatsApp ----------------
function toLocalInput(ms) {
  const d = new Date(ms || Date.now()); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtDateTime(ms) { return new Date(ms).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
async function renderWa() {
  setBar({ left: `<button class="bar-btn" id="b-back">◀ Volver</button>`, title: `<span class="t">Importar de WhatsApp</span>` });
  $('#b-back').onclick = back;
  const wa = await import('./waimport.js');
  const last = await db.getMeta('lastBackupAt', 0);
  main.innerHTML = `
    <div class="note"><b>Por seguridad</b>, haz antes una copia completa. ${last ? `(Última: ${fmtDate(last)})` : '(Aún no has hecho ninguna.)'}
      <div style="margin-top:8px"><button class="btn" id="wa-backup">💾 Hacer copia ahora</button></div></div>
    <div class="card"><h3>1. Elige el chat exportado</h3>
      <p>Elige el archivo <b>.zip</b> del chat. Si WhatsApp lo guardó como archivos sueltos, elige <b>todos</b> (el .txt y las fotos y audios).</p>
      <p class="small">Esto solo <b>añade</b> cosas nuevas en una carpeta «Por clasificar». No cambia ni borra nada de lo que ya hay en la app.</p>
      <button class="btn btn-primary btn-block" id="wa-pick">💬 Elegir el chat exportado</button></div>
    <div id="wa-body"></div>`;
  $('#wa-backup').onclick = backupFlow;
  $('#wa-pick').onclick = async () => {
    const files = await pickFiles($('#in-wa'));
    if (!files.length) return;
    const body = $('#wa-body');
    body.innerHTML = `<div class="card"><p>Leyendo el chat… (si es muy grande puede tardar un poco)</p></div>`;
    let src;
    try { src = await wa.openSource(files); }
    catch (e) { body.innerHTML = `<div class="card"><p>No se pudo leer: ${esc(e.message === 'NOT_ZIP' ? 'el archivo no es un .zip válido' : e.message)}</p></div>`; return; }
    const cutoff0 = await wa.suggestedCutoff();
    const show = async (cutoff) => {
      body.innerHTML = `<div class="card"><p>Comprobando qué es nuevo…</p></div>`;
      const plan = await wa.analyze(src, cutoff);
      const sk = plan.skipped;
      body.innerHTML = `<div class="card"><h3>2. Esto es lo que se va a añadir</h3>
        <p>Lo último que ya está clasificado en la app es del <b>${cutoff0 ? fmtDateTime(cutoff0) : '—'}</b>. Solo se coge lo enviado <b>después de</b>:</p>
        <input type="datetime-local" id="wa-cut" value="${toLocalInput(cutoff)}" style="width:100%;min-height:48px;border:2px solid var(--line);border-radius:8px;padding:0 10px;font-size:16px">
        <ul>
          <li><b>${plural(plan.photos, 'foto nueva', 'fotos nuevas')}</b> y <b>${plural(plan.audios, 'audio nuevo', 'audios nuevos')}</b>, agrupados en <b>${plural(plan.groups.length, 'nota', 'notas')}</b></li>
          <li class="small">Se ignoran ${plural(sk.old, 'archivo anterior', 'archivos anteriores')} a esa fecha (ya clasificados)</li>
          ${plan.dupes ? `<li class="small">Se ignoran ${plural(plan.dupes, 'archivo que ya está', 'archivos que ya están')} en la app</li>` : ''}
          ${sk.other ? `<li class="small">Se ignoran ${plural(sk.other, 'vídeo, sticker o documento', 'vídeos, stickers o documentos')}</li>` : ''}
        </ul>
        ${!plan.hasChatText ? `<div class="note">No se ha encontrado el texto del chat (.txt): las fechas saldrán solo por día y las notas pueden quedar menos ajustadas. Si puedes, elige también el .txt.</div>` : ''}
        ${plan.groups.length ? `<button class="btn btn-primary btn-block" id="wa-go">📥 Añadir ${plural(plan.groups.length, 'nota', 'notas')} a «Por clasificar»</button>` : `<p class="okline">No hay nada nuevo que añadir.</p>`}
      </div><div id="wa-run"></div>`;
      $('#wa-cut').onchange = (e) => { const t = new Date(e.target.value).getTime(); if (t) show(t); };
      if ($('#wa-go')) $('#wa-go').onclick = async () => {
        $('#wa-go').disabled = true; $('#wa-pick').disabled = true; $('#wa-cut').disabled = true;
        $('#wa-run').innerHTML = `<div class="card"><h3>3. Añadiendo…</h3><p>No cierres la app.</p><div class="progress"><div id="wr-bar"></div></div><div class="small" id="wr-lbl"></div></div>`;
        const r = await wa.run(plan, (d, t, label) => { $('#wr-bar').style.width = Math.round(d / t * 100) + '%'; $('#wr-lbl').textContent = `${d} de ${t} · ${label}`; });
        $('#wa-run').innerHTML = `<div class="card"><h3>4. Listo</h3>
          <p class="okline">✓ ${plural(r.photos, 'foto', 'fotos')} y ${plural(r.audios, 'audio', 'audios')} añadidos en ${plural(r.notes, 'nota', 'notas')} dentro de «Por clasificar».</p>
          ${r.errors.length ? `<div class="errlist">No se pudieron abrir: ${esc(r.errors.join(', '))}</div>` : ''}
          <p class="small">Si algo no te convence, en Ajustes puedes «Deshacer la última importación» (solo quita lo que siga sin clasificar).</p>
          <button class="btn btn-primary btn-block" id="wr-go">📥 Ir a «Por clasificar»</button></div>`;
        $('#wr-go').onclick = async () => {
          const inbox = (await data.listChildren(null)).find(f => f.inbox);
          go({ view: 'folder', id: inbox.id }, true);
        };
      };
    };
    show(cutoff0);
  };
}

// ---------------- Crear archivo «para añadir» (ordenador) ----------------
async function renderAddPrep() {
  setBar({ left: `<button class="bar-btn" id="b-back">◀ Volver</button>`, title: `<span class="t">Añadir carpeta nueva</span>` });
  $('#b-back').onclick = back;
  const prep = await import('./prep.js');
  main.innerHTML = `<div class="card"><h3>1. Elige la carpeta nueva</h3>
    <p>Elige la carpeta donde tu padre ha ordenado las fotos y audios nuevos. La app solo la lee.</p>
    <p class="small">Esto <b>no cambia</b> la app de este ordenador ni la del móvil: solo crea un archivo para luego añadirlo en el móvil.</p>
    ${isMobile ? `<div class="note">Este paso está pensado para hacerse en el ordenador, con Google Chrome.</div>` : ''}
    <button class="btn btn-primary btn-block" id="ap-pick">🗂 Elegir carpeta</button></div><div id="ap-body"></div>`;
  $('#ap-pick').onclick = async () => {
    let src;
    try {
      if (prep.canPickDirectory()) src = await prep.pickWithHandle();
      else { const files = await pickFiles($('#in-folder')); if (!files.length) return; src = prep.fromFileList(files); }
    } catch (e) { if (e.name !== 'AbortError') toast('No se pudo leer la carpeta: ' + e.message); return; }
    const plan = prep.analyze(src);
    const sk = plan.skipped;
    const subdirs = [...new Set([...plan.photos, ...plan.audios, ...plan.zips].map(f => f.rel.split('/')[0]))].filter(d => plan.dirs.includes(d));
    $('#ap-body').innerHTML = `<div class="card"><h3>2. Esto es lo que contiene</h3>
      <p>Carpeta: <b>${esc(plan.rootName)}</b></p>
      <ul><li>${plural(plan.photos.length, 'foto', 'fotos')} y ${plural(plan.audios.length, 'audio', 'audios')}${plan.zips.length ? ` (+ ${plural(plan.zips.length, '.zip de WhatsApp', '.zip de WhatsApp')})` : ''}</li>
      <li class="small">Carpetas de primer nivel: ${esc(subdirs.slice(0, 12).join(', ') || '—')}${subdirs.length > 12 ? '…' : ''}</li></ul>
      <p class="small">No se meten: ${[sk.videos.length ? plural(sk.videos.length, 'vídeo', 'vídeos') : '', sk.twins.length ? plural(sk.twins.length, 'audio repetido (.mp3)', 'audios repetidos (.mp3)') : '', sk.system ? plural(sk.system, 'archivo del sistema', 'archivos del sistema') : '', sk.unknown.length ? plural(sk.unknown.length, 'archivo de otro tipo', 'archivos de otro tipo') : ''].filter(Boolean).join(' · ') || 'nada'}.</p>
      <label style="display:flex;gap:10px;align-items:flex-start;margin:10px 0"><input type="checkbox" id="ap-asr" checked style="width:24px;height:24px;flex:0 0 auto"> <span>Pasar también los audios a texto ahora <span class="small">(recomendado)</span></span></label>
      <button class="btn btn-primary btn-block" id="ap-go">▶ Crear archivo para añadir</button></div><div id="ap-run"></div>`;
    $('#ap-go').onclick = async () => {
      $('#ap-go').disabled = true; $('#ap-pick').disabled = true;
      $('#ap-run').innerHTML = `<div class="card"><h3>3. Preparando…</h3><p>No cierres esta página.</p><div class="progress"><div id="ar-bar"></div></div><div class="small" id="ar-lbl"></div></div>`;
      const offDl = asr.onStatus((st) => { if (st.download) $('#ar-lbl').textContent = `Descargando el motor de texto… ${st.download.pct}%`; });
      const res = await prep.buildAddPackage(plan, { transcribe: $('#ap-asr').checked, onProgress: (d, t, label) => { $('#ar-bar').style.width = Math.round(d / t * 100) + '%'; $('#ar-lbl').textContent = `${d} de ${t} · ${label}`; } });
      offDl();
      const r = res.report;
      const d = new Date();
      const fname = `Brigadas-Acabados-anadir-${plan.rootName.replace(/[^\w\-]+/g, '_')}-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.zip`;
      $('#ap-run').innerHTML = `<div class="card"><h3>4. Listo</h3>
        <p class="okline">✓ ${plural(r.photosOk, 'foto', 'fotos')} y ${plural(r.audiosOk, 'audio', 'audios')} comprobados${r.texts ? `, ${plural(r.texts, 'texto', 'textos')} hechos` : ''}.</p>
        ${r.textError ? `<div class="note">No se pudieron pasar a texto todos los audios (${esc(r.textError)}). Los que falten se pueden pasar después en el móvil desde Ajustes.</div>` : ''}
        ${r.errors.length ? `<p><b>${plural(r.errors.length, 'archivo no se pudo abrir', 'archivos no se pudieron abrir')}:</b></p><div class="errlist">${r.errors.map(e => `${esc(e.rel)} — ${esc(e.why)}`).join('<br>')}</div>` : `<p class="okline">✓ Todo se abre correctamente.</p>`}
        <p>Descarga el archivo y pásalo al móvil (a Descargas). En el móvil: Ajustes → «Importar paquete o recuperar una copia». Antes de añadir, te enseñará exactamente qué va a hacer.</p>
        <button class="btn btn-primary btn-block" id="ar-dl">⬇️ Descargar archivo para añadir (${fmtSize(res.blob.size)})</button></div>`;
      $('#ar-dl').onclick = () => downloadBlob(res.blob, fname);
    };
  };
}

// ---------------- Preparar paquete (ordenador) ----------------
async function renderPrep() {
  setBar({ left: `<button class="bar-btn" id="b-back">◀ Volver</button>`, title: `<span class="t">Preparar paquete</span>` });
  $('#b-back').onclick = back;
  const prep = await import('./prep.js');
  const has = await db.count('folders');
  main.innerHTML = `<div class="card"><h3>1. Elige la carpeta</h3>
    <p>Elige la carpeta principal <b>«audios y fotos curro»</b>. La app solo la lee: no cambia nada de tu ordenador.</p>
    ${isMobile ? `<div class="note">Este paso está pensado para hacerse en el ordenador, con Google Chrome.</div>` : ''}
    ${has ? `<div class="note">Al preparar el paquete se sustituirá lo que haya ahora en la app de <b>este aparato</b>.</div>` : ''}
    <button class="btn btn-primary btn-block" id="p-pick">🗂 Elegir carpeta</button></div>
    <div id="p-body"></div>`;
  $('#p-pick').onclick = async () => {
    let src;
    try {
      if (prep.canPickDirectory()) src = await prep.pickWithHandle();
      else { const files = await pickFiles($('#in-folder')); if (!files.length) return; src = prep.fromFileList(files); }
    } catch (e) { if (e.name !== 'AbortError') toast('No se pudo leer la carpeta: ' + e.message); return; }
    showPlan(prep, src);
  };
}
function showPlan(prep, src) {
  const plan = prep.analyze(src);
  const sk = plan.skipped;
  $('#p-body').innerHTML = `<div class="card"><h3>2. Esto es lo que se va a meter</h3>
    <p>Carpeta: <b>${esc(plan.rootName)}</b></p>
    <ul>
      <li>${plural(plan.dirs.length, 'carpeta', 'carpetas')} (con la misma estructura)</li>
      <li>${plural(plan.photos.length, 'foto', 'fotos')}</li>
      <li>${plural(plan.audios.length, 'audio', 'audios')}</li>
      ${plan.zips.length ? `<li>${plural(plan.zips.length, 'archivo .zip', 'archivos .zip')} de WhatsApp: se saca su contenido a su carpeta</li>` : ''}
    </ul>
    <p class="small">No se meten: ${[
      sk.copies ? `${sk.copies} archivos de las copias repetidas de «solo fotos del móvil…» (se queda la de la carpeta principal)` : '',
      sk.videos.length ? `${plural(sk.videos.length, 'vídeo', 'vídeos')}` : '',
      sk.twins.length ? `${plural(sk.twins.length, 'audio repetido (.mp3)', 'audios repetidos (.mp3)')}` : '',
      sk.system ? `${plural(sk.system, 'archivo del sistema', 'archivos del sistema')}` : '',
      sk.unknown.length ? `${plural(sk.unknown.length, 'archivo de otro tipo', 'archivos de otro tipo')}: ${esc(sk.unknown.slice(0, 5).join(', '))}` : '',
    ].filter(Boolean).join(' · ') || 'nada'}.</p>
    <label style="display:flex;gap:10px;align-items:flex-start;margin:10px 0"><input type="checkbox" id="p-asr" checked style="width:24px;height:24px;flex:0 0 auto"> <span>Pasar también los audios a texto ahora <span class="small">(recomendado: en el ordenador va mucho más rápido que en el móvil; puede tardar un rato)</span></span></label>
    <button class="btn btn-primary btn-block" id="p-go">▶ Empezar</button></div>
    <div id="p-run"></div>`;
  $('#p-go').onclick = async () => {
    $('#p-go').disabled = true; $('#p-pick').disabled = true;
    const withAsr = $('#p-asr').checked;
    stopPlayer(true);
    $('#p-run').innerHTML = `<div class="card"><h3>3. Preparando…</h3><p id="r-step">Comprobando y aligerando fotos y audios. No cierres esta página.</p><div class="progress"><div id="r-bar"></div></div><div class="small" id="r-lbl"></div></div>`;
    const report = await prep.run(plan, (d, t, label) => {
      $('#r-bar').style.width = Math.round(d / t * 100) + '%';
      $('#r-lbl').textContent = `${d} de ${t} · ${label}`;
    });
    await db.setMeta('startedEmpty', false);
    let asrNote = '';
    if (withAsr && report.audiosOk) {
      $('#r-step').textContent = 'Pasando los audios a texto. La primera vez descarga el motor (unos cientos de MB).';
      $('#r-bar').style.width = '0%';
      const off = asr.onStatus((s) => {
        if (s.download) { $('#r-lbl').textContent = `Descargando el motor de texto… ${s.download.pct}%`; return; }
        if (s.total) { $('#r-bar').style.width = Math.round(s.done / s.total * 100) + '%'; $('#r-lbl').textContent = `${s.done} de ${s.total} audios`; }
      });
      await asr.runQueue();
      off();
      const pend = (await asr.pendingList()).length;
      asrNote = pend ? `<div class="note">Quedan ${plural(pend, 'audio', 'audios')} sin pasar a texto (${esc(asr.status.message || 'se puede repetir más tarde desde Ajustes')}). El paquete sirve igual: se pasarán a texto después.</div>`
        : `<p class="okline">✓ Todos los audios pasados a texto.</p>`;
    }
    $('#p-run').innerHTML = `<div class="card"><h3>4. Listo</h3>
      <p class="okline">✓ ${plural(report.folders, 'carpeta', 'carpetas')}, ${plural(report.photosOk, 'foto', 'fotos')} y ${plural(report.audiosOk, 'audio', 'audios')} comprobados y guardados.</p>
      ${report.fromZips ? `<p>Sacados de los .zip: ${plural(report.fromZips, 'archivo nuevo', 'archivos nuevos')}${report.zipDuplicates ? ` (${report.zipDuplicates} ya estaban y no se repiten)` : ''}.</p>` : ''}
      ${report.errors.length ? `<p><b>${plural(report.errors.length, 'archivo no se pudo abrir', 'archivos no se pudieron abrir')}:</b></p><div class="errlist">${report.errors.map(e => `${esc(e.rel)} — ${esc(e.why)}`).join('<br>')}</div>` : `<p class="okline">✓ Todas las fotos y audios se abren correctamente.</p>`}
      ${asrNote}
      <p>Ahora descarga el paquete y pásalo al móvil de tu padre (por cable, a la carpeta Descargas). En el móvil: abrir la app → «Importar mis máquinas».</p>
      <button class="btn btn-primary btn-block" id="r-dl">⬇️ Descargar paquete para el móvil</button>
      <button class="btn btn-block" id="r-see" style="margin-top:8px">Ver cómo ha quedado en este ordenador</button></div>`;
    $('#r-see').onclick = () => go({ view: 'home' });
    $('#r-dl').onclick = async () => {
      const pb = progressBox('Creando el paquete…');
      try {
        const res = await data.exportBackup({ onProgress: (d, t) => pb.set(d, t) });
        pb.close();
        const d = new Date();
        downloadBlob(res.blob, `Brigadas-Acabados-paquete-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.zip`);
        toast(`Paquete creado (${fmtSize(res.blob.size)})`);
      } catch (e) { pb.close(); toast('No se pudo crear el paquete: ' + e.message); }
    };
  };
}

// ---------------- Arranque ----------------
async function start() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      reg.update().catch(() => {});
      if (reg.waiting && navigator.serviceWorker.controller) toast('Hay una versión nueva de la app', { label: 'Actualizar', onClick: () => reg.waiting.postMessage('skipWaiting') });
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw && nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('Hay una versión nueva de la app', { label: 'Actualizar', onClick: () => nw.postMessage('skipWaiting') });
        });
      });
    }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  }
  const s = stateFromHash();
  history.replaceState(s, '', hashFor(s));
  await render(s);
  setTimeout(() => startAutoText(), 2500);
}
start();
