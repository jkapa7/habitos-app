// Esta aplicación no contiene nombres, metas ni límites: toda la configuración
// se descarga del backend con el PIN y se guarda solo en el teléfono.

const STORAGE_CFG = 'habitos_cfg_v1';
const STORAGE_QUEUE = 'habitos_queue_v1';
const STORAGE_CACHE = 'habitos_cache_v2';
const STORAGE_LAYOUT = 'habitos_layout_v2';
const SVG_NS = 'http://www.w3.org/2000/svg';

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJSON(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

function getBogotaParts(date = new Date()) {
  const fecha = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
  const hora = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(date);
  return { fecha, hora, anio: Number(fecha.slice(0, 4)) };
}

function makeId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

let HABITS = loadJSON(STORAGE_LAYOUT, []);

const state = {
  cfg: loadJSON(STORAGE_CFG, { gasUrl: '', pin: '' }),
  queue: loadJSON(STORAGE_QUEUE, []),
  data: loadJSON(STORAGE_CACHE, { yearCounts: {}, subtypeCounts: {} }),
  isFlushing: false,
  toastTimer: null,
  lastAction: null,
  sheet: null // { habit, mode }
};

const $ = (id) => document.getElementById(id);
const els = {
  grid: $('grid'),
  yearLabel: $('yearLabel'),
  statusDot: $('statusDot'),
  settingsBtn: $('settingsBtn'),
  sheetBackdrop: $('sheetBackdrop'),
  sheetIcon: $('sheetIcon'),
  sheetTitle: $('sheetTitle'),
  sheetRows: $('sheetRows'),
  sheetHint: $('sheetHint'),
  sheetClose: $('sheetClose'),
  settingsBackdrop: $('settingsBackdrop'),
  settingsClose: $('settingsClose'),
  settingsForm: $('settingsForm'),
  gasUrlInput: $('gasUrlInput'),
  pinInput: $('pinInput'),
  toast: $('toast'),
  toastText: $('toastText'),
  toastUndoBtn: $('toastUndoBtn')
};

function currentYear() {
  return getBogotaParts().anio;
}

function setDot(status) {
  els.statusDot.className = 'dot' + (status ? ' ' + status : '');
}

function yearValue(map) {
  const v = map && map[String(currentYear())];
  return Number(v || 0);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconSvg(path, color, size) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', path || '');
  p.setAttribute('stroke', color || '#ffffff');
  p.setAttribute('stroke-width', '1.6');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  p.setAttribute('fill', 'none');
  svg.appendChild(p);
  return svg;
}

// ---------- Conteos ----------

// Cuenta de un par (habito, subtipo). Sin subtipo se usa el total del hábito.
function pairCount(p) {
  const sc = state.data.subtypeCounts || {};
  const yc = state.data.yearCounts || {};
  if (p.s) return Number((sc[p.h] || {})[p.s] || 0);
  return Number(yc[p.h] || 0);
}

function typeCount(t) {
  return (t.read || []).reduce((a, p) => a + pairCount(p), 0);
}

function habitTotal(h) {
  if (Array.isArray(h.types)) {
    return h.types.filter((t) => t.total !== false).reduce((a, t) => a + typeCount(t), 0);
  }
  return pairCount({ h: h.id, s: '' });
}

function limitColor(n, limit) {
  if (n >= limit * 0.85) return 'red';
  if (n > limit * 0.5) return 'yellow';
  return 'green';
}

function applyDelta(habito, subtipo, delta) {
  if (!state.data.yearCounts) state.data.yearCounts = {};
  if (!state.data.subtypeCounts) state.data.subtypeCounts = {};
  const yc = state.data.yearCounts;
  yc[habito] = Math.max(0, Number(yc[habito] || 0) + delta);
  if (subtipo) {
    if (!state.data.subtypeCounts[habito]) state.data.subtypeCounts[habito] = {};
    const sc = state.data.subtypeCounts[habito];
    sc[subtipo] = Math.max(0, Number(sc[subtipo] || 0) + delta);
  }
}

// ---------- Pantalla principal ----------

function renderGrid() {
  els.yearLabel.textContent = String(currentYear());
  els.grid.textContent = '';

  if (!HABITS.length) {
    els.grid.appendChild(el('div', 'empty-hint', 'Toca ⚙ y conecta tu URL y PIN'));
    return;
  }

  els.grid.style.gridTemplateRows = 'repeat(' + Math.ceil(HABITS.length / 3) + ', minmax(0, 1fr))';

  HABITS.forEach((h, idx) => {
    const goal = yearValue(h.goals);
    const total = habitTotal(h);
    const hasTypes = Array.isArray(h.types) && h.types.length > 0;

    const tile = el('button', 'tile');
    tile.type = 'button';
    tile.setAttribute('aria-label',
      h.label + (goal ? ', ' + total + ' de ' + goal : '') + (hasTypes ? ', abrir tipos' : ', sumar 1'));
    if (window.matchMedia('(hover: hover)').matches) {
      tile.title = hasTypes ? 'Clic: abrir tipos · Clic derecho: quitar 1' : 'Clic: +1 · Clic derecho o mantener: -1';
    }
    const head = el('span', 'tile-head');
    head.appendChild(iconSvg(h.icon, h.color, 34));
    if (idx < 9) head.appendChild(el('span', 'tile-key', String(idx + 1)));
    tile.appendChild(head);

    const text = el('span', 'tile-text');
    if (goal) {
      const num = el('span', 'tile-num');
      num.appendChild(el('span', 'tile-count', String(total)));
      num.appendChild(el('span', 'tile-goal', 'de ' + goal));
      text.appendChild(num);
    }
    text.appendChild(el('span', 'tile-name', h.label));
    tile.appendChild(text);

    // Toque = +1 | Mantener ~0.5 s o clic derecho = quitar 1
    let pressTimer = null;
    let longPressed = false;
    tile.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        if (hasTypes) openSheet(h, 'undo');
        else handleUndo(h, null, '');
      }, 550);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      tile.addEventListener(ev, () => clearTimeout(pressTimer));
    });
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      clearTimeout(pressTimer);
      if (hasTypes) openSheet(h, 'undo');
      else handleUndo(h, null, '');
    });
    tile.addEventListener('click', () => {
      if (longPressed) return;
      if (hasTypes) openSheet(h, 'add');
      else logEntry(h, null);
    });

    els.grid.appendChild(tile);
  });
}

// ---------- Hoja de tipos ----------

let sheetOpenedAt = 0;

function openSheet(habit, mode) {
  state.sheet = { habit, mode };
  renderSheet();
  sheetOpenedAt = Date.now();
  els.sheetBackdrop.classList.remove('hidden');
}

function closeSheet() {
  state.sheet = null;
  els.sheetBackdrop.classList.add('hidden');
}

function renderSheet() {
  if (!state.sheet) return;
  const { habit, mode } = state.sheet;
  const year = String(currentYear());

  const isDesktop = window.matchMedia('(hover: hover)').matches;
  els.sheetTitle.textContent = mode === 'undo' ? 'Quitar 1 · ' + habit.label : habit.label;
  els.sheetIcon.setAttribute('d', habit.icon || '');
  els.sheetIcon.setAttribute('stroke', habit.color || '#ffffff');
  els.sheetHint.textContent = mode === 'undo'
    ? (isDesktop ? 'Clic para quitar 1' : 'Toca un tipo para quitar 1')
    : (isDesktop ? 'Clic para sumar 1 · Clic derecho para quitar 1' : 'Toca un tipo para sumar 1');
  els.sheetRows.textContent = '';

  let lastGroup = null;
  habit.types.forEach((t, idx) => {
    if (t.grp && t.grp !== lastGroup) {
      els.sheetRows.appendChild(el('span', 'group', t.grp));
      lastGroup = t.grp;
    }
    const n = typeCount(t);
    const limit = Number((t.limits || {})[year] || 0);
    const goal = Number((t.goals || {})[year] || 0);
    const cap = limit || goal;

    const row = el('button', 'row');
    row.type = 'button';
    row.setAttribute('aria-label', t.n + ', ' + n + (cap ? ' de ' + cap : '') + (mode === 'undo' ? ', quitar 1' : ', sumar 1'));
    const rowLeft = el('span', 'row-name');
    if (idx < 9) {
      rowLeft.appendChild(el('span', 'row-key', String(idx + 1)));
      rowLeft.appendChild(document.createTextNode(' '));
    }
    rowLeft.appendChild(document.createTextNode(t.n));
    row.appendChild(rowLeft);

    const val = el('span', 'row-val');
    const count = el('span', 'row-count' + (limit ? ' ' + limitColor(n, limit) : ''), String(n));
    val.appendChild(count);
    if (cap) val.appendChild(el('span', 'row-goal', '/ ' + cap));
    row.appendChild(val);

    row.addEventListener('click', () => {
      // Ignora el segundo toque de un doble toque que caería sobre la hoja recién abierta
      if (Date.now() - sheetOpenedAt < 400) return;
      closeSheet();
      if (mode === 'undo') handleUndo(habit, t, '');
      else logEntry(habit, t);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      closeSheet();
      handleUndo(habit, t, '');
    });
    els.sheetRows.appendChild(row);
  });
}

// ---------- Avisos ----------

function showToast(text, canUndo) {
  els.toastText.textContent = text;
  els.toastUndoBtn.classList.toggle('hidden', !canUndo);
  els.toast.classList.remove('hidden');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 4500);
}

// ---------- Registrar y deshacer ----------

const lastLogAt = {};

async function logEntry(habit, type) {
  const w = type ? type.write : { h: habit.id, s: '' };
  // Anti doble toque: ignora el mismo botón/tipo si se repite en menos de 0.8 s
  const guardKey = w.h + '|' + (w.s || '');
  const nowMs = Date.now();
  if (nowMs - (lastLogAt[guardKey] || 0) < 800) return;
  lastLogAt[guardKey] = nowMs;

  const parts = getBogotaParts();
  const entry = {
    action: 'log',
    id: makeId(),
    timestamp: new Date().toISOString(),
    fecha: parts.fecha,
    hora: parts.hora,
    anio: parts.anio,
    habito: w.h,
    subtipo: w.s || '',
    cantidad: 1
  };

  if (parts.anio === currentYear()) applyDelta(w.h, w.s || '', 1);
  saveJSON(STORAGE_CACHE, state.data);

  state.lastAction = { habit, type, entry };
  renderGrid();
  showToast(type ? habit.label + ' · ' + type.n + ' +1' : habit.label + ' +1', true);

  await sendOrQueue(entry);
}

// Pares candidatos para quitar, empezando por el de escritura.
function undoCandidates(habit, type) {
  if (!type) return [{ h: habit.id, s: '' }];
  const out = [{ h: type.write.h, s: type.write.s || '' }];
  (type.read || []).forEach((p) => {
    if (!out.some((o) => o.h === p.h && (o.s || '') === (p.s || ''))) out.push({ h: p.h, s: p.s || '' });
  });
  return out;
}

async function handleUndo(habit, type, specificId) {
  const candidates = undoCandidates(habit, type);
  const chosen = candidates.find((p) => pairCount(p) > 0);
  if (!chosen && !specificId) {
    showToast('Nada para quitar en ' + habit.label, false);
    return;
  }
  const pair = chosen || candidates[0];

  applyDelta(pair.h, pair.s, -1);
  saveJSON(STORAGE_CACHE, state.data);
  renderGrid();

  // Si el registro todavía estaba en la cola local, basta con sacarlo de ahí
  let idx = -1;
  for (let i = state.queue.length - 1; i >= 0; i--) {
    const q = state.queue[i];
    if (q.action !== 'log') continue;
    const ok = specificId
      ? q.id === specificId
      : candidates.some((p) => q.habito === p.h && (q.subtipo || '') === (p.s || ''));
    if (ok) { idx = i; break; }
  }
  if (idx !== -1) {
    state.queue.splice(idx, 1);
    saveJSON(STORAGE_QUEUE, state.queue);
    showToast('Quitado en ' + habit.label, false);
    return;
  }

  const sameHabito = candidates.filter((p) => p.h === pair.h && p.s).map((p) => p.s);
  const payload = {
    action: 'undo',
    id: specificId || '',
    habito: pair.h,
    subtipo: specificId ? '' : (sameHabito.length > 1 ? '' : pair.s),
    subtipos: specificId ? [] : (sameHabito.length > 1 ? sameHabito : []),
    fecha: ''
  };
  showToast(type ? '-1 ' + habit.label + ' · ' + type.n : '-1 ' + habit.label, false);
  await sendOrQueue(payload);
}

// ---------- Envío y sincronización ----------

async function sendOrQueue(payload) {
  state.queue.push(payload);
  saveJSON(STORAGE_QUEUE, state.queue);
  if (!state.cfg.gasUrl) {
    setDot('err');
    return;
  }
  await flushQueue();
}

async function postToGas(payload) {
  const res = await fetch(state.cfg.gasUrl, {
    method: 'POST',
    keepalive: true,
    body: JSON.stringify({ ...payload, token: state.cfg.pin || '' })
  });
  return res.json();
}

async function flushQueue() {
  if (!state.cfg.gasUrl || state.queue.length === 0 || state.isFlushing) return;
  state.isFlushing = true;
  try {
    while (state.queue.length > 0) {
      const res = await postToGas(state.queue[0]);
      if (!res.ok) throw new Error(res.error || 'Error');
      state.queue.shift();
      saveJSON(STORAGE_QUEUE, state.queue);
    }
    setDot('ok');
  } catch {
    setDot('err');
  } finally {
    state.isFlushing = false;
  }
}

async function syncFromServer() {
  if (!state.cfg.gasUrl) {
    setDot('err');
    return;
  }
  try {
    await flushQueue();

    const parts = getBogotaParts();
    const data = await postToGas({ action: 'sync', year: parts.anio, today: parts.fecha });
    if (!data.ok) throw new Error(data.error || 'Error');

    if (Array.isArray(data.config) && data.config.length) {
      HABITS = data.config;
      saveJSON(STORAGE_LAYOUT, HABITS);
    }

    const yearCounts = { ...(data.yearCounts || {}) };
    const subtypeCounts = JSON.parse(JSON.stringify(data.subtypeCounts || {}));

    // Lo que siga pendiente en la cola se refleja sobre la lectura del servidor
    for (const q of state.queue) {
      if (q.action === 'log') {
        if (Number(q.anio) === parts.anio) {
          yearCounts[q.habito] = Number(yearCounts[q.habito] || 0) + 1;
          if (q.subtipo) {
            if (!subtypeCounts[q.habito]) subtypeCounts[q.habito] = {};
            subtypeCounts[q.habito][q.subtipo] = Number(subtypeCounts[q.habito][q.subtipo] || 0) + 1;
          }
        }
      } else if (q.action === 'undo') {
        yearCounts[q.habito] = Math.max(0, Number(yearCounts[q.habito] || 0) - 1);
        const subs = q.subtipo ? [q.subtipo] : (q.subtipos || []);
        const map = subtypeCounts[q.habito];
        if (map) {
          const s = subs.find((x) => Number(map[x] || 0) > 0);
          if (s) map[s] = Math.max(0, Number(map[s] || 0) - 1);
        }
      }
    }

    state.data = { yearCounts, subtypeCounts };
    saveJSON(STORAGE_CACHE, state.data);
    renderGrid();
    if (state.sheet) renderSheet();
    setDot(state.queue.length === 0 ? 'ok' : 'err');
  } catch {
    setDot('err');
  }
}

// ---------- Eventos ----------

els.settingsBtn.addEventListener('click', () => {
  els.gasUrlInput.value = state.cfg.gasUrl || '';
  els.pinInput.value = state.cfg.pin || '';
  els.settingsBackdrop.classList.remove('hidden');
});
els.settingsClose.addEventListener('click', () => els.settingsBackdrop.classList.add('hidden'));
els.settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === els.settingsBackdrop) els.settingsBackdrop.classList.add('hidden');
});
els.sheetClose.addEventListener('click', closeSheet);
els.sheetBackdrop.addEventListener('click', (e) => {
  if (e.target === els.sheetBackdrop) closeSheet();
});

els.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  state.cfg = { gasUrl: els.gasUrlInput.value.trim(), pin: els.pinInput.value.trim() };
  saveJSON(STORAGE_CFG, state.cfg);
  els.settingsBackdrop.classList.add('hidden');
  await syncFromServer();
});

els.toastUndoBtn.addEventListener('click', () => {
  if (!state.lastAction) return;
  const { habit, type, entry } = state.lastAction;
  state.lastAction = null;
  els.toast.classList.add('hidden');
  handleUndo(habit, type, entry.id);
});

window.addEventListener('online', syncFromServer);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.cfg.gasUrl) syncFromServer();
});

document.addEventListener('keydown', (e) => {
  if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
    if (e.key === 'Escape') els.settingsBackdrop.classList.add('hidden');
    return;
  }
  if (e.key === 'Escape') {
    if (!els.settingsBackdrop.classList.contains('hidden')) els.settingsBackdrop.classList.add('hidden');
    else if (state.sheet) closeSheet();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    if (state.lastAction) {
      e.preventDefault();
      els.toastUndoBtn.click();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === 'r' && state.cfg.gasUrl) {
    syncFromServer();
    return;
  }
  const num = Number(e.key);
  if (num >= 1 && num <= 9) {
    if (state.sheet) {
      const t = state.sheet.habit.types && state.sheet.habit.types[num - 1];
      if (!t) return;
      const { habit, mode } = state.sheet;
      closeSheet();
      if (mode === 'undo') handleUndo(habit, t, '');
      else logEntry(habit, t);
    } else if (els.settingsBackdrop.classList.contains('hidden')) {
      const h = HABITS[num - 1];
      if (!h) return;
      if (Array.isArray(h.types) && h.types.length > 0) openSheet(h, 'add');
      else logEntry(h, null);
    }
  }
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

renderGrid();
if (state.cfg.gasUrl) syncFromServer();
else setDot('err');
