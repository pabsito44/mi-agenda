// Pruebas de extremo a extremo de Mi Agenda (Playwright + Chromium, emulando iPhone 12).
// Uso: node tests/e2e.js   (levanta un servidor local en el puerto 8765)
const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8765;
const SHOTS = process.env.SHOTS || path.join(ROOT, 'tests', 'screenshots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

function serve() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).pipe(res);
  }).listen(PORT);
}

let passed = 0, failed = 0;
async function step(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); }
  catch (e) { failed++; console.log('  ✗', name, '\n     ', e.message.split('\n')[0]); }
}
function assert(c, msg) { if (!c) throw new Error(msg); }

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOffset = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = serve();
  const browser = await chromium.launch();
  const iphone = devices['iPhone 12'];
  const ctx = await browser.newContext({ ...iphone, locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires', acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const URL = `http://localhost:${PORT}/`;
  const shot = (n) => page.screenshot({ path: path.join(SHOTS, `${n}.png`) });
  const sheetBtn = (sel) => page.locator(`.sheet ${sel}`);
  const waitSheetClosed = () => page.waitForFunction(() => !document.querySelector('.sheet.open'));

  console.log('Mi Agenda — pruebas E2E (viewport iPhone 12: 390×844)');

  await step('Carga la pantalla Hoy sin errores', async () => {
    await page.goto(URL);
    await page.waitForSelector('.stats');
    assert((await page.textContent('#view-title')) === 'Hoy', 'título incorrecto');
    const sub = await page.textContent('.subtitle');
    assert(sub && sub.length > 5, 'no muestra la fecha');
    await shot('01-hoy-vacio');
  });

  await step('Crear tarea rápida para hoy con el botón +', async () => {
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #task-form');
    await page.fill('#task-form [name=title]', 'Comprar telas');
    await page.tap('.prio-picker [data-v=alta]');
    await page.selectOption('#t-cat', 'Compras');
    await shot('02-form-tarea');
    await sheetBtn('[data-sheet=ok]').tap();
    await waitSheetClosed();
    await page.waitForSelector('.row[data-task]');
    assert((await page.textContent('#view')).includes('Comprar telas'), 'la tarea no aparece en Hoy');
  });

  await step('Validación: no deja guardar una tarea sin título', async () => {
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #task-form');
    await sheetBtn('[data-sheet=ok]').tap();
    assert((await page.textContent('#task-err')).includes('título'), 'no muestra error');
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
  });

  await step('Tarea atrasada aparece en "Atrasadas"', async () => {
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #task-form');
    await page.fill('#task-form [name=title]', 'Pagar monotributo');
    await page.fill('#t-date', dayOffset(-2));
    await page.selectOption('#t-cat', 'Trámites');
    await sheetBtn('[data-save]').tap();
    await waitSheetClosed();
    const danger = await page.textContent('.section-head.danger');
    assert(danger.includes('Atrasadas'), 'no hay sección de atrasadas');
  });

  await step('Tarea con hora y descripción', async () => {
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #task-form');
    await page.fill('#task-form [name=title]', 'Llamar al contador');
    await page.fill('#t-desc', 'Consultar por facturación');
    await page.fill('#t-time', '10:30');
    await sheetBtn('[data-save]').tap();
    await waitSheetClosed();
    assert((await page.textContent('#view')).includes('10:30'), 'no muestra la hora');
  });

  await step('Completar tarea y deshacer', async () => {
    const row = page.locator('.row[data-task]', { hasText: 'Comprar telas' });
    await row.locator('.check').tap();
    await page.waitForFunction(() => window.__miAgenda.state.tasks.find((t) => t.title === 'Comprar telas').status === 'completada', null, { timeout: 5000 });
    await page.waitForSelector('#toast.show button');
    assert((await page.textContent('#toast')).includes('completada'), 'aviso incorrecto');
    await page.tap('#toast button');
    await page.waitForFunction(() => window.__miAgenda.state.tasks.find((t) => t.title === 'Comprar telas').status === 'pendiente');
  });

  await step('Editar tarea: cambiar estado a "En proceso"', async () => {
    await page.locator('.row[data-task]', { hasText: 'Llamar al contador' }).locator('.row-title').tap();
    await page.waitForSelector('.sheet.open #task-form');
    assert((await page.inputValue('#task-form [name=title]')) === 'Llamar al contador', 'no cargó la tarea');
    await page.tap('.status-picker [data-v=en_proceso]');
    await sheetBtn('[data-save]').tap();
    await waitSheetClosed();
    const st = await page.evaluate(() => window.__miAgenda.state.tasks.find((t) => t.title === 'Llamar al contador').status);
    assert(st === 'en_proceso', `estado ${st}`);
  });

  await step('Eliminar tarea, deshacer, y recuperar desde la papelera', async () => {
    const open = async () => {
      await page.locator('.row[data-task]', { hasText: 'Pagar monotributo' }).locator('.row-title').tap();
      await page.waitForSelector('.sheet.open [data-del]');
      await sheetBtn('[data-del]').tap();
      await waitSheetClosed();
      await page.waitForFunction(() => !!window.__miAgenda.state.tasks.find((t) => t.title === 'Pagar monotributo').deletedAt, null, { timeout: 5000 });
    };
    await open();
    assert(!(await page.textContent('#view')).includes('Pagar monotributo'), 'no se eliminó');
    await page.tap('#toast button');
    await page.waitForFunction(() => document.querySelector('#view').textContent.includes('Pagar monotributo'));
    await open();
    await page.waitForFunction(() => !document.querySelector('#toast.show'), null, { timeout: 7000 });
    await page.tap('#menu-btn');
    await page.waitForSelector('.sheet.open [data-action=trash]');
    await shot('03-ajustes');
    await sheetBtn('[data-action=trash]').tap();
    await page.waitForSelector('.sheet [data-restore]');
    await sheetBtn('[data-restore]').first().tap();
    await page.waitForFunction(() => !document.querySelector('.sheet [data-restore]'));
    await sheetBtn('[data-sheet=close]').tap(); // atrás
    await sheetBtn('[data-sheet=close]').tap(); // cerrar
    await waitSheetClosed();
    assert((await page.textContent('#view')).includes('Pagar monotributo'), 'no se recuperó');
  });

  await step('Sección Tareas: filtros, categorías y búsqueda', async () => {
    await page.tap('.tabbar a[data-tab=tareas]');
    await page.waitForSelector('[data-taskfilter]');
    assert((await page.textContent('#view-title')) === 'Tareas', 'no navegó');
    await page.locator('.chip', { hasText: 'Compras' }).tap();
    let txt = await page.textContent('#list-area');
    assert(txt.includes('Comprar telas') && !txt.includes('Llamar al contador'), 'filtro de categoría falla');
    await page.locator('.chip', { hasText: 'Todas' }).tap();
    await page.tap('[data-taskfilter=en_proceso]');
    txt = await page.textContent('#list-area');
    assert(txt.includes('Llamar al contador') && !txt.includes('Comprar telas'), 'filtro de estado falla');
    await page.tap('[data-taskfilter=activas]');
    await page.fill('[data-search=task]', 'monotrib');
    txt = await page.textContent('#list-area');
    assert(txt.includes('Pagar monotributo') && !txt.includes('Comprar telas'), 'búsqueda falla');
    assert(await page.evaluate(() => document.activeElement.dataset.search === 'task'), 'el buscador perdió el foco');
    await page.fill('[data-search=task]', '');
    await shot('04-tareas');
  });

  await step('Crear pedido: el saldo se calcula automáticamente', async () => {
    await page.tap('.tabbar a[data-tab=pedidos]');
    await page.waitForSelector('[data-orderfilter]');
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #order-form');
    await page.fill('#o-client', 'Lucía Gómez');
    await page.fill('#o-phone', '11 2345 6789');
    await page.fill('#o-prod', 'Mesa ratona reciclada');
    await page.fill('#o-qty', '2');
    await page.fill('#o-total', '45.000');
    await page.fill('#o-dep', '15000');
    const bal = await page.textContent('#o-bal');
    assert(bal.replace(/\s/g, '').includes('30.000'), `saldo mostrado: ${bal}`);
    await page.fill('#o-ddate', dayOffset(0));
    await page.fill('#o-method', 'Envío a domicilio');
    await page.fill('#o-notes', 'Color natural');
    await shot('05-form-pedido');
    await sheetBtn('[data-save]').tap();
    await page.waitForSelector('.sheet.open .detail-head');
    const o = await page.evaluate(() => window.__miAgenda.state.orders[0]);
    assert(o.total === 45000 && o.deposit === 15000 && o.balance === 30000 && o.quantity === 2, JSON.stringify(o));
    await shot('06-detalle-pedido');
  });

  await step('Validación: la seña no puede superar el total', async () => {
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #order-form');
    await page.fill('#o-client', 'Prueba');
    await page.fill('#o-total', '1000');
    await page.fill('#o-dep', '2000');
    await sheetBtn('[data-save]').tap();
    assert((await page.textContent('#order-err')).includes('seña'), 'no valida la seña');
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
  });

  await step('Registrar pago y avanzar estado del pedido', async () => {
    await page.locator('.row[data-order]', { hasText: 'Lucía' }).tap();
    await page.waitForSelector('.sheet.open [data-pay]');
    await sheetBtn('[data-pay]').tap();
    await page.waitForSelector('.sheet.open #p-amt');
    await page.fill('#p-amt', '10000');
    await sheetBtn('[data-savepay]').tap();
    await page.waitForSelector('.sheet.open .detail-head');
    let o = await page.evaluate(() => window.__miAgenda.state.orders[0]);
    assert(o.deposit === 25000 && o.total - o.deposit === 20000, `seña ${o.deposit}`);
    await sheetBtn('[data-next]').tap(); // nuevo -> pendiente
    await page.waitForFunction(() => window.__miAgenda.state.orders[0].status === 'pendiente');
    await sheetBtn('[data-status=preparando]').tap();
    await page.waitForFunction(() => window.__miAgenda.state.orders[0].status === 'preparando');
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
  });

  await step('Segundo pedido (entrega en 3 días) y editar pedido', async () => {
    await page.tap('#fab');
    await page.waitForSelector('.sheet.open #order-form');
    await page.fill('#o-client', 'Martín Ruiz');
    await page.fill('#o-prod', 'Silla restaurada');
    await page.fill('#o-total', '20000');
    await page.fill('#o-ddate', dayOffset(3));
    await sheetBtn('[data-save]').tap();
    await page.waitForSelector('.sheet.open .detail-head');
    await sheetBtn('[data-sheet=ok]').tap(); // Editar
    await page.waitForSelector('.sheet.open #order-form');
    await page.fill('#o-dep', '5000');
    await sheetBtn('[data-save]').tap();
    await page.waitForSelector('.sheet.open .detail-head');
    const txt = await page.textContent('.sheet .sheet-body');
    assert(txt.replace(/\s/g, '').includes('15.000'), 'no actualizó el saldo');
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
    await shot('07-pedidos');
  });

  await step('Hoy muestra pedidos que requieren atención y próximas entregas', async () => {
    await page.tap('.tabbar a[data-tab=hoy]');
    await page.waitForSelector('.stats');
    const txt = await page.textContent('#view');
    assert(txt.includes('Se entrega hoy') && txt.includes('Lucía'), 'falta pedido de hoy');
    // Martín es "nuevo": requiere atención. Al confirmarlo pasa a "Próximas entregas".
    assert(txt.includes('Nuevo, sin confirmar'), 'falta aviso de pedido nuevo');
    await page.evaluate(async () => { const a = window.__miAgenda; const o = a.state.orders.find((x) => x.client === 'Martín Ruiz'); await a.ordersRepo.save({ ...o, status: 'pendiente' }); await a.afterChange(); });
    const up = await page.locator('.section').last().textContent();
    assert(up.includes('Próximas entregas') && up.includes('Martín'), 'falta próxima entrega');
    await shot('08-hoy-con-datos');
  });

  await step('Calendario: vista mensual con marcas y detalle del día', async () => {
    await page.tap('.tabbar a[data-tab=calendario]');
    await page.waitForSelector('.cal-grid');
    const marksToday = await page.locator('.cal-day.today .marks i').count();
    assert(marksToday >= 1, 'el día de hoy no tiene marcas');
    await shot('09-calendario-mes');
    await page.tap(`.cal-day[data-calsel="${dayOffset(3)}"]`);
    const txt = await page.textContent('#view');
    assert(txt.includes('Martín'), 'no muestra la entrega del día elegido');
    await page.locator('.row[data-order]', { hasText: 'Martín' }).tap();
    await page.waitForSelector('.sheet.open .detail-head');
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
    await page.tap('[data-calmonth="1"]');
    await page.tap('[data-calmonth="-1"]');
  });

  await step('Calendario: vista diaria y navegación entre días', async () => {
    await page.tap('[data-caltoday]').catch(() => {});
    await page.tap('.segmented [data-calmode=dia]');
    await page.waitForSelector('[data-calday]');
    const txt = await page.textContent('#view');
    assert(txt.includes('Comprar telas') && txt.includes('Lucía'), 'vista diaria incompleta');
    await shot('10-calendario-dia');
    await page.tap('[data-calday="1"]');
    assert((await page.textContent('#view')).includes('Ir a hoy'), 'no cambió de día');
    await page.tap('[data-caltoday]');
  });

  await step('Persistencia: los datos siguen después de recargar', async () => {
    await page.goto(URL + '#/hoy');
    await page.reload();
    await page.waitForSelector('.stats');
    const n = await page.evaluate(() => [window.__miAgenda.state.tasks.length, window.__miAgenda.state.orders.length]);
    assert(n[0] === 3 && n[1] === 2, `tareas/pedidos: ${n}`);
  });

  let backupPath;
  await step('Exportar copia de seguridad (JSON)', async () => {
    await page.tap('#menu-btn');
    await page.waitForSelector('.sheet.open [data-action=export]');
    const [dl] = await Promise.all([page.waitForEvent('download'), sheetBtn('[data-action=export]').tap()]);
    backupPath = path.join(SHOTS, '..', 'backup-test.json');
    await dl.saveAs(backupPath);
    const data = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    assert(data.app === 'mi-agenda' && data.tasks.length === 3 && data.orders.length === 2, 'contenido inesperado');
    assert(dl.suggestedFilename().startsWith('mi-agenda-copia-'), dl.suggestedFilename());
    await sheetBtn('[data-sheet=close]').tap();
  });

  await step('Funciona sin conexión (Service Worker)', async () => {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.goto(URL + '#/hoy');
    await page.reload(); // ahora controlado por el SW
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await ctx.setOffline(true);
    await page.reload();
    await page.waitForSelector('.stats');
    assert((await page.textContent('#view')).includes('Lucía'), 'sin conexión no cargó los datos');
    await page.tap('.tabbar a[data-tab=calendario]');
    await page.waitForSelector('.cal-grid');
    await ctx.setOffline(false);
  });

  await ctx.setOffline(false);
  await step('Modo oscuro', async () => {
    await page.tap('.tabbar a[data-tab=hoy]');
    await page.tap('#menu-btn');
    await page.waitForSelector('.sheet.open [data-theme=dark]');
    await sheetBtn('[data-theme=dark]').tap();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
    await sheetBtn('[data-sheet=close]').tap();
    await waitSheetClosed();
    await shot('11-hoy-oscuro');
    await page.tap('.tabbar a[data-tab=pedidos]');
    await shot('12-pedidos-oscuro');
    await page.locator('.row[data-order]', { hasText: 'Lucía' }).tap();
    await page.waitForSelector('.sheet.open .detail-head');
    await page.waitForTimeout(350);
    await shot('13-detalle-oscuro');
  });

  await step('Importar copia en un dispositivo nuevo (vacío)', async () => {
    const ctx2 = await browser.newContext({ ...iphone, locale: 'es-AR' });
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => errors.push('[ctx2] ' + e.message));
    await p2.goto(URL);
    await p2.waitForSelector('.stats');
    await p2.tap('#menu-btn');
    await p2.waitForSelector('.sheet.open [data-action=import]');
    const [chooser] = await Promise.all([p2.waitForEvent('filechooser'), p2.tap('.sheet [data-action=import]')]);
    await chooser.setFiles(backupPath);
    await p2.waitForSelector('.sheet [data-mode=merge]');
    await p2.tap('.sheet [data-mode=merge]');
    await p2.waitForFunction(() => window.__miAgenda.state.orders.length === 2 && window.__miAgenda.state.tasks.length === 3);
    // Importar de nuevo no duplica
    await p2.waitForFunction(() => !document.querySelector('.sheet.open'));
    await p2.tap('#menu-btn');
    await p2.waitForSelector('.sheet.open [data-action=import]');
    const [ch2] = await Promise.all([p2.waitForEvent('filechooser'), p2.tap('.sheet [data-action=import]')]);
    await ch2.setFiles(backupPath);
    await p2.waitForSelector('.sheet [data-mode=merge]');
    await p2.tap('.sheet [data-mode=merge]');
    await p2.waitForTimeout(500);
    const n = await p2.evaluate(() => [window.__miAgenda.state.tasks.length, window.__miAgenda.state.orders.length]);
    assert(n[0] === 3 && n[1] === 2, `duplicó datos: ${n}`);
    await ctx2.close();
  });

  await step('Rechaza archivos que no son copias válidas', async () => {
    const bad = path.join(SHOTS, '..', 'bad.json');
    fs.writeFileSync(bad, '{"hola": 1}');
    await page.tap('#menu-btn').catch(() => {});
    await sheetBtn('[data-sheet=close]').tap().catch(() => {});
    await waitSheetClosed();
    await page.tap('#menu-btn');
    await page.waitForSelector('.sheet.open [data-action=import]');
    const [ch] = await Promise.all([page.waitForEvent('filechooser'), sheetBtn('[data-action=import]').tap()]);
    await ch.setFiles(bad);
    await page.waitForSelector('#toast.show');
    assert((await page.textContent('#toast')).includes('no es una copia'), await page.textContent('#toast'));
    fs.unlinkSync(bad);
    const n = await page.evaluate(() => window.__miAgenda.state.orders.length);
    assert(n === 2, 'modificó datos');
  });

  await step('Copia automática interna creada', async () => {
    await page.waitForTimeout(1600);
    const n = await page.evaluate(async () => {
      const { listSnapshots } = await import('./js/db.js');
      return (await listSnapshots()).length;
    });
    assert(n >= 1, 'no hay copias automáticas');
  });

  await step('Sin errores de JavaScript en consola', async () => {
    assert(!errors.length, errors.join(' | '));
  });

  if (backupPath && fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
  await browser.close();
  server.close();
  console.log(`\n${passed} pruebas OK, ${failed} fallidas`);
  process.exit(failed ? 1 : 0);
})();
