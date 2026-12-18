// =====================================================================
// Mi Agenda — aplicación principal
// =====================================================================
import {
  openDB, tasksRepo, ordersRepo, getMeta, setMeta, uuid,
  exportData, importData, validateBackup, createSnapshot, listSnapshots, restoreSnapshot,
  maybeDailySnapshot, purgeOldTrash, requestPersistence, isPersisted,
} from './db.js';
import {
  today, addDays, diffDays, parseDate, toISODate, longDate, longDateYear, monthTitle, relDate,
  fmtMoney, parseMoney, esc, normalize, waLink, pad,
} from './utils.js';

export const APP_VERSION = '1.0.0';

// ---------- Constantes ----------
const DEFAULT_CATEGORIES = ['Personal', 'Rearmate', 'Trabajo freelance', 'Compras', 'Trámites', 'Otros'];
const DEFAULT_DELIVERY = ['Retiro en persona', 'Envío a domicilio', 'Correo / encomienda', 'Punto de encuentro'];

const PRIORITIES = [
  { v: 'baja', l: 'Baja' },
  { v: 'media', l: 'Media' },
  { v: 'alta', l: 'Alta' },
];
const TASK_STATUS = [
  { v: 'pendiente', l: 'Pendiente' },
  { v: 'en_proceso', l: 'En proceso' },
  { v: 'completada', l: 'Completada' },
];
const ORDER_STATUS = [
  { v: 'nuevo', l: 'Nuevo', c: 'accent' },
  { v: 'pendiente', l: 'Pendiente de preparación', s: 'Pendiente', c: 'orange' },
  { v: 'preparando', l: 'En preparación', c: 'purple' },
  { v: 'listo', l: 'Listo para entregar', s: 'Listo', c: 'green' },
  { v: 'entregado', l: 'Entregado', c: '' },
  { v: 'cancelado', l: 'Cancelado', c: 'red' },
];
const ORDER_STATUS_MAP = Object.fromEntries(ORDER_STATUS.map((s) => [s.v, s]));
const ACTIVE_ORDER = (o) => o.status !== 'entregado' && o.status !== 'cancelado';
const CAT_COLORS = ['#2f6fed', '#8357d6', '#2b9a5a', '#f08c00', '#e5383b', '#8e8e93', '#0aa5b8', '#d6336c'];

const TITLES = { hoy: 'Hoy', tareas: 'Tareas', pedidos: 'Pedidos', calendario: 'Calendario' };

// ---------- Estado ----------
const state = {
  tasks: [],
  orders: [],
  categories: DEFAULT_CATEGORIES,
  deliveryMethods: DEFAULT_DELIVERY,
  theme: 'auto',
  lastExportAt: null,
  view: 'hoy',
  ui: {
    taskFilter: 'activas', taskCat: 'todas', taskQuery: '',
    orderFilter: 'activos', orderStatus: 'todos', orderQuery: '',
    calMode: 'mes', calSel: today(), calY: new Date().getFullYear(), calM: new Date().getMonth(),
    showDoneToday: false,
  },
  renderedDay: today(),
};

const liveTasks = () => state.tasks.filter((t) => !t.deletedAt);
const liveOrders = () => state.orders.filter((o) => !o.deletedAt);
const balanceOf = (o) => Math.round(((Number(o.total) || 0) - (Number(o.deposit) || 0)) * 100) / 100;

async function reload() {
  [state.tasks, state.orders] = await Promise.all([tasksRepo.all(), ordersRepo.all()]);
}

// ---------- Utilidades de interfaz ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function catColor(cat) {
  const i = state.categories.indexOf(cat);
  return CAT_COLORS[(i < 0 ? state.categories.length : i) % CAT_COLORS.length];
}

let toastTimer = null;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) $('button', el).onclick = () => { hideToast(); action.run(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2500);
}
function hideToast() { $('#toast').classList.remove('show'); }

function haptic() { if (navigator.vibrate) navigator.vibrate(10); }

// ---------- Hojas modales (con pila para volver atrás) ----------
const sheetStack = [];

function openSheet(builder, { replace = false } = {}) {
  if (replace) sheetStack.pop();
  sheetStack.push(builder);
  renderSheet(true);
}

function renderSheet(animate) {
  const root = $('#sheet-root');
  const builder = sheetStack[sheetStack.length - 1];
  if (!builder) {
    const sheet = $('.sheet', root);
    const back = $('.sheet-backdrop', root);
    if (sheet) {
      sheet.classList.remove('open'); back.classList.remove('open');
      setTimeout(() => { if (!sheetStack.length) root.innerHTML = ''; }, 280);
    }
    document.body.style.overflow = '';
    return;
  }
  const cfg = builder();
  const wasOpen = !!$('.sheet.open', root);
  root.innerHTML = `
    <div class="sheet-backdrop ${wasOpen || !animate ? 'open' : ''}"></div>
    <div class="sheet ${wasOpen || !animate ? 'open' : ''}" role="dialog" aria-modal="true" aria-label="${esc(cfg.title)}">
      <div class="sheet-head">
        <button type="button" class="link-btn left" data-sheet="close">${esc(cfg.left || (sheetStack.length > 1 ? 'Atrás' : 'Cerrar'))}</button>
        <h3>${esc(cfg.title)}</h3>
        <button type="button" class="link-btn right" data-sheet="ok" ${cfg.right ? '' : 'style="visibility:hidden"'}>${esc(cfg.right || '·')}</button>
      </div>
      <div class="sheet-body">${cfg.html}</div>
    </div>`;
  document.body.style.overflow = 'hidden';
  const sheet = $('.sheet', root);
  if (animate && !wasOpen) {
    sheet.getBoundingClientRect();
    requestAnimationFrame(() => { sheet.classList.add('open'); $('.sheet-backdrop', root).classList.add('open'); });
  }
  $('[data-sheet="close"]', root).onclick = () => (cfg.onClose ? cfg.onClose() : closeSheet());
  if (cfg.right) $('[data-sheet="ok"]', root).onclick = () => cfg.onRight();
  $('.sheet-backdrop', root).onclick = () => { if (cfg.dismissable !== false) closeSheet(); };
  if (cfg.mount) cfg.mount(sheet);
}

function closeSheet(all = false) {
  if (all) sheetStack.length = 0; else sheetStack.pop();
  renderSheet(false);
}

function confirmSheet({ title, message, confirm, danger = true }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; closeSheet(); resolve(v); } };
    openSheet(() => ({
      title,
      left: 'Cancelar',
      onClose: () => finish(false),
      html: `<div class="info-box">${message}</div>
        <button type="button" class="btn ${danger ? 'danger' : ''}" data-yes>${esc(confirm)}</button>
        <div style="height:10px"></div>
        <button type="button" class="btn secondary" data-no>Cancelar</button>`,
      mount: (el) => {
        $('[data-yes]', el).onclick = () => finish(true);
        $('[data-no]', el).onclick = () => finish(false);
      },
    }));
  });
}

// ---------- Componentes ----------
function taskRow(t, { showDate = true } = {}) {
  const done = t.status === 'completada';
  const late = !done && t.date && t.date < today();
  const cls = done ? 'on' : t.status === 'en_proceso' ? 'inprog' : t.priority === 'alta' ? 'prio-alta' : t.priority === 'media' ? 'prio-media' : '';
  const sub = [];
  if (showDate && t.date) sub.push(`<span class="${late ? 'money-red' : ''}">${esc(relDate(t.date))}</span>`);
  if (t.time) sub.push(`<span>${esc(t.time)}</span>`);
  sub.push(`<span style="display:inline-flex;align-items:center;gap:5px"><i class="dot" style="background:${catColor(t.category)}"></i>${esc(t.category || 'Otros')}</span>`);
  if (t.status === 'en_proceso') sub.push('<span class="tag accent">En proceso</span>');
  if (!done && t.priority === 'alta') sub.push('<span class="tag red">Alta</span>');
  return `
    <div class="row ${done ? 'done' : ''}" data-task="${esc(t.id)}" role="button" tabindex="0">
      <button type="button" class="check ${cls}" data-toggle="${esc(t.id)}" aria-label="${done ? 'Marcar como pendiente' : 'Completar'}"></button>
      <div class="row-main">
        <div class="row-title">${esc(t.title)}</div>
        <div class="row-sub">${sub.join('')}</div>
      </div>
    </div>`;
}

function orderTag(status) {
  const s = ORDER_STATUS_MAP[status] || ORDER_STATUS[0];
  return `<span class="tag ${s.c}">${esc(s.s || s.l)}</span>`;
}

function orderRow(o, { reason } = {}) {
  const bal = balanceOf(o);
  const active = ACTIVE_ORDER(o);
  const late = active && o.deliveryDate && o.deliveryDate < today();
  const sub = [orderTag(o.status)];
  if (reason) sub.push(reason);
  else if (o.deliveryDate) sub.push(`<span class="${late ? 'money-red' : ''}">Entrega: ${esc(relDate(o.deliveryDate))}</span>`);
  else if (active) sub.push('<span>Sin fecha de entrega</span>');
  const right = o.status === 'cancelado' ? '' : bal > 0
    ? `<strong class="money-red">${fmtMoney(bal)}</strong>saldo`
    : `<strong class="money-green">Pagado</strong>${fmtMoney(o.total)}`;
  return `
    <div class="row no-check" data-order="${esc(o.id)}" role="button" tabindex="0">
      <div class="row-main">
        <div class="row-title">${esc(o.client || 'Sin nombre')}</div>
        <div class="row-sub"><span style="color:var(--text)">${esc(o.product || '—')}${Number(o.quantity) > 1 ? ` × ${esc(o.quantity)}` : ''}</span></div>
        <div class="row-sub">${sub.join('')}</div>
      </div>
      <div class="row-right">${right}</div>
    </div>`;
}

function section(title, count, inner, { danger = false, extra = '' } = {}) {
  return `<section class="section">
    <div class="section-head ${danger ? 'danger' : ''}"><h2>${esc(title)}</h2>${extra || (count != null ? `<span class="count">${count}</span>` : '')}</div>
    <div class="card">${inner}</div>
  </section>`;
}

function sortTasks(a, b) {
  const pr = { alta: 0, media: 1, baja: 2 };
  return (a.date || '9999').localeCompare(b.date || '9999')
    || (a.time || '99:99').localeCompare(b.time || '99:99')
    || (pr[a.priority] ?? 1) - (pr[b.priority] ?? 1)
    || (a.createdAt || '').localeCompare(b.createdAt || '');
}
const sortOrders = (a, b) => (a.deliveryDate || '9999').localeCompare(b.deliveryDate || '9999') || (a.createdAt || '').localeCompare(b.createdAt || '');

// =====================================================================
// VISTA: HOY
// =====================================================================
function viewHoy() {
  const t0 = today();
  const tasks = liveTasks();
  const pend = tasks.filter((t) => t.status !== 'completada');
  const todayTasks = pend.filter((t) => t.date === t0).sort(sortTasks);
  const lateTasks = pend.filter((t) => t.date && t.date < t0).sort(sortTasks);
  const doneToday = tasks.filter((t) => t.status === 'completada' && t.date === t0);
  const active = liveOrders().filter(ACTIVE_ORDER);

  const attention = [];
  const attentionIds = new Set();
  for (const o of active.slice().sort(sortOrders)) {
    let reason = null;
    if (o.deliveryDate && o.deliveryDate < t0) reason = `<span class="tag red">Entrega atrasada · ${esc(relDate(o.deliveryDate))}</span>`;
    else if (o.deliveryDate === t0) reason = '<span class="tag orange">Se entrega hoy</span>';
    else if (o.deliveryDate === addDays(t0, 1) && o.status !== 'listo') reason = '<span class="tag orange">Mañana · preparar</span>';
    else if (o.status === 'nuevo') reason = '<span>Nuevo, sin confirmar</span>';
    else if (!o.deliveryDate) reason = '<span>Sin fecha de entrega</span>';
    if (reason) { attention.push(orderRow(o, { reason })); attentionIds.add(o.id); }
  }
  const upcoming = active
    .filter((o) => !attentionIds.has(o.id) && o.deliveryDate && o.deliveryDate > t0 && o.deliveryDate <= addDays(t0, 7))
    .sort(sortOrders);
  const toCollect = active.reduce((s, o) => s + Math.max(balanceOf(o), 0), 0);

  const showBackupBanner = (state.tasks.length + state.orders.length) >= 3 &&
    (!state.lastExportAt || Date.now() - new Date(state.lastExportAt).getTime() > 7 * 86400000);

  return `
    <p class="subtitle">${esc(longDate(t0))}</p>
    ${showBackupBanner ? `<div class="banner"><span style="flex:1">${state.lastExportAt ? 'Hace más de una semana que no guardás una copia de seguridad.' : 'Todavía no guardaste ninguna copia de seguridad.'}</span><button type="button" class="btn small" data-action="export">Guardar</button></div>` : ''}
    <div class="stats">
      <button type="button" class="stat accent" data-go="tareas"><span class="n">${todayTasks.length}</span><span class="l">Para hoy</span></button>
      <button type="button" class="stat ${lateTasks.length ? 'red' : ''}" data-go="tareas"><span class="n">${lateTasks.length}</span><span class="l">Atrasadas</span></button>
      <button type="button" class="stat orange" data-go="pedidos"><span class="n">${active.length}</span><span class="l">Pedidos activos</span></button>
      <button type="button" class="stat green" data-go="pedidos"><span class="n" style="font-size:${toCollect >= 1e6 ? 20 : 24}px;line-height:34px">${fmtMoney(toCollect)}</span><span class="l">Por cobrar</span></button>
    </div>

    ${lateTasks.length ? section('Atrasadas', lateTasks.length, lateTasks.map((t) => taskRow(t)).join(''), { danger: true }) : ''}

    ${section('Para hoy', todayTasks.length,
      todayTasks.length ? todayTasks.map((t) => taskRow(t, { showDate: false })).join('')
        : `<div class="empty">${doneToday.length ? '¡Terminaste todo lo de hoy! 🎉' : 'No hay tareas para hoy.'}</div>`)}
    ${doneToday.length ? `
      <button type="button" class="link-btn" data-action="toggle-done" style="margin:4px 4px 0">${state.ui.showDoneToday ? 'Ocultar' : 'Ver'} completadas hoy (${doneToday.length})</button>
      ${state.ui.showDoneToday ? `<div class="card" style="margin-top:6px">${doneToday.map((t) => taskRow(t, { showDate: false })).join('')}</div>` : ''}` : ''}

    ${section('Pedidos que requieren atención', null,
      attention.length ? attention.join('') : '<div class="empty">Ningún pedido requiere atención.</div>',
      { extra: '<button type="button" class="link-btn" data-action="new-order">+ Pedido</button>' })}

    ${section('Próximas entregas', upcoming.length,
      upcoming.length ? upcoming.map((o) => orderRow(o)).join('') : '<div class="empty">No hay entregas en los próximos 7 días.</div>')}
  `;
}

// =====================================================================
// VISTA: TAREAS
// =====================================================================
function viewTareas() {
  const ui = state.ui;
  const t0 = today();
  const q = normalize(ui.taskQuery);
  let list = liveTasks();
  if (ui.taskCat !== 'todas') list = list.filter((t) => t.category === ui.taskCat);
  if (q) list = list.filter((t) => normalize(`${t.title} ${t.description} ${t.category}`).includes(q));
  if (ui.taskFilter === 'activas') list = list.filter((t) => t.status !== 'completada');
  if (ui.taskFilter === 'en_proceso') list = list.filter((t) => t.status === 'en_proceso');
  if (ui.taskFilter === 'completadas') list = list.filter((t) => t.status === 'completada');

  const seg = [['activas', 'Activas'], ['en_proceso', 'En proceso'], ['completadas', 'Hechas'], ['todas', 'Todas']]
    .map(([v, l]) => `<button type="button" class="${ui.taskFilter === v ? 'on' : ''}" data-taskfilter="${v}">${l}</button>`).join('');
  const chips = ['todas', ...state.categories]
    .map((c) => `<button type="button" class="chip ${ui.taskCat === c ? 'on' : ''}" data-taskcat="${esc(c)}">${c === 'todas' ? 'Todas' : esc(c)}</button>`).join('');

  let body = '';
  if (!list.length) {
    body = `<div class="big-empty"><span class="emoji">✅</span>${q || ui.taskCat !== 'todas' ? 'No hay tareas que coincidan.' : ui.taskFilter === 'completadas' ? 'Todavía no completaste tareas.' : 'No tenés tareas pendientes.<br>Tocá <b>+</b> para agregar una.'}</div>`;
  } else if (ui.taskFilter === 'completadas') {
    list.sort((a, b) => (b.completedAt || b.updatedAt || '').localeCompare(a.completedAt || a.updatedAt || ''));
    body = section('Completadas', list.length, list.map((t) => taskRow(t)).join(''));
  } else {
    const groups = [
      ['Atrasadas', (t) => t.status !== 'completada' && t.date && t.date < t0, true],
      ['Hoy', (t) => t.date === t0],
      ['Mañana', (t) => t.date === addDays(t0, 1)],
      ['Próximos 7 días', (t) => t.date > addDays(t0, 1) && t.date <= addDays(t0, 7)],
      ['Más adelante', (t) => t.date > addDays(t0, 7)],
      ['Anteriores', (t) => t.date && t.date < t0],
      ['Sin fecha', () => true],
    ];
    const used = new Set();
    list.sort(sortTasks);
    for (const [name, fn, danger] of groups) {
      const g = list.filter((t) => !used.has(t.id) && fn(t));
      g.forEach((t) => used.add(t.id));
      if (g.length) body += section(name, g.length, g.map((t) => taskRow(t, { showDate: name !== 'Hoy' && name !== 'Mañana' })).join(''), { danger });
    }
  }

  return `
    <input type="search" class="search" placeholder="Buscar tareas" value="${esc(ui.taskQuery)}" data-search="task" enterkeyhint="search">
    <div class="segmented">${seg}</div>
    <div class="chips">${chips}</div>
    <div id="list-area">${body}</div>`;
}

// =====================================================================
// VISTA: PEDIDOS
// =====================================================================
function viewPedidos() {
  const ui = state.ui;
  const q = normalize(ui.orderQuery);
  const all = liveOrders();
  const active = all.filter(ACTIVE_ORDER);
  const toCollect = active.reduce((s, o) => s + Math.max(balanceOf(o), 0), 0);
  const ready = active.filter((o) => o.status === 'listo').length;

  let list = all;
  if (ui.orderFilter === 'activos') list = active;
  if (ui.orderFilter === 'entregados') list = all.filter((o) => o.status === 'entregado');
  if (ui.orderFilter === 'cancelados') list = all.filter((o) => o.status === 'cancelado');
  if (ui.orderFilter === 'activos' && ui.orderStatus !== 'todos') list = list.filter((o) => o.status === ui.orderStatus);
  if (q) list = list.filter((o) => normalize(`${o.client} ${o.product} ${o.phone} ${o.notes}`).includes(q));
  if (ui.orderFilter === 'activos') list.sort(sortOrders);
  else list.sort((a, b) => (b.deliveryDate || b.orderDate || '').localeCompare(a.deliveryDate || a.orderDate || ''));

  const seg = [['activos', 'Activos'], ['entregados', 'Entregados'], ['cancelados', 'Cancelados'], ['todos', 'Todos']]
    .map(([v, l]) => `<button type="button" class="${ui.orderFilter === v ? 'on' : ''}" data-orderfilter="${v}">${l}</button>`).join('');
  const chips = ui.orderFilter === 'activos'
    ? `<div class="chips">${[['todos', 'Todos los estados'], ...ORDER_STATUS.filter((s) => ACTIVE_ORDER({ status: s.v })).map((s) => [s.v, s.s || s.l])]
      .map(([v, l]) => {
        const n = v === 'todos' ? active.length : active.filter((o) => o.status === v).length;
        return `<button type="button" class="chip ${ui.orderStatus === v ? 'on' : ''}" data-orderstatus="${v}">${esc(l)} · ${n}</button>`;
      }).join('')}</div>` : '';

  return `
    <div class="order-summary">
      <div class="stat orange"><span class="n">${active.length}</span><span class="l">Activos${ready ? ` · ${ready} listos` : ''}</span></div>
      <div class="stat"><span class="n money-red" style="font-size:${toCollect >= 1e6 ? 20 : 24}px;line-height:34px">${fmtMoney(toCollect)}</span><span class="l">Saldo por cobrar</span></div>
    </div>
    <input type="search" class="search" placeholder="Buscar cliente o producto" value="${esc(ui.orderQuery)}" data-search="order" enterkeyhint="search">
    <div class="segmented">${seg}</div>
    ${chips}
    <div id="list-area">${list.length ? `<div class="card">${list.map((o) => orderRow(o)).join('')}</div>`
      : `<div class="big-empty"><span class="emoji">📦</span>${q ? 'No hay pedidos que coincidan.' : ui.orderFilter === 'activos' ? 'No hay pedidos activos.<br>Tocá <b>+</b> para registrar uno.' : 'No hay pedidos en esta lista.'}</div>`}</div>
  `;
}

// =====================================================================
// VISTA: CALENDARIO
// =====================================================================
function itemsForDay(iso) {
  const tasks = liveTasks().filter((t) => t.date === iso).sort(sortTasks);
  const orders = liveOrders().filter((o) => o.deliveryDate === iso && o.status !== 'cancelado').sort(sortOrders);
  return { tasks, orders };
}

function dayAgenda(iso, { timeline = false } = {}) {
  const { tasks, orders } = itemsForDay(iso);
  if (!tasks.length && !orders.length) return '<div class="card"><div class="empty">Nada programado para este día.</div></div>';
  let html = '';
  if (timeline) {
    const timed = tasks.filter((t) => t.time);
    const allDay = tasks.filter((t) => !t.time);
    if (allDay.length || orders.length) {
      html += section('Todo el día', allDay.length + orders.length, [...orders.map((o) => orderRow(o, { reason: '<span class="tag purple">Entrega</span>' })), ...allDay.map((t) => taskRow(t, { showDate: false }))].join(''));
    }
    if (timed.length) {
      html += section('Con horario', timed.length, timed.map((t) => taskRow(t, { showDate: false }).replace('<div class="row-main">', `<div class="time-col">${esc(t.time)}</div><div class="row-main">`)).join(''));
    }
    return html;
  }
  if (orders.length) html += section('Entregas', orders.length, orders.map((o) => orderRow(o)).join(''));
  if (tasks.length) html += section('Tareas', tasks.length, tasks.map((t) => taskRow(t, { showDate: false })).join(''));
  return html;
}

function viewCalendario() {
  const ui = state.ui;
  const t0 = today();
  const seg = `<div class="segmented"><button type="button" class="${ui.calMode === 'mes' ? 'on' : ''}" data-calmode="mes">Mes</button><button type="button" class="${ui.calMode === 'dia' ? 'on' : ''}" data-calmode="dia">Día</button></div>`;
  const arrowL = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M15 5l-7 7 7 7"/></svg>';
  const arrowR = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M9 5l7 7-7 7"/></svg>';

  if (ui.calMode === 'dia') {
    return `${seg}
      <div class="cal-head">
        <h2 style="font-size:18px">${esc(longDateYear(ui.calSel))}</h2>
        <div class="cal-nav">
          <button type="button" class="icon-btn" data-calday="-1" aria-label="Día anterior">${arrowL}</button>
          <button type="button" class="icon-btn" data-calday="1" aria-label="Día siguiente">${arrowR}</button>
        </div>
      </div>
      ${ui.calSel !== t0 ? '<button type="button" class="link-btn" data-caltoday>Ir a hoy</button>' : `<p class="subtitle" style="margin:0 4px">Hoy · ${esc(relDate(t0))}</p>`}
      <div data-swipe="day">${dayAgenda(ui.calSel, { timeline: true })}</div>`;
  }

  // Marcas por día del mes
  const marks = {};
  const mark = (d, k) => { (marks[d] ||= new Set()).add(k); };
  for (const t of liveTasks()) if (t.date) mark(t.date, t.status !== 'completada' && t.date < t0 ? 'late' : 'task');
  for (const o of liveOrders()) if (o.deliveryDate && o.status !== 'cancelado') mark(o.deliveryDate, ACTIVE_ORDER(o) && o.deliveryDate < t0 ? 'late' : 'order');

  const first = new Date(ui.calY, ui.calM, 1);
  const offset = (first.getDay() + 6) % 7; // semana empieza el lunes
  const start = new Date(ui.calY, ui.calM, 1 - offset);
  const weeks = Math.ceil((offset + new Date(ui.calY, ui.calM + 1, 0).getDate()) / 7);
  let cells = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const iso = toISODate(d);
    const m = marks[iso];
    const cls = [d.getMonth() !== ui.calM && 'other', iso === t0 && 'today', iso === ui.calSel && 'sel'].filter(Boolean).join(' ');
    cells += `<button type="button" class="cal-day ${cls}" data-calsel="${iso}" aria-label="${esc(longDate(iso))}">
      <span class="num">${d.getDate()}</span>
      <span class="marks">${m ? ['late', 'task', 'order'].filter((k) => m.has(k)).map((k) => `<i class="mk-${k}"></i>`).join('') : ''}</span>
    </button>`;
  }
  const curMonth = ui.calY === new Date().getFullYear() && ui.calM === new Date().getMonth();
  return `${seg}
    <div class="cal-head">
      <h2>${esc(monthTitle(ui.calY, ui.calM))}</h2>
      <div class="cal-nav">
        ${curMonth ? '' : '<button type="button" class="link-btn" data-caltoday>Hoy</button>'}
        <button type="button" class="icon-btn" data-calmonth="-1" aria-label="Mes anterior">${arrowL}</button>
        <button type="button" class="icon-btn" data-calmonth="1" aria-label="Mes siguiente">${arrowR}</button>
      </div>
    </div>
    <div class="card" data-swipe="month"><div class="cal-grid">${cells}</div></div>
    <div class="cal-legend"><span><i class="mk-task"></i>Tareas</span><span><i class="mk-order"></i>Entregas</span><span><i class="mk-late"></i>Atrasado</span></div>
    <div class="section-head" style="margin-top:22px"><h2>${esc(relDate(ui.calSel) === 'Hoy' ? 'Hoy' : longDate(ui.calSel))}</h2>
      <button type="button" class="link-btn" data-calmode="dia">Ver día</button></div>
    ${dayAgenda(ui.calSel)}`;
}

// =====================================================================
// FORMULARIO: TAREA
// =====================================================================
function openTaskForm(task = null, defaults = {}) {
  const isNew = !task;
  const t = task ? { ...task } : {
    title: '', description: '', date: defaults.date || today(), time: '', priority: 'media',
    category: defaults.category || state.categories[0], status: 'pendiente',
  };
  const cats = state.categories.includes(t.category) || !t.category ? state.categories : [...state.categories, t.category];

  const save = async () => {
    const f = $('#task-form');
    const title = f.title.value.trim();
    if (!title) { $('#task-err').textContent = 'Escribí un título.'; f.title.focus(); return; }
    if (!f.date.value) { $('#task-err').textContent = 'Elegí una fecha.'; return; }
    const status = $('.status-picker .on', f)?.dataset.v || 'pendiente';
    const data = {
      ...t, title, description: f.description.value.trim(), date: f.date.value, time: f.time.value,
      priority: $('.prio-picker .on', f)?.dataset.v || 'media', category: f.category.value, status,
    };
    if (status === 'completada' && t.status !== 'completada') data.completedAt = new Date().toISOString();
    if (status !== 'completada') delete data.completedAt;
    await tasksRepo.save(data);
    await afterChange();
    closeSheet();
    toast(isNew ? 'Tarea guardada' : 'Cambios guardados');
  };

  openSheet(() => ({
    title: isNew ? 'Nueva tarea' : 'Editar tarea',
    left: 'Cancelar',
    right: 'Guardar',
    dismissable: false,
    onRight: save,
    html: `
      <form id="task-form" autocomplete="off" onsubmit="return false">
        <div class="form-group">
          <div class="field"><input class="title-input" name="title" placeholder="¿Qué tenés que hacer?" value="${esc(t.title)}" enterkeyhint="done" maxlength="200"></div>
          <div class="field stack"><label for="t-desc">Descripción (opcional)</label><textarea id="t-desc" name="description" rows="2" placeholder="Detalles, notas…">${esc(t.description)}</textarea></div>
        </div>
        <div id="task-err" class="form-error"></div>
        <div class="form-group">
          <div class="field"><label for="t-date">Fecha</label><input id="t-date" type="date" name="date" value="${esc(t.date)}" required></div>
          <div class="field"><label for="t-time">Hora</label><input id="t-time" type="time" name="time" value="${esc(t.time)}"><button type="button" class="clear" data-cleartime aria-label="Quitar hora" ${t.time ? '' : 'hidden'}>✕</button></div>
        </div>
        <div class="group-title">Prioridad</div>
        <div class="form-group"><div class="prio-picker">${PRIORITIES.map((p) => `<button type="button" data-v="${p.v}" class="${t.priority === p.v ? 'on' : ''}">${p.l}</button>`).join('')}</div></div>
        <div class="form-group">
          <div class="field"><label for="t-cat">Categoría</label><select id="t-cat" name="category">${cats.map((c) => `<option ${c === t.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
        </div>
        <div class="group-title">Estado</div>
        <div class="form-group"><div class="status-picker">${TASK_STATUS.map((s) => `<button type="button" data-v="${s.v}" class="${t.status === s.v ? 'on' : ''}">${s.l}</button>`).join('')}</div></div>
        <button type="submit" class="btn" data-save>${isNew ? 'Guardar tarea' : 'Guardar cambios'}</button>
        ${isNew ? '' : `
          <div class="btn-row">
            <button type="button" class="btn secondary" data-dup>Duplicar</button>
            <button type="button" class="btn danger" data-del>Eliminar</button>
          </div>
          <p class="form-note" style="margin:12px 4px 0">Creada el ${esc(longDateYear(toISODate(new Date(t.createdAt))))}</p>`}
      </form>`,
    mount: (el) => {
      const f = $('#task-form', el);
      for (const picker of $$('.prio-picker, .status-picker', f)) {
        picker.onclick = (e) => {
          const b = e.target.closest('button'); if (!b) return;
          $$('button', picker).forEach((x) => x.classList.toggle('on', x === b));
        };
      }
      const clr = $('[data-cleartime]', f);
      f.time.oninput = () => { clr.hidden = !f.time.value; };
      clr.onclick = () => { f.time.value = ''; clr.hidden = true; };
      f.title.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); f.title.blur(); } };
      $('[data-save]', f).onclick = save;
      if (!isNew) {
        $('[data-del]', f).onclick = async () => { closeSheet(); await deleteTask(t); };
        $('[data-dup]', f).onclick = async () => {
          const { id, createdAt, updatedAt, completedAt, ...rest } = t;
          await tasksRepo.save({ ...rest, title: `${t.title} (copia)`, status: 'pendiente' });
          await afterChange(); closeSheet(); toast('Tarea duplicada');
        };
      }
      if (isNew) f.title.focus();
    },
  }));
}

async function deleteTask(t) {
  const removed = await tasksRepo.remove(t);
  await afterChange();
  toast('Tarea eliminada', { label: 'Deshacer', run: async () => { await tasksRepo.restore(removed); await afterChange(); } });
}

async function toggleTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  haptic();
  const prev = { status: t.status, completedAt: t.completedAt };
  const done = t.status !== 'completada';
  const data = { ...t, status: done ? 'completada' : 'pendiente' };
  if (done) data.completedAt = new Date().toISOString(); else delete data.completedAt;
  const saved = await tasksRepo.save(data);
  await afterChange();
  if (done) toast('Tarea completada', { label: 'Deshacer', run: async () => { await tasksRepo.save({ ...saved, ...prev }); await afterChange(); } });
}

// =====================================================================
// PEDIDOS: detalle y formulario
// =====================================================================
function openOrderDetail(id) {
  openSheet(() => {
    const o = state.orders.find((x) => x.id === id);
    if (!o) return { title: 'Pedido', html: '<div class="empty">Este pedido ya no existe.</div>' };
    const bal = balanceOf(o);
    const s = ORDER_STATUS_MAP[o.status] || ORDER_STATUS[0];
    const wa = waLink(o.phone);
    const late = ACTIVE_ORDER(o) && o.deliveryDate && o.deliveryDate < today();
    const next = { nuevo: 'pendiente', pendiente: 'preparando', preparando: 'listo', listo: 'entregado' }[o.status];
    return {
      title: 'Pedido',
      right: 'Editar',
      onRight: () => openOrderForm(o),
      html: `
        <div class="detail-head">
          <h2>${esc(o.client || 'Sin nombre')}</h2>
          <div class="tags">${orderTag(o.status)}${late ? '<span class="tag red">Entrega atrasada</span>' : ''}${bal <= 0 && o.status !== 'cancelado' ? '<span class="tag green">Pagado</span>' : ''}</div>
        </div>
        ${o.phone ? `<div class="contact-btns">
          <a class="btn secondary" href="tel:${esc(o.phone.replace(/[^\d+]/g, ''))}">📞 Llamar</a>
          ${wa ? `<a class="btn secondary" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
        </div>` : ''}
        ${next ? `<button type="button" class="btn ${next === 'entregado' ? 'green' : ''}" data-next="${next}">${next === 'entregado' ? '✓ Marcar como entregado' : `Pasar a: ${esc(ORDER_STATUS_MAP[next].l)}`}</button><div style="height:18px"></div>` : ''}
        <div class="form-group">
          <div class="kv"><span class="k">Producto</span><span class="v">${esc(o.product || '—')}</span></div>
          <div class="kv"><span class="k">Cantidad</span><span class="v">${esc(o.quantity || 1)}</span></div>
          ${o.phone ? `<div class="kv"><span class="k">Teléfono</span><span class="v">${esc(o.phone)}</span></div>` : ''}
        </div>
        <div class="form-group">
          <div class="kv"><span class="k">Precio total</span><span class="v">${fmtMoney(o.total)}</span></div>
          <div class="kv"><span class="k">Seña / pagado</span><span class="v">${fmtMoney(o.deposit)}</span></div>
          <div class="kv"><span class="k">Saldo pendiente</span><span class="v big ${bal > 0 ? 'money-red' : 'money-green'}">${fmtMoney(bal)}</span></div>
        </div>
        ${bal > 0 && o.status !== 'cancelado' ? '<button type="button" class="btn secondary" data-pay>💵 Registrar pago</button><div style="height:18px"></div>' : ''}
        <div class="form-group">
          <div class="kv"><span class="k">Fecha del pedido</span><span class="v">${o.orderDate ? esc(relDate(o.orderDate)) : '—'}</span></div>
          <div class="kv"><span class="k">Entrega</span><span class="v ${late ? 'money-red' : ''}">${o.deliveryDate ? esc(longDate(o.deliveryDate)) : 'Sin fecha'}</span></div>
          <div class="kv"><span class="k">Método</span><span class="v">${esc(o.deliveryMethod || '—')}</span></div>
        </div>
        ${o.notes ? `<div class="group-title">Observaciones</div><div class="form-group"><div class="notes">${esc(o.notes)}</div></div>` : ''}
        <div class="group-title">Cambiar estado</div>
        <div class="form-group"><div class="status-picker">${ORDER_STATUS.map((x) => `<button type="button" data-status="${x.v}" class="${o.status === x.v ? 'on' : ''}">${esc(x.s || x.l)}</button>`).join('')}</div></div>
        <div class="btn-row">
          <button type="button" class="btn secondary" data-dup>Duplicar</button>
          <button type="button" class="btn danger" data-del>Eliminar</button>
        </div>`,
      mount: (el) => {
        const setStatus = async (st) => {
          await ordersRepo.save({ ...o, status: st, ...(st === 'entregado' ? { deliveredAt: new Date().toISOString() } : {}) });
          await afterChange(); renderSheet(false); haptic();
          toast(`Estado: ${ORDER_STATUS_MAP[st].l}`);
        };
        $('[data-next]', el)?.addEventListener('click', (e) => setStatus(e.currentTarget.dataset.next));
        $$('[data-status]', el).forEach((b) => { b.onclick = () => setStatus(b.dataset.status); });
        $('[data-pay]', el)?.addEventListener('click', () => openPayment(o));
        $('[data-del]', el).onclick = async () => {
          closeSheet();
          const removed = await ordersRepo.remove(o);
          await afterChange();
          toast('Pedido eliminado', { label: 'Deshacer', run: async () => { await ordersRepo.restore(removed); await afterChange(); } });
        };
        $('[data-dup]', el).onclick = () => {
          const { id: _i, createdAt, updatedAt, deliveredAt, ...rest } = o;
          openOrderForm(null, { ...rest, status: 'nuevo', deposit: 0, orderDate: today(), deliveryDate: '' });
        };
      },
    };
  });
}

function openPayment(o) {
  const bal = balanceOf(o);
  openSheet(() => ({
    title: 'Registrar pago',
    right: 'Guardar',
    dismissable: false,
    onRight: () => $('[data-savepay]').click(),
    html: `
      <div class="info-box">Saldo actual de <strong>${esc(o.client)}</strong>: <strong>${fmtMoney(bal)}</strong></div>
      <div class="form-group"><div class="field"><label for="p-amt">Monto</label><span class="prefix">$</span><input id="p-amt" inputmode="decimal" value="${esc(String(bal).replace('.', ','))}"></div></div>
      <button type="button" class="btn" data-savepay>Guardar pago</button>`,
    mount: (el) => {
      const inp = $('#p-amt', el);
      inp.focus(); inp.select();
      $('[data-savepay]', el).onclick = async () => {
        const amt = parseMoney(inp.value);
        if (amt <= 0) { inp.focus(); return; }
        const deposit = Math.round(((Number(o.deposit) || 0) + amt) * 100) / 100;
        await ordersRepo.save({ ...o, deposit, balance: Math.round(((Number(o.total) || 0) - deposit) * 100) / 100 });
        await afterChange();
        closeSheet();
        toast(`Pago de ${fmtMoney(amt)} registrado`);
      };
    },
  }));
}

function openOrderForm(order = null, prefill = {}) {
  const isNew = !order;
  const o = order ? { ...order } : {
    client: '', phone: '', product: '', quantity: 1, total: 0, deposit: 0,
    orderDate: today(), deliveryDate: '', deliveryMethod: state.deliveryMethods[0] || '', notes: '', status: 'nuevo', ...prefill,
  };
  const money = (n) => (Number(n) ? String(n).replace('.', ',') : '');

  const save = async () => {
    const f = $('#order-form');
    const client = f.client.value.trim();
    const err = $('#order-err');
    if (!client) { err.textContent = 'Ingresá el nombre del cliente.'; f.client.focus(); return; }
    const total = parseMoney(f.total.value);
    const deposit = parseMoney(f.deposit.value);
    if (deposit > total && total > 0) { err.textContent = 'La seña no puede ser mayor que el precio total.'; f.deposit.focus(); return; }
    const data = {
      ...o, client, phone: f.phone.value.trim(), product: f.product.value.trim(),
      quantity: Math.max(1, parseInt(f.quantity.value, 10) || 1), total, deposit,
      balance: Math.round((total - deposit) * 100) / 100,
      orderDate: f.orderDate.value, deliveryDate: f.deliveryDate.value,
      deliveryMethod: f.deliveryMethod.value.trim(), notes: f.notes.value.trim(),
      status: f.status.value,
    };
    if (data.deliveryMethod && !state.deliveryMethods.includes(data.deliveryMethod)) {
      state.deliveryMethods = [...state.deliveryMethods, data.deliveryMethod];
      await setMeta('deliveryMethods', state.deliveryMethods);
    }
    const saved = await ordersRepo.save(data);
    await afterChange();
    if (isNew) { closeSheet(true); toast('Pedido guardado'); openOrderDetail(saved.id); }
    else { closeSheet(); toast('Cambios guardados'); }
  };

  openSheet(() => ({
    title: isNew ? 'Nuevo pedido' : 'Editar pedido',
    left: 'Cancelar',
    right: 'Guardar',
    dismissable: false,
    onRight: save,
    html: `
      <form id="order-form" autocomplete="off" onsubmit="return false">
        <div class="group-title">Cliente</div>
        <div class="form-group">
          <div class="field"><label for="o-client">Nombre</label><input id="o-client" name="client" value="${esc(o.client)}" placeholder="Nombre del cliente" autocapitalize="words"></div>
          <div class="field"><label for="o-phone">Teléfono</label><input id="o-phone" name="phone" type="tel" inputmode="tel" value="${esc(o.phone)}" placeholder="11 2345 6789"></div>
        </div>
        <div id="order-err" class="form-error"></div>
        <div class="group-title">Pedido</div>
        <div class="form-group">
          <div class="field"><label for="o-prod">Producto</label><input id="o-prod" name="product" value="${esc(o.product)}" placeholder="¿Qué encargó?"></div>
          <div class="field"><label for="o-qty">Cantidad</label><input id="o-qty" name="quantity" type="number" inputmode="numeric" min="1" step="1" value="${esc(o.quantity || 1)}"></div>
        </div>
        <div class="group-title">Pago</div>
        <div class="form-group">
          <div class="field"><label for="o-total">Precio total</label><span class="prefix">$</span><input id="o-total" name="total" inputmode="decimal" value="${esc(money(o.total))}" placeholder="0"></div>
          <div class="field"><label for="o-dep">Seña</label><span class="prefix">$</span><input id="o-dep" name="deposit" inputmode="decimal" value="${esc(money(o.deposit))}" placeholder="0"></div>
          <div class="field computed"><label>Saldo</label><span class="value" id="o-bal"></span></div>
        </div>
        <p class="form-note">El saldo pendiente se calcula solo: precio total − seña.</p>
        <div class="group-title">Fechas y entrega</div>
        <div class="form-group">
          <div class="field"><label for="o-odate">Pedido</label><input id="o-odate" type="date" name="orderDate" value="${esc(o.orderDate)}"></div>
          <div class="field"><label for="o-ddate">Entrega</label><input id="o-ddate" type="date" name="deliveryDate" value="${esc(o.deliveryDate)}"><button type="button" class="clear" data-cleardd aria-label="Quitar fecha" ${o.deliveryDate ? '' : 'hidden'}>✕</button></div>
          <div class="field"><label for="o-method">Método</label><input id="o-method" name="deliveryMethod" list="dm-list" value="${esc(o.deliveryMethod)}" placeholder="Elegí o escribí"></div>
          <datalist id="dm-list">${state.deliveryMethods.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        </div>
        <div class="form-group">
          <div class="field"><label for="o-status">Estado</label><select id="o-status" name="status">${ORDER_STATUS.map((s) => `<option value="${s.v}" ${o.status === s.v ? 'selected' : ''}>${esc(s.l)}</option>`).join('')}</select></div>
        </div>
        <div class="form-group">
          <div class="field stack"><label for="o-notes">Observaciones</label><textarea id="o-notes" name="notes" rows="3" placeholder="Color, medidas, dirección…">${esc(o.notes)}</textarea></div>
        </div>
        <button type="submit" class="btn" data-save>${isNew ? 'Guardar pedido' : 'Guardar cambios'}</button>
      </form>`,
    mount: (el) => {
      const f = $('#order-form', el);
      const upd = () => {
        const total = parseMoney(f.total.value);
        const dep = parseMoney(f.deposit.value);
        const bal = Math.round((total - dep) * 100) / 100;
        const b = $('#o-bal', el);
        b.textContent = fmtMoney(bal);
        b.className = `value ${bal > 0 ? 'money-red' : bal < 0 ? 'money-red' : 'money-green'}`;
        $('#order-err', el).textContent = dep > total && total > 0 ? 'La seña supera el precio total.' : '';
      };
      f.total.oninput = upd; f.deposit.oninput = upd; upd();
      const clr = $('[data-cleardd]', f);
      f.deliveryDate.oninput = () => { clr.hidden = !f.deliveryDate.value; };
      clr.onclick = () => { f.deliveryDate.value = ''; clr.hidden = true; };
      $('[data-save]', f).onclick = save;
      if (isNew && !o.client) f.client.focus();
    },
  }));
}

// =====================================================================
// MENÚ / AJUSTES
// =====================================================================
function openSettings() {
  openSheet(() => {
    const trash = [...state.tasks, ...state.orders].filter((r) => r.deletedAt).length;
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    return {
      title: 'Ajustes',
      html: `
        <div class="group-title">Apariencia</div>
        <div class="segmented" style="margin-bottom:22px">
          ${[['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']].map(([v, l]) => `<button type="button" data-theme="${v}" class="${state.theme === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>

        <div class="group-title">Copias de seguridad</div>
        <div class="form-group">
          <button type="button" class="menu-item" data-action="export"><span class="ico" style="background:#2f6fed">⬆︎</span><span class="lbl">Exportar copia</span><span class="val">${state.lastExportAt ? esc(relDate(toISODate(new Date(state.lastExportAt)))) : 'Nunca'}</span></button>
          <button type="button" class="menu-item" data-action="import"><span class="ico" style="background:#2b9a5a">⬇︎</span><span class="lbl">Importar copia</span></button>
          <button type="button" class="menu-item" data-action="snapshots"><span class="ico" style="background:#8357d6">⟲</span><span class="lbl">Copias automáticas</span><span class="val">›</span></button>
          <button type="button" class="menu-item" data-action="trash"><span class="ico" style="background:#8e8e93">🗑</span><span class="lbl">Papelera</span><span class="val">${trash || ''} ›</span></button>
        </div>
        <p class="form-note">Exportá una copia cada tanto y guardala en Archivos, iCloud Drive o mandátela por mail o WhatsApp.</p>

        <div class="group-title">Listas</div>
        <div class="form-group">
          <button type="button" class="menu-item" data-action="cats"><span class="ico" style="background:#f08c00">#</span><span class="lbl">Categorías de tareas</span><span class="val">${state.categories.length} ›</span></button>
          <button type="button" class="menu-item" data-action="methods"><span class="ico" style="background:#0aa5b8">🚚</span><span class="lbl">Métodos de entrega</span><span class="val">${state.deliveryMethods.length} ›</span></button>
        </div>

        <div class="group-title">Estado</div>
        <div class="form-group">
          <div class="kv"><span class="k">Tareas</span><span class="v">${liveTasks().length}</span></div>
          <div class="kv"><span class="k">Pedidos</span><span class="v">${liveOrders().length}</span></div>
          <div class="kv"><span class="k">Instalada como app</span><span class="v">${standalone ? 'Sí' : 'No'}</span></div>
          <div class="kv"><span class="k">Almacenamiento protegido</span><span class="v" id="persist-v">…</span></div>
          <div class="kv"><span class="k">Versión</span><span class="v">${APP_VERSION}</span></div>
        </div>
        ${standalone ? '' : `<div class="info-box warn"><strong>Instalala en tu pantalla de inicio.</strong> En Safari tocá <b>Compartir</b> (□↑) → <b>Agregar a inicio</b>. Así funciona sin internet y iOS protege tus datos.</div>`}
        <p class="form-note" style="margin-top:0">Tus datos se guardan solo en este dispositivo. No se envían a ningún servidor.</p>`,
      mount: async (el) => {
        $$('[data-theme]', el).forEach((b) => { b.onclick = () => setTheme(b.dataset.theme).then(() => renderSheet(false)); });
        $('[data-action="export"]', el).onclick = doExport;
        $('[data-action="import"]', el).onclick = doImport;
        $('[data-action="snapshots"]', el).onclick = openSnapshots;
        $('[data-action="trash"]', el).onclick = openTrash;
        $('[data-action="cats"]', el).onclick = () => openListEditor('categories');
        $('[data-action="methods"]', el).onclick = () => openListEditor('deliveryMethods');
        const p = await isPersisted();
        const v = $('#persist-v', el); if (v) v.textContent = p ? 'Sí' : (standalone ? 'Sí (app instalada)' : 'No');
      },
    };
  });
}

async function setTheme(theme) {
  state.theme = theme;
  await setMeta('theme', theme);
  applyTheme();
}

function applyTheme() {
  const dark = state.theme === 'dark' || (state.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  for (const m of $$('meta[name="theme-color"]')) m.setAttribute('content', dark ? '#000000' : '#f2f2f7');
}

function openListEditor(key) {
  const label = key === 'categories' ? 'Categorías' : 'Métodos de entrega';
  openSheet(() => ({
    title: label,
    html: `
      <div class="form-group">
        ${state[key].map((c, i) => `<div class="field"><span style="flex:1;padding:12px 0">${key === 'categories' ? `<i class="dot" style="background:${catColor(c)};margin-right:8px"></i>` : ''}${esc(c)}</span>
          <button type="button" class="link-btn" data-up="${i}" ${i === 0 ? 'disabled style="opacity:.3"' : ''} aria-label="Subir">↑</button>
          <button type="button" class="link-btn" data-rm="${i}" style="color:var(--red)">Quitar</button></div>`).join('')}
      </div>
      <div class="form-group"><div class="field"><input id="new-item" placeholder="Agregar nueva…" style="text-align:left" enterkeyhint="done" maxlength="40"></div></div>
      <button type="button" class="btn" data-add>Agregar</button>
      <p class="form-note" style="margin-top:12px">Quitar un elemento no modifica las tareas o pedidos que ya lo usan.</p>`,
    mount: (el) => {
      const persist = async () => { await setMeta(key, state[key]); renderSheet(false); render(); };
      $$('[data-rm]', el).forEach((b) => {
        b.onclick = async () => {
          if (state[key].length <= 1) { toast('Tiene que quedar al menos uno'); return; }
          state[key] = state[key].filter((_, i) => i !== Number(b.dataset.rm));
          if (key === 'categories' && !state.categories.includes(state.ui.taskCat)) state.ui.taskCat = 'todas';
          await persist();
        };
      });
      $$('[data-up]', el).forEach((b) => {
        b.onclick = async () => {
          const i = Number(b.dataset.up); if (!i) return;
          const arr = [...state[key]]; [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
          state[key] = arr; await persist();
        };
      });
      const add = async () => {
        const v = $('#new-item', el).value.trim();
        if (!v) return;
        if (state[key].some((c) => normalize(c) === normalize(v))) { toast('Ya existe'); return; }
        state[key] = [...state[key], v]; await persist();
      };
      $('[data-add]', el).onclick = add;
      $('#new-item', el).onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    },
  }));
}

async function doExport() {
  try {
    const data = await exportData();
    const json = JSON.stringify(data, null, 1);
    const name = `mi-agenda-copia-${today()}.json`;
    const file = new File([json], name, { type: 'application/json' });
    let ok = false;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Copia de Mi Agenda' });
        ok = true;
      } catch (e) {
        if (e.name === 'AbortError') return; // el usuario canceló
      }
    }
    if (!ok) {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      ok = true;
    }
    state.lastExportAt = new Date().toISOString();
    await setMeta('lastExportAt', state.lastExportAt);
    toast('Copia exportada');
    if (sheetStack.length) renderSheet(false);
    render();
  } catch (e) {
    console.error(e);
    toast('No se pudo exportar: ' + e.message);
  }
}

function doImport() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    let data;
    try {
      data = JSON.parse(await file.text());
      validateBackup(data);
    } catch (e) {
      toast(e instanceof SyntaxError ? 'El archivo no es una copia válida.' : e.message);
      return;
    }
    const nT = data.tasks.filter((r) => !r.deletedAt).length;
    const nO = data.orders.filter((r) => !r.deletedAt).length;
    openSheet(() => ({
      title: 'Importar copia',
      html: `
        <div class="info-box">La copia <strong>${esc(file.name)}</strong>${data.exportedAt ? ` del ${esc(longDateYear(toISODate(new Date(data.exportedAt))))}` : ''} contiene <strong>${nT} tareas</strong> y <strong>${nO} pedidos</strong>.</div>
        <button type="button" class="btn" data-mode="merge">Combinar con mis datos</button>
        <p class="form-note" style="margin:8px 4px 18px">Recomendado. Agrega lo que falta y actualiza lo que haya cambiado. No borra nada.</p>
        <button type="button" class="btn danger" data-mode="replace">Reemplazar todo</button>
        <p class="form-note" style="margin:8px 4px 0">Borra los datos actuales y deja solo los de la copia. Antes se guarda una copia automática por si acaso.</p>`,
      mount: (el) => {
        $$('[data-mode]', el).forEach((b) => {
          b.onclick = async () => {
            const mode = b.dataset.mode;
            if (mode === 'replace' && !(await confirmSheet({ title: 'Reemplazar todo', message: '¿Seguro? Tus datos actuales se van a reemplazar por los de la copia. Podés volver atrás desde <b>Copias automáticas</b>.', confirm: 'Sí, reemplazar' }))) return;
            try {
              const r = await importData(data, mode);
              await loadSettings(); await afterChange();
              closeSheet(true);
              toast(mode === 'merge' ? `Importado: ${r.tasks} tareas y ${r.orders} pedidos nuevos o actualizados` : 'Datos reemplazados');
            } catch (e) { toast('Error al importar: ' + e.message); }
          };
        });
      },
    }));
  };
  input.click();
}

function openSnapshots() {
  openSheet(() => ({
    title: 'Copias automáticas',
    html: `<div class="info-box">Mi Agenda guarda una copia interna por día y antes de cada importación (se conservan las últimas 10). Sirven para volver atrás si algo sale mal. <strong>No reemplazan a la exportación</strong>: si borrás la app, se pierden.</div><div id="snap-list"><div class="empty">Cargando…</div></div>
      <button type="button" class="btn secondary" data-snapnow>Crear copia ahora</button>`,
    mount: async (el) => {
      const snaps = await listSnapshots();
      const box = $('#snap-list', el);
      if (!box) return;
      box.innerHTML = snaps.length ? `<div class="form-group">${snaps.map((s) => `
        <div class="field"><span style="flex:1;padding:10px 0"><b>${esc(new Date(s.id).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</b><br><span style="font-size:14px;color:var(--text-2)">${esc(s.reason)} · ${s.counts.tasks} tareas · ${s.counts.orders} pedidos</span></span>
        <button type="button" class="link-btn" data-restore="${esc(s.id)}">Restaurar</button></div>`).join('')}</div>`
        : '<div class="card" style="margin-bottom:18px"><div class="empty">Todavía no hay copias automáticas.</div></div>';
      $$('[data-restore]', box).forEach((b) => {
        b.onclick = async () => {
          if (!(await confirmSheet({ title: 'Restaurar copia', message: 'Tus datos actuales se reemplazarán por los de esta copia. Antes se guarda una copia de lo actual.', confirm: 'Restaurar' }))) return;
          await restoreSnapshot(b.dataset.restore);
          await loadSettings(); await afterChange();
          closeSheet(true); toast('Copia restaurada');
        };
      });
      $('[data-snapnow]', el).onclick = async () => {
        const s = await createSnapshot('Manual');
        toast(s ? 'Copia creada' : 'No hay datos para copiar');
        renderSheet(false);
      };
    },
  }));
}

function openTrash() {
  openSheet(() => {
    const items = [
      ...state.tasks.filter((t) => t.deletedAt).map((t) => ({ kind: 'task', r: t, name: t.title })),
      ...state.orders.filter((o) => o.deletedAt).map((o) => ({ kind: 'order', r: o, name: `${o.client} — ${o.product || ''}` })),
    ].sort((a, b) => b.r.deletedAt.localeCompare(a.r.deletedAt));
    return {
      title: 'Papelera',
      html: `<p class="form-note" style="margin:0 4px 12px">Los elementos eliminados se guardan 30 días.</p>
        ${items.length ? `<div class="form-group">${items.map((it) => `
          <div class="field"><span style="flex:1;padding:10px 0;min-width:0"><span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.name)}</span><span style="font-size:13px;color:var(--text-2)">${it.kind === 'task' ? 'Tarea' : 'Pedido'} · eliminado ${esc(relDate(toISODate(new Date(it.r.deletedAt))).toLowerCase())}</span></span>
          <button type="button" class="link-btn" data-restore="${it.kind}:${esc(it.r.id)}">Recuperar</button></div>`).join('')}</div>
          <button type="button" class="btn danger" data-empty>Vaciar papelera</button>`
        : '<div class="card"><div class="empty">La papelera está vacía.</div></div>'}`,
      mount: (el) => {
        $$('[data-restore]', el).forEach((b) => {
          b.onclick = async () => {
            const [kind, id] = b.dataset.restore.split(':');
            const repo = kind === 'task' ? tasksRepo : ordersRepo;
            const list = kind === 'task' ? state.tasks : state.orders;
            await repo.restore(list.find((x) => x.id === id));
            await afterChange(); renderSheet(false); toast('Recuperado');
          };
        });
        $('[data-empty]', el)?.addEventListener('click', async () => {
          if (!(await confirmSheet({ title: 'Vaciar papelera', message: 'Los elementos de la papelera se eliminarán para siempre.', confirm: 'Vaciar' }))) return;
          for (const t of state.tasks.filter((x) => x.deletedAt)) await tasksRepo.purge(t.id);
          for (const o of state.orders.filter((x) => x.deletedAt)) await ordersRepo.purge(o.id);
          await afterChange(); renderSheet(false); toast('Papelera vaciada');
        });
      },
    };
  });
}

// =====================================================================
// NAVEGACIÓN Y RENDER
// =====================================================================
const VIEWS = { hoy: viewHoy, tareas: viewTareas, pedidos: viewPedidos, calendario: viewCalendario };

function currentRoute() {
  const r = (location.hash || '#/hoy').replace(/^#\//, '');
  return VIEWS[r] ? r : 'hoy';
}

function render({ resetScroll = false } = {}) {
  const v = state.view;
  const main = $('#view');
  const scroll = window.scrollY;
  // Conservar el foco del buscador mientras se escribe
  const active = document.activeElement;
  const searchKey = active && active.dataset && active.dataset.search;
  const caret = searchKey ? active.selectionStart : null;

  main.innerHTML = VIEWS[v]();
  $('#view-title').textContent = TITLES[v];
  document.title = v === 'hoy' ? 'Mi Agenda' : `${TITLES[v]} · Mi Agenda`;
  $$('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === v));
  if (resetScroll) window.scrollTo(0, 0); else window.scrollTo(0, scroll);
  if (searchKey) {
    const s = $(`[data-search="${searchKey}"]`, main);
    if (s) { s.focus(); try { s.setSelectionRange(caret, caret); } catch { /* */ } }
  }
  state.renderedDay = today();
}

async function afterChange() {
  await reload();
  render();
}

function onRoute() {
  const r = currentRoute();
  const changed = r !== state.view;
  state.view = r;
  render({ resetScroll: changed });
}

function fabAction() {
  haptic();
  if (state.view === 'pedidos') return openOrderForm();
  if (state.view === 'calendario') {
    return openSheet(() => ({
      title: longDate(state.ui.calSel),
      html: `<button type="button" class="btn" data-nt>Nueva tarea</button><div style="height:10px"></div>
        <button type="button" class="btn secondary" data-no>Nuevo pedido con entrega este día</button>`,
      mount: (el) => {
        $('[data-nt]', el).onclick = () => { closeSheet(); openTaskForm(null, { date: state.ui.calSel }); };
        $('[data-no]', el).onclick = () => { closeSheet(); openOrderForm(null, { deliveryDate: state.ui.calSel }); };
      },
    }));
  }
  const defaults = state.view === 'tareas' && state.ui.taskCat !== 'todas' ? { category: state.ui.taskCat } : {};
  openTaskForm(null, defaults);
}

function bindEvents() {
  window.addEventListener('hashchange', onRoute);
  $('#fab').addEventListener('click', fabAction);
  $('#menu-btn').addEventListener('click', openSettings);

  const main = $('#view');
  main.addEventListener('click', (e) => {
    const el = e.target.closest('[data-toggle],[data-task],[data-order],[data-go],[data-action],[data-taskfilter],[data-taskcat],[data-orderfilter],[data-orderstatus],[data-calmode],[data-calsel],[data-calmonth],[data-calday],[data-caltoday]');
    if (!el) return;
    const d = el.dataset;
    const ui = state.ui;
    if (d.toggle) { e.stopPropagation(); return toggleTask(d.toggle); }
    if (d.task) { const t = state.tasks.find((x) => x.id === d.task); if (t) openTaskForm(t); return; }
    if (d.order) return openOrderDetail(d.order);
    if (d.go) { location.hash = `#/${d.go}`; return; }
    if (d.action === 'export') return doExport();
    if (d.action === 'new-order') return openOrderForm();
    if (d.action === 'toggle-done') { ui.showDoneToday = !ui.showDoneToday; return render(); }
    if (d.taskfilter) { ui.taskFilter = d.taskfilter; return render(); }
    if (d.taskcat) { ui.taskCat = d.taskcat; return render(); }
    if (d.orderfilter) { ui.orderFilter = d.orderfilter; ui.orderStatus = 'todos'; return render(); }
    if (d.orderstatus) { ui.orderStatus = d.orderstatus; return render(); }
    if (d.calmode) { ui.calMode = d.calmode; return render({ resetScroll: true }); }
    if (d.calsel) {
      ui.calSel = d.calsel;
      const dt = parseDate(d.calsel); ui.calY = dt.getFullYear(); ui.calM = dt.getMonth();
      return render();
    }
    if (d.calmonth) return shiftMonth(Number(d.calmonth));
    if (d.calday) return shiftDay(Number(d.calday));
    if ('caltoday' in d) {
      ui.calSel = today(); ui.calY = new Date().getFullYear(); ui.calM = new Date().getMonth();
      return render();
    }
  });
  main.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"]')) { e.preventDefault(); e.target.click(); }
  });
  main.addEventListener('input', (e) => {
    const k = e.target.dataset.search;
    if (!k) return;
    if (k === 'task') state.ui.taskQuery = e.target.value;
    if (k === 'order') state.ui.orderQuery = e.target.value;
    // Solo se actualiza la lista; el campo de búsqueda no se toca.
    const tmp = document.createElement('div');
    tmp.innerHTML = VIEWS[state.view]();
    const fresh = $('#list-area', tmp), cur = $('#list-area', main);
    if (fresh && cur) cur.replaceWith(fresh);
  });

  // Deslizar para cambiar de mes/día en el calendario
  let sx = null, sy = null;
  main.addEventListener('touchstart', (e) => {
    if (!e.target.closest('[data-swipe]')) { sx = null; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
  }, { passive: true });
  main.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    const target = e.target.closest('[data-swipe]');
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && target) {
      if (target.dataset.swipe === 'month') shiftMonth(dx < 0 ? 1 : -1);
      else shiftDay(dx < 0 ? 1 : -1);
    }
  }, { passive: true });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  // Al volver a la app: refrescar (por si cambió el día)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (state.renderedDay !== today()) {
        if (state.ui.calSel === state.renderedDay) state.ui.calSel = today();
        maybeDailySnapshot().catch(() => {});
      }
      afterChange();
    }
  });
}

function shiftMonth(n) {
  const ui = state.ui;
  const d = new Date(ui.calY, ui.calM + n, 1);
  ui.calY = d.getFullYear(); ui.calM = d.getMonth();
  const sel = parseDate(ui.calSel);
  if (sel.getMonth() !== ui.calM || sel.getFullYear() !== ui.calY) {
    ui.calSel = (ui.calY === new Date().getFullYear() && ui.calM === new Date().getMonth()) ? today() : toISODate(d);
  }
  render();
}

function shiftDay(n) {
  const ui = state.ui;
  ui.calSel = addDays(ui.calSel, n);
  const d = parseDate(ui.calSel); ui.calY = d.getFullYear(); ui.calM = d.getMonth();
  render();
}

// ---------- Service worker y actualizaciones ----------
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let updateRequested = false;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const promptUpdate = (w) => toast('Hay una nueva versión', { label: 'Actualizar', run: () => { updateRequested = true; w.postMessage('SKIP_WAITING'); } });
    if (reg.waiting && navigator.serviceWorker.controller) promptUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(w);
      });
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch((e) => console.warn('SW no registrado', e));
  // Recargar solo cuando el usuario aceptó actualizar (no en la primera instalación).
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateRequested || reloading) return;
    reloading = true; location.reload();
  });
}

// ---------- Inicio ----------
async function loadSettings() {
  state.categories = (await getMeta('categories')) || DEFAULT_CATEGORIES;
  state.deliveryMethods = (await getMeta('deliveryMethods')) || DEFAULT_DELIVERY;
  state.theme = (await getMeta('theme')) || 'auto';
  state.lastExportAt = await getMeta('lastExportAt');
}

async function init() {
  applyTheme();
  try {
    await openDB();
    if (!(await getMeta('deviceId'))) await setMeta('deviceId', uuid());
    if (!(await getMeta('categories'))) await setMeta('categories', DEFAULT_CATEGORIES);
    await loadSettings();
    applyTheme();
    await reload();
  } catch (e) {
    console.error(e);
    $('#view').innerHTML = `<div class="big-empty"><span class="emoji">⚠️</span>No se pudo abrir la base de datos local.<br><small>${esc(e.message)}</small><br><br>Si estás en modo de navegación privada, abrí Mi Agenda en una pestaña normal.</div>`;
    return;
  }
  state.view = currentRoute();
  bindEvents();
  render({ resetScroll: true });
  registerSW();
  // Tareas de mantenimiento, sin bloquear la interfaz
  setTimeout(async () => {
    try {
      await requestPersistence();
      await maybeDailySnapshot();
      await purgeOldTrash();
    } catch (e) { console.warn(e); }
  }, 1500);
}

// Exponer para pruebas automatizadas
window.__miAgenda = { state, tasksRepo, ordersRepo, afterChange, APP_VERSION };

init();
