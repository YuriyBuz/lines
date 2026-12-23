/* Помічники наскрізних тестів (tests/e2e.test.mjs): Playwright із глобального встановлення,
 * контекст браузера без мережевих шрифтів, майстер налаштування, вхід оператора й керівника (клавіатура PIN),
 * чек-лист, очікування стану лінії, перевірки консолі, горизонтальної прокрутки і сховищ браузера (PIN у них
 * не буває), демо-дані в режимі довідника персоналу (вигадані люди). */
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import LinesCore from './load-core.mjs';

/* Playwright: спершу локальний пакет, потім глобальний (npm root -g) → {chromium} | {error} */
export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const tried = [];
  for (const id of ['playwright', 'playwright-core']) {
    try { return require(id); } catch (e) { tried.push(id + ': ' + e.message.split('\n')[0]); }
  }
  try {
    const root = execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).toString().trim();
    for (const id of ['playwright', 'playwright-core']) {
      try { return require(join(root, id)); } catch (e) { tried.push(join(root, id) + ': ' + e.message.split('\n')[0]); }
    }
  } catch (e) { tried.push('npm root -g: ' + e.message.split('\n')[0]); }
  return { error: tried.join('; ') };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* новий контекст: без сервіс-воркера (o.serviceWorkers:'allow' — з ним), пояс Києва,
   шрифти Google — порожня відповідь (офлайн-середовище); o.config — налаштування пристрою до завантаження;
   o.storage — {ключ localStorage: рядок} до завантаження (напр., демо-дані в режимі довідника — referenceDemo());
   o.hasTouch — сенсорний екран (page.touchscreen.tap); o.scale — deviceScaleFactor (знімки екрана) */
export async function newContext(browser, o = {}) {
  const ctx = await browser.newContext({
    viewport: o.viewport || { width: 1280, height: 800 }, serviceWorkers: o.serviceWorkers || 'block', locale: 'uk-UA',
    timezoneId: 'Europe/Kyiv', deviceScaleFactor: o.scale || 1, reducedMotion: 'reduce', hasTouch: !!o.hasTouch
  });
  await ctx.route(/^https:\/\/fonts\.googleapis\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }));
  await ctx.route(/^https:\/\/fonts\.gstatic\.com\//, (r) => r.fulfill({ status: 200, contentType: 'font/woff2', headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }));
  const init = { ...(o.storage || {}) };
  if (o.config) init.fl_lines_v1 = JSON.stringify(o.config);
  if (Object.keys(init).length) {
    /* лише якщо ключа ще немає (скрипт виконується за кожного завантаження сторінки — дані застосунку не затираємо);
       try: скрипт виконується й у кадрах sandbox="" (перегляд листа в налаштуваннях) — там localStorage недоступний */
    await ctx.addInitScript((kv) => {
      try { for (const k of Object.keys(kv)) if (!localStorage.getItem(k)) localStorage.setItem(k, kv[k]); } catch (e) { /* кадр без сховища */ }
    }, init);
  }
  return ctx;
}

/* збирає помилки сторінки: console.error / warning, неперехоплені винятки, діалоги браузера.
 * allow — регулярні вирази очікуваних повідомлень (напр., обрив зʼєднання під час «аварії»). */
export function watch(page, o = {}) {
  const errs = [];
  const allow = PW_NOISE.concat(o.allow || []);
  const ok = (t) => allow.some((re) => re.test(t));
  page.on('console', (m) => {
    const t = m.type();
    if (t !== 'error' && t !== 'warning') return;
    const text = t + ': ' + m.text();
    if (!ok(text)) errs.push(text);
  });
  page.on('pageerror', (e) => { if (!PW_FRAME_NOISE.some((re) => re.test(e.message))) errs.push('pageerror: ' + e.message + '\n' + (e.stack || '')); });
  page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  return errs;
}
/* наслідок serviceWorkers:'block' у Playwright: register() повертає undefined і пише попередження */
const PW_NOISE = [/Service Worker registration blocked by Playwright/, /Service worker: Cannot read properties of undefined \(reading 'waiting'\)/];
/* serviceWorkers:'block' підміняє navigator.serviceWorker у КОЖНОМУ кадрі, зокрема в sandbox="" (перегляд листа) — там читати його заборонено */
const PW_FRAME_NOISE = [/Failed to read the 'serviceWorker' property from 'Navigator': Service worker is disabled because the context is sandboxed/];
/* повідомлення браузера про обірване зʼєднання (не помилки застосунку) */
export const NET_NOISE = [/Failed to load resource: net::ERR_/, /net::ERR_EMPTY_RESPONSE/, /net::ERR_CONNECTION/];

/* майстер: демо-режим */
export async function setupDemo(page, base, device = 'Планшет тест') {
  await page.goto(base);
  await page.waitForSelector('.wiz');
  await page.click('[data-mode=local]');
  await page.click('[data-w=next]');
  await page.waitForSelector('.wiz .box.ok', { timeout: 30000 });
  await page.click('[data-w=next]');
  await page.fill('input[name=device]', device);
  await page.click('[data-w=next]');
  await page.waitForSelector('.ltile', { timeout: 30000 });
}
/* майстер: Google-таблиця (адреса /exec + токен + «Перевірити зв’язок») */
export async function setupRemote(page, base, endpoint, token, device = 'Планшет лінії 2') {
  await page.goto(base);
  await page.waitForSelector('.wiz');
  await page.click('[data-mode=remote]');
  await page.click('[data-w=next]');
  await page.fill('input[name=endpoint]', endpoint);
  await page.fill('input[name=token]', token);
  await page.click('[data-w=test]');
  await page.waitForSelector('.conn-result .box.ok', { timeout: 20000 });
  await page.click('[data-w=next]');
  await page.fill('input[name=device]', device);
  await page.click('[data-w=next]');
  await page.waitForSelector('.ltile', { timeout: 30000 });
}
/* налаштований планшет без майстра (конфігурація в localStorage до завантаження) */
export function remoteConfig(endpoint, token, extra = {}) {
  return { mode: 'remote', endpoint, token, device: 'Планшет тест', theme: 'dark', pinned_line: '', ...extra };
}
/* демо-режим без майстра (дані засіваються в браузері під час першого запуску) */
export function localConfig(extra = {}) {
  return { mode: 'local', device: 'Планшет тест', theme: 'dark', pinned_line: '', ...extra };
}
/* сеанс оператора, збережений версією 1.1 (без token / level): після першого обміну із сервером застосунок сам
   входить ще раз — тихо, якщо PIN у людини не питають (рівень 'none'), інакше один раз пропонує ввести PIN */
export function operatorFor(staffId, name) {
  return { staff_id: staffId, name, role: 'operator', since: new Date().toISOString() };
}
/* дочекатися рівня підтвердження особи в сеансі оператора: 'pin' | 'none' | 'offline' | 'unverified' | '' (нікого) */
export async function waitLevel(page, level, timeout = 15000) {
  await page.waitForFunction((lv) => App.sessionLevel(App.operator()) === lv, level, { timeout });
  return page.evaluate(() => App.operator());
}

/* ---------- клавіатура PIN (.modal-keypad[data-kp="operator" | "manager" | "emergency"]) ---------- */
/* набрати PIN і натиснути «Увійти», не чекаючи, чим це скінчиться */
export async function typePin(page, pin) {
  await page.waitForSelector('.modal-keypad');
  for (const k of String(pin)) await page.click(`.modal-keypad .kp-key[data-k="${k}"]`);
  await page.click('.modal-keypad .modal-foot .btn.primary');
}
/* PIN прийнято: клавіатура закрилася */
export async function enterPin(page, pin) {
  await typePin(page, pin);
  await page.waitForSelector('.modal-keypad', { state: 'detached', timeout: 15000 });
}
/* PIN не прийнято: клавіатура лишилася, під нею — причина → текст рядка помилки */
export async function pinError(page, pin) {
  await typePin(page, pin);
  await page.waitForFunction(() => {
    const e = document.querySelector('.modal-keypad .modal-err');
    return !!e && !e.hidden && e.textContent.trim() !== '' && !document.querySelector('.modal-keypad.is-busy');
  }, null, { timeout: 20000 });
  return (await page.textContent('.modal-keypad .modal-err')).trim();
}
/* чи є елемент на сторінці → true | false. У перевірки передаємо саме це, а НЕ результат page.$(): якщо порівняння
   не збігається, node:assert і звіт тестів намагаються «роздрукувати» обʼєкт Playwright (сторінка, браузер,
   зʼєднання …) — процес тестів зʼїдає всю памʼять і гине замість зрозумілого повідомлення */
export const exists = async (page, sel) => (await page.$(sel)) !== null;
/* у відкритому вікні «Хто працює…» вибрати людину; pin — якщо має з’явитися клавіатура PIN */
export async function pickOperator(page, staffId, pin) {
  await page.waitForSelector('.modal-operator');
  await page.click(`.modal-operator [data-staff="${staffId}"]`);
  if (pin !== undefined) await enterPin(page, pin);
  await page.waitForSelector('.modal-operator', { state: 'detached', timeout: 15000 });
}
/* люди у вікні вибору (оператора або входу керівника): [{id, pin: чи питатимуть PIN, on, off, name}] */
export const pickItems = (page, modal = '.modal-operator') => page.$$eval(modal + ' [data-staff]', (els) => els.map((e) => ({
  id: e.getAttribute('data-staff'), pin: e.getAttribute('data-pin') === '1', on: e.classList.contains('on'), off: e.classList.contains('is-off'),
  name: (e.querySelector('b') || e).textContent.trim()
})));
/* «Вхід для керівництва»: особистий вхід (людина зі списку + її PIN) */
export async function managerLogin(page, staffId, pin) {
  await page.waitForSelector('.modal-admin');
  await page.click(`.modal-admin [data-staff="${staffId}"]`);
  await enterPin(page, pin);
  await page.waitForSelector('.modal-admin', { state: 'detached', timeout: 15000 });
}
/* «Вхід для керівництва»: аварійний вхід (PIN власника) */
export async function emergencyLogin(page, pin) {
  await page.waitForSelector('.modal-admin');
  await page.click('.modal-admin [data-adm="emergency"]');
  await page.waitForSelector('.modal-keypad[data-kp="emergency"]');
  await enterPin(page, pin);
  await page.waitForSelector('.modal-admin', { state: 'detached', timeout: 15000 });
}

/* ---------- сховища браузера: PIN у них не буває ---------- */
/* усе, що застосунок зберіг у браузері → {local: {ключ: значення}, session: {ключ: значення}} */
export const storageDump = (page) => page.evaluate(() => {
  const dump = (s) => { const o = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } return o; };
  return { local: dump(localStorage), session: dump(sessionStorage) };
});
/* де у сховищах трапляється рядок (напр. PIN) → ['local:ключ', 'session:ключ', …]; o.skip — які місця не дивитися */
export async function storageHits(page, needle, o = {}) {
  const d = await storageDump(page), skip = o.skip || [], out = [];
  for (const area of ['local', 'session']) {
    for (const [k, v] of Object.entries(d[area])) {
      const id = area + ':' + k;
      if (!skip.includes(id) && (String(v).includes(needle) || k.includes(needle))) out.push(id);
    }
  }
  return out;
}
/* де у сховищах є властивість із назвою pin (у JSON або в адресі запиту) → ['local:ключ', …] */
export async function storagePinProps(page, o = {}) {
  const d = await storageDump(page), skip = o.skip || [], out = [];
  for (const area of ['local', 'session']) {
    for (const [k, v] of Object.entries(d[area])) {
      const id = area + ':' + k;
      if (!skip.includes(id) && /"pin"\s*:|[?&]pin=|\\"pin\\"/.test(String(v))) out.push(id);
    }
  }
  return out;
}
/* демо-режим: «таблиця» демо-сервера живе в localStorage цього ж браузера (LocalStore) — це дані сервера, не планшета;
   людей, заведених уручну, вона зберігає з PIN, як і аркуш «Персонал» у Google-таблиці */
export const DEMO_DB = 'local:fl_lines_demo_v1';

/* ---------- демо-дані в режимі довідника персоналу ---------- */
/* Довідник підприємства для тестів: УСІ люди, посади й адреса таблиці вигадані. Значення двох аркушів — як їх читає
   хост (Server.gs) і передає ядру в importStaff. PIN-и тут 8-значні, щоб пошук по сховищах не давав випадкових збігів */
export const REF_SOURCE = 'https://docs.google.com/spreadsheets/d/e2e-fixture-not-a-real-spreadsheet/edit';
export const REF_PINS = { E101: '48261537', E103: '70395184', E104: '51730926', E108: '90420613' };
export function refSheets(change) {
  const positions = [
    ['pos_id', 'Назва посади', 'Підрозділ', 'Ролі типові'],
    ['op_fill', 'Оператор лінії фасування', 'Цех фасування', 'line.use'],
    ['shift_master', 'Майстер зміни', 'Цех фасування', 'line.use shift.master line.admin'],
    ['mechanic', 'Слюсар-ремонтник', 'Служба головного механіка', 'mech.use'],
    ['chief_mech', 'Головний механік', 'Служба головного механіка', 'mech.use mech.admin'],
    ['accountant', 'Бухгалтер', 'Бухгалтерія', ''],
    ['prod_head', 'Начальник виробництва', 'Адміністрація', 'admin']
  ];
  const employees = [
    ['emp_id', 'ПІБ повне', 'ПІБ короткий', 'pos_id', 'Статус', 'Email', 'PIN', 'Ролі додатково', 'Ролі відібрані'],
    ['E101', 'Тарасенко Дарина Олегівна', 'Тарасенко Д. О.', 'op_fill', 'Активний', '', REF_PINS.E101, '', ''],
    ['E102', 'Гнатюк Павло Іванович', 'Гнатюк П. І.', 'op_fill', 'Активний', '', '', '', ''],
    ['E103', 'Романюк Оксана Василівна', 'Романюк О. В.', 'shift_master', 'Активний', 'o.romaniuk@example.com', REF_PINS.E103, '', ''],
    ['E104', 'Савчук Богдан Миколайович', 'Савчук Б. М.', 'mechanic', 'Активний', '', REF_PINS.E104, '', ''],
    ['E105', 'Литвин Ярослав Петрович', 'Литвин Я. П.', 'chief_mech', 'Активний', 'y.lytvyn@example.com', '', '', ''],   // керівник без PIN
    ['E106', 'Кузьменко Ірина Степанівна', '', 'accountant', 'Активний', '', '', '', ''],                               // без ролей — без доступу
    ['E107', 'Поліщук Леся Андріївна', '', 'op_fill', 'Звільнений', '', '', '', ''],                                    // не працює
    ['E108', 'Дмитренко Назар Юрійович', 'Дмитренко Н. Ю.', 'prod_head', 'Активний', '', REF_PINS.E108, '', ''],        // лише «Керівництво»
    ['E109', 'Ковальчук Зоя Марківна', '', 'op_fill', 'Активний', '', '12ab', '', '']                                   // PIN із помилкою — зауваження
  ];
  const ref = { employees, positions };
  if (change) change(ref);
  return ref;
}
/* Демо-дані (seedDemo) з уже підключеним довідником: ядро в Node → рядок для localStorage['fl_lines_demo_v1'].
   LocalBackend відмовляє лише у ЗБЕРЕЖЕННІ адреси довідника; готові дані в режимі довідника він виконує як є
   (секрет у збережених даних той самий, яким тут підписано хеші PIN).
   o.lines — {emp_id: [ID ліній]}; o.settings — інші налаштування (напр. {roles_use: '-'}); o.sheets(ref) — зміни в довіднику;
   o.failed — текст невдалого останнього оновлення → {storage: {ключ: рядок}, summary} */
export function referenceDemo(o = {}) {
  const secret = 'e2e-reference-demo-secret-0123456789abcdef';
  const store = new LinesCore.MemoryStore();
  LinesCore.seedDemo(store, {}, { now: new Date() });
  const app = LinesCore.createApp(store, { secret });
  const must = (r, what) => { if (!r || !r.ok) throw new Error('referenceDemo, ' + what + ': ' + JSON.stringify(r)); return r; };
  must(app.handle({ action: 'settings_save', values: { staff_source: REF_SOURCE, ...(o.settings || {}) } }, { admin: true }), 'налаштування');
  const summary = app.importStaff(refSheets(o.sheets));
  for (const [id, lines] of Object.entries(o.lines || {})) must(app.handle({ action: 'save', table: 'staff', row: { id, line_ids: lines } }, { admin: true }), 'лінії ' + id);
  if (o.failed) app.staffSyncFailed(o.failed);
  const now = new Date().toISOString();
  return { storage: { fl_lines_demo_v1: JSON.stringify({ v: 1, created: now, saved: now, secret, data: store.data }) }, summary };
}

/* заповнити чек-лист: усе в нормі; bad = {частина тексту пункту: значення} — число поза нормою з приміткою */
export async function fillChecklist(page, o = {}) {
  const items = await page.$$eval('.op-ck .op-item[data-item]', (els) => els.map((e) => ({
    id: e.getAttribute('data-item'), cls: e.className, text: (e.querySelector('.op-item-t') || e).textContent
  })));
  for (const it of items) {
    const sel = `.op-ck .op-item[data-item="${it.id}"]`;
    const bad = o.bad && Object.keys(o.bad).find((k) => it.text.includes(k));
    if (/\bt-check\b/.test(it.cls)) {
      await page.click(sel + ' .op-tri-b[data-v=ok]');
    } else if (/\bt-number\b/.test(it.cls)) {
      const v = bad ? o.bad[bad] : await page.$eval(sel + ' input', (i) => (i.dataset.target ? String(i.dataset.target).replace('.', ',') : '100'));
      await page.fill(sel + ' input', String(v));
      if (bad) {
        if (await page.$(sel + ' .op-item-note[hidden]')) await page.click(sel + ' [data-note-add]');
        await page.fill(sel + ' textarea[name^="n_"]', o.note || 'Підрегулювали, повторний замір');
      }
    } else if (/\bt-select\b/.test(it.cls)) {
      await page.click(sel + ' .chip:not(.tone-danger)');
    } else if (/\bt-text\b/.test(it.cls)) {
      await page.fill(sel + ' textarea[name^="v_"]', 'Усе гаразд');
    }
  }
  return items.length;
}

export const lineStatus = (page, id) => page.evaluate((id) => {
  const s = App.lineStatus(id);
  return { state: s.state, pending: s.pending, product: s.product, flag: s.flag, reason: s.reason, operator: s.operator, event_id: s.event_id,
    last_check: s.last_check ? { id: s.last_check.id, occasion: s.last_check.occasion, result: s.last_check.result } : null };
}, id);
/* дочекатися стану лінії (з оптимістичним накладанням черги) */
export async function waitState(page, id, state, o = {}) {
  await page.waitForFunction(([id, st, settled]) => {
    const s = App.lineStatus(id);
    return s.state === st && (!settled || !s.pending);
  }, [id, state, !!o.settled], { timeout: o.timeout || 15000 });
  return lineStatus(page, id);
}
/* дочекатися, поки черга записів спорожніє (записи підтверджено сервером) */
export async function waitQueueEmpty(page, timeout = 15000) {
  await page.waitForFunction(() => Api.net().pending === 0 && !Api.net().flushing, null, { timeout });
}

/* немає горизонтальної прокрутки сторінки */
export async function horizontalOverflow(page) {
  return page.evaluate(() => {
    const d = document.documentElement, w = d.clientWidth;
    const over = d.scrollWidth - w;
    const wide = over > 1 ? [...document.querySelectorAll('body *')].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.right > w + 1 && getComputedStyle(e).position !== 'fixed';
    }).slice(0, 5).map((e) => e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : '') + ' → ' + Math.round(e.getBoundingClientRect().right)) : [];
    return { over, wide };
  });
}

/* службові адреси dev-server (команди — лише POST з Content-Type: application/json); {} — стан */
export async function control(srv, cmd = {}) {
  const r = await fetch(srv.url + '__control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (!j.ok) throw new Error('__control ' + JSON.stringify(cmd) + ': ' + JSON.stringify(j));
  return j;
}
export async function sheet(srv, name) {
  const r = await fetch(srv.url + '__sheets?name=' + encodeURIComponent(name));
  const j = await r.json();
  if (!j.ok) throw new Error('Немає аркуша ' + name + ': ' + JSON.stringify(j));
  return j.sheet;
}
