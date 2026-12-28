// Esta aplicación no contiene nombres, metas ni límites: toda la configuración
// se descarga del backend con el PIN y se guarda solo en el teléfono.

const STORAGE_CFG = 'habitos_cfg_v1';
const STORAGE_QUEUE = 'habitos_queue_v1';
const STORAGE_CACHE = 'habitos_cache_v2';
const STORAGE_LAYOUT = 'habitos_layout_v2';
const STORAGE_GUIDE = 'habitos_guide_v1';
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
  data: loadJSON(STORAGE_CACHE, {
    today: '',
    todayCounts: {},
    todaySubtypeCounts: {},
    yearCounts: {},
    subtypeCounts: {},
    yearDates: null
  }),
  isFlushing: false,
  toastTimer: null,
  lastAction: null,
  sheet: null // { habit, mode }
};

const $ = (id) => document.getElementById(id);
const els = {
  grid: $('grid'),
  yearBtn: $('yearBtn'),
  periodText: $('periodText'),
  statusBtn: $('statusBtn'),
  statusText: $('statusText'),
  statusDot: $('statusDot'),
  settingsBtn: $('settingsBtn'),
  sheetBackdrop: $('sheetBackdrop'),
  sheetIcon: $('sheetIcon'),
  sheetTitle: $('sheetTitle'),
  sheetTotal: $('sheetTotal'),
  sheetRows: $('sheetRows'),
  sheetDocBtn: $('sheetDocBtn'),
  sheetClose: $('sheetClose'),
  settingsBackdrop: $('settingsBackdrop'),
  settingsClose: $('settingsClose'),
  settingsForm: $('settingsForm'),
  gasUrlInput: $('gasUrlInput'),
  pinInput: $('pinInput'),
  settingsStatus: $('settingsStatus'),
  settingsSubmit: $('settingsSubmit'),
  toast: $('toast'),
  toastText: $('toastText'),
  toastUndoBtn: $('toastUndoBtn')
};

function currentYear() {
  return getBogotaParts().anio;
}

// ---------- Estado de la conexión ----------

const ERRORS = {
  config: 'Conectar',
  red: 'Sin conexión',
  pin: 'PIN incorrecto',
  bloqueo: 'Bloqueado 15 min',
  servidor: 'Error del servidor'
};

// Versiones que caben en un renglón del encabezado
const SHORT_ERRORS = { bloqueo: 'Bloqueado', servidor: 'Error' };

function pendingText() {
  const n = state.queue.length;
  return n ? n + (n === 1 ? ' pendiente' : ' pendientes') : '';
}

// `error` es una clave de ERRORS, o '' si todo está guardado en la hoja.
function setStatus(error) {
  const pending = error ? pendingText() : '';
  const temporary = error === 'red' || error === 'servidor';
  els.statusBtn.classList.toggle('hidden', !error); // si todo está guardado, no se muestra nada
  els.statusDot.className = 'dot err';
  els.statusText.textContent = error ? (temporary && pending ? pending : (SHORT_ERRORS[error] || ERRORS[error])) : '';
  const full = error ? ERRORS[error] + (pending ? ' · ' + pending : '') : 'Todo guardado';
  els.statusBtn.setAttribute('aria-label', full + '. Abrir conexión');
  if (!els.settingsForm.dataset.busy) showSettingsStatus(full, Boolean(error));
}

function showSettingsStatus(text, isError) {
  els.settingsStatus.textContent = text;
  els.settingsStatus.classList.toggle('err', isError);
}

function errorKind(err) {
  return (err && err.kind) || 'servidor';
}

function appError(kind) {
  return Object.assign(new Error(ERRORS[kind]), { kind });
}

function yearValue(map) {
  const v = map && map[String(currentYear())];
  return Number(v || 0);
}

// ---------- Trimestres ----------

// Desde 2027 cada meta o tope del año se cumple por trimestre y los conteos vuelven a empezar.
const QUARTERS_FROM = 2027;
const QUARTER_NAMES = ['Enero a marzo', 'Abril a junio', 'Julio a septiembre', 'Octubre a diciembre'];
let wholeYear = false; // solo mientras se calcula el total del año

function hasQuarters(fecha) {
  return Number(fecha.slice(0, 4)) >= QUARTERS_FROM;
}

function quarterIndex(fecha) {
  return Math.floor((Number(fecha.slice(5, 7)) - 1) / 3);
}

// Primer día del periodo en curso: el trimestre o, antes de 2027, el año.
function periodStart(fecha) {
  const month = hasQuarters(fecha) ? quarterIndex(fecha) * 3 + 1 : 1;
  return fecha.slice(0, 4) + '-' + String(month).padStart(2, '0') + '-01';
}

// Semanas de lunes a domingo. Solo cuentan las completas: los días sueltos del comienzo
// son parte de la primera y los del final, de la última. En 2027 son 12 por trimestre.
function quarterWeek(fecha) {
  const DAY = 86400000;
  const start = Date.parse(periodStart(fecha));
  const end = Date.UTC(Number(fecha.slice(0, 4)), quarterIndex(fecha) * 3 + 3, 1);
  const monday = start + ((8 - new Date(start).getUTCDay()) % 7) * DAY;
  const total = Math.floor((end - monday) / (7 * DAY));
  const week = Math.floor((Date.parse(fecha) - monday) / (7 * DAY)) + 1;
  return { week: Math.min(total, Math.max(1, week)), total };
}

function inYear(fn) {
  wholeYear = true;
  try { return fn(); } finally { wholeYear = false; }
}

// Meta o tope del periodo. Lo que no divide exacto entre 4 se redondea hacia arriba.
function goalValue(map) {
  const v = yearValue(map);
  return wholeYear || !hasQuarters(getBogotaParts().fecha) ? v : Math.ceil(v / 4);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconSvg(path, color, size, strokeWidth) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', path || '');
  p.setAttribute('stroke', color || '#ffffff');
  p.setAttribute('stroke-width', strokeWidth || '1.6');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  p.setAttribute('fill', 'none');
  svg.appendChild(p);
  return svg;
}

function docLink(url, label) {
  const a = el('a', 'row-doc-btn');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.setAttribute('aria-label', 'Ver plan de ' + label);
  a.title = 'Ver plan de ' + label;
  a.appendChild(iconSvg('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M9 13h6 M9 17h4', '#8e8e93', 18, '2'));
  return a;
}

// ---------- Conteos ----------

// Al cambiar el día se borran los conteos de hoy; al cambiar el año, también los del año.
// Al cambiar el trimestre, lo que iba del año pasa a `before` y se descuenta.
function ensurePeriod() {
  const todayStr = getBogotaParts().fecha;
  if (state.data.today !== todayStr) {
    if (String(state.data.today || '').slice(0, 4) !== todayStr.slice(0, 4)) {
      state.data.yearCounts = {};
      state.data.subtypeCounts = {};
      state.data.yearDates = {};
      state.data.before = {};
    } else if (periodStart(state.data.today) !== periodStart(todayStr)) {
      state.data.before = JSON.parse(JSON.stringify({
        yearCounts: state.data.yearCounts || {},
        subtypeCounts: state.data.subtypeCounts || {}
      }));
    }
    state.data.today = todayStr;
    state.data.todayCounts = {};
    state.data.todaySubtypeCounts = {};
  }
}

// Cuenta de un par (habito, subtipo). Sin subtipo se usa el total del hábito.
function countIn(data, p) {
  const sc = (data && data.subtypeCounts) || {};
  const yc = (data && data.yearCounts) || {};
  if (p.s) return Number((sc[p.h] || {})[p.s] || 0);
  return Number(yc[p.h] || 0);
}

function yearPairCount(p) {
  return countIn(state.data, p);
}

// Lo del trimestre: el año menos lo anterior al trimestre.
function pairCount(p) {
  return wholeYear ? yearPairCount(p) : Math.max(0, yearPairCount(p) - countIn(state.data.before, p));
}

function todayPairCount(p) {
  const todayStr = getBogotaParts().fecha;
  if (state.data.today !== todayStr) return 0;
  const tsc = state.data.todaySubtypeCounts || {};
  const tc = state.data.todayCounts || {};
  if (p.s) return Number((tsc[p.h] || {})[p.s] || 0);
  return Number(tc[p.h] || 0);
}

function collectReadPairs(t) {
  const pairs = [];
  const seen = new Set();
  function add(p) {
    if (!p || !p.h) return;
    const key = p.h + '|' + (p.s || '');
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push({ h: p.h, s: p.s || '' });
    }
  }
  function walk(node) {
    (node.read || []).forEach(add);
    if (Array.isArray(node.children)) node.children.forEach(walk);
  }
  walk(t);
  return pairs;
}

function distinctDaysCount(t) {
  const yd = state.data.yearDates;
  if (!yd) return null;
  const pairs = collectReadPairs(t);
  const from = wholeYear ? '' : periodStart(getBogotaParts().fecha);
  const dates = new Set();
  pairs.forEach((p) => {
    const byDate = yd[p.h];
    if (!byDate) return;
    Object.keys(byDate).forEach((fecha) => {
      const bySub = byDate[fecha];
      if (!bySub || fecha < from) return;
      if (p.s) {
        if (Number(bySub[p.s] || 0) > 0) dates.add(fecha);
      } else if (Object.keys(bySub).some((s) => Number(bySub[s] || 0) > 0)) {
        dates.add(fecha);
      }
    });
  });
  return dates.size;
}

function countByDayHabitIds() {
  const ids = new Set();
  function scan(items) {
    items.forEach((t) => {
      if (t.countByDay) collectReadPairs(t).forEach((p) => ids.add(p.h));
      if (Array.isArray(t.children)) scan(t.children);
    });
  }
  HABITS.forEach((h) => {
    if (h.countByDay) ids.add(h.id);
    if (Array.isArray(h.types)) scan(h.types);
  });
  return ids;
}

function typeCount(t) {
  // Cada dos mitades son una sesión; `w` dice cuántas mitades vale una actividad. Los registros sin subtipo, de antes, no cuentan.
  if (t.halves) return Math.floor(t.children.reduce((a, c) => a + typeCount(c) * (c.w || 1), 0) / 2);
  // Una sesión de videos cuenta cuando todos los suyos están marcados, en el periodo en que se terminó.
  if (t.videos) {
    return yearSessions(t).filter((s) => sessionSeen(t, s) &&
      s.v.some(([, id]) => pairCount({ h: t.mark, s: id }) > 0)).length;
  }
  if (t.countByDay) {
    const days = distinctDaysCount(t);
    if (days !== null) return days;
  }
  if (Array.isArray(t.children)) return t.children.reduce((a, c) => a + typeCount(c), 0);
  return (t.read || []).reduce((a, p) => a + pairCount(p), 0);
}

function typeTodayCount(t) {
  if (t.halves) return Math.floor(t.children.reduce((a, c) => a + typeTodayCount(c) * (c.w || 1), 0) / 2);
  if (t.videos) {
    return yearSessions(t).filter((s) => sessionSeen(t, s) &&
      s.v.some(([, id]) => todayPairCount({ h: t.mark, s: id }) > 0)).length;
  }
  if (t.countByDay) return collectReadPairs(t).some((p) => todayPairCount(p) > 0) ? 1 : 0;
  if (Array.isArray(t.children)) return t.children.reduce((a, c) => a + typeTodayCount(c), 0);
  return (t.read || []).reduce((a, p) => a + todayPairCount(p), 0);
}

function isLockedToday(t) {
  return Boolean(t && t.oncePerDay) && typeTodayCount(t) >= 1;
}

function share(n, goal) {
  return Math.max(0, Math.min(100, n / goal * 100)) + '%';
}

function fmt(n) {
  return String(n).replace(/\B(?=(\d{3})+$)/g, '.');
}

// Un solo lenguaje en toda la app: dorado con medalla | rojo y «Fallado» (tope superado)
function isLost(t) {
  if (t.children) return t.children.some(isLost) || overLimit(t);
  return overLimit(t);
}
function overLimit(t) {
  const limit = goalValue(t.limits);
  return limit > 0 && typeCount(t) > limit;
}
// Dorado del día, sin medalla: se cumplió la cuota diaria del botón (`daily`) o, en las hojas, una actividad con meta
function habitToday(h) {
  if (!Array.isArray(h.types)) return todayPairCount({ h: h.id });
  return h.types.reduce((a, t) => a + (t.total === false ? 0 : typeTodayCount(t)), 0);
}
function habitDoneToday(h) {
  const quota = yearValue(h.daily);
  return quota > 0 && habitToday(h) >= quota;
}
function typeDoneToday(t) {
  if (Array.isArray(t.children)) return t.children.some(typeDoneToday);
  return goalValue(t.goals) > 0 && typeTodayCount(t) >= 1; // también las que se pueden repetir
}

const MEDAL = 'M8.5 13.5L7 22l5-3 5 3-1.5-8.5M12 2a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M9.3 8.6l1.900 1.900 3.500-3.700';
function medal(size) {
  const svg = iconSvg(MEDAL, 'currentColor', size, '1.8');
  svg.classList.add('medal');
  return svg;
}

function habitTotal(h) {
  if (Array.isArray(h.types)) {
    return h.types.filter((t) => t.total !== false).reduce((a, t) => a + typeCount(t), 0);
  }
  return pairCount({ h: h.id, s: '' });
}

function applyYearDateDelta(yearDates, habito, subtipos, delta, fecha) {
  if (!yearDates) return;
  if (delta > 0) {
    if (!fecha || Number(fecha.slice(0, 4)) !== currentYear()) return;
    if (!yearDates[habito]) yearDates[habito] = {};
    if (!yearDates[habito][fecha]) yearDates[habito][fecha] = {};
    const s = (subtipos && subtipos[0]) || '';
    yearDates[habito][fecha][s] = Number(yearDates[habito][fecha][s] || 0) + delta;
    return;
  }
  const byDate = yearDates[habito];
  if (!byDate) return;
  const subs = Array.isArray(subtipos) ? subtipos : [];
  const dates = fecha ? [fecha] : Object.keys(byDate).sort().reverse();
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    const bySub = byDate[d];
    if (!bySub) continue;
    const targetSub = subs.length > 0
      ? subs.find((s) => Number(bySub[s] || 0) > 0)
      : Object.keys(bySub).find((s) => Number(bySub[s] || 0) > 0);
    if (typeof targetSub === 'string') {
      const next = Math.max(0, Number(bySub[targetSub] || 0) + delta);
      if (next > 0) bySub[targetSub] = next;
      else delete bySub[targetSub];
      if (Object.keys(bySub).length === 0) delete byDate[d];
      return;
    }
  }
}

function applyDelta(habito, subtipo, delta, fecha) {
  ensurePeriod();
  if (!state.data.yearCounts) state.data.yearCounts = {};
  if (!state.data.subtypeCounts) state.data.subtypeCounts = {};
  const todayStr = getBogotaParts().fecha;

  if (!fecha || Number(fecha.slice(0, 4)) === currentYear()) {
    const yc = state.data.yearCounts;
    yc[habito] = Math.max(0, Number(yc[habito] || 0) + delta);
    if (subtipo) {
      if (!state.data.subtypeCounts[habito]) state.data.subtypeCounts[habito] = {};
      const sc = state.data.subtypeCounts[habito];
      sc[subtipo] = Math.max(0, Number(sc[subtipo] || 0) + delta);
    }
  }

  const touchesToday = delta > 0 ? (!fecha || fecha === todayStr) : fecha === todayStr;
  if (touchesToday) {
    const tc = state.data.todayCounts;
    tc[habito] = Math.max(0, Number(tc[habito] || 0) + delta);
    if (subtipo) {
      if (!state.data.todaySubtypeCounts[habito]) state.data.todaySubtypeCounts[habito] = {};
      const tsc = state.data.todaySubtypeCounts[habito];
      tsc[subtipo] = Math.max(0, Number(tsc[subtipo] || 0) + delta);
    }
  }

  if (state.data.yearDates && countByDayHabitIds().has(habito)) {
    applyYearDateDelta(state.data.yearDates, habito, subtipo ? [subtipo] : [], delta, fecha);
  }
}

function bindPress(node, onTap, onHold) {
  let timer = null;
  let held = false;
  let startX = 0;
  let startY = 0;
  const clear = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  if (onHold) {
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      held = false;
      startX = e.clientX;
      startY = e.clientY;
      timer = setTimeout(() => {
        held = true;
        onHold();
      }, 550);
    });
    node.addEventListener('pointermove', (e) => {
      if (!timer) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) clear();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      node.addEventListener(ev, clear);
    });
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      clear();
      onHold();
    });
  }
  node.addEventListener('click', () => {
    if (held) {
      held = false;
      return;
    }
    onTap();
  });
}

// ---------- Pantalla principal ----------

// El brillo sigue el mismo reloj aunque se vuelva a pintar: registrar algo no lo reinicia
const SHINE_MS = 4800;
function keepShine(node, start) {
  node.style.setProperty('--reloj', -Math.round((performance.now() - start) % SHINE_MS) + 'ms');
}

function renderGrid() {
  ensurePeriod();
  keepShine(els.grid, 0);
  els.grid.textContent = '';
  const { fecha } = getBogotaParts();
  els.periodText.textContent = hasQuarters(fecha) ? QUARTER_NAMES[quarterIndex(fecha)] : 'Año ' + fecha.slice(0, 4);
  if (hasQuarters(fecha)) {
    const { week, total } = quarterWeek(fecha);
    els.periodText.appendChild(el('span', 'week', ' · Semana ' + week + ' de ' + total));
  }

  if (!HABITS.length) {
    els.grid.appendChild(el('div', 'empty-hint', 'Toca ⚙ y conecta tu URL y PIN'));
    return;
  }

  const bump = state.bump;
  state.bump = null;
  els.grid.style.gridTemplateRows = 'repeat(' + Math.ceil(HABITS.length / 3) + ', minmax(0, 1fr))';

  HABITS.forEach((h) => {
    const goal = goalValue(h.goals);
    const total = habitTotal(h);
    const goalMet = goal > 0 && total >= goal;
    const hasTypes = Array.isArray(h.types) && h.types.length > 0;

    const today = !goalMet && habitDoneToday(h);
    const tile = el('button', 'tile' + (goalMet || today ? ' full' : '') + (bump === h.id ? ' bump' : ''));
    tile.style.setProperty('--c', h.color);
    tile.type = 'button';
    tile.setAttribute('aria-label',
      h.label + (goal ? ', ' + total + ' de ' + goal + (goalMet ? ', meta cumplida' : (today ? ', lo de hoy cumplido' : '')) : '') + (hasTypes ? ', abrir tipos' : ', sumar 1'));
    if (window.matchMedia('(hover: hover)').matches) {
      tile.title = hasTypes ? 'Clic: abrir tipos · Clic derecho: quitar 1' : 'Clic: +1 · Clic derecho o mantener: -1';
    }
    // El color sube con el avance; al cumplirse, la tarjeta se enciende
    if (goal && !goalMet && !today) {
      const fill = el('span', 'tile-fill');
      fill.style.height = share(total, goal);
      if (bump === h.id) fill.style.setProperty('--from', share(total - 1, goal));
      tile.appendChild(fill);
    }
    tile.appendChild(iconSvg(h.icon, 'currentColor', 30, '1.8'));
    if (goalMet) tile.appendChild(medal(30));

    const text = el('span', 'tile-text');
    if (goal) {
      const num = el('span', 'tile-num');
      num.appendChild(el('span', 'tile-count' + (total > 999 ? ' long' : ''), fmt(total)));
      if (!goalMet) num.appendChild(el('span', 'tile-goal', '/' + fmt(goal)));
      text.appendChild(num);
    }
    text.appendChild(el('span', 'tile-name', h.label));
    tile.appendChild(text);

    // Toque = +1 | Mantener ~0.5 s o clic derecho = quitar 1
    bindPress(
      tile,
      () => {
        if (hasTypes) openSheet(h, 'add');
        else logEntry(h, null);
      },
      () => {
        if (hasTypes) openSheet(h, 'undo');
        else handleUndo(h, null, '');
      }
    );

    els.grid.appendChild(tile);
  });
}

// ---------- Hoja de tipos ----------

let sheetOpenedAt = 0;

function openSheet(habit, mode) {
  // `single`: el botón entra directo a su único tipo
  state.sheet = { habit, mode, sub: habit.single ? habit.types[0] : null };
  state.sheetShine = performance.now() + 300; // el primer destello, con la hoja ya arriba
  renderSheet();
  sheetOpenedAt = Date.now();
  els.sheetRows.classList.add('opening');
  setTimeout(() => els.sheetRows.classList.remove('opening'), 900);
  els.sheetBackdrop.classList.remove('hidden');
  els.sheetRows.parentElement.scrollTop = 0;
}

// El total del año, al tocar el nombre de la app. Solo se mira: no registra nada.
function openYear() {
  state.sheet = { year: true };
  state.sheetShine = performance.now() + 300;
  renderSheet();
  els.sheetBackdrop.classList.remove('hidden');
  els.sheetRows.parentElement.scrollTop = 0;
}

function renderYear() {
  els.sheetTitle.textContent = 'Año ' + currentYear();
  els.sheetTotal.textContent = '';
  els.sheetIcon.parentElement.classList.add('hidden');
  const titleWrap = els.sheetTitle.parentElement;
  titleWrap.querySelectorAll('.title-icon').forEach((node) => node.remove());
  titleWrap.style.cursor = 'default';
  titleWrap.onclick = null;
  els.sheetDocBtn.classList.add('hidden');
  els.sheetRows.textContent = '';
  HABITS.forEach((h) => {
    const goal = yearValue(h.goals);
    if (!goal) return;
    const n = inYear(() => habitTotal(h));
    const met = n >= goal;
    const row = el('div', 'row still' + (met ? ' full' : ''));
    if (n && !met) {
      const fill = el('span', 'row-fill');
      fill.style.setProperty('--p', n / goal);
      row.appendChild(fill);
    }
    row.appendChild(el('span', 'row-name', h.label));
    if (met) row.appendChild(medal(26));
    const val = el('span', 'row-val', fmt(n));
    if (!met) val.appendChild(el('span', 'row-cap', '/' + fmt(goal)));
    row.appendChild(val);
    els.sheetRows.appendChild(row);
  });
}

function closeSheet() {
  state.sheet = null;
  els.sheetBackdrop.classList.add('hidden');
}

// En iPhone y iPad abre la app de YouTube; en el computador, la página.
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function youtubeUrl(path) {
  return (IS_IOS ? 'youtube://' : 'https://') + 'www.youtube.com/' + path;
}

function openLink(url) {
  // Los enlaces a otra app (youtube://) van sin <a>: con él, Brave en iPhone abre la app pero muestra «Cannot Open Page».
  if (!/^https?:/.test(url)) {
    window.location.href = url;
    return;
  }
  const a = el('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// En el computador abre una ventana aparte, para no perder la app de vista; en el teléfono, como cualquier enlace.
function openWindow(url) {
  const desktop = !IS_IOS && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const win = desktop && window.open(url, '_blank', 'popup,width=1100,height=760');
  if (win) win.opener = null;
  else openLink(url);
}

// Marca o desmarca y avisa si con eso se completó una sesión.
function toggleMark(habit, t, done, parent, detail) {
  if (done) {
    handleUndo(habit, t, '');
    state.lastAction = { redo: () => toggleMark(habit, t, false, parent, detail) };
    showToast(t.n + ' · desmarcado', true);
    return;
  }
  const before = typeCount(parent);
  const own = typeCount(t);
  logEntry(habit, t);
  if (typeCount(t) === own) return;
  showToast(typeCount(parent) > before ? parent.n + ' +1' : (detail ? detail() : t.n + ' listo'), true);
}

// Toque = abrir (si tiene enlace) y marcar como hecho | Mantener ~0.5 s o clic derecho = quitar la marca (o ponerla sin abrir)
function linkRow(habit, t, done, parent, detail) {
  const row = el('button', 'row' + (done ? ' full' : ''));
  row.type = 'button';
  row.setAttribute('aria-label', t.n + (done ? ', hecho. ' : '. ') + (t.url ? (done ? 'Abrir; mantener para quitar la marca' : 'Abrir y marcar como hecho') : (done ? 'Mantener para quitar la marca' : 'Marcar como hecho')));
  row.appendChild(el('span', 'row-name', t.n));
  // Los videos quedan vistos para siempre; Anki es de cada día
  row.appendChild(done && detail ? medal(26) : t.min ? el('span', 'row-min', t.min + ' min') : el('span', 'row-count', String(typeCount(t))));
  bindPress(row, () => {
    if (t.url) openLink(t.url);
    if (!done) toggleMark(habit, t, false, parent, detail);
  }, () => toggleMark(habit, t, done, parent, detail));
  return row;
}

// Solo las sesiones del año en curso: `start` dice cuántas de la lista son de años anteriores.
function yearSessions(list) {
  const next = Number((list.start || {})[String(currentYear() + 1)] || 0);
  return list.videos.slice(yearValue(list.start), next || undefined);
}

function videoSeen(list, id) {
  return yearPairCount({ h: list.mark, s: id }) > 0; // un video visto sigue visto al cambiar el trimestre
}

function sessionSeen(list, s) {
  return s.v.every(([, id]) => videoSeen(list, id));
}

// Título de la sesión y sus filas. `first` son enlaces que van antes de los videos.
function sessionBox(habit, list, parent, s, i, first) {
  const box = el('section', 'session');
  const head = el('div', 'session-head');
  head.appendChild(el('span', 'session-num', 'Sesión ' + (i + 1)));
  head.appendChild(el('span', 'session-name', s.t));
  box.appendChild(head);
  (first || []).forEach((t) => {
    box.appendChild(linkRow(habit, { min: 10, ...t }, typeTodayCount(t) > 0, parent));
  });
  s.v.forEach(([name, id, min]) => {
    const pair = { h: list.mark, s: id };
    const url = youtubeUrl('watch?v=' + encodeURIComponent(id));
    box.appendChild(linkRow(
      habit,
      { n: name, url, min, read: [pair], write: pair },
      videoSeen(list, id),
      parent,
      () => (sessionSeen(list, s) ? 'Videos listos' : name + ' listo')
    ));
  });
  return box;
}

function renderVideos(habit, list, parent) {
  yearSessions(list).forEach((s, i) => {
    els.sheetRows.appendChild(sessionBox(habit, list, parent, s, i));
  });
}

// `from` es el primer año en que aparece una actividad.
function currentChildren(t) {
  return t.children.filter((c) => !c.from || currentYear() >= c.from);
}

// La misión de habla en curso: cada una dura `per` días de práctica, no días del calendario.
// La de hoy se queda en pantalla después de marcarla.
function missionBox(habit, t, parent) {
  const box = el('section', 'session');
  const past = yearPairCount(t.write) - (typeTodayCount(t) > 0 ? 1 : 0);
  const step = Math.max(0, Math.min(past, t.missions.length * t.per - 1));
  const i = Math.floor(step / t.per);
  const head = el('div', 'session-head');
  head.appendChild(el('span', 'session-num', 'Misión ' + (i + 1)));
  head.appendChild(el('span', 'session-name', t.missions[i]));
  box.appendChild(head);
  const row = linkRow(habit, t, typeTodayCount(t) > 0, parent);
  row.querySelector('.row-name').textContent = t.n + ' · día ' + (step % t.per + 1);
  box.appendChild(row);
  return box;
}

// La sesión de hoy: la que está empezada; si no, la terminada hoy; si no, la primera pendiente.
// Si ya hizo Anki y la cuota del día pide más, sigue de largo a la próxima.
function todaySession(habit, t, list) {
  const all = yearSessions(list);
  const next = all.findIndex((s) => !sessionSeen(list, s));
  if (next !== -1 && all[next].v.some(([, id]) => videoSeen(list, id))) return next;
  const linksDone = currentChildren(t).every((c) => !c.url || typeTodayCount(c) > 0);
  if (next !== -1 && linksDone && !habitDoneToday(habit)) return next;
  for (let i = all.length - 1; i >= 0; i--) {
    if (sessionSeen(list, all[i]) && all[i].v.some(([, id]) => todayPairCount({ h: list.mark, s: id }) > 0)) return i;
  }
  return next !== -1 ? next : all.length - 1;
}

// Una sola pantalla con lo de hoy; la lista completa queda aparte.
function renderToday(habit, t) {
  const list = t.children.find((c) => c.videos);
  const i = todaySession(habit, t, list);
  if (i >= 0) {
    els.sheetRows.appendChild(sessionBox(habit, list, t, yearSessions(list)[i], i, currentChildren(t).filter((c) => c.url && !c.missions)));
  }
  currentChildren(t).filter((c) => c.missions).forEach((c) => {
    els.sheetRows.appendChild(missionBox(habit, c, t));
  });
  const all = el('button', 'text-link', 'Ver todas');
  all.type = 'button';
  all.addEventListener('click', () => openVideos(list));
  els.sheetRows.appendChild(all);
}

// La lista siempre abre desde el principio, sin saltar a la sesión pendiente.
function openVideos(list) {
  state.sheet.parent = state.sheet.sub;
  state.sheet.sub = list;
  renderSheet();
  els.sheetRows.parentElement.scrollTop = 0;
}

// Los ejercicios abiertos hoy, solo en este dispositivo: a la hoja llega el tren completo, no cada video.
function guideToday() {
  const saved = loadJSON(STORAGE_GUIDE, {});
  const fecha = getBogotaParts().fecha;
  return saved.fecha === fecha ? saved : { fecha, done: [] };
}

const guideKey = (t, g, x) => [t.n, g.t, x.n].join('|');

function guideDone(t, g, today) {
  return g.r.every((x) => today.done.includes(guideKey(t, g, x)));
}

// Al completar todos los ejercicios de un grupo se suma 1 a la actividad; al quitar uno, se resta.
function toggleGuide(habit, t, g, x) {
  const today = guideToday();
  const key = guideKey(t, g, x);
  const wasDone = guideDone(t, g, today);
  const groupsDone = t.guide.filter((o) => guideDone(t, o, today)).length;
  today.done = today.done.includes(key) ? today.done.filter((k) => k !== key) : today.done.concat(key);
  saveJSON(STORAGE_GUIDE, today);
  if (guideDone(t, g, today)) logEntry(habit, t);
  // Si ese 1 ya se había quitado con Deshacer, no se resta otra vez
  else if (wasDone && typeTodayCount(t) >= groupsDone) handleUndo(habit, t, '');
  if (state.sheet) renderSheet();
}

// Los ejercicios de una actividad, por grupos.
// Toque = abrir el video aparte y marcarlo | Mantener ~0.5 s o clic derecho = quitar la marca (o ponerla sin abrir)
function renderGuide(habit, t) {
  const today = guideToday();
  t.guide.forEach((g) => {
    const box = el('section', 'session');
    const head = el('div', 'session-head');
    head.appendChild(el('span', 'session-name', g.t));
    box.appendChild(head);
    g.r.forEach((x) => {
      const done = today.done.includes(guideKey(t, g, x));
      const row = el('button', 'row' + (done ? ' full' : ''));
      row.type = 'button';
      row.setAttribute('aria-label', x.n + ', ' + x.d + (done ? ', hecho. Ver video; mantener para quitar la marca' : '. Ver video y marcar como hecho'));
      row.appendChild(el('span', 'row-name', x.n));
      row.appendChild(el('span', 'row-min', x.d));
      bindPress(row, () => {
        if (Date.now() - guideOpenedAt < 400) return;
        openWindow(youtubeUrl('results?search_query=' + encodeURIComponent(x.q)));
        if (!done) toggleGuide(habit, t, g, x);
      }, () => toggleGuide(habit, t, g, x));
      box.appendChild(row);
    });
    els.sheetRows.appendChild(box);
  });
}

let guideOpenedAt = 0;

function renderSheet() {
  keepShine(els.sheetBackdrop, state.sheetShine || 0);
  if (!state.sheet) return;
  if (state.sheet.year) {
    renderYear();
    return;
  }
  const { habit, mode, sub } = state.sheet;

  const canGoBack = Boolean(sub) && !(habit.single && sub === habit.types[0]);
  const titleText = sub ? sub.n : (mode === 'undo' ? 'Quitar 1 · ' + habit.label : habit.label);
  els.sheetTitle.textContent = titleText;
  const owner = sub || habit;
  const ownerCap = sub && sub.videos ? 0 : (goalValue(owner.limits) || goalValue(owner.goals));
  els.sheetTotal.textContent = ownerCap ? fmt(sub ? typeCount(sub) : habitTotal(habit)) + '/' + fmt(ownerCap) : '';
  els.sheetIcon.parentElement.classList.toggle('hidden', !canGoBack);
  const titleWrap = els.sheetTitle.parentElement;
  // El icono de la pantalla principal; en un nivel interno su lugar es la flecha de volver
  titleWrap.querySelectorAll('.title-icon').forEach((node) => node.remove());
  if (!canGoBack) {
    const icon = iconSvg(habit.icon, '#ffffff', 28, '1.8');
    icon.classList.add('title-icon');
    titleWrap.insertBefore(icon, els.sheetTitle);
  }
  titleWrap.style.cursor = canGoBack ? 'pointer' : 'default';
  titleWrap.onclick = canGoBack ? () => { state.sheet.sub = state.sheet.parent || null; state.sheet.parent = null; renderSheet(); } : null;

  if (els.sheetDocBtn) {
    if (habit.docUrl && !sub && mode !== 'undo') {
      const docLabel = habit.docLabel ? ('Ver ' + habit.docLabel) : ('Ver plan de ' + habit.label);
      els.sheetDocBtn.href = habit.docUrl;
      els.sheetDocBtn.setAttribute('aria-label', docLabel);
      els.sheetDocBtn.title = docLabel;
      els.sheetDocBtn.classList.remove('hidden');
    } else {
      els.sheetDocBtn.classList.add('hidden');
    }
  }

  if (sub && sub.guide) {
    // Al volver del video la app se actualiza: la lista sigue en el mismo punto
    const box = els.sheetRows.parentElement;
    const top = box.scrollTop;
    els.sheetRows.textContent = '';
    renderGuide(habit, sub);
    box.scrollTop = top;
    return;
  }

  els.sheetRows.textContent = '';
  if (sub && sub.videos) {
    renderVideos(habit, sub, state.sheet.parent);
    return;
  }
  if (sub && sub.halves) {
    renderToday(habit, sub);
    return;
  }

  const items = sub ? sub.children : habit.types;
  let lastGroup = null;
  items.forEach((t) => {
    if (!sub && t.grp && t.grp !== lastGroup) {
      // No repite el título de la hoja
      if (t.grp !== habit.label) els.sheetRows.appendChild(el('span', 'group', t.grp));
      lastGroup = t.grp;
    }
    const n = typeCount(t);
    const limit = goalValue(t.limits);
    const goal = goalValue(t.goals);
    const cap = limit || goal;
    const goalMet = !limit && goal > 0 && n >= goal;
    const limitOver = isLost(t);
    const locked = mode === 'add' && !t.children && isLockedToday(t);

    const today = !goalMet && !limitOver && typeDoneToday(t);
    const row = el('button', 'row' + (goalMet || today ? ' full' : (limitOver ? ' over' : '')) + (locked && !goalMet && !today && !limitOver ? ' locked' : ''));
    row.type = 'button';
    row.setAttribute('aria-label', t.n + ', ' + n + (cap ? ' de ' + cap : '') + (goalMet ? ', meta cumplida' : (limitOver ? ', tope superado' : '')));
    if (locked) row.setAttribute('aria-disabled', 'true');
    // Barra horizontal: crece con el avance, como las tarjetas de afuera. Los topes solo llevan el número
    if (goal && !limit && n && !goalMet && !today) {
      const fill = el('span', 'row-fill');
      fill.style.setProperty('--p', Math.min(1, n / cap));
      row.appendChild(fill);
    }

    const guide = Boolean(t.guide) && mode === 'add';
    const name = el('span', 'row-name', t.n);
    if (t.children || guide) {
      const chev = el('span', 'row-chev');
      chev.setAttribute('aria-hidden', 'true');
      chev.appendChild(iconSvg('M9 6l6 6-6 6', 'currentColor', 15, '2.4'));
      name.appendChild(chev);
    }
    row.appendChild(name);

    if (limitOver) row.appendChild(el('span', 'state-word', 'Fallado'));
    if (goalMet) row.appendChild(medal(26));
    const val = el('span', 'row-val', fmt(n));
    if (cap && !goalMet) val.appendChild(el('span', 'row-cap', '/' + fmt(cap)));
    row.appendChild(val);

    bindPress(
      row,
      () => {
        // Ignora el segundo toque de un doble toque que caería sobre la hoja recién abierta
        if (Date.now() - sheetOpenedAt < 400) return;
        if (t.children || guide) {
          state.sheet.sub = t;
          if (guide) guideOpenedAt = Date.now();
          renderSheet();
          if (guide) els.sheetRows.parentElement.scrollTop = 0;
          return;
        }
        if (locked) {
          showToast(t.n + ' ya está hoy', false);
          return;
        }
        closeSheet();
        if (mode === 'undo') handleUndo(habit, t, '');
        else logEntry(habit, t);
      },
      !t.children
        ? () => {
            closeSheet();
            handleUndo(habit, t, '');
          }
        : null
    );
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
  if (type && isLockedToday(type)) return;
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

  applyDelta(w.h, w.s || '', 1, parts.fecha);
  saveJSON(STORAGE_CACHE, state.data);

  state.lastAction = { habit, type, entry };
  state.bump = habit.id;
  renderGrid();
  if (state.sheet) renderSheet();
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

async function handleUndo(habit, type, specificId, fechaHint) {
  ensurePeriod();
  const candidates = undoCandidates(habit, type);
  const chosen = candidates.find((p) => (type && type.url ? yearPairCount(p) : pairCount(p)) > 0);
  if (!chosen && !specificId) {
    showToast('Nada para quitar en ' + habit.label, false);
    return;
  }
  const pair = chosen || candidates[0];
  const undoFecha = fechaHint || (todayPairCount(pair) > 0 ? getBogotaParts().fecha : '');

  applyDelta(pair.h, pair.s, -1, undoFecha);
  saveJSON(STORAGE_CACHE, state.data);
  renderGrid();
  if (state.sheet) renderSheet();

  // Si el registro nunca se intentó enviar, basta con sacarlo de la cola. Si ya se intentó,
  // puede estar en la hoja aunque no haya llegado la respuesta: se anula por su id.
  let idx = -1;
  for (let i = state.queue.length - 1; i >= 0; i--) {
    const q = state.queue[i];
    if (q.action !== 'log' || state.queue.some((u) => u.action === 'undo' && u.id === q.id)) continue;
    const ok = specificId
      ? q.id === specificId
      : candidates.some((p) => q.habito === p.h && (q.subtipo || '') === (p.s || ''));
    if (ok) { idx = i; break; }
  }
  const queued = state.queue[idx];
  if (queued && !queued.tried) {
    state.queue.splice(idx, 1);
    saveJSON(STORAGE_QUEUE, state.queue);
    showToast('Quitado en ' + habit.label, false);
    return;
  }

  const sameHabito = candidates.filter((p) => p.h === pair.h && p.s).map((p) => p.s);
  const targetId = specificId || (queued ? queued.id : '');
  const several = !targetId && sameHabito.length > 1;
  const payload = {
    action: 'undo',
    opId: makeId(), // el servidor ignora la repetición de una misma orden
    id: targetId,
    habito: pair.h,
    subtipo: several ? '' : pair.s,
    subtipos: several ? sameHabito : [],
    anio: currentYear(),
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
    setStatus('config');
    return;
  }
  await flushQueue();
}

async function postToGas(payload) {
  let res;
  try {
    res = await fetch(state.cfg.gasUrl, {
      method: 'POST',
      keepalive: true,
      body: JSON.stringify({ ...payload, tried: undefined, token: state.cfg.pin || '' })
    });
  } catch {
    throw appError('red');
  }
  const data = await res.json().catch(() => null);
  if (data && data.ok) return data;
  const msg = String((data && data.error) || '');
  throw appError(/^PIN/.test(msg) ? 'pin' : (/^Bloqueado/.test(msg) ? 'bloqueo' : 'servidor'));
}

// Devuelve '' o la clave del error.
async function flushQueue() {
  if (!state.cfg.gasUrl || state.queue.length === 0 || state.isFlushing) return '';
  state.isFlushing = true;
  try {
    while (state.queue.length > 0) {
      // Los registros seguidos van juntos en un solo envío; quitar va aparte para respetar el orden
      const items = [];
      while (items.length < 20 && state.queue[items.length] && state.queue[items.length].action === 'log') {
        items.push(state.queue[items.length]);
      }
      if (!items.length) items.push(state.queue[0]);
      items.forEach((item) => { item.tried = true; });
      saveJSON(STORAGE_QUEUE, state.queue);
      await postToGas(items.length > 1 ? { action: 'batch', items } : items[0]);
      // Quitar justo los enviados: la cola pudo cambiar durante la espera
      state.queue = state.queue.filter((q) => !items.includes(q));
      saveJSON(STORAGE_QUEUE, state.queue);
    }
    setStatus('');
    return '';
  } catch (err) {
    setStatus(errorKind(err));
    return errorKind(err);
  } finally {
    state.isFlushing = false;
  }
}

// Devuelve '' o la clave del error.
async function syncFromServer() {
  if (!state.cfg.gasUrl) {
    setStatus('config');
    return 'config';
  }
  try {
    const flushError = await flushQueue();
    // Sin red o con el PIN malo no vale la pena insistir (cada PIN malo cuenta para el bloqueo)
    if (flushError && flushError !== 'servidor') return flushError;

    const parts = getBogotaParts();
    const data = await postToGas({ action: 'sync', year: parts.anio, today: parts.fecha, from: periodStart(parts.fecha) });

    if (Array.isArray(data.config) && data.config.length) {
      HABITS = data.config;
      saveJSON(STORAGE_LAYOUT, HABITS);
    }

    const todayCounts = { ...(data.todayCounts || {}) };
    const todaySubtypeCounts = JSON.parse(JSON.stringify(data.todaySubtypeCounts || {}));
    const yearCounts = { ...(data.yearCounts || {}) };
    const subtypeCounts = JSON.parse(JSON.stringify(data.subtypeCounts || {}));
    const yearDates = data.yearDates ? JSON.parse(JSON.stringify(data.yearDates)) : {};
    const before = { yearCounts: {}, subtypeCounts: {}, ...(data.before || {}) };
    const cbdHabits = countByDayHabitIds();

    // Lo que siga pendiente en la cola se refleja sobre la lectura del servidor
    for (const q of state.queue) {
      if (q.action === 'log') {
        if (Number(q.anio) === parts.anio) {
          yearCounts[q.habito] = Number(yearCounts[q.habito] || 0) + 1;
          if (q.subtipo) {
            if (!subtypeCounts[q.habito]) subtypeCounts[q.habito] = {};
            subtypeCounts[q.habito][q.subtipo] = Number(subtypeCounts[q.habito][q.subtipo] || 0) + 1;
          }
          // Quedó pendiente desde el trimestre pasado: suma al año, no a este trimestre
          if (q.fecha && q.fecha < periodStart(parts.fecha)) {
            before.yearCounts[q.habito] = Number(before.yearCounts[q.habito] || 0) + 1;
            if (q.subtipo) {
              if (!before.subtypeCounts[q.habito]) before.subtypeCounts[q.habito] = {};
              before.subtypeCounts[q.habito][q.subtipo] = Number(before.subtypeCounts[q.habito][q.subtipo] || 0) + 1;
            }
          }
          if (cbdHabits.has(q.habito) && q.fecha) {
            applyYearDateDelta(yearDates, q.habito, q.subtipo ? [q.subtipo] : [], 1, q.fecha);
          }
        }
        if (q.fecha === parts.fecha) {
          todayCounts[q.habito] = Number(todayCounts[q.habito] || 0) + 1;
          if (q.subtipo) {
            if (!todaySubtypeCounts[q.habito]) todaySubtypeCounts[q.habito] = {};
            todaySubtypeCounts[q.habito][q.subtipo] = Number(todaySubtypeCounts[q.habito][q.subtipo] || 0) + 1;
          }
        }
      } else if (q.action === 'undo' && (!q.anio || q.anio === parts.anio)) {
        yearCounts[q.habito] = Math.max(0, Number(yearCounts[q.habito] || 0) - 1);
        const subs = q.subtipo ? [q.subtipo] : (q.subtipos || []);
        const map = subtypeCounts[q.habito];
        if (map) {
          const s = subs.find((x) => Number(map[x] || 0) > 0);
          if (s) map[s] = Math.max(0, Number(map[s] || 0) - 1);
        }
        const tmap = todaySubtypeCounts[q.habito];
        let qToday = false;
        if (subs.length) {
          const ts = tmap && subs.find((x) => Number(tmap[x] || 0) > 0);
          if (ts) {
            qToday = true;
            tmap[ts] = Math.max(0, Number(tmap[ts] || 0) - 1);
            todayCounts[q.habito] = Math.max(0, Number(todayCounts[q.habito] || 0) - 1);
          }
        } else if (Number(todayCounts[q.habito] || 0) > 0) {
          qToday = true;
          todayCounts[q.habito] = Math.max(0, Number(todayCounts[q.habito] || 0) - 1);
        }
        if (cbdHabits.has(q.habito)) {
          applyYearDateDelta(yearDates, q.habito, subs, -1, qToday ? parts.fecha : '');
        }
      }
    }

    state.data = {
      today: parts.fecha,
      todayCounts,
      todaySubtypeCounts,
      yearCounts,
      subtypeCounts,
      yearDates,
      before
    };
    saveJSON(STORAGE_CACHE, state.data);
    renderGrid();
    if (state.sheet) renderSheet();
    setStatus(flushError);
    return flushError;
  } catch (err) {
    setStatus(errorKind(err));
    return errorKind(err);
  }
}

// ---------- Eventos ----------

function openSettings() {
  els.gasUrlInput.value = state.cfg.gasUrl || '';
  els.pinInput.value = state.cfg.pin || '';
  els.settingsBackdrop.classList.remove('hidden');
}
els.settingsBtn.addEventListener('click', openSettings);
els.statusBtn.addEventListener('click', openSettings);
els.settingsClose.addEventListener('click', () => els.settingsBackdrop.classList.add('hidden'));
els.settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === els.settingsBackdrop) els.settingsBackdrop.classList.add('hidden');
});
els.yearBtn.addEventListener('click', openYear);
els.sheetClose.addEventListener('click', closeSheet);
els.sheetBackdrop.addEventListener('click', (e) => {
  if (e.target === els.sheetBackdrop) closeSheet();
});

els.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (els.settingsForm.dataset.busy) return;
  const gasUrl = els.gasUrlInput.value.trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(gasUrl)) {
    showSettingsStatus('La URL debe terminar en /exec', true);
    return;
  }
  // Se prueba antes de guardar: si falla, sigue la conexión anterior
  const previous = state.cfg;
  els.settingsForm.dataset.busy = '1';
  els.settingsSubmit.disabled = true;
  showSettingsStatus('Probando…', false);
  state.cfg = { gasUrl, pin: els.pinInput.value.trim() };
  const error = await syncFromServer();
  delete els.settingsForm.dataset.busy;
  els.settingsSubmit.disabled = false;
  if (error) {
    state.cfg = previous;
    showSettingsStatus(ERRORS[error] + '. No se guardó', true);
    return;
  }
  saveJSON(STORAGE_CFG, state.cfg);
  els.settingsBackdrop.classList.add('hidden');
  showToast('Conectado', false);
});

els.toastUndoBtn.addEventListener('click', () => {
  if (!state.lastAction) return;
  const { habit, type, entry, redo } = state.lastAction;
  state.lastAction = null;
  els.toast.classList.add('hidden');
  if (redo) {
    redo();
    return;
  }
  handleUndo(habit, type, entry.id, entry.fecha);
});

window.addEventListener('online', syncFromServer);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  renderGrid();
  if (state.cfg.gasUrl) syncFromServer();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!els.settingsBackdrop.classList.contains('hidden')) els.settingsBackdrop.classList.add('hidden');
  else if (state.sheet) closeSheet();
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

renderGrid();
if (state.cfg.gasUrl) syncFromServer();
else setStatus('config');
