// Stick Pick — логика окна
'use strict';

// ---------- хранилище ----------
// В приложении данные идут через Electron (файл на диске),
// в обычном браузере (для проверки) — через localStorage.
const api = window.stickpick || {
  load: () => JSON.parse(localStorage.getItem('stickpick') || 'null') || { tasks: [], settings: {} },
  save: (p) => localStorage.setItem('stickpick', JSON.stringify(p)),
  setTheme: () => {}, minimize: () => {}, toggleMaximize: () => {}, close: () => {},
  onSystemTheme: (cb) => matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => cb(e.matches)),
};

const loaded = api.load();
const state = {
  tasks: Array.isArray(loaded.tasks) ? loaded.tasks : [],
  settings: { theme: 'system', doneCollapsed: false, ...(loaded.settings || {}) },
};

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 250);
}
function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  api.save({ tasks: state.tasks, settings: state.settings });
}
window.addEventListener('beforeunload', () => { if (saveTimer) flushSave(); });

// ---------- утилиты ----------
const $ = (s) => document.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const findTask = (id) => state.tasks.find((t) => t.id === id);
const S = window.Schedule;

// ---------- отмена (Ctrl+Z) ----------
const undoStack = [];
function remember() {
  undoStack.push(JSON.stringify(state.tasks));
  if (undoStack.length > 60) undoStack.shift();
}
function undo() {
  if (!undoStack.length) { showSnack('Нечего отменять'); return; }
  state.tasks = JSON.parse(undoStack.pop());
  pending.forEach((timer) => clearTimeout(timer));
  pending.clear();
  hideSnack();
  render();
  save();
  if (detailId) { if (findTask(detailId)) fillDetail(); else closeDetail(); }
}

// ---------- задачи ----------
// Только что отмеченные задачи на полсекунды остаются на месте,
// чтобы было видно, как они вычёркиваются, и потом уезжают вниз.
const pending = new Map(); // id -> timer

function addTasks(items) {
  const clean = items
    .map((x) => (typeof x === 'string' ? { text: x } : x))
    .map((x) => ({ ...x, text: (x.text || '').trim() }))
    .filter((x) => x.text);
  if (!clean.length) return [];
  remember();
  const created = clean.map(({ text, reminder }) => ({
    id: uid(), text, done: false, doneAt: null, createdAt: Date.now(), note: '',
    reminder: reminder ? { ...reminder, setAt: Date.now() } : null,
  }));
  // новые — в конец списка невыполненных
  const lastActive = findLastIndex(state.tasks, (t) => !t.done);
  state.tasks.splice(lastActive + 1, 0, ...created);
  created.forEach((t) => freshIds.add(t.id));
  render();
  save();
  const el = els.get(created[created.length - 1].id);
  if (el) el.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  return created;
}

function findLastIndex(arr, fn) {
  for (let i = arr.length - 1; i >= 0; i--) if (fn(arr[i])) return i;
  return -1;
}

function toggle(id) {
  const t = findTask(id);
  if (!t) return;
  remember();
  if (pending.has(id)) { clearTimeout(pending.get(id)); pending.delete(id); }

  t.done = !t.done;
  if (t.done) {
    t.doneAt = Date.now();
    pending.set(id, setTimeout(() => { pending.delete(id); render(); }, reduceMotion.matches ? 0 : 650));
    showSnack(`Готово: ${t.text}`, 'Вернуть', undo);
    if (!state.tasks.some((x) => !x.done) && state.tasks.length > 1) celebrate();
  } else {
    t.doneAt = null;
    // вернувшаяся задача встаёт наверх списка, чтобы её было видно
    state.tasks.splice(state.tasks.indexOf(t), 1);
    state.tasks.unshift(t);
    hideSnack();
  }
  render();
  save();
}

function removeTask(id, { quiet = false } = {}) {
  const t = findTask(id);
  if (!t) return;
  remember();
  state.tasks = state.tasks.filter((x) => x !== t);
  render();
  save();
  if (!quiet) showSnack(`Удалено: ${t.text}`, 'Вернуть', undo);
}

function setText(id, text) {
  const t = findTask(id);
  if (!t) return;
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) { removeTask(id); return; }
  if (text === t.text) return;
  remember();
  t.text = text;
  save();
}

function clearDone() {
  const n = state.tasks.filter((t) => t.done).length;
  if (!n) return;
  remember();
  state.tasks = state.tasks.filter((t) => !t.done);
  render();
  save();
  showSnack(`Убрано выполненных: ${n}`, 'Вернуть', undo);
}

function moveActive(id, delta) {
  const active = state.tasks.filter((t) => !t.done);
  const i = active.findIndex((t) => t.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= active.length) return;
  remember();
  [active[i], active[j]] = [active[j], active[i]];
  state.tasks = [...active, ...state.tasks.filter((t) => t.done)];
  render();
  save();
  els.get(id)?.focus();
}

// ---------- отрисовка ----------
const els = new Map(); // id -> <li>
const freshIds = new Set();
const ul = { active: $('#active'), done: $('#done') };

function createRow(t) {
  const li = document.createElement('li');
  li.className = 'task';
  li.tabIndex = 0;
  li.dataset.id = t.id;
  li.innerHTML = `
    <div class="t"><button class="cb" tabindex="-1" aria-label="Отметить"><svg><use href="#i-check"/></svg></button><span class="icons"><span class="noteicon" hidden title="Есть заметка"><svg><use href="#i-note"/></svg></span><span class="clipicon" hidden><svg><use href="#i-clip"/></svg></span></span><div class="text"><span class="mark"></span></div><div class="meta"></div></div>
    <div class="acts"><button class="act act-del" tabindex="-1" title="Удалить (Delete)"><svg><use href="#i-trash"/></svg></button></div>`;
  return li;
}

function render() {
  // запоминаем, где строки были, чтобы плавно перевезти их на новые места
  const before = new Map();
  els.forEach((el, id) => { const r = el.getBoundingClientRect(); if (r.height) before.set(id, r.top); });

  const active = state.tasks.filter((t) => !t.done || pending.has(t.id));
  const done = state.tasks.filter((t) => t.done && !pending.has(t.id))
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

  const seen = new Set();
  const place = (list, parent) => {
    list.forEach((t, i) => {
      let el = els.get(t.id);
      if (!el) { el = createRow(t); els.set(t.id, el); }
      seen.add(t.id);
      el.classList.toggle('is-done', !!t.done);
      el.querySelector('.cb').setAttribute('aria-label', t.done ? 'Вернуть в список' : 'Отметить выполненной');
      el.setAttribute('aria-checked', String(!!t.done));
      const mark = el.querySelector('.mark');
      if (!el.querySelector('.text[contenteditable="true"]') && mark.textContent !== t.text) mark.textContent = t.text;
      renderChips(el, t);
      el.querySelector('.noteicon').hidden = !(t.note && t.note.trim());
      const clip = el.querySelector('.clipicon');
      clip.hidden = !(t.files && t.files.length);
      if (!clip.hidden) clip.title = `Файлов: ${t.files.length}`;
      if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] || null);
      if (freshIds.has(t.id)) { el.classList.add('enter'); freshIds.delete(t.id); el.addEventListener('animationend', () => el.classList.remove('enter'), { once: true }); }
    });
  };
  place(active, ul.active);
  place(done, ul.done);
  els.forEach((el, id) => { if (!seen.has(id)) { el.remove(); els.delete(id); } });

  // FLIP-анимация перемещений
  if (!reduceMotion.matches) {
    els.forEach((el, id) => {
      if (!before.has(id)) return;
      const r = el.getBoundingClientRect();
      if (!r.height) return;
      const dy = before.get(id) - r.top;
      if (Math.abs(dy) < 1) return;
      el.style.transition = 'none';
      el.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => {
        el.style.transition = 'transform .34s cubic-bezier(.2,.8,.2,1)';
        el.style.transform = '';
        el.addEventListener('transitionend', () => { el.style.transition = ''; }, { once: true });
      });
    });
  }

  renderMeta(active.filter((t) => !t.done).length, state.tasks.filter((t) => t.done).length, done.length);
}

function renderMeta(openCount, doneCount, doneShown) {
  const total = openCount + doneCount;

  const empty = $('#empty');
  if (total === 0) {
    empty.innerHTML = 'Здесь пока пусто. Напишите задачу и нажмите <b>Enter</b>.';
    empty.hidden = false;
  } else if (openCount === 0 && pending.size === 0) {
    empty.textContent = 'Всё сделано. Можно выдохнуть.';
    empty.hidden = false;
  } else {
    empty.hidden = true;
  }

  $('#done-head').hidden = doneShown === 0;
  $('#done-label').textContent = `Готово, ${doneShown}`;
  const collapsed = !!state.settings.doneCollapsed;
  $('#done-toggle').setAttribute('aria-expanded', String(!collapsed));
  ul.done.classList.toggle('collapsed', collapsed);
}

// метки времени под задачей
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderChips(el, t) {
  const meta = el.querySelector('.meta');
  const st = S.status(t);
  let html = '';
  if (st) {
    const time = st.time.replace(/^0(\d)/, '$1');
    const more = st.more ? `<span class="more" title="Напоминаний в день: ${st.more + 1}">+${st.more}</span>` : '';
    html += `<span class="chip ${st.kind}"><svg><use href="#i-bell"/></svg>${st.prefix ? esc(st.prefix) + ' ' : ''}${time}${more}</span>`;
    if (st.repeat) html += `<span class="chip"><svg><use href="#i-repeat"/></svg>${esc(st.repeat)}</span>`;
    if (st.hint) html += `<span class="hint ${st.kind}">${esc(st.hint)}</span>`;
  }
  if (meta.innerHTML !== html) meta.innerHTML = html;
}
function refreshChips() {
  els.forEach((el, id) => { const t = findTask(id); if (t) renderChips(el, t); });
}

// повторяющиеся задачи снова появляются в свой день
function rollover() {
  const now = new Date();
  const today0 = S.startOfDay(now).getTime();
  let changed = false;
  state.tasks.forEach((t) => {
    if (t.done && t.reminder && t.reminder.repeat !== 'once' && (t.doneAt || 0) < today0 && S.occursOn(t.reminder, now)) {
      t.done = false; t.doneAt = null; changed = true;
    }
  });
  if (changed) { render(); save(); }
}

// маленькая радость, когда всё сделано
function celebrate() {
  if (reduceMotion.matches) return;
  const layer = $('#confetti');
  const bar = $('#add-wrap').getBoundingClientRect();
  const dark = document.documentElement.classList.contains('dark');
  const colors = ['#FFD43B', '#F2B705', '#E5484D', dark ? '#E7EAF1' : '#1E2A44', '#3FB27F'];
  for (let k = 0; k < 34; k++) {
    const i = document.createElement('i');
    i.style.background = colors[k % colors.length];
    i.style.left = `${bar.left + Math.random() * bar.width}px`;
    i.style.top = `${bar.top - 4}px`;
    layer.appendChild(i);
    const dx = (Math.random() - 0.5) * 140;
    const dy = 140 + Math.random() * 260;
    const rot = (Math.random() - 0.5) * 720;
    i.animate([
      { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
      { transform: `translate(${dx * 0.6}px, ${-30 - Math.random() * 40}px) rotate(${rot / 3}deg)`, opacity: 1, offset: 0.25 },
      { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg)`, opacity: 0 },
    ], { duration: 1100 + Math.random() * 600, easing: 'cubic-bezier(.2,.6,.4,1)' }).onfinish = () => i.remove();
  }
}

// ---------- дата ----------
function renderDate() {}
function scheduleMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  setTimeout(() => { renderDate(); rollover(); refreshChips(); scheduleMidnight(); }, next - now);
}

// ---------- тема ----------
const sysDark = matchMedia('(prefers-color-scheme: dark)');
let systemIsDark = sysDark.matches;
function effectiveDark() {
  return state.settings.theme === 'dark' || (state.settings.theme === 'system' && systemIsDark);
}
function applyTheme() {
  const dark = effectiveDark();
  document.documentElement.classList.toggle('dark', dark);
  const btn = $('#btn-theme');
  btn.querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
  btn.title = (dark ? 'Светлая тема' : 'Тёмная тема') + '\nПравый клик — как в системе';
  api.setTheme(state.settings.theme);
}
api.onSystemTheme((dark) => { systemIsDark = dark; applyTheme(); });

// ---------- размер текста ----------
// Ctrl+колёсико или Ctrl+плюс/минус, Ctrl+0 — обычный. Ещё есть в меню значка в трее.
const FONT = { min: 12, max: 20, def: 14 };
let fontSnackTimer = null;
function applyFontSize() {
  const n = Math.min(FONT.max, Math.max(FONT.min, Number(state.settings.fontSize) || FONT.def));
  document.documentElement.style.setProperty('--fs', `${n}px`);
}
function setFontSize(n, { announce = true } = {}) {
  n = Math.min(FONT.max, Math.max(FONT.min, Math.round(n)));
  if (n === (state.settings.fontSize || FONT.def)) return;
  state.settings.fontSize = n;
  applyFontSize();
  clearTimeout(fontSnackTimer);
  fontSnackTimer = setTimeout(save, 300);
  if (announce) showSnack(`Размер текста: ${n}${n === FONT.def ? ', обычный' : ''}`);
}
applyFontSize();
api.onFontSize?.((n) => setFontSize(n));
document.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setFontSize((state.settings.fontSize || FONT.def) + (e.deltaY < 0 ? 1 : -1));
}, { passive: false });
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const cur = state.settings.fontSize || FONT.def;
  if (e.code === 'Equal' || e.code === 'NumpadAdd') { e.preventDefault(); setFontSize(cur + 1); }
  else if (e.code === 'Minus' || e.code === 'NumpadSubtract') { e.preventDefault(); setFontSize(cur - 1); }
  else if (e.code === 'Digit0' || e.code === 'Numpad0') { e.preventDefault(); setFontSize(FONT.def); }
});

$('#btn-theme').addEventListener('click', () => {
  state.settings.theme = effectiveDark() ? 'light' : 'dark';
  applyTheme(); save();
});
$('#btn-theme').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  state.settings.theme = 'system';
  applyTheme(); save();
  showSnack('Тема как в системе');
});

// ---------- заголовок окна ----------
$('#btn-min').addEventListener('click', () => api.minimize());
$('#btn-close').addEventListener('click', () => { flushSave(); api.close(); });
$('.titlebar').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) api.toggleMaximize(); });
// ---------- закрепление сбоку ----------
function applyDockState(st) {
  const app = $('.app');
  app.classList.toggle('docked', !!st.docked);
  app.classList.toggle('edge-right', st.edge !== 'left');
  app.classList.toggle('edge-left', st.edge === 'left');
  const pin = $('#btn-pin');
  pin.classList.toggle('on', !!st.docked);
  pin.title = st.docked ? 'Открепить' : 'Закрепить сбоку экрана';
  pin.setAttribute('aria-pressed', String(!!st.docked));
}
let dockState = api.getDock ? api.getDock() : { docked: false, edge: 'right' };
applyDockState(dockState);
api.onDockState?.((st) => {
  const wasDocked = dockState.docked;
  dockState = st;
  applyDockState(st);
  if (st.docked && !wasDocked) showSnack(`Закреплено ${st.edge === 'left' ? 'слева' : 'справа'}. Тяните за верх, чтобы перенести, за ${st.edge === 'left' ? 'правый' : 'левый'} край — ширина`);
});
$('#btn-pin').addEventListener('click', () => {
  if (api.toggleDock) api.toggleDock();
  else { dockState = { ...dockState, docked: !dockState.docked }; applyDockState(dockState); } // проверка в браузере
});

// правый клик по кнопке закрепления — выбрать сторону
$('#btn-pin').addEventListener('contextmenu', (e) => { e.preventDefault(); api.dockMenu?.(); });

// закреплённое окно можно перетащить за верхнюю панель:
// к другому краю экрана или в середину, чтобы открепить
$('.titlebar').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !dockState.docked || !api.dockDragStart || e.target.closest('button')) return;
  e.preventDefault();
  const bar = e.currentTarget;
  bar.setPointerCapture(e.pointerId);
  const sx = e.screenX, sy = e.screenY;
  let started = false, raf = null;
  const move = (ev) => {
    if (!started) {
      if (Math.abs(ev.screenX - sx) < 6 && Math.abs(ev.screenY - sy) < 6) return;
      started = true;
      document.body.classList.add('dock-dragging');
      api.dockDragStart();
    }
    if (!raf) raf = requestAnimationFrame(() => { raf = null; api.dockDragMove(); });
  };
  const up = () => {
    bar.removeEventListener('pointermove', move);
    bar.removeEventListener('pointerup', up);
    bar.removeEventListener('pointercancel', up);
    if (raf) cancelAnimationFrame(raf);
    document.body.classList.remove('dock-dragging');
    if (started) api.dockDragEnd();
  };
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', up);
  bar.addEventListener('pointercancel', up);
});
api.onDockDragZone?.((zone) => {
  $('#dock-zone').hidden = !zone;
  $('#dock-zone-text').textContent = zone === 'left' ? '← Отпустите, чтобы закрепить слева'
    : zone === 'right' ? 'Отпустите, чтобы закрепить справа →' : 'Отпустите, чтобы открепить окно';
});

// ширина закреплённой панели: тянем внутренний край
$('#dock-grip').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const grip = e.currentTarget;
  grip.setPointerCapture(e.pointerId);
  grip.classList.add('active');
  document.body.classList.add('resizing');
  const startX = e.screenX;
  const startW = window.innerWidth;
  const sign = dockState.edge === 'left' ? 1 : -1;
  let w = startW, raf = null;
  const move = (ev) => {
    w = Math.round(startW + sign * (ev.screenX - startX));
    if (!raf) raf = requestAnimationFrame(() => { raf = null; api.resizeDock?.(w); });
  };
  const up = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up);
    grip.removeEventListener('pointercancel', up);
    grip.classList.remove('active');
    document.body.classList.remove('resizing');
    if (raf) cancelAnimationFrame(raf);
    api.resizeDockEnd?.(w);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
});

// ---------- снэкбар ----------
let snackTimer = null;
function showSnack(text, actionLabel, action) {
  const snack = $('#snack');
  $('#snack-text').textContent = text;
  const btn = $('#snack-btn');
  btn.hidden = !actionLabel;
  btn.textContent = actionLabel || '';
  btn.onclick = action ? () => { action(); hideSnack(); } : null;
  snack.hidden = false;
  // перезапуск анимации появления
  snack.style.animation = 'none'; void snack.offsetWidth; snack.style.animation = '';
  clearTimeout(snackTimer);
  snackTimer = setTimeout(hideSnack, actionLabel ? 5000 : 2200);
}
function hideSnack() { clearTimeout(snackTimer); $('#snack').hidden = true; }
$('#snack').addEventListener('mouseenter', () => clearTimeout(snackTimer));
$('#snack').addEventListener('mouseleave', () => { snackTimer = setTimeout(hideSnack, 2500); });

// ---------- поле ввода ----------
const input = $('#add');
const BULLET = /^\s*(?:[-*•–—]|\d+[.)]|\[[ xх]?\])\s+/i;

let quickOff = false; // пользователь нажал «не напоминать»
function quickParse() { return quickOff ? null : S.parseQuick(input.value); }
function updatePreview() {
  const q = quickParse();
  $('#preview').hidden = !q;
  if (q) $('#preview-text').textContent = S.describe(q.reminder);
}
input.addEventListener('input', () => { if (!input.value.trim()) quickOff = false; updatePreview(); });
$('#preview-x').addEventListener('click', () => { quickOff = true; updatePreview(); input.focus(); });

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const q = quickParse();
    if (addTasks([q || input.value]).length) { input.value = ''; quickOff = false; updatePreview(); }
  } else if (e.key === 'Escape') {
    if (input.value) { input.value = ''; quickOff = false; updatePreview(); } else input.blur();
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    visibleRows()[0]?.focus();
  }
});
// Вставка нескольких строк сразу превращается в несколько задач
input.addEventListener('paste', (e) => {
  const text = e.clipboardData.getData('text');
  if (!/\r?\n/.test(text.trim())) return;
  e.preventDefault();
  const lines = text.split(/\r?\n/).map((l) => l.replace(BULLET, ''));
  const made = addTasks(lines);
  if (made.length) showSnack(`Добавлено задач: ${made.length}`, 'Отменить', undo);
});

// ---------- строки: клики ----------
function rowOf(node) { return node.closest?.('.task'); }

document.addEventListener('click', (e) => {
  if (suppressClick) { suppressClick = false; return; }
  const row = rowOf(e.target);
  if (!row) return;
  if (e.target.closest('.cb')) { toggle(row.dataset.id); return; }
  if (e.target.closest('.act-del')) { removeTask(row.dataset.id); return; }
  if (e.target.closest('.t, .noteicon, .clipicon') && !e.target.closest('[contenteditable="true"]')) openDetail(row.dataset.id);
});

$('#done-toggle').addEventListener('click', () => {
  state.settings.doneCollapsed = !state.settings.doneCollapsed;
  render(); save();
});
$('#done-clear').addEventListener('click', clearDone);

// ---------- редактирование текста ----------
function startEdit(row) {
  const t = findTask(row.dataset.id);
  if (!t) return;
  const box = row.querySelector('.text');
  box.contentEditable = 'true';
  box.textContent = t.text;
  box.focus();
  const sel = getSelection(); sel.selectAllChildren(box); sel.collapseToEnd();

  const finish = (commit) => {
    box.removeEventListener('keydown', onKey);
    box.removeEventListener('blur', onBlur);
    const text = box.textContent;
    box.contentEditable = 'false';
    box.innerHTML = '<span class="mark"></span>';
    box.firstChild.textContent = t.text;
    if (commit) setText(t.id, text);
    render();
    if (findTask(t.id)) els.get(t.id)?.focus();
  };
  const onKey = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    e.stopPropagation();
  };
  const onBlur = () => finish(true);
  box.addEventListener('keydown', onKey);
  box.addEventListener('blur', onBlur);
  // вставка только простым текстом
  box.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text').replace(/\s+/g, ' '));
  }, { once: true });
}

// ---------- клавиатура ----------
function visibleRows() {
  return [...document.querySelectorAll('#active .task, #done:not(.collapsed) .task')];
}

document.addEventListener('keydown', (e) => {
  const inEditable = e.target.isContentEditable || e.target === input || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT';
  if (detailId && e.key === 'Escape') { e.preventDefault(); closeDetail(); return; }

  // Ctrl+Z — отмена; в непустом поле ввода работает обычная отмена текста
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyZ') {
    if (inEditable && (e.target.textContent || e.target.value)) return;
    e.preventDefault(); undo(); return;
  }
  // Ctrl+N — к полю новой задачи
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyN') { e.preventDefault(); focusAdd(); return; }

  const row = e.target.classList?.contains('task') ? e.target : null;
  if (!row) return;
  const id = row.dataset.id;
  const rows = visibleRows();
  const i = rows.indexOf(row);

  switch (e.key) {
    case ' ':
      e.preventDefault(); toggle(id); row.focus(); break;
    case 'Enter':
      e.preventDefault(); openDetail(id); break;
    case 'F2':
      e.preventDefault(); startEdit(row); break;
    case 'Delete': case 'Backspace': {
      e.preventDefault();
      const next = rows[i + 1] || rows[i - 1];
      removeTask(id);
      (next && next.isConnected ? next : input).focus();
      break;
    }
    case 'ArrowUp':
      e.preventDefault();
      if (e.altKey) moveActive(id, -1);
      else (rows[i - 1] || input).focus();
      break;
    case 'ArrowDown':
      e.preventDefault();
      if (e.altKey) moveActive(id, 1);
      else rows[i + 1]?.focus();
      break;
    case 'Escape':
      input.focus(); break;
    default:
      // начали печатать на строке — текст уходит в поле новой задачи
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) input.focus();
  }
});

// ---------- перетаскивание ----------
// задачу можно взять за любое место строки: сдвинули мышь больше чем на 5px — это перетаскивание, иначе клик
let suppressClick = false;
ul.active.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('.cb, .act, [contenteditable="true"]')) return;
  const row = rowOf(e.target);
  if (!row || row.classList.contains('is-done')) return;
  const sx = e.clientX, sy = e.clientY;
  const move = (ev) => {
    if (Math.abs(ev.clientY - sy) < 5 && Math.abs(ev.clientX - sx) < 5) return;
    stop();
    suppressClick = true;
    document.addEventListener('pointerup', () => setTimeout(() => { suppressClick = false; }, 0), { once: true });
    startDrag(row, ev);
  };
  const stop = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', stop);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', stop);
});

function startDrag(row, e) {
  const rows = [...ul.active.children];
  const from = rows.indexOf(row);
  const rects = rows.map((r) => r.getBoundingClientRect());
  const h = rects[from].height;
  const scroller = $('#scroll');
  const startY = e.clientY;
  const startScroll = scroller.scrollTop;
  let to = from;
  let lastY = e.clientY;
  let raf = null;

  row.setPointerCapture(e.pointerId);
  row.classList.add('dragging');
  ul.active.classList.add('sorting');
  document.body.classList.add('drag-active');

  const update = () => {
    const dy = lastY - startY + (scroller.scrollTop - startScroll);
    row.style.transform = `translateY(${dy}px)`;
    const center = rects[from].top + h / 2 + dy;
    to = from;
    rows.forEach((r, k) => {
      if (k === from) return;
      const mid = rects[k].top + rects[k].height / 2;
      if (k < from && center < mid) to = Math.min(to, k);
      if (k > from && center > mid) to = Math.max(to, k);
    });
    rows.forEach((r, k) => {
      if (k === from) return;
      let shift = 0;
      if (from < to && k > from && k <= to) shift = -h;
      if (from > to && k < from && k >= to) shift = h;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };

  // автопрокрутка у краёв списка
  const autoscroll = () => {
    const box = scroller.getBoundingClientRect();
    const edge = 36;
    if (lastY < box.top + edge) scroller.scrollTop -= 8;
    else if (lastY > box.bottom - edge) scroller.scrollTop += 8;
    update();
    raf = requestAnimationFrame(autoscroll);
  };
  raf = requestAnimationFrame(autoscroll);

  const move = (ev) => { lastY = ev.clientY; };
  const end = () => {
    cancelAnimationFrame(raf);
    row.removeEventListener('pointermove', move);
    row.removeEventListener('pointerup', end);
    row.removeEventListener('pointercancel', end);
    ul.active.classList.remove('sorting');
    document.body.classList.remove('drag-active');
    rows.forEach((r) => { r.style.transition = 'none'; r.style.transform = ''; });
    row.classList.remove('dragging');
    if (to !== from) {
      remember();
      const ids = rows.map((r) => r.dataset.id);
      const [moved] = ids.splice(from, 1);
      ids.splice(to, 0, moved);
      const byId = new Map(state.tasks.map((t) => [t.id, t]));
      const activeOrdered = ids.map((x) => byId.get(x)).filter(Boolean);
      state.tasks = [...activeOrdered, ...state.tasks.filter((t) => !ids.includes(t.id))];
      render();
      save();
    }
    requestAnimationFrame(() => rows.forEach((r) => { r.style.transition = ''; }));
    row.focus({ preventScroll: true });
  };
  row.addEventListener('pointermove', move);
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);
}

// ---------- экран задачи ----------
let detailId = null;
let detailSnapshotTaken = false; // одна точка отмены на всё редактирование
const dt = {
  view: $('#detail'), list: $('#list-view'), app: $('.app'),
  text: $('#dt-text'), note: $('#dt-note'), cb: $('#dt-cb'),
  off: $('#rem-off'), on: $('#rem-on'), times: $('#rem-times'), repeat: $('#rem-repeat'), dates: $('#rem-dates'), cal: $('#rem-cal'), days: $('#rem-days'), desc: $('#rem-desc'),
  saved: $('#dt-saved'),
};
const curTask = () => (detailId ? findTask(detailId) : null);

function touch() {
  if (!detailSnapshotTaken) { remember(); detailSnapshotTaken = true; }
}
function changed() {
  save();
  dt.saved.classList.add('pulse');
  setTimeout(() => dt.saved.classList.remove('pulse'), 220);
}
function autosize(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }

function openDetail(id) {
  if (!findTask(id)) return;
  detailId = id;
  detailSnapshotTaken = false;
  dt.cal.hidden = true;
  fillDetail();
  dt.list.hidden = true;
  dt.view.hidden = false;
  dt.app.classList.add('in-detail');
  dt.view.classList.remove('slide-in-right'); void dt.view.offsetWidth; dt.view.classList.add('slide-in-right');
  hideSnack();
  const t = curTask();
  dt.note.focus();
  dt.note.setSelectionRange(t.note.length, t.note.length);
}

function closeDetail() {
  const id = detailId;
  const t = curTask();
  if (t && !t.text.trim()) t.text = dt.text.dataset.orig || 'Без названия';
  detailId = null;
  dt.view.hidden = true;
  dt.list.hidden = false;
  dt.app.classList.remove('in-detail');
  dt.list.classList.remove('slide-in-left'); void dt.list.offsetWidth; dt.list.classList.add('slide-in-left');
  render();
  if (saveTimer) flushSave();
  const el = els.get(id);
  if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); } else input.focus();
}

function fillDetail() {
  const t = curTask();
  if (!t) return;
  dt.view.classList.toggle('is-done', !!t.done);
  dt.cb.setAttribute('aria-label', t.done ? 'Вернуть в список' : 'Отметить выполненной');
  if (dt.text.value !== t.text) dt.text.value = t.text;
  dt.text.dataset.orig = t.text;
  if (dt.note.value !== (t.note || '')) dt.note.value = t.note || '';
  requestAnimationFrame(renderLinks);
  requestAnimationFrame(() => autosize(dt.text));
  fillReminder();
  renderFiles();
}

function fillReminder() {
  const r = curTask()?.reminder;
  dt.off.hidden = !!r;
  dt.on.hidden = !r;
  if (!r) return;
  renderTimes();
  if (dt.repeat.value !== r.repeat) dt.repeat.value = r.repeat;
  dt.days.hidden = r.repeat !== 'days';
  renderDates(r);
  dt.days.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String((r.days || []).includes(Number(b.dataset.day)))));
  updateRemDesc();
}
function updateRemDesc() {
  const t = curTask();
  if (!t || !t.reminder) return;
  const next = S.nextOccurrence(t.reminder, new Date());
  let text = S.describe(t.reminder);
  if (t.reminder.repeat === 'once' && next && next < new Date()) text += ', уже прошло';
  dt.desc.textContent = text.charAt(0).toUpperCase() + text.slice(1);
}

// для разового напоминания: сегодня, если время ещё впереди, иначе завтра
function onceDate(times) {
  const now = new Date();
  return S.ymd(times.some((x) => S.at(now, x) > now) ? now : S.addDays(now, 1));
}
function setReminder(patch) {
  const t = curTask();
  if (!t) return;
  touch();
  const r = { ...(t.reminder || {}), ...patch, setAt: Date.now() };
  // список времён по порядку; поле time — первое время (его понимают и старые версии)
  r.times = [...new Set(patch.times || S.timesOf(r))].sort();
  r.time = r.times[0];
  if (r.repeat === 'once') {
    // день, выбранный вручную, не трогаем; иначе — сегодня, если время ещё впереди, или завтра
    if (patch.date) { r.date = patch.date; r.datePicked = true; }
    else if (!r.date || r.date < S.ymd(new Date()) || !r.datePicked) { r.date = onceDate(r.times); r.datePicked = false; }
  }
  t.reminder = r;
  fillReminder();
  changed();
}

dt.text.addEventListener('input', () => {
  const t = curTask(); if (!t) return;
  touch();
  t.text = dt.text.value.replace(/\s*\n\s*/g, ' ');
  autosize(dt.text);
  if (t.text.trim()) changed();
});
dt.text.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); dt.note.focus(); }
});
dt.text.addEventListener('blur', () => {
  const t = curTask(); if (!t) return;
  t.text = t.text.replace(/\s+/g, ' ').trim() || dt.text.dataset.orig || 'Без названия';
  dt.text.value = t.text;
  changed();
});

dt.note.addEventListener('input', () => {
  const t = curTask(); if (!t) return;
  touch();
  t.note = dt.note.value;
  renderLinks();
  changed();
});
// ---------- ссылки в заметке ----------
// Ссылки подчёркиваются слоем под текстом; клик по ссылке открывает её в браузере.
const links = $('#dt-links');
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"«»]+|\b[\w.+-]+@[\w-]+\.[\w.-]+\b/gi;
function cleanUrl(u) { return u.replace(/[),.;:!?»"']+$/, ''); }
function renderLinks() {
  const text = dt.note.value;
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = cleanUrl(m[0]);
    if (m.index > last) frag.append(text.slice(last, m.index));
    const a = document.createElement('a');
    a.textContent = url;
    a.dataset.href = /^www\./i.test(url) ? `https://${url}` : url.includes('@') && !/^https?:/i.test(url) ? `mailto:${url}` : url;
    frag.append(a);
    last = m.index + url.length;
  }
  frag.append(text.slice(last) + '\n');
  links.replaceChildren(frag);
  syncLinks();
}
function syncLinks() {
  links.style.width = `${dt.note.clientWidth}px`;
  links.style.height = `${dt.note.clientHeight}px`;
  links.scrollTop = dt.note.scrollTop;
}
function linkAt(x, y) {
  for (const a of links.querySelectorAll('a')) {
    for (const r of a.getClientRects()) {
      if (x >= r.left && x <= r.right && y >= r.top - 2 && y <= r.bottom + 2) return a;
    }
  }
  return null;
}
dt.note.addEventListener('scroll', syncLinks);
new ResizeObserver(syncLinks).observe(dt.note);
dt.note.addEventListener('mousemove', (e) => dt.note.classList.toggle('on-link', !!linkAt(e.clientX, e.clientY)));
dt.note.addEventListener('mouseleave', () => dt.note.classList.remove('on-link'));
let linkDown = null;
dt.note.addEventListener('mousedown', (e) => { linkDown = e.button === 0 ? linkAt(e.clientX, e.clientY) : null; });
dt.note.addEventListener('mouseup', (e) => {
  const a = linkDown && linkAt(e.clientX, e.clientY);
  linkDown = null;
  // выделили текст мышью — это не клик по ссылке
  if (!a || dt.note.selectionStart !== dt.note.selectionEnd) return;
  api.openLink?.(a.dataset.href);
});

// списки в заметке продолжаются сами: «- пункт» + Enter → «- »
dt.note.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  const ta = dt.note;
  const pos = ta.selectionStart;
  const lineStart = ta.value.lastIndexOf('\n', pos - 1) + 1;
  const line = ta.value.slice(lineStart, pos);
  const m = line.match(/^(\s*)([-•*]|\d+[.)])\s+/);
  if (!m) return;
  e.preventDefault();
  if (line.trim() === m[0].trim()) {
    // пустой пункт — заканчиваем список
    ta.setRangeText('', lineStart, pos, 'end');
  } else {
    const num = /\d/.test(m[2]) ? `${parseInt(m[2], 10) + 1}${m[2].slice(-1)}` : m[2];
    ta.setRangeText(`\n${m[1]}${num} `, pos, ta.selectionEnd, 'end');
  }
  ta.dispatchEvent(new Event('input'));
});

// ---------- вложения в заметке ----------
const files = { box: $('#dt-files'), sheet: $('#dt-sheet'), drop: $('#dt-drop'), attach: $('#dt-attach') };
const canAttach = !!api.pickFiles;
if (!canAttach) files.sheet.querySelector('.note-bar').hidden = true;

function fmtSize(n) {
  if (n < 1024) return `${n} Б`;
  if (n < 1048576) return `${Math.round(n / 1024)} КБ`;
  const mb = n / 1048576;
  return `${mb < 10 ? mb.toFixed(1).replace('.', ',') : Math.round(mb)} МБ`;
}
function extKind(name) {
  const e = (name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';
  const kind = e === 'pdf' ? 'pdf' : /^(docx?|rtf|odt|txt)$/.test(e) ? 'doc' : /^(xlsx?|csv|ods)$/.test(e) ? 'xls'
    : /^(pptx?|odp)$/.test(e) ? 'ppt' : /^(zip|rar|7z|gz)$/.test(e) ? 'zip' : '';
  return { label: (e || 'файл').slice(0, 4).toUpperCase(), kind };
}

function renderFiles() {
  const t = curTask();
  const list = (t && t.files) || [];
  files.box.hidden = !list.length;
  files.box.replaceChildren(...list.map((f) => {
    const b = document.createElement('button');
    b.className = 'file' + (f.image ? ' img' : '');
    b.dataset.id = f.id;
    b.title = `${f.name}\n${fmtSize(f.size)}. Клик открывает, правая кнопка покажет в папке`;
    if (f.image) {
      const img = document.createElement('img');
      img.src = `stickfile://thumb/${f.id}`;
      img.alt = f.name;
      img.draggable = false;
      // если картинку не удалось показать, рисуем обычную карточку файла
      img.onerror = () => { b.classList.remove('img'); img.remove(); b.prepend(...fileCard(f)); };
      b.append(img);
    } else b.append(...fileCard(f));
    const rm = document.createElement('span');
    rm.className = 'rm';
    rm.title = 'Убрать файл';
    rm.innerHTML = '<svg><use href="#i-x"/></svg>';
    b.append(rm);
    return b;
  }));
}
function fileCard(f) {
  const { label, kind } = extKind(f.name);
  const ext = document.createElement('span');
  ext.className = `ext ${kind}`;
  ext.textContent = label;
  const info = document.createElement('span');
  info.className = 'fi';
  const fn = document.createElement('span'); fn.className = 'fn'; fn.textContent = f.name;
  const fs = document.createElement('span'); fs.className = 'fs'; fs.textContent = fmtSize(f.size);
  info.append(fn, fs);
  return [ext, info];
}

const ERR = {
  big: (r) => `«${r.name}» больше ${fmtSize(api.maxFileSize?.() || 104857600)}, такой файл не прикрепить`,
  folder: (r) => `«${r.name}» это папка. Прикрепить можно только файлы`,
  notfound: (r) => `Не нашёл файл «${r.name}»`,
  write: (r) => `Не удалось сохранить «${r.name}»`,
};
function addResults(results) {
  const t = curTask();
  if (!t) return;
  const ok = results.filter((r) => r && r.id);
  const bad = results.filter((r) => r && r.error);
  if (ok.length) {
    touch();
    t.files = [...(t.files || []), ...ok];
    renderFiles();
    changed();
  }
  if (bad.length) showSnack(bad.length === 1 ? ERR[bad[0].error](bad[0]) : `Не удалось прикрепить файлов: ${bad.length}. Слишком большие или это папки`);
  else if (ok.length) showSnack(ok.length === 1 ? 'Файл прикреплён' : `Прикреплено файлов: ${ok.length}`);
}

const pad2 = (n) => String(n).padStart(2, '0');
function shotName(type) {
  const d = new Date();
  const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  return `Скриншот ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}.${pad2(d.getMinutes())}.${ext}`;
}

// Файлы из буфера обмена или перетаскивания: с путём копируем с диска, без пути (скриншот) передаём содержимое
async function attachFileList(list, { fromClipboard = false } = {}) {
  if (!canAttach || !curTask()) return;
  const arr = [...list];
  const paths = [];
  const blobs = [];
  for (const f of arr) {
    const p = api.filePath(f);
    if (p) paths.push(p); else blobs.push(f);
  }
  const max = api.maxFileSize();
  const results = paths.length ? await api.addFilePaths(paths) : [];
  for (const f of blobs) {
    const name = fromClipboard && /^image\.\w+$/i.test(f.name) ? shotName(f.type) : f.name || shotName(f.type || 'image/png');
    if (f.size > max) { results.push({ error: 'big', name }); continue; }
    results.push(await api.addFileBuffer(name, await f.arrayBuffer()));
  }
  addResults(results);
}

files.attach.addEventListener('click', async () => {
  if (!curTask()) return;
  addResults(await api.pickFiles());
});

files.box.addEventListener('click', async (e) => {
  const tile = e.target.closest('.file');
  if (!tile) return;
  if (e.target.closest('.rm')) { removeFile(tile.dataset.id); return; }
  const r = await api.openFile(tile.dataset.id);
  if (r === 'missing') showSnack('Файл не найден в папке программы');
  else if (r !== 'ok') showSnack('Windows не смогла открыть этот файл');
});
files.box.addEventListener('contextmenu', (e) => {
  const tile = e.target.closest('.file');
  if (tile) { e.preventDefault(); api.revealFile(tile.dataset.id); }
});
files.box.addEventListener('keydown', (e) => {
  const tile = e.target.closest('.file');
  if (tile && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); e.stopPropagation(); removeFile(tile.dataset.id); }
});

function removeFile(id) {
  const t = curTask();
  if (!t || !t.files) return;
  const f = t.files.find((x) => x.id === id);
  if (!f) return;
  remember();
  detailSnapshotTaken = true;
  t.files = t.files.filter((x) => x !== f);
  renderFiles();
  changed();
  // сам файл остаётся в папке программы ещё 7 дней, поэтому его можно вернуть
  showSnack(`Убран файл «${f.name}»`, 'Вернуть', undo);
}

// Ctrl+V: скриншот или файлы, скопированные в Проводнике
document.addEventListener('paste', (e) => {
  if (!detailId || !canAttach) return;
  const cd = e.clipboardData;
  const list = [...(cd?.files || [])];
  if (!list.length) return;
  const fromDisk = list.some((f) => api.filePath(f));
  const hasText = !!(cd.getData('text/plain') || '').trim();
  // при копировании текста из Word в буфере бывает и картинка: тогда вставляем текст
  if (!fromDisk && hasText) return;
  e.preventDefault();
  attachFileList(list, { fromClipboard: true });
});

// Перетаскивание файлов в открытую задачу
let dragDepth = 0;
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth += 1;
  if (detailId && canAttach) files.drop.hidden = false;
});
document.addEventListener('dragleave', (e) => {
  if (!isFileDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) files.drop.hidden = true;
});
document.addEventListener('dragover', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = detailId && canAttach ? 'copy' : 'none';
});
document.addEventListener('drop', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  files.drop.hidden = true;
  if (detailId) attachFileList(e.dataTransfer.files);
  else showSnack('Откройте задачу и перетащите файл в неё');
});

dt.cb.addEventListener('click', () => { if (detailId) { toggle(detailId); fillDetail(); } });
$('#dt-back').addEventListener('click', closeDetail);
$('#dt-del').addEventListener('click', () => {
  const id = detailId;
  closeDetail();
  removeTask(id);
});

$('#rem-add').addEventListener('click', () => {
  const now = new Date();
  const h = (now.getHours() + 1) % 24;
  setReminder({ times: [`${String(h).padStart(2, '0')}:00`], repeat: 'once', days: [] });
  dt.times.querySelector('.time')?.focus();
});
// поле времени: всегда 24 часа; понимает «9», «930», «9.30», «18:5»
function normTime(v) {
  const digits = String(v).trim().replace(/[^\d:.,\s]/g, '');
  let h, m;
  const sep = digits.match(/^(\d{1,2})\s*[:.,\s]\s*(\d{1,2})$/);
  if (sep) { h = +sep[1]; m = +sep[2]; }
  else if (/^\d{1,2}$/.test(digits)) { h = +digits; m = 0; }
  else if (/^\d{3,4}$/.test(digits)) { h = +digits.slice(0, -2); m = +digits.slice(-2); }
  else return null;
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
const curTimes = () => S.timesOf(curTask()?.reminder);

// времена напоминания: поле на каждое время, крестик убирает, «+ время» добавляет
let renderingTimes = false;
function renderTimes() {
  if (renderingTimes) return;
  renderingTimes = true;
  try { renderTimesNow(); } finally { renderingTimes = false; }
}
function renderTimesNow() {
  const times = curTimes();
  const shown = [...dt.times.querySelectorAll('.time')].map((i) => i.dataset.t);
  if (shown.join() === times.join()) return;
  let add = dt.times.querySelector('.t-add');
  if (!add) {
    add = document.createElement('button');
    add.className = 't-add';
    add.title = 'Напомнить ещё раз в этот день';
    add.innerHTML = '<svg><use href="#i-plus"/></svg>время';
  }
  dt.times.querySelectorAll('.tchip').forEach((c) => c.remove());
  dt.times.prepend(...times.map((t) => {
    const w = document.createElement('span');
    w.className = 'tchip';
    w.innerHTML = `<input type="text" class="time" inputmode="numeric" maxlength="5" aria-label="Время, часы и минуты" title="↑ ↓ — плюс-минус 15 минут">`
      + (times.length > 1 ? '<button class="tx" title="Убрать это время" tabindex="-1"><svg><use href="#i-x"/></svg></button>' : '');
    const inp = w.querySelector('input');
    inp.value = t;
    inp.dataset.t = t;
    return w;
  }));
  dt.times.append(add);
}
function commitTime(inp, { keepFocus = false } = {}) {
  const t = normTime(inp.value);
  const old = inp.dataset.t;
  if (!t) { inp.value = old; return; }
  inp.value = t;
  if (t === old) return;
  setReminder({ times: curTimes().map((x) => (x === old ? t : x)) });
  if (keepFocus) {
    const again = [...dt.times.querySelectorAll('.time')].find((i) => i.dataset.t === t);
    again?.focus();
  }
}
dt.times.addEventListener('focusout', (e) => { if (!renderingTimes && e.target.classList.contains('time')) commitTime(e.target); });
dt.times.addEventListener('focusin', (e) => { if (e.target.classList.contains('time')) e.target.select(); });
dt.times.addEventListener('keydown', (e) => {
  const inp = e.target.closest('.time');
  if (!inp) return;
  if (e.key === 'Enter') { e.preventDefault(); commitTime(inp, { keepFocus: true }); }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const [h, m] = (normTime(inp.value) || inp.dataset.t || '09:00').split(':').map(Number);
    const step = (e.shiftKey ? 60 : 15) * (e.key === 'ArrowUp' ? 1 : -1);
    let total = h * 60 + m;
    total = e.shiftKey ? total + step : Math.round((total + step) / 15) * 15;
    total = ((total % 1440) + 1440) % 1440;
    inp.value = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    commitTime(inp, { keepFocus: true });
  }
});
dt.times.addEventListener('click', (e) => {
  const x = e.target.closest('.tx');
  if (x) {
    const t = x.parentElement.querySelector('.time').dataset.t;
    setReminder({ times: curTimes().filter((v) => v !== t) });
    return;
  }
  if (e.target.closest('.t-add')) {
    const times = curTimes();
    const [h, m] = (times[times.length - 1] || '09:00').split(':').map(Number);
    // через 3 часа после последнего, но не позже 23:30
    let total = h * 60 + m + 180 < 1440 ? h * 60 + m + 180 : Math.min(h * 60 + m + 60, 23 * 60 + 30);
    while (times.includes(`${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`)) total = (total + 60) % 1440;
    const t = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    setReminder({ times: [...times, t] });
    [...dt.times.querySelectorAll('.time')].find((i) => i.dataset.t === t)?.focus();
  }
});
// ---------- день разового напоминания ----------
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
let calMonth = null;
function renderDates(r) {
  const once = r.repeat === 'once';
  dt.dates.hidden = !once;
  if (!once) { dt.cal.hidden = true; return; }
  const now = new Date();
  const today = S.ymd(now), tomorrow = S.ymd(S.addDays(now, 1));
  const other = r.date !== today && r.date !== tomorrow;
  dt.dates.querySelector('[data-when="today"]').setAttribute('aria-pressed', String(r.date === today));
  dt.dates.querySelector('[data-when="tomorrow"]').setAttribute('aria-pressed', String(r.date === tomorrow));
  const pick = $('#rem-pick');
  pick.setAttribute('aria-pressed', String(other));
  if (other) {
    const d = S.fromYmd(r.date);
    pick.querySelector('span').textContent = `${S.DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MONTHS_GEN[d.getMonth()].slice(0, 3)}`;
  } else pick.querySelector('span').textContent = 'Дата…';
  if (!dt.cal.hidden) renderCal();
}
function renderCal() {
  const r = curTask()?.reminder;
  const now = new Date();
  const today = S.startOfDay(now);
  if (!calMonth) {
    const base = r?.date ? S.fromYmd(r.date) : now;
    calMonth = new Date(base.getFullYear(), base.getMonth(), 1);
  }
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('#cal-title').textContent = `${MONTHS[m].charAt(0).toUpperCase() + MONTHS[m].slice(1)} ${y}`;
  const minMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  dt.cal.querySelector('[data-nav="-1"]').disabled = calMonth <= minMonth;
  dt.cal.querySelector('[data-nav="1"]').disabled = calMonth >= new Date(now.getFullYear() + 1, now.getMonth(), 1);
  const grid = $('#cal-grid');
  const cells = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((w, i) => `<span class="wd${i > 4 ? ' we' : ''}">${w}</span>`);
  const lead = (new Date(y, m, 1).getDay() + 6) % 7; // понедельник первым
  for (let i = 0; i < lead; i++) cells.push('<span></span>');
  const days = new Date(y, m + 1, 0).getDate();
  for (let d = 1; d <= days; d++) {
    const day = new Date(y, m, d);
    const key = S.ymd(day);
    const cls = [key === S.ymd(today) ? 'today' : '', key === r?.date ? 'sel' : ''].filter(Boolean).join(' ');
    cells.push(`<button data-date="${key}"${cls ? ` class="${cls}"` : ''}${day < today ? ' disabled' : ''}>${d}</button>`);
  }
  grid.innerHTML = cells.join('');
}
function toggleCal(show = dt.cal.hidden) {
  dt.cal.hidden = !show;
  if (show) { calMonth = null; renderCal(); dt.cal.querySelector('.sel, .today:not(:disabled), button[data-date]:not(:disabled)')?.focus(); }
}
dt.dates.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const now = new Date();
  if (b.dataset.when === 'today') { setReminder({ date: S.ymd(now) }); toggleCal(false); }
  else if (b.dataset.when === 'tomorrow') { setReminder({ date: S.ymd(S.addDays(now, 1)) }); toggleCal(false); }
  else toggleCal();
});
dt.cal.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav) { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + Number(nav.dataset.nav), 1); renderCal(); return; }
  const day = e.target.closest('[data-date]');
  if (day && !day.disabled) { setReminder({ date: day.dataset.date }); toggleCal(false); }
});
dt.cal.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); toggleCal(false); $('#rem-pick').focus(); } });
document.addEventListener('pointerdown', (e) => {
  if (!dt.cal.hidden && !e.target.closest('#rem-cal, #rem-pick')) toggleCal(false);
});

dt.repeat.addEventListener('change', () => {
  const patch = { repeat: dt.repeat.value };
  const cur = curTask()?.reminder;
  if (patch.repeat === 'days' && !(cur?.days || []).length) patch.days = [new Date().getDay()];
  setReminder(patch);
});
dt.days.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = Number(b.dataset.day);
  const cur = new Set(curTask()?.reminder?.days || []);
  if (cur.has(d)) { if (cur.size === 1) return; cur.delete(d); } else cur.add(d);
  setReminder({ days: [...cur] });
});
$('#rem-remove').addEventListener('click', () => {
  const t = curTask(); if (!t) return;
  touch();
  t.reminder = null;
  fillReminder();
  changed();
  $('#rem-add').focus();
});

// ---------- обновление ----------
function applyUpdate(st) {
  const ready = st && st.status === 'ready';
  $('#update').hidden = !ready;
  if (ready) $('#update-text').textContent = `Готова версия ${st.version}. Задачи сохранятся`;
}
applyUpdate(api.getUpdate?.());
api.onUpdateState?.(applyUpdate);
$('#update-btn').addEventListener('click', () => { flushSave(); api.installUpdate?.(); });

// ---------- старт ----------
function focusAdd() {
  if (detailId) closeDetail();
  input.focus();
  input.select();
}
api.onFocusAdd?.(focusAdd);

// из уведомлений
api.onTaskDone?.((id) => { const t = findTask(id); if (t && !t.done) toggle(id); });
api.onTaskOpen?.((id) => { if (findTask(id)) openDetail(id); });
api.onReminderFired?.((ids) => {
  refreshChips();
  ids.forEach((id) => {
    const el = els.get(id);
    if (!el) return;
    el.classList.remove('ring'); void el.offsetWidth; el.classList.add('ring');
    el.addEventListener('animationend', () => el.classList.remove('ring'), { once: true });
  });
});

applyTheme();
renderDate();
scheduleMidnight();
window.addEventListener('focus', () => { renderDate(); rollover(); refreshChips(); });
setInterval(() => { rollover(); refreshChips(); if (detailId) updateRemDesc(); }, 20 * 1000);
rollover();
render();
input.focus();
