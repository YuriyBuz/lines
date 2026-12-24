/* Наскрізні тести (Playwright, headless Chromium) над локальним емулятором tools/dev-server.mjs:
 * статичні файли застосунку + /exec, що виконує СПРАВЖНІ core.js і Server.gs над таблицею в памʼяті.
 * Запуск: cd lines && npm run test:e2e   (Playwright — глобальний пакет; без нього браузерні тести
 * пропускаються з поясненням). Кожен сценарій — свій сервер на випадковому порту і свій контекст.
 * Сценарії: демо-режим (майстер, повна зміна оператора, гонка черги Api.write, керівник, «Назад» із
 * незбереженого чек-листа, подвійний дотик, 360 px); довідник персоналу в демо-режимі (вибір людини лише
 * зі списку, вхід за особистим PIN — невірний, вірний, пауза після невдалих спроб, токен перестав діяти;
 * позначка довіри в записах; «Керівництво» — особистий вхід і аварійний PIN власника, з сеансу оператора PIN
 * питають завжди; сеанс людини, якої вже немає в списку; виконавець роботи зі списку; KPI й фільтр журналу
 * «лише слабкі»; «Персонал» вручну і з довідника; налаштування «Персонал і вхід»; PIN ніде не зберігається);
 * віддалений режим (майстер з адресою й токеном → рядки в аркушах, «аварія» зʼєднання з чергою та
 * ідемпотентним повтором, резервний канал JSONP і завеликий для нього запис, PWA-старт без мережі, ТО з
 * екрана лінії, анулювання в журналі, вибір людини без звʼязку, PIN не зберігається й сам не повторюється);
 * довідник персоналу на сервері (dev-server {ref: true}: таблицю-довідник із вигаданими людьми читає сам Server.gs —
 * список і PIN із довідника, PIN із нулем на початку та PIN-число, людина без PIN, пауза після 5 невірних PIN,
 * особистий вхід керівника за ролями, зміни в довіднику після «Оновити зараз», відібрана роль одразу забирає
 * доступ, довідник недоступний — діє попередній список, відключення й підключення в налаштуваннях);
 * у кожному — жодних помилок у консолі браузера. Без браузера: захист службових адрес
 * емулятора (лише цей компʼютер, без CORS, команди — лише POST JSON) і режим «мережі немає». */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer, REF_DEMO } from '../tools/dev-server.mjs';
import { VirtualController } from '../tools/virtual-controller.mjs';
import * as H from './e2e-helpers.mjs';

const TOKEN = 'e2e-token-0123456789ab', PIN = '4321';
const at = (f) => fileURLToPath(new URL('../' + f, import.meta.url));
const ASSET_V = (/assets\/app\.js\?v=([^"]+)"/.exec(readFileSync(at('index.html'), 'utf8')) || [])[1];
const T = { timeout: 120000 };

const pw = H.loadPlaywright();
let browser = null, skip = '';
if (pw.error) skip = 'Playwright недоступний (' + pw.error + ')';
else {
  try { browser = await pw.chromium.launch({ headless: true }); } catch (e) { skip = 'Chromium не запускається: ' + String(e.message).split('\n')[0]; }
}

/* середовище одного сценарію: сервер(и), контекст, сторінка, помилки консолі;
   o.adminPin — свій аварійний PIN власника; o.storage(srv) — {ключ localStorage: рядок} до завантаження сторінки;
   o.ref — сервер із підключеним ВИГАДАНИМ довідником персоналу (REF_DEMO): його читає сам Server.gs */
async function scene(o = {}) {
  const srv = await startDevServer({ port: 0, quiet: true, seed: !!o.seed, ref: !!o.ref, token: TOKEN, adminPin: o.adminPin || PIN });
  const ctx = await H.newContext(browser, { viewport: o.viewport, serviceWorkers: o.serviceWorkers, hasTouch: o.hasTouch,
    config: o.config ? o.config(srv) : null, storage: o.storage ? o.storage(srv) : null });
  const page = await ctx.newPage();
  const errs = H.watch(page, { allow: o.allow });
  return {
    srv, ctx, page, errs,
    async done(failed) {
      await ctx.close().catch(() => {});
      await srv.close();
      if (!failed) assert.deepEqual(errs, [], 'помилки в консолі браузера');
      else if (errs.length) console.log('# консоль браузера:\n# ' + errs.join('\n# '));
    }
  };
}
async function run(o, fn) {
  const s = await scene(o);
  let failed = true;
  try { await fn(s); failed = false; } finally { await s.done(failed); }
}
const tilesOf = (page) => page.$$eval('.ltile', (els) => els.map((e) => ({
  id: e.getAttribute('data-line'), cls: e.className, name: (e.querySelector('h2') || e).textContent.trim(),
  status: (e.querySelector('.lt-status') || e).textContent.replace(/\s+/g, ' ').trim()
})));
const byId = (rows, id) => rows.filter((r) => r.ID === id);
/* екран лінії ігнорує дотики 600 мс після «Відновити» / «Запустити» (захист від подвійного дотику) */
const afterDirectWrite = (page) => page.waitForTimeout(700);
/* SHELL_FILES із sw.js */
const shellFiles = () => [.../var SHELL_FILES = \[([\s\S]*?)\];/.exec(readFileSync(at('sw.js'), 'utf8'))[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

/* ---------- довідник персоналу: вхід за PIN, позначка довіри в записах ---------- */
/* запис журналу із сервера (дія history, останні дві доби) → [auth, staff_id, …поля] або null */
const recOf = (page, kind, id, fields = []) => page.evaluate(async ([kind, id, fields]) => {
  const r = await Api.call('history', { from: UI.fmt.dayKey(new Date(Date.now() - 86400000)), types: [kind], include_void: true, limit: 5000 });
  const x = ((r && r[kind]) || []).find((e) => e.id === id);
  return x ? [x.auth, x.staff_id].concat(fields.map((f) => x[f])) : null;
}, [kind, id, fields]);
/* оператор у верхній панелі: рівень підтвердження особи, підпис, замок (PIN) чи крапка-попередження */
const chipOf = (page) => page.$eval('#tbOp', (e) => ({ level: e.getAttribute('data-level'), text: (e.querySelector('.lbl') || e).textContent.trim(),
  lock: !!e.querySelector('.tb-op-lock'), dot: !!e.querySelector('.tb-op-dot') }));
const toastsOf = (page) => page.$$eval('#toasts .t', (els) => els.map((e) => ({ tone: (/toast-(\w+)/.exec(e.className) || [])[1],
  text: (e.querySelector('.t-msg') || e).textContent.trim(), action: e.querySelector('button') ? e.querySelector('button').textContent.trim() : '' })));
const waitToast = async (page, re, timeout = 15000) => {
  await page.waitForFunction((src) => [...document.querySelectorAll('#toasts .t .t-msg')].some((e) => new RegExp(src).test(e.textContent)), re.source, { timeout });
  return (await toastsOf(page)).find((t) => re.test(t.text));
};
/* пари «назва — значення» з картки запису (dl.kv) */
const kvOf = (page, root = '.modal') => page.$$eval(root + ' dl.kv dt', (dts) => Object.fromEntries(dts.map((dt) => [dt.textContent.trim(), dt.nextElementSibling.textContent.replace(/\s+/g, ' ').trim()])));
const stopLine = async (page, id, reason = 'Перерва') => {
  await page.click('[data-act=stop]');
  await page.waitForSelector('.op-reasons');
  await page.click(`.op-reasons .chip[data-value="${reason}"]`);
  await page.click('.modal-foot .btn.primary');
  return H.waitState(page, id, 'stop', { settled: true });
};
const resumeLine = async (page, id) => {
  await page.click('[data-act=resume]');
  const s = await H.waitState(page, id, 'run', { settled: true });
  await afterDirectWrite(page);
  return s;
};
const requestsOf = async (srv) => (await (await fetch(srv.url + '__requests')).json()).requests;
/* вікно вміщається в екран: без горизонтальної прокрутки всередині й без елементів за його межами → [] або порушення */
const modalOverflow = (page, sel) => page.evaluate((sel) => {
  const m = document.querySelector(sel), w = document.documentElement.clientWidth, out = [];
  if (!m) return ['немає ' + sel];
  const r = m.getBoundingClientRect();
  if (r.left < -1 || r.right > w + 1) out.push('вікно: ' + Math.round(r.left) + '…' + Math.round(r.right) + ' з ' + w);
  for (const e of [m, ...m.querySelectorAll('.modal-body, .modal-foot')]) if (e.scrollWidth > e.clientWidth + 1) out.push('прокрутка: ' + e.className + ' ' + e.scrollWidth + ' > ' + e.clientWidth);
  for (const e of m.querySelectorAll('*')) {
    const b = e.getBoundingClientRect(), cs = getComputedStyle(e);
    if (b.width <= 1 || cs.position === 'absolute' || cs.position === 'fixed') continue;
    if (b.right > r.right + 1 || b.left < r.left - 1) { out.push(e.tagName.toLowerCase() + '.' + String(e.getAttribute('class') || '').trim().split(/\s+/).join('.') + ' → ' + Math.round(b.left) + '…' + Math.round(b.right)); if (out.length > 5) break; }
  }
  return out;
}, sel);

/* HTTP-запит із довільними заголовками (Host, Origin, Sec-Fetch-Site) → {status, headers, text, json} | {error} */
function raw(url, o = {}) {
  return new Promise((ok) => {
    const u = new URL(url);
    const r = http.request({ hostname: o.connect || u.hostname, port: u.port, path: u.pathname + u.search, method: o.method || 'GET',
      headers: { ...(o.body !== undefined ? { 'Content-Length': Buffer.byteLength(o.body) } : {}), ...o.headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        ok({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', (e) => ok({ error: e.code || e.message }));
    r.end(o.body);
  });
}
const JSON_CT = { 'Content-Type': 'application/json' };

/* без браузера: оболонка PWA — одна версія в index.html і sw.js, усі файли оболонки існують */
describe('реліз: версії ресурсів і кеш сервіс-воркера', () => {
  test('?v= в index.html = VERSION у sw.js; SHELL_FILES містить усі скрипти, стилі й іконки', () => {
    const html = readFileSync(at('index.html'), 'utf8'), sw = readFileSync(at('sw.js'), 'utf8');
    const manifest = JSON.parse(readFileSync(at('manifest.webmanifest'), 'utf8'));
    const refs = [...html.matchAll(/(?:src|href)="(assets\/[^"?]+\.(?:js|css))(\?v=([^"]*))?"/g)];
    assert.ok(refs.length >= 10, 'ресурсів в index.html: ' + refs.length);
    const vers = new Set(refs.map((m) => m[3]));
    assert.equal(vers.size, 1, 'одна версія для всіх ресурсів: ' + [...vers].join(', '));
    const v = [...vers][0];
    assert.ok(v, 'ресурси мають ?v=');
    assert.equal(/var VERSION = 'v([^']+)'/.exec(sw)[1], v, 'VERSION у sw.js');
    const shell = [.../var SHELL_FILES = \[([\s\S]*?)\];/.exec(sw)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    for (const m of refs) assert.ok(shell.includes('./' + m[1] + '?v=' + v), 'SHELL_FILES: ' + m[1]);
    for (const f of ['operator.js', 'manager.js', 'operator.css', 'manager.css']) assert.ok(shell.includes('./assets/' + f + '?v=' + v), f);
    const icons = manifest.icons.map((i) => i.src).concat([...html.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)].map((m) => m[1]));
    for (const i of icons) assert.ok(shell.includes('./' + i), 'іконка в SHELL_FILES: ' + i);
    for (const f of shell) {
      const p = f === './' ? 'index.html' : f.replace(/^\.\//, '').replace(/\?.*$/, '');
      assert.ok(existsSync(at(p)), 'файл існує: ' + p);
    }
  });
});

/* без браузера: службові адреси емулятора не видають токен/PIN і не виконують команди чужих сторінок */
describe('dev-server: службові адреси й режим «мережі немає»', () => {
  test('стан без токена й PIN і без CORS; команди — лише POST application/json з тієї ж адреси', async () => {
    const srv = await startDevServer({ port: 0, quiet: true, seed: true, token: TOKEN, adminPin: PIN });
    try {
      const events = async () => (await H.sheet(srv, 'Журнал стану')).rows.length;
      const n0 = await events();
      assert.ok(n0 > 0, 'демо-дані в «Журнал стану»');
      const C = srv.url + '__control';

      let r = await raw(C);
      assert.equal(r.status, 200);
      assert.equal(r.json.ok, true);
      assert.ok(!('token' in r.json) && !('admin_pin' in r.json), 'без token / admin_pin: ' + r.text);
      assert.ok(!r.text.includes(TOKEN) && !r.text.includes(PIN), 'ні токена, ні PIN у відповіді');
      assert.equal(r.headers['access-control-allow-origin'], undefined, 'службові адреси — без CORS');
      for (const u of ['__sheets?name=' + encodeURIComponent('Персонал') + '&values=1', '__mails', '__requests']) {
        r = await raw(srv.url + u);
        assert.equal(r.status, 200, u);
        assert.equal(r.headers['access-control-allow-origin'], undefined, 'без CORS: ' + u);
      }

      // команди з адресного рядка / <img src> (GET) — 405, нічого не змінюється
      for (const q of ['reset=1', 'down=1', 'offline=1', 'run=seedDemoData', 'loseResponses=5']) {
        r = await raw(C + '?' + q);
        assert.equal(r.status, 405, 'GET ?' + q);
        assert.equal(r.headers.allow, 'POST');
      }
      // text/plain (form enctype=text/plain, fetch no-cors) і без Content-Type — 415
      r = await raw(C, { method: 'POST', body: '{"reset":true}', headers: { 'Content-Type': 'text/plain;charset=UTF-8' } });
      assert.equal(r.status, 415);
      r = await raw(C, { method: 'POST', body: '{"reset":true}' });
      assert.equal(r.status, 415, 'без Content-Type');
      // preflight не підтримано → браузер не надішле application/json з чужої сторінки
      r = await raw(C, { method: 'OPTIONS', headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'POST' } });
      assert.ok(r.status >= 400, 'OPTIONS: ' + r.status);
      assert.equal(r.headers['access-control-allow-origin'], undefined);
      // чужа сторінка (Origin / Sec-Fetch-Site) і чужий Host (DNS rebinding) — 403
      const host = new URL(srv.url).host;
      const denied = [
        ['Origin чужий', C, { method: 'POST', body: '{"reset":true}', headers: { ...JSON_CT, Origin: 'http://evil.example' } }],
        ['Origin null', C, { method: 'POST', body: '{"reset":true}', headers: { ...JSON_CT, Origin: 'null' } }],
        ['Sec-Fetch-Site: cross-site', C, { method: 'POST', body: '{"reset":true}', headers: { ...JSON_CT, 'Sec-Fetch-Site': 'cross-site' } }],
        ['Host чужий (POST)', C, { method: 'POST', body: '{"reset":true}', headers: { ...JSON_CT, Host: 'evil.example:' + srv.port, Origin: 'http://evil.example:' + srv.port } }],
        ['Host чужий (GET /__sheets)', srv.url + '__sheets?name=' + encodeURIComponent('Персонал'), { headers: { Host: 'rebind.evil.example:' + srv.port } }],
        ['Sec-Fetch-Site: same-site (GET /__control)', C, { headers: { 'Sec-Fetch-Site': 'same-site' } }]
      ];
      for (const [what, u, o] of denied) {
        r = await raw(u, o);
        assert.equal(r.status, 403, what + ': ' + r.text);
        assert.equal(r.json && r.json.error, 'FORBIDDEN', what);
        assert.ok(!r.text.includes(TOKEN) && !r.text.includes('"PIN"'), what + ': без даних');
      }
      assert.equal(await events(), n0, 'таблицю не скинуто');
      r = await raw(C);
      assert.deepEqual([r.json.down, r.json.offline, r.json.lose_responses], [false, false, 0], 'стан не змінено');

      // та сама адреса: своя Origin, Sec-Fetch-Site: same-origin / none, Host 127.0.0.1 — дозволено
      r = await raw(C, { method: 'POST', body: '{"latency":0}', headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: 'http://' + host, 'Sec-Fetch-Site': 'same-origin' } });
      assert.equal(r.status, 200, r.text);
      r = await raw(C, { headers: { Host: '127.0.0.1:' + srv.port, 'Sec-Fetch-Site': 'none' } });
      assert.equal(r.status, 200, r.text);
      r = await raw(C, { method: 'POST', body: '[1]', headers: JSON_CT });
      assert.equal(r.status, 400, 'тіло — не обʼєкт');
      r = await raw(C, { method: 'PUT', body: '{}', headers: JSON_CT });
      assert.equal(r.status, 405);
      r = await raw(srv.url + '__sheets', { method: 'POST', body: '{}', headers: JSON_CT });
      assert.equal(r.status, 405, 'POST /__sheets');

      // справжня команда: скидання без демо-даних
      const j = await H.control(srv, { reset: true, seed: false });
      assert.equal(j.reset, true);
      assert.ok(!('token' in j) && !('admin_pin' in j));
      assert.equal(await events(), 0, 'нова порожня таблиця');

      // /exec лишається як у Google: CORS * (клієнт звертається з іншого походження)
      r = await raw(srv.endpoint, { method: 'POST', body: JSON.stringify({ action: 'ping', token: TOKEN }), headers: { 'Content-Type': 'text/plain;charset=utf-8', Origin: 'http://tablet.example' } });
      assert.equal(r.status, 200);
      assert.equal(r.headers['access-control-allow-origin'], '*');
      assert.equal(r.json.ok, true);
    } finally { await srv.close(); }
  });

  test('з мережі службові адреси — 403 (без --expose-control), /exec і статика працюють; файл --persist не роздається', async (t) => {
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
    const dir = mkdtempSync(join(tmpdir(), 'fl-dev-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    const persist = join(dir, 'data.json');
    const srv = await startDevServer({ port: 0, host: '0.0.0.0', quiet: true, token: TOKEN, adminPin: PIN, root: dir, persistFile: persist });
    let exposed = null;
    try {
      assert.ok(existsSync(persist), 'таблицю збережено у файл');
      assert.ok(readFileSync(persist, 'utf8').includes(TOKEN), 'у файлі — токен (тому його й не роздаємо)');
      for (const u of ['data.json', 'data.json.tmp', './data.json', 'x/../data.json', 'data%2Ejson']) {
        const r = await raw(srv.url + u);
        assert.equal(r.status, 404, u);
        assert.ok(!r.text.includes(TOKEN), u + ': без токена');
      }
      assert.equal((await raw(srv.url)).status, 200, 'index.html роздається');
      assert.equal((await raw(srv.url + '__control')).status, 200, 'з цього компʼютера — можна');
      if (!lan) { t.diagnostic('немає мережевого інтерфейсу IPv4 — перевірку «з мережі» пропущено'); return; }

      const fromLan = (u, o = {}) => raw(srv.url + u, { ...o, connect: lan.address, headers: { Host: lan.address + ':' + srv.port, ...o.headers } });
      for (const u of ['__control', '__sheets', '__mails', '__requests']) {
        const r = await fromLan(u);
        assert.equal(r.status, 403, 'з мережі: ' + u);
        assert.match(r.json.message, /--expose-control/);
        assert.ok(!r.text.includes(TOKEN) && !r.text.includes('"PIN"'));
      }
      let r = await fromLan('__control', { method: 'POST', body: '{"reset":true}', headers: JSON_CT });
      assert.equal(r.status, 403, 'з мережі: POST /__control');
      r = await fromLan('exec', { method: 'POST', body: JSON.stringify({ action: 'ping', token: TOKEN }), headers: { 'Content-Type': 'text/plain' } });
      assert.equal(r.status, 200, 'з мережі: /exec');
      assert.equal(r.json.ok, true);
      assert.equal((await fromLan('')).status, 200, 'з мережі: статика');

      // --expose-control: явно дозволено з мережі (але без токена/PIN у відповіді)
      exposed = await startDevServer({ port: 0, host: '0.0.0.0', quiet: true, token: TOKEN, adminPin: PIN, root: dir, exposeControl: true });
      r = await raw(exposed.url + '__control', { connect: lan.address, headers: { Host: lan.address + ':' + exposed.port } });
      assert.equal(r.status, 200, r.text);
      assert.ok(!r.text.includes(TOKEN));
    } finally {
      await srv.close();
      if (exposed) await exposed.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('{offline:true}: обриваються і статичні файли, і /exec; службові адреси працюють; reset знімає', async () => {
    const srv = await startDevServer({ port: 0, quiet: true, token: TOKEN, adminPin: PIN });
    try {
      assert.equal((await raw(srv.url + 'index.html')).status, 200);
      let st = await H.control(srv, { offline: true });
      assert.equal(st.offline, true);
      const s0 = st.static_served;
      for (const u of ['', 'index.html', 'sw.js', 'assets/app.js?v=' + ASSET_V]) assert.ok((await raw(srv.url + u)).error, 'обірвано: /' + u);
      assert.ok((await raw(srv.endpoint, { method: 'POST', body: '{"action":"ping"}', headers: { 'Content-Type': 'text/plain' } })).error, 'обірвано: POST /exec');
      assert.ok((await raw(srv.endpoint + '?action=ping&callback=cb')).error, 'обірвано: GET /exec (JSONP)');
      assert.equal((await raw(srv.url + '__sheets')).status, 200, 'службові адреси працюють');
      st = await H.control(srv);
      assert.deepEqual([st.static_served, st.dropped_static, st.dropped_exec], [s0, 4, 2], JSON.stringify(st));
      assert.equal(srv.stats().dropped_static, 4);

      await H.control(srv, { offline: false });
      assert.equal((await raw(srv.url + 'index.html')).status, 200);
      assert.equal((await H.control(srv)).static_served, s0 + 1);
      srv.setOffline(true);
      assert.ok((await raw(srv.url)).error, 'srv.setOffline(true)');
      await H.control(srv, { reset: true });
      assert.equal((await raw(srv.url)).status, 200, 'reset знімає «мережі немає»');
      assert.deepEqual([srv.stats().offline, srv.stats().dropped_static], [false, 0]);
    } finally { await srv.close(); }
  });
});

if (skip) {
  console.log('# e2e пропущено: ' + skip);
  test('e2e (Playwright + Chromium)', { skip }, () => {});
} else {
  after(async () => { await browser.close(); });

  describe('демо-режим (дані в браузері)', () => {
    test('майстер → 3 лінії → повна зміна оператора на лінії 2 → історія', T, () => run({}, async ({ page, srv }) => {
      await H.setupDemo(page, srv.url);
      const tiles = await tilesOf(page);
      assert.deepEqual(tiles.map((t) => t.id), ['L1', 'L2', 'L3']);
      assert.match(tiles[0].cls, /\bst-run\b/);
      assert.match(tiles[1].cls, /\bst-off\b/);
      assert.match(tiles[2].cls, /\bst-stop\b/);
      assert.match(tiles[0].status, /Працює/);
      assert.match(tiles[1].status, /Не працює/);
      assert.match(tiles[2].status, /Простій/);

      // підготовка і запуск: чек-лист із числом поза нормою (з приміткою)
      await page.click('.ltile[data-line="L2"]');
      await page.waitForSelector('.op-status.st-off');
      await page.click('[data-act=start]');
      await page.waitForSelector('.modal-operator');
      // лінія 2: закріплені за нею (S2, S4) і люди без обмеження ліній; у S2 PIN немає — клавіатура не зʼявляється
      assert.deepEqual((await H.pickItems(page)).map((i) => i.id + (i.pin ? '*' : '')), ['S2', 'S4', 'S5', 'S6', 'S7*']);
      await page.click('.modal-operator [data-staff="S2"]');
      await page.waitForSelector('.op-ck');
      assert.match(await page.evaluate(() => location.hash), /^#\/line\/L2\/check\/start/);
      const n = await H.fillChecklist(page, { bad: { 'Температура продукту': '34,5' }, note: 'Продукт теплий — охолодили, повторний замір' });
      assert.ok(n >= 8, 'пунктів чек-листа: ' + n);
      assert.match(await page.$eval('.op-item[data-item="I209"]', (e) => e.className), /\bis-bad\b/, 'число поза нормою позначено');
      await page.fill('.op-ck input[name=product]', 'Соус «Часниковий» 200 г');
      await page.click('[data-ck=go]');
      await page.waitForSelector('.op-sum-modal');
      assert.match(await page.textContent('.op-sum-modal'), /поза нормою|зауваж/i);
      await page.click('.op-sum-modal .modal-foot .btn.ok');
      let s = await H.waitState(page, 'L2', 'run', { settled: true });
      assert.equal(s.product, 'Соус «Часниковий» 200 г');
      assert.equal(s.operator, 'Ігор Мельник');
      assert.deepEqual([s.last_check.occasion, s.last_check.result], ['start', 'remarks'], 'чек-лист «із зауваженнями»');
      await page.waitForSelector('.op-status.st-run');

      // простій із причиною → відновлення
      await page.click('[data-act=stop]');
      await page.waitForSelector('.op-reasons');
      await page.click('.op-reasons .chip[data-value="Перерва"]');
      await page.click('.modal-foot .btn.primary');
      s = await H.waitState(page, 'L2', 'stop', { settled: true });
      assert.equal(s.reason, 'Перерва');
      await page.waitForSelector('.op-status.st-stop');
      await page.click('[data-act=resume]');
      await H.waitState(page, 'L2', 'run', { settled: true });
      await page.waitForSelector('.op-status.st-run');
      await afterDirectWrite(page);

      // завершення: чек-лист + лічильник продукції → «Не працює»
      await page.click('[data-act=end]');
      await page.waitForSelector('.op-ck');
      assert.match(await page.evaluate(() => location.hash), /\/check\/end/);
      await H.fillChecklist(page);
      await page.fill('.op-mtrs input[name^=mv_]', '12 400');
      await page.click('[data-ck=go]');
      await page.waitForSelector('.op-sum-modal');
      await page.click('.op-sum-modal .modal-foot .btn.primary');
      await H.waitState(page, 'L2', 'off', { settled: true });
      await page.waitForSelector('.op-status.st-off');

      // історія лінії: сьогоднішні записи зміни
      await page.click('.op-quick a[href$="/history"]');
      await page.waitForSelector('.op-hdays');
      await page.waitForSelector('.op-rec[data-rec=check]');
      const recs = await page.$$eval('.op-hgroup', (gs) => {
        const g = gs.find((x) => /сьогодні/i.test(x.textContent)) || gs[0];
        return [...g.querySelectorAll('.op-rec')].map((e) => ({ kind: e.getAttribute('data-rec'), text: e.textContent.replace(/\s+/g, ' ').trim() }));
      });
      const txt = recs.map((r) => r.text).join('\n');
      for (const re of [/Чек-лист запуску/, /Чек-лист завершення/, /Працює/, /Простій/, /Перерва/, /Не працює/, /12[\s  ]?400/]) assert.match(txt, re);
      // записи зміни — від людини зі списку, що ввійшла без PIN (його в неї немає): біля них позначка «без PIN»
      assert.equal((await page.textContent('.op-hgroup .op-rec[data-rec=check] .auth-badge[data-auth="none"]')).trim(), 'без PIN');
      // відповіді чек-листа запуску: число поза нормою з приміткою
      const startRec = await page.$$('.op-rec[data-rec=check]');
      let found = false;
      for (const r of startRec) {
        if (!/запуску/.test(await r.textContent())) continue;
        await r.click();
        await page.waitForSelector('.op-ans');
        const a = await page.textContent('.op-ans:has(.op-an.bad)').catch(() => '');
        assert.match(a, /34,5/);
        assert.match(a, /охолодили/);
        found = true;
        break;
      }
      assert.ok(found, 'є чек-лист запуску в історії');
      await page.keyboard.press('Escape');
    }));

    test('Api.write під час активного надсилання не чекає страховочного таймера', T, () => run({}, async ({ page, srv }) => {
      await H.setupDemo(page, srv.url);
      const r = await page.evaluate(async () => {
        await Api.write('event', { line_id: 'L3', state: 'setup', operator: 'Тест' });
        const w2 = Api.write('event', { line_id: 'L3', state: 'stop', reason: 'Інше', operator: 'Тест' });
        const t0 = Date.now();
        while (Api.net().pending && Date.now() - t0 < 5000) await new Promise((ok) => setTimeout(ok, 20));
        const res = await w2;
        return { pending: Api.net().pending, ms: Date.now() - t0, queued: res.queued, ok: res.ok, state: App.lineStatus('L3').state };
      });
      assert.equal(r.pending, 0, 'черга спорожніла');
      assert.ok(r.ms < 2000, 'надіслано за ' + r.ms + ' мс');
      assert.equal(r.ok, true);
      assert.equal(r.queued, false);
      assert.equal(r.state, 'stop');
    }));

    test('керівник: особистий вхід → огляд і матриця чек-листів → річний графік → нова лінія, агрегат, пункт, регламент', T, () => run({}, async ({ page, srv }) => {
      await H.setupDemo(page, srv.url);
      await page.goto(srv.url + '#/m');
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForFunction(() => location.hash.indexOf('#/m/overview') === 0);
      await page.waitForSelector('.m-kpi .m-kpi-v');
      await page.waitForSelector('table.m-mx tbody tr');
      const kpis = await page.$$eval('.m-kpi', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
      assert.equal(kpis.length, 7, 'KPI: ' + kpis.length);
      for (const re of [/Прострочено ТО/, /Скоро ТО/, /Записи без підтвердження особи/]) assert.ok(kpis.some((k) => re.test(k)), 'KPI ' + re);
      const mx = await page.$$eval('table.m-mx tbody tr', (rows) => rows.map((r) => ({ name: r.querySelector('th').textContent.trim(), cells: r.querySelectorAll('td').length })));
      assert.equal(mx.length, 3);
      assert.ok(mx.every((r) => r.cells >= 14), 'дні матриці: ' + JSON.stringify(mx));

      // ТО і ППР: канонічний id 'maintenance' і псевдонім 'maint'
      await page.goto(srv.url + '#/m/maint?tab=year');
      await page.waitForSelector('table.m-yr td.m-yc.has', { timeout: 20000 });
      const yr = await page.evaluate(() => ({ months: document.querySelectorAll('table.m-yr thead th').length - 1, cells: document.querySelectorAll('table.m-yr td.m-yc.has').length }));
      assert.equal(yr.months, 12);
      assert.ok(yr.cells > 5, 'клітинок із роботами: ' + yr.cells);

      // Обладнання: лінія → агрегат → пункт чек-листа → регламент
      await page.goto(srv.url + '#/m/equipment');
      await page.waitForSelector('[data-m="add-line"]');
      const ok = () => page.click('.m-formm .modal-foot .btn.primary');
      const closed = () => page.waitForSelector('.m-formm', { state: 'detached', timeout: 15000 });
      await page.click('[data-m="add-line"]');
      await page.waitForSelector('.m-formm');
      await page.fill('.m-formm input[name=name]', 'Лінія фасування №4 (банка)');
      await page.fill('.m-formm input[name=kind]', 'Фасувальна');
      await ok();
      await page.waitForFunction(() => /^#\/m\/equipment\/[^/?]+/.test(location.hash));
      await page.waitForSelector('.m-eqtabs');
      const lineId = await page.evaluate(() => decodeURIComponent(location.hash.split('/')[3].split('?')[0]));

      await page.click('[data-m="add-unit"]');
      await page.waitForSelector('.m-formm');
      await page.fill('.m-formm input[name=name]', 'Дозатор для банки');
      await ok(); await closed();
      await page.waitForFunction(() => document.querySelectorAll('.m-eqc tr[data-open^="unit:"]').length === 1);

      await page.click('.m-eqtabs [data-value="items"]');
      await page.waitForSelector('[data-m="add-item"]');
      await page.click('[data-m="add-item"]');
      await page.waitForSelector('.m-formm');
      await page.fill('.m-formm input[name=section]', 'Параметри');
      await page.fill('.m-formm textarea[name=text]', 'Тиск повітря, бар');
      await page.click('.m-formm [data-chips="type"] [data-value="number"]');
      await page.fill('.m-formm input[name=unit_label]', 'бар');
      await page.fill('.m-formm input[name=min]', '5,5');
      await page.fill('.m-formm input[name=max]', '7');
      await ok(); await closed();
      await page.waitForFunction(() => document.querySelectorAll('.m-eqc .m-item').length === 1);

      await page.click('.m-eqtabs [data-value="rules"]');
      await page.waitForSelector('[data-m="add-rule"]');
      await page.click('[data-m="add-rule"]');
      await page.waitForSelector('.m-formm');
      await page.fill('.m-formm input[name=title]', 'Змащення дозатора');
      await page.fill('.m-formm input[name=interval_days]', '30');
      await ok(); await closed();
      await page.waitForSelector('.m-eqc .m-rule');

      await page.goto(srv.url + '#/');
      await page.waitForSelector(`.ltile[data-line="${lineId}"]`, { timeout: 15000 });
      const tiles = await tilesOf(page);
      assert.equal(tiles.length, 4);
      const t = tiles.find((x) => x.id === lineId);
      assert.equal(t.name, 'Лінія фасування №4 (банка)');
      assert.match(t.cls, /\bst-off\b/);
      const cfg = await page.evaluate((id) => ({ items: App.itemsFor(id, 'start').map((i) => [i.text, i.min, i.max]), rules: App.rulesOf(id).map((r) => [r.title, r.interval_days]), units: App.unitsOf(id).length }), lineId);
      assert.deepEqual(cfg.items, [['Тиск повітря, бар', 5.5, 7]]);
      assert.deepEqual(cfg.rules, [['Змащення дозатора', 30]]);
      assert.equal(cfg.units, 1);
    }));

    test('брудний чек-лист: «Назад» браузера → «Залишитися» → збереження → екран лінії; «Назад» застосунку → головний', T, () => run({
      config: () => H.localConfig({ operator: H.operatorFor('S3', 'Наталія Бондар') })
    }, async ({ page, srv }) => {
      const hash = () => page.evaluate(() => location.hash);
      // історія: головний → лінія 3 → чек-лист завершення
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile[data-line="L3"].st-stop', { timeout: 30000 });
      await page.click('.ltile[data-line="L3"]');
      await page.waitForSelector('.op-status.st-stop');
      await page.click('[data-act=end]');
      await page.waitForSelector('.op-ck');
      assert.equal(await hash(), '#/line/L3/check/end');
      await H.fillChecklist(page);
      const prog = await page.textContent('#ckProgT');
      await page.evaluate(() => { window.__ck = document.querySelector('.op-ck'); });
      assert.equal(await page.evaluate(() => App.isDirty()), true, 'чек-лист «брудний»');

      // «Назад» браузера → «Покинути екран?» → «Залишитися»: той самий екран із відповідями
      await page.goBack();
      await page.waitForSelector('.modal-confirm');
      assert.match(await page.textContent('.modal-confirm .modal-foot .btn.ghost'), /Залишитися/);
      await page.click('.modal-confirm .modal-foot .btn.ghost');
      await page.waitForSelector('.modal-confirm', { state: 'detached' });
      await page.waitForTimeout(300);                 // скасування переходу — окремою подією hashchange
      assert.equal(await hash(), '#/line/L3/check/end', 'залишилися на чек-листі');
      assert.ok(await page.evaluate(() => document.querySelector('.op-ck') === window.__ck), 'екран не перемальовано');
      assert.equal(await page.textContent('#ckProgT'), prog, 'відповіді на місці');
      assert.equal(await page.evaluate(() => App.isDirty()), true);

      // збереження → екран лінії (крок назад в історії, а не на головний)
      await page.click('[data-ck=go]');
      await page.waitForSelector('.op-sum-modal');
      await page.click('.op-sum-modal .modal-foot .btn.primary');
      await H.waitState(page, 'L3', 'off', { settled: true });
      await page.waitForSelector('.op-status.st-off');
      assert.equal(await hash(), '#/line/L3', 'після збереження — екран лінії');
      assert.equal(await page.evaluate(() => App.lineStatus('L3').last_check.occasion), 'end');

      // «Назад» у заголовку екрана лінії → головний (запис історії чек-листа не «застряг» попереду)
      await page.click('.page-head [data-back]');
      await page.waitForSelector('.ltile[data-line="L3"].st-off');
      assert.equal(await hash(), '#/');
      assert.equal(await H.exists(page, '.modal-confirm'), false, 'без питання «Покинути екран?»');
    }));

    test('подвійний дотик по «Підготовка і запуск»: другий дотик не натискає кнопку у вікні вибору людини, що відкрилося під пальцем', T, () => run({
      hasTouch: true, config: () => H.localConfig()
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L2');
      await page.waitForSelector('.op-status.st-off', { timeout: 30000 });
      assert.equal(await page.evaluate(() => App.operator()), null, 'оператора не вибрано');
      const who = async () => page.evaluate(() => ({
        op: App.operator(), q: Api.queue().length, hash: location.hash,
        modals: [...document.querySelectorAll('.modal h2')].map((h) => h.textContent)
      }));
      const b = await page.locator('[data-act=start]').boundingBox();
      const x = b.x + b.width / 2, y = b.y + b.height / 2;

      // дотик → вікно «Хто працює на лінії?» під пальцем → другий дотик у ту саму точку через 150 мс
      await page.touchscreen.tap(x, y);
      await page.waitForSelector('.modal-operator');
      await page.waitForTimeout(150);
      // під пальцем — кнопка вікна (людина чи «Скасувати»): без захисту дотик натиснув би її
      const under = await page.evaluate(([x, y]) => {
        const e = document.elementFromPoint(x, y), b = e && e.closest('.modal-operator button');
        return b ? b.textContent.replace(/\s+/g, ' ').trim() : (e ? e.tagName + '.' + e.className : null);
      }, [x, y]);
      assert.ok(await page.evaluate(([x, y]) => !!(document.elementFromPoint(x, y) || document.body).closest('.modal-operator button'), [x, y]),
        'під другим дотиком — кнопка у вікні вибору: ' + under);
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(700);
      let r = await who();
      assert.equal(r.op, null, 'другий дотик нікого не вибрав');
      assert.deepEqual(r.modals, ['Хто працює на лінії?'], 'вікно вибору відкрите, інших вікон немає (' + under + ')');
      assert.equal(r.hash, '#/line/L2');
      assert.equal(r.q, 0);

      // миша: подвійне клацання — так само
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      await page.dblclick('[data-act=start]');
      await page.waitForTimeout(700);
      r = await who();
      assert.equal(r.op, null, 'подвійне клацання нікого не вибрало');
      assert.deepEqual(r.modals, ['Хто працює на лінії?']);

      // звичайний дотик по людині після паузи — вибирає
      await page.locator('.modal-operator [data-staff="S2"]').tap();
      await page.waitForSelector('.op-ck');
      r = await who();
      assert.equal(r.op && r.op.name, 'Ігор Мельник');
      assert.match(r.hash, /^#\/line\/L2\/check\/start/);
    }));

    test('360 px: без горизонтальної прокрутки на головному екрані й екранах ліній', T, () => run({ viewport: { width: 360, height: 740 } }, async ({ page, srv }) => {
      await H.setupDemo(page, srv.url);
      const check = async (what) => {
        const o = await H.horizontalOverflow(page);
        assert.ok(o.over <= 1, what + ': ширше за екран на ' + o.over + ' px ' + JSON.stringify(o.wide));
      };
      await check('головний екран');
      for (const id of ['L1', 'L2', 'L3']) {
        await page.goto(srv.url + '#/line/' + id);
        await page.waitForSelector('.op-status');
        await page.waitForSelector('.op-maint');
        await check('лінія ' + id);
      }
      await page.goto(srv.url + '#/line/L2/history');
      await page.waitForSelector('.op-hdays');
      await check('історія лінії L2');
    }));
  });

  describe('довідник персоналу, демо-режим: вхід за особистим PIN і позначка довіри в записах', () => {
    test('оператор: лише зі списку персоналу → свій PIN (невірний / вірний) → замок і позначки в записах; токен перестав діяти → підтвердити PIN; без PIN — «без PIN»; пауза після невдалих спроб', T, () => run({
      config: () => H.localConfig()
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 30000 });
      assert.deepEqual(await chipOf(page), { level: '', text: 'Хто на зміні?', lock: false, dot: false });

      // вікно вибору: лише люди зі списку персоналу — без полів для введення й без «Іншої людини»
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      assert.equal(await page.$$eval('.modal-operator input, .modal-operator textarea, .modal-operator select', (e) => e.length), 0, 'вільного введення немає');
      assert.doesNotMatch(await page.textContent('.modal-operator'), /Інша людина/i);
      // лінія 1: спершу закріплені за нею (S1 — із PIN, S4), далі люди без обмеження ліній; закріплених за іншими лініями (S2, S3) немає
      assert.deepEqual((await H.pickItems(page)).map((i) => i.id + (i.pin ? '*' : '')), ['S1*', 'S4', 'S5', 'S6', 'S7*']);
      assert.deepEqual(await page.$$eval('.modal-operator .op-grid[data-group="own"] [data-staff]', (els) => els.map((e) => e.getAttribute('data-staff'))), ['S1', 'S4']);

      // PIN перевіряє сервер: невірний — відмова в клавіатурі; обійти PIN на планшеті не можна — підказка каже, до кого звернутися
      await page.click('.modal-operator [data-staff="S1"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      assert.match(await page.textContent('.modal-keypad .kp-hint'), /Не пам.ятаєте PIN\? Зверніться до майстра зміни або керівника/);
      assert.equal(await H.pinError(page, '9999'), 'Невірний PIN');
      assert.equal(await page.evaluate(() => App.operator()), null, 'невірний PIN нікого не впускає');
      await H.enterPin(page, '1111');
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      let op = await H.waitLevel(page, 'pin');
      assert.deepEqual([op.staff_id, op.name, op.short_name, op.level], ['S1', 'Олена Коваленко', 'Коваленко О.', 'pin']);
      assert.match(op.token, /^t1\|S1\|\d+\|\d+\|pin\|[0-9a-f]{40}$/, 'токен входу видав сервер');
      const left = (Date.parse(op.exp) - Date.now()) / 3600e3;
      assert.ok(left > 13.9 && left < 14.1, 'вхід діє operator_session_hours (14 год): ' + op.exp);
      assert.deepEqual(Object.keys(op).sort(), ['exp', 'level', 'name', 'position', 'short_name', 'since', 'staff_id', 'token'], 'у сеансі немає PIN');
      assert.deepEqual(await chipOf(page), { level: 'pin', text: 'Коваленко О.', lock: true, dot: false });
      const since = op.since;
      const today = () => page.$$eval('.op-today .op-rec:not(.is-pending)', (els) => els.map((e) => {
        const a = e.querySelector('[data-auth]');
        return { text: e.textContent.replace(/\s+/g, ' ').trim(), auth: a ? a.getAttribute('data-auth') : '', badge: a ? a.textContent.trim() : '' };
      }));
      const newest = async (auth) => {
        await page.waitForFunction((a) => { const e = document.querySelector('.op-today .op-rec:not(.is-pending) [data-auth]'); return !!e && e.getAttribute('data-auth') === a; }, auth, { timeout: 15000 });
        return (await today())[0];
      };

      // запис із підтвердженим входом: сервер ставить «PIN», у «Сьогодні» — замок
      let s = await stopLine(page, 'L1');
      assert.deepEqual(await recOf(page, 'events', s.event_id), ['pin', 'S1']);
      let rec = await newest('pin');
      assert.match(rec.text, /Простій.*Перерва/);
      assert.equal(await H.exists(page, '.op-today .op-rec:not(.is-pending) .auth-lock[data-auth="pin"]'), true, 'замок біля запису');

      // сервер перестав приймати токен (минув строк, змінено секрет): запис усе одно прийнято — з позначкою,
      // а планшет один раз пропонує ввести PIN; роботу це не зупиняє
      await page.evaluate(() => { const o = Api.config().operator; Api.saveConfig({ operator: Object.assign({}, o, { token: o.token.slice(0, -1) + (o.token.slice(-1) === '0' ? '1' : '0') }) }); });
      s = await resumeLine(page, 'L1');
      assert.deepEqual(await recOf(page, 'events', s.event_id), ['unverified', 'S1']);
      op = await H.waitLevel(page, 'unverified');
      assert.equal(op.token, undefined, 'недійсний токен знято');
      assert.deepEqual(await chipOf(page), { level: 'unverified', text: 'Коваленко О.', lock: false, dot: true });
      let t = await waitToast(page, /Вхід на планшеті застарів — підтвердьте свій PIN/);
      assert.deepEqual([t.tone, t.action], ['warn', 'Ввести PIN']);
      rec = await newest('unverified');
      assert.deepEqual([rec.badge, /Працює/.test(rec.text)], ['не підтверджено', true]);
      await page.click('#toasts .t.toast-warn button');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      await H.enterPin(page, '1111');
      await waitToast(page, /Особу підтверджено: Олена Коваленко/);
      op = await H.waitLevel(page, 'pin');
      assert.equal(op.since, since, 'зміна не переривалася');

      // людина без PIN: клавіатури немає, рівень «без PIN»; у записах — позначка «без PIN»
      await page.click('#tbOp');
      await H.pickOperator(page, 'S4');
      op = await H.waitLevel(page, 'none');
      assert.match(op.token, /^t1\|S4\|\d+\|\d+\|none\|[0-9a-f]{40}$/);
      assert.deepEqual(await chipOf(page), { level: 'none', text: 'Ткаченко С.', lock: false, dot: false });
      s = await stopLine(page, 'L1', 'Очікування');
      assert.deepEqual(await recOf(page, 'events', s.event_id), ['none', 'S4']);
      rec = await newest('none');
      assert.deepEqual([rec.badge, /Простій.*Очікування/.test(rec.text)], ['без PIN', true]);

      // пʼять різних невірних PIN → пауза: PIN цієї людини на планшеті не перевіряється (навіть правильний).
      // Роботу це не зупиняє: планшет пропонує працювати без підтвердження; «Скасувати» — на зміні лишається попередня людина
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      await page.click('.modal-operator [data-staff="S1"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      for (const p of ['0001', '0002', '0003', '0004', '0005']) assert.equal(await H.pinError(page, p), 'Невірний PIN', p);
      await H.typePin(page, '1111');
      await page.waitForSelector('.modal-confirm');
      assert.equal(await H.exists(page, '.modal-keypad'), false, 'клавіатуру закрито: PIN зараз ніхто не перевірить');
      assert.equal((await page.textContent('.modal-confirm h2')).trim(), 'PIN зараз не перевіряється');
      assert.match((await page.textContent('.modal-confirm .modal-text')).trim(),
        /^Забагато невірних PIN — на цьому пристрої PIN цієї людини не перевіряється до \d\d:\d\d\. Працювати можна й без підтвердження: кожен запис буде позначено «Не підтверджено», і керівник це побачить\.$/);
      assert.deepEqual(await page.$$eval('.modal-confirm .modal-foot .btn', (b) => b.map((x) => x.textContent.trim())), ['Скасувати', 'Працювати без підтвердження']);
      await page.click('.modal-confirm .modal-foot .btn.ghost');
      await page.waitForSelector('.modal-confirm', { state: 'detached' });
      assert.equal((await page.evaluate(() => App.operator())).staff_id, 'S4');
      assert.equal(await H.exists(page, '.modal-operator'), true, 'вікно вибору лишилося — можна вибрати іншу людину');
      // «Працювати без підтвердження»: людина на зміні, але без токена — кожен запис сервер позначає «Не підтверджено»
      await page.click('.modal-operator [data-staff="S1"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      await H.typePin(page, '1111');
      await page.waitForSelector('.modal-confirm');
      await page.click('.modal-confirm .modal-foot .btn.primary');
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      t = await waitToast(page, /На зміні: Олена Коваленко — без підтвердження особи/);
      assert.equal(t.tone, 'warn');
      op = await H.waitLevel(page, 'unverified');
      assert.deepEqual([op.staff_id, op.level, op.token, op.asked], ['S1', 'unverified', undefined, true]);
      assert.deepEqual(await chipOf(page), { level: 'unverified', text: 'Коваленко О.', lock: false, dot: true });
      s = await resumeLine(page, 'L1');
      assert.deepEqual(await recOf(page, 'events', s.event_id), ['unverified', 'S1']);
      rec = await newest('unverified');
      assert.equal(rec.badge, 'не підтверджено');
      // підтвердити PIN під час паузи не вийде — сеанс лишається, як був
      const again = await page.evaluate(() => { const p = App.confirmPin('S1'); return !!p; });
      assert.equal(again, true);
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      await H.typePin(page, '1111');
      await waitToast(page, /не перевіряється до \d\d:\d\d\. Записи й далі позначаються як непідтверджені/);
      assert.equal((await page.evaluate(() => App.operator())).level, 'unverified');
      await page.evaluate(() => App.signOut());
      await page.click('#tbOp');
      await H.pickOperator(page, 'S4');
      await H.waitLevel(page, 'none');

      // PIN не зберігається: ні в налаштуваннях пристрою, ні в черзі, ні в кеші даних
      assert.deepEqual(await H.storagePinProps(page, { skip: [H.DEMO_DB] }), [], 'властивості pin у сховищах планшета');
      const cfg = JSON.parse((await H.storageDump(page)).local.fl_lines_v1);
      assert.deepEqual(Object.keys(cfg.operator).sort(), ['exp', 'level', 'name', 'position', 'short_name', 'since', 'staff_id', 'token']);
      assert.equal(await page.evaluate(() => Api.queue().length + Api.rejected().length), 0);
    }));

    test('керівництво: із сеансу оператора (навіть із PIN і правами керівника) PIN усе одно питають → особистий вхід → вихід → роль забрано → аварійний вхід PIN власника', T, () => run({
      config: () => H.localConfig()
    }, async ({ page, srv }) => {
      const hash = () => page.evaluate(() => location.hash);
      const isAdmin = () => page.evaluate(() => Api.isAdmin());
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile', { timeout: 30000 });
      // Марина Кравченко (керівник, PIN 1234) стає на зміну як оператор планшета — вхід із PIN
      await page.click('#tbOp');
      await H.pickOperator(page, 'S7', '1234');
      const op = await H.waitLevel(page, 'pin');
      assert.equal(op.staff_id, 'S7');
      assert.equal(await page.evaluate(() => App.staff('S7').can_admin), true, 'людина має право на «Керівництво»');
      assert.equal(await isAdmin(), false, 'вхід оператора — ще не вхід керівника');

      // планшет спільний: «Керівництво» з сеансу оператора саме не відкривається — PIN питають
      await page.goto(srv.url + '#/m');
      await page.waitForSelector('.modal-admin');
      assert.equal((await page.textContent('.modal-admin .modal-head h2')).trim(), 'Вхід для керівництва');
      assert.equal(await H.exists(page, '.m-kpi'), false, 'огляд не показано');
      assert.equal(await isAdmin(), false);
      // у списку — лише люди з доступом до «Керівництва»; чинний оператор — перший і виділений, але PIN спитають і в нього
      assert.deepEqual(await H.pickItems(page, '.modal-admin'), [{ id: 'S7', pin: true, on: true, off: false, name: 'Марина Кравченко' }]);
      assert.match(await page.textContent('.modal-admin [data-adm="emergency"]'), /Аварійний вхід \(PIN власника\)/);
      await page.click('.modal-admin .modal-foot .btn.ghost');                 // «Скасувати» → головний екран
      await page.waitForFunction(() => location.hash === '#/');
      assert.equal(await isAdmin(), false);

      // особистий вхід: людина зі списку + її PIN (перевіряє сервер)
      await page.goto(srv.url + '#/m');
      await page.waitForSelector('.modal-admin');
      await page.click('.modal-admin [data-staff="S7"]');
      await page.waitForSelector('.modal-keypad[data-kp="manager"]');
      assert.equal(await H.pinError(page, '4321'), 'Невірний PIN');
      assert.equal(await isAdmin(), false);
      await H.enterPin(page, '1234');
      await page.waitForSelector('.modal-admin', { state: 'detached' });
      await page.waitForFunction(() => location.hash.indexOf('#/m/overview') === 0);
      await page.waitForSelector('.m-kpi .m-kpi-v');
      assert.deepEqual(await page.evaluate(() => { const a = Api.adminInfo(); return [a.kind, a.staff_id, a.name]; }), ['staff', 'S7', 'Марина Кравченко']);
      // сеанс керівника — у sessionStorage цієї вкладки, окремо від сеансу оператора: {staff_id, name, token, exp}, без PIN
      const adm = JSON.parse((await H.storageDump(page)).session.fl_lines_admin);
      assert.deepEqual(Object.keys(adm).sort(), ['exp', 'name', 'staff_id', 'token']);
      // токен входу в «Керівництво» — окремого виду (admin) і не довше 8 годин; токен сеансу оператора (pin) прав не дає
      assert.match(adm.token, /^t1\|S7\|\d+\|\d+\|admin\|[0-9a-f]{40}$/);
      const admLeft = (Date.parse(adm.exp) - Date.now()) / 3600e3;
      assert.ok(admLeft > 7.9 && admLeft < 8.1, 'вхід керівника діє не довше 8 год: ' + adm.exp);
      assert.match(op.token, /^t1\|S7\|\d+\|\d+\|pin\|[0-9a-f]{40}$/);
      assert.equal((await page.evaluate((tok) => LocalBackend.handle({ action: 'admin_check', op_token: tok }), op.token)).error, 'ADMIN_REQUIRED',
        'токен зі сховища планшета (сеанс оператора) «Керівництво» не відкриває');
      assert.equal((await page.evaluate((tok) => LocalBackend.handle({ action: 'admin_check', op_token: tok }), adm.token)).ok, true);
      assert.ok(Number((await H.storageDump(page)).session.fl_lines_admin_at) > Date.now() - 60000, 'час останньої дії керівника');
      assert.deepEqual(await H.storagePinProps(page, { skip: [H.DEMO_DB] }), [], 'властивості pin у сховищах планшета');

      // вхід керівника не змінює, хто на зміні; та сама людина заново стає на зміну — вхід керівника лишається
      assert.equal((await page.evaluate(() => App.operator())).staff_id, 'S7');
      await page.click('#tbOp');
      await H.pickOperator(page, 'S7', '1234');
      await H.waitLevel(page, 'pin');
      await H.sleep(150);
      assert.equal(await isAdmin(), true);
      // вихід із режиму керівника кнопкою: оператор лишається, «Керівництво» знову питає PIN
      await page.click('.m-nav [data-m-logout]');
      await page.waitForFunction(() => location.hash === '#/' && !Api.isAdmin());
      let ss = (await H.storageDump(page)).session;
      assert.deepEqual([ss.fl_lines_admin, ss.fl_lines_admin_at], [undefined, undefined]);
      assert.equal((await page.evaluate(() => App.operator())).staff_id, 'S7');

      // керівник увійшов і відійшов, а зміну на планшеті починає інша людина: вхід керівника завершується сам,
      // «Керівництво» зникає з екрана
      await page.goto(srv.url + '#/m');
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForSelector('.m-kpi .m-kpi-v');
      await page.click('#tbOp');
      await H.pickOperator(page, 'S4');
      await H.waitLevel(page, 'none');
      await page.waitForFunction(() => location.hash === '#/' && !Api.isAdmin());
      await waitToast(page, /Вихід із режиму керівника/);
      assert.equal(await H.exists(page, '.m-kpi'), false, 'дані «Керівництва» з екрана прибрано');
      ss = (await H.storageDump(page)).session;
      assert.deepEqual([ss.fl_lines_admin, ss.fl_lines_admin_at], [undefined, undefined]);
      assert.equal((await page.evaluate(() => App.operator())).staff_id, 'S4');

      // без дій у вкладці вхід керівника завершується сам (тут — 15 хв «минають» зсувом часу останньої дії)
      await page.goto(srv.url + '#/m');
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForSelector('.m-kpi .m-kpi-v');
      assert.equal(await page.evaluate(() => Api.options.adminIdleMs), 15 * 60000);
      await page.evaluate(() => sessionStorage.setItem('fl_lines_admin_at', String(Date.now() - 14 * 60000)));
      assert.equal(await isAdmin(), true, '14 хвилин без дій — ще діє');
      await page.evaluate(() => sessionStorage.setItem('fl_lines_admin_at', String(Date.now() - 16 * 60000)));
      await page.waitForFunction(() => location.hash === '#/', null, { timeout: 25000 });
      await waitToast(page, /Вхід керівника завершено: 15 хв без дій на цьому пристрої/);
      assert.equal(await isAdmin(), false);
      assert.equal(await H.exists(page, '.m-kpi'), false);
      assert.equal(await H.exists(page, '.modal-admin'), false, 'PIN ніхто не питає: людини поруч може не бути');
      ss = (await H.storageDump(page)).session;
      assert.deepEqual([ss.fl_lines_admin, ss.fl_lines_admin_at], [undefined, undefined]);
      await page.goto(srv.url + '#/m/overview');
      await page.waitForSelector('.modal-admin [data-staff="S7"]');
      assert.equal(await H.exists(page, '.modal-admin [data-staff="S4"]'), false, 'оператор без права на «Керівництво» у списку входу не зʼявляється');

      // роль «Керівник» тим часом забрали на сервері (список на планшеті ще старий): PIN вірний, але прав сервер не дає
      await page.evaluate(() => LocalBackend.handle({ action: 'save', admin: LocalBackend.ADMIN_PIN, table: 'staff', row: { id: 'S7', role: 'operator' } }));
      await page.click('.modal-admin [data-staff="S7"]');
      await page.waitForSelector('.modal-keypad[data-kp="manager"]');
      assert.match(await H.pinError(page, '1234'), /У вас немає доступу до «Керівництва» — його дає роль «Керівник» у розділі «Персонал»/);
      assert.equal(await isAdmin(), false);
      await page.click('.modal-keypad .modal-foot .btn.ghost');
      await page.waitForSelector('.modal-keypad', { state: 'detached' });

      // аварійний вхід: PIN власника (у демо — 1234); до закриття вкладки він лишається в sessionStorage, як і раніше
      await page.click('.modal-admin [data-adm="emergency"]');
      await page.waitForSelector('.modal-keypad[data-kp="emergency"]');
      assert.equal(await H.pinError(page, '0000'), 'Невірний PIN власника');
      assert.equal(await isAdmin(), false);
      await H.enterPin(page, '1234');
      await page.waitForSelector('.modal-admin', { state: 'detached' });
      await page.waitForSelector('.m-kpi .m-kpi-v');
      assert.match(await hash(), /^#\/m\/overview/);
      assert.deepEqual(await page.evaluate(() => Api.adminInfo()), { kind: 'pin' });
      const st = await H.storageDump(page);
      assert.equal(st.session.fl_lines_admin, '1234', 'аварійний PIN — у sessionStorage до закриття вкладки');
      assert.deepEqual(await H.storagePinProps(page, { skip: [H.DEMO_DB] }), []);
      assert.equal((await page.evaluate(() => App.operator())).staff_id, 'S4', 'оператор той самий');
    }));

    test('сеанс людини, якої немає в списку персоналу, завершується: запис «Інша людина» версії 1.1 — під час запуску; вимкнена людина — після оновлення даних', T, () => run({
      config: () => H.localConfig({ operator: { name: 'Тимчасовий працівник', role: 'operator', since: new Date().toISOString() } })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L3');
      await page.waitForSelector('.op-status.st-stop', { timeout: 30000 });
      // сеанс без людини зі списку (вільний текст версії 1.1) більше не діє
      await page.waitForFunction(() => App.operator() === null);
      let t = await waitToast(page, /немає в списку персоналу/);
      assert.equal(t.text, 'Тимчасовий працівник — немає в списку персоналу з доступом до ліній. Зміну на планшеті завершено.');
      assert.equal(await page.evaluate(() => Api.config().operator), null);
      assert.equal((await chipOf(page)).text, 'Хто на зміні?');

      // запис без людини зі списку неможливий: «Відновити» спершу питає, хто працює
      await page.click('[data-act=resume]');
      await H.pickOperator(page, 'S3');
      let s = await H.waitState(page, 'L3', 'run', { settled: true });
      assert.deepEqual(await recOf(page, 'events', s.event_id, ['operator']), ['none', 'S3', 'Наталія Бондар']);
      await afterDirectWrite(page);

      // людину вимкнули в «Персоналі» (керівник, з іншого пристрою) → після оновлення даних зміна на планшеті завершується
      await page.evaluate(() => LocalBackend.handle({ action: 'save', admin: LocalBackend.ADMIN_PIN, table: 'staff', row: { id: 'S3', active: false } }));
      await page.evaluate(() => App.refresh());
      await page.waitForFunction(() => App.operator() === null);
      t = await waitToast(page, /Наталія Бондар — немає в списку персоналу/);
      assert.equal(t.tone, 'warn');
      assert.equal((await chipOf(page)).level, '');
      // записи, зроблені до цього, лишаються; наступний запис — знову через вибір людини, вимкненої в списку немає
      assert.deepEqual(await recOf(page, 'events', s.event_id), ['none', 'S3']);
      await page.click('[data-act=stop]');
      await page.waitForSelector('.modal-operator');
      const ids = (await H.pickItems(page)).map((i) => i.id);
      assert.ok(!ids.includes('S3') && ids.includes('S5'), 'у списку: ' + ids.join(', '));
    }));

    test('запис роботи: «Виконавець» — лише зі списку персоналу (типово той, хто на зміні); у картці роботи — хто записав і як підтверджено особу', T, () => run({
      config: () => H.localConfig({ operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 30000 });
      // сеанс версії 1.1 (без токена й рівня): PIN у людини немає — застосунок сам входить ще раз, нічого не питаючи
      const op = await H.waitLevel(page, 'none');
      assert.match(op.token, /^t1\|S4\|/);
      assert.equal((await toastsOf(page)).filter((x) => x.action).length, 0, 'без запитів до людини');

      await page.click('[data-act=work]');
      await page.waitForSelector('.op-wf select[name="performer_id"]');
      const perf = await page.$eval('.op-wf select[name="performer_id"]', (e) => ({ value: e.value, options: [...e.options].map((o) => o.value + ':' + o.textContent.trim()) }));
      assert.equal(perf.value, 'S4', 'типово — той, хто на зміні');
      assert.deepEqual(perf.options, [':Оберіть зі списку персоналу', 'S1:Олена Коваленко', 'S2:Ігор Мельник', 'S3:Наталія Бондар', 'S4:Сергій Ткаченко',
        'S5:Андрій Шевчук', 'S6:Віктор Олійник', 'S7:Марина Кравченко']);
      assert.equal(await page.$$eval('.op-wf input[name="performer"]', (e) => e.length), 0, 'вільного поля для імені немає');
      await page.click('.op-wf [data-chips="work_type"] [data-value="repair"]');
      await page.fill('.op-wf input[name="title"]', 'Замінено ущільнювач клапана дозатора');
      // без виконавця не зберігається
      await page.selectOption('.op-wf select[name="performer_id"]', '');
      await page.click('[data-wf-save]');
      assert.equal((await page.textContent('.op-wf [data-field="performer_id"] .field-err')).trim(), 'Оберіть, хто виконав роботу');
      await page.selectOption('.op-wf select[name="performer_id"]', 'S6');
      await page.click('[data-wf-save]');
      await page.waitForSelector('.op-status');
      await H.waitQueueEmpty(page);

      // сервер: виконавець — зі списку, записав — той, хто на зміні; особу підтверджено входом без PIN
      const w = await page.evaluate(async () => {
        const r = await Api.call('history', { from: UI.fmt.dayKey(new Date(Date.now() - 86400000)), types: ['works'], line_id: 'L1', limit: 5000 });
        const x = r.works.find((e) => e.title === 'Замінено ущільнювач клапана дозатора');
        return x && [x.performer, x.performer_id, x.staff_id, x.auth];
      });
      assert.deepEqual(w, ['Віктор Олійник', 'S6', 'S4', 'none']);
      // «Сьогодні»: позначка біля запису; картка роботи: виконавець, хто записав, підтвердження особи
      const rec = '.op-today .op-rec.k-work:has-text("Замінено ущільнювач")';
      await page.waitForSelector(rec);
      assert.equal((await page.textContent(rec + ' .auth-badge[data-auth="none"]')).trim(), 'без PIN');
      await page.click(rec);
      await page.waitForSelector('.modal dl.kv');
      const kv = await kvOf(page);
      assert.deepEqual([kv['Виконавець'], kv['Записав'], kv['Підтвердження особи']], ['Віктор Олійник', 'Сергій Ткаченко', 'Без PIN']);
    }));

    test('огляд: «Записи без підтвердження особи» → журнал «Лише слабкі» → усі записи; керівник позначає ТО виконаним і анулює запис під своїм іменем', T, () => run({
      config: () => H.localConfig()
    }, async ({ page, srv }) => {
      const KPI = 'a.m-kpi[href^="#/m/journal?period=7&auth=weak"]';
      const auths = () => page.$$eval('.m-jtbl tr[data-open]', (rows) => rows.map((r) => { const b = r.querySelector('td.m-ja [data-auth]'); return b ? b.getAttribute('data-auth') : ''; }));
      await page.goto(srv.url + '#/m');
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForFunction((sel) => /^\d+\+?$/.test(((document.querySelector(sel + ' .m-kpi-v') || {}).textContent || '').trim()), KPI, { timeout: 20000 });
      const kpis = await page.$$eval('.m-kpi', (els) => els.map((e) => e.querySelector('.m-kpi-l').textContent.replace(/\s+/g, ' ').trim()));
      assert.equal(kpis.length, 7, kpis.join(' | '));
      const kpi = await page.$eval(KPI, (e) => ({ label: e.querySelector('.m-kpi-l').textContent.trim(), value: e.querySelector('.m-kpi-v').textContent.trim(),
        sub: (e.querySelector('.m-kpi-s') || { textContent: '' }).textContent.trim() }));
      assert.equal(kpi.label, 'Записи без підтвердження особи · 7 дн.');
      const n = parseInt(kpi.value, 10);
      assert.ok(n > 0 && !/\+/.test(kpi.value), 'у демо-даних є записи, зроблені без звʼязку: ' + kpi.value);
      assert.match(kpi.sub, /^офлайн \d+$/);

      // плитка → журнал за 7 днів із фільтром «Лише слабкі»: стільки ж записів, усі — з позначкою
      await page.click(KPI);
      await page.waitForFunction(() => /^#\/m\/journal\?/.test(location.hash));
      await page.waitForSelector('.m-jtbl tr[data-open]', { timeout: 20000 });
      assert.match(await page.evaluate(() => location.hash), /auth=weak/);
      assert.equal(await page.$eval('select[name="f_auth"]', (e) => e.value), 'weak');
      assert.deepEqual(await page.$$eval('select[name="f_auth"] option', (o) => o.map((x) => x.value + ':' + x.textContent.trim())), [':Усі записи', 'weak:Лише слабкі']);
      assert.match(await page.textContent('[data-auth-hint]'), /особу автора не підтверджено/);
      assert.ok((await page.$$eval('.m-jtbl thead th', (t) => t.map((x) => x.textContent.trim()))).includes('Підтвердження особи'), 'колонка «Підтвердження особи»');
      const weak = await auths();
      assert.equal(weak.length, n, 'у журналі — стільки ж записів, скільки на плитці');
      assert.deepEqual([...new Set(weak)], ['offline'], 'лише слабкі');
      assert.equal((await page.textContent('.m-jtbl tr[data-open] td.m-ja .auth-badge')).trim(), 'офлайн');
      // картка запису: повна назва позначки
      await page.click('.m-jtbl tr[data-open]');
      await page.waitForSelector('.modal dl.kv');
      assert.equal((await kvOf(page))['Підтвердження особи'], 'Офлайн, PIN не перевірено');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal', { state: 'detached' });

      // «Усі записи»: фільтр знято — у журналі є й записи з підтвердженим входом (замок) та без PIN
      await page.selectOption('select[name="f_auth"]', '');
      await page.waitForFunction((n) => document.querySelectorAll('.m-jtbl tr[data-open]').length > n, n, { timeout: 20000 });
      const all = await auths();
      assert.ok(all.includes('pin') && all.includes('none') && all.includes('offline'), 'позначки в журналі: ' + [...new Set(all)].join(', '));
      assert.equal(await H.exists(page, '[data-auth-hint]'), false);
      assert.equal(await H.exists(page, '.m-jtbl td.m-ja .auth-lock[data-auth="pin"]'), true, 'замок біля записів із PIN');

      // ТО «Позначити виконаним» у «Керівництві»: виконавець — зі списку персоналу; записує керівник під своїм іменем
      await page.goto(srv.url + '#/m/maint');
      await page.waitForSelector('[data-due-done]', { timeout: 20000 });
      const ruleId = await page.$eval('[data-due-done]', (e) => e.getAttribute('data-due-done'));
      await page.click(`[data-due-done="${ruleId}"]`);
      await page.waitForSelector('.op-wf-modal select[name="performer_id"]');
      assert.equal(await page.$eval('.op-wf-modal select[name="performer_id"]', (e) => e.value), '', 'на цьому пристрої нікого на зміні — виконавця треба вибрати');
      await page.click('.op-wf-modal .modal-foot .btn.primary');
      assert.equal((await page.textContent('.op-wf-modal [data-field="performer_id"] .field-err')).trim(), 'Оберіть, хто виконав роботу');
      await page.selectOption('.op-wf-modal select[name="performer_id"]', 'S6');
      await page.click('.op-wf-modal .modal-foot .btn.primary');
      await page.waitForSelector('.op-wf-modal', { state: 'detached' });
      await H.waitQueueEmpty(page);
      const w = await page.evaluate(async (ruleId) => {
        const r = await Api.call('history', { from: UI.fmt.dayKey(new Date(Date.now() - 86400000)), types: ['works'], limit: 5000 });
        const x = r.works.filter((e) => e.rule_id === ruleId).sort((a, b) => new Date(b.ts) - new Date(a.ts))[0];
        return x && [x.id, x.performer, x.performer_id, x.staff_id, x.auth];
      }, ruleId);
      assert.deepEqual(w.slice(1), ['Віктор Олійник', 'S6', 'S7', 'pin'], 'записав керівник (особистий вхід із PIN)');

      // журнал: робота — із замком і з тим, хто записав; анулювання — під іменем керівника
      await page.goto(srv.url + '#/m/journal?period=today&types=works');
      await page.waitForSelector('.m-jtbl tr[data-open]', { timeout: 20000 });
      const idx = await page.$$eval('.m-jtbl tr[data-open]', (rows) => { const r = rows.find((x) => /Віктор Олійник/.test(x.textContent) && /записав: Марина Кравченко/.test(x.textContent)); return r ? r.getAttribute('data-open') : null; });
      assert.ok(idx !== null, 'у журналі є робота з позначкою «записав: Марина Кравченко»');
      assert.equal(await H.exists(page, `.m-jtbl tr[data-open="${idx}"] td.m-ja .auth-lock[data-auth="pin"]`), true);
      await page.click(`.m-jtbl tr[data-open="${idx}"]`);
      await page.waitForSelector('.modal .m-danger-t');
      const kv = await kvOf(page);
      assert.deepEqual([kv['Виконавець'], kv['Записав'], kv['Підтвердження особи']], ['Віктор Олійник', 'Марина Кравченко', 'підтверджено PIN']);
      await page.click('.modal .m-danger-t');
      await page.waitForSelector('textarea[name=void_note]');
      await page.fill('textarea[name=void_note]', 'Помилковий запис (e2e)');
      await page.click('.modal-overlay:last-child .modal-foot .btn.danger');
      await page.waitForSelector('.modal', { state: 'detached', timeout: 15000 });
      await page.waitForSelector('.m-jtbl tr.is-void', { timeout: 15000 });
      assert.deepEqual(await recOf(page, 'works', w[0], ['void', 'void_by']), ['pin', 'S7', true, 'Марина Кравченко']);
      assert.match(await page.textContent('.m-jtbl tr.is-void'), /Марина Кравченко/);
      await page.click('.m-jtbl tr.is-void');
      await page.waitForSelector('.modal .m-voidbox');
      assert.match((await page.textContent('.modal .m-voidbox')).replace(/\s+/g, ' '), /Помилковий запис \(e2e\).*Хто анулював: Марина Кравченко/);
    }));

    test('персонал (ведуть вручну): коротке імʼя, посада, підрозділ, PIN → нова людина входить у «Керівництво» зі своїм PIN; налаштування «Персонал і вхід»', T, () => run({
      config: () => H.localConfig()
    }, async ({ page, srv }) => {
      const NEW_PIN = '60718293';
      const ok = () => page.click('.m-formm .modal-foot .btn.primary');
      const closed = () => page.waitForSelector('.m-formm', { state: 'detached', timeout: 15000 });
      await page.goto(srv.url + '#/m/staff');
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForSelector('.m-staff tr[data-open]');
      assert.equal(await H.exists(page, '[data-staff-ref]'), false, 'довідник не підключено — банера немає');
      assert.equal(await H.exists(page, '.m-staff-ref'), false);
      assert.deepEqual(await page.$$eval('.m-staff thead th', (t) => t.map((x) => x.textContent.trim())), ['ПІБ', 'Посада', 'Роль в обліку', 'Лінії', 'Email', 'PIN']);
      assert.match((await page.textContent('.m-staff tr[data-open="S1"]')).replace(/\s+/g, ' '), /Олена Коваленко.*Коваленко О\..*Оператор лінії фасування.*Цех фасування соусів/);

      // нова людина: ПІБ коротко, посада, підрозділ, роль «Керівник», PIN (4–8 цифр)
      await page.click('[data-m="add-staff"]');
      await page.waitForSelector('.m-formm');
      await page.fill('.m-formm input[name=name]', 'Вікторія Гончаренко');
      await page.fill('.m-formm input[name=short_name]', 'Гончаренко В.');
      await page.selectOption('.m-formm select[name=role]', 'manager');
      await page.fill('.m-formm input[name=position]', 'Майстер зміни');
      await page.fill('.m-formm input[name=department]', 'Цех фасування соусів');
      await page.fill('.m-formm input[name=pin]', '12ab');
      await ok();
      assert.match(await page.textContent('.m-formm [data-field="pin"] .field-err'), /від 4 до 8 цифр/);
      await page.fill('.m-formm input[name=pin]', NEW_PIN);
      await ok(); await closed();
      const row = '.m-staff tr[data-open]:has-text("Вікторія Гончаренко")';
      await page.waitForSelector(row);
      const cells = await page.$$eval(row + ' td', (tds) => tds.map((t) => t.textContent.replace(/\s+/g, ' ').trim()));
      assert.match(cells[0], /Вікторія Гончаренко\s*Гончаренко В\./);
      assert.match(cells[1], /Майстер зміни\s*Цех фасування соусів/);
      assert.match(cells[2], /Керівник\s*доступ до «Керівництва»/);
      assert.equal(await H.exists(page, row + ' [data-pin="1"]'), true, 'PIN: є');
      const id = await page.$eval(row, (e) => e.getAttribute('data-open'));
      // планшет: людина в списку — з коротким імʼям, посадою, підрозділом і правом на «Керівництво»
      await page.waitForFunction((id) => !!App.staff(id), id);
      assert.deepEqual(await page.evaluate((id) => { const s = App.staff(id); return [s.name, s.short_name, s.position, s.department, s.role, s.has_pin, s.can_use, s.can_admin]; }, id),
        ['Вікторія Гончаренко', 'Гончаренко В.', 'Майстер зміни', 'Цех фасування соусів', 'manager', true, true, true]);

      // наявна людина: підрозділ змінюється, PIN можна прибрати — як і раніше
      await page.click('.m-staff tr[data-open="S1"]');
      await page.waitForSelector('.m-formm');
      assert.deepEqual(await page.evaluate(() => ['short_name', 'position', 'department'].map((n) => document.querySelector('.m-formm input[name=' + n + ']').value)),
        ['Коваленко О.', 'Оператор лінії фасування', 'Цех фасування соусів']);
      await page.fill('.m-formm input[name=department]', 'Цех №2');
      await page.click('.m-formm [data-field="clear_pin"] label');
      await ok(); await closed();
      await page.waitForFunction(() => App.staff('S1').has_pin === false && App.staff('S1').department === 'Цех №2');
      assert.equal(await H.exists(page, '.m-staff tr[data-open="S1"] [data-pin="0"]'), true, 'PIN: немає');

      // вихід → нова людина входить у «Керівництво» під своїм іменем і зі своїм PIN
      await page.click('.m-nav [data-m-logout]');
      await page.waitForFunction(() => location.hash === '#/' && !Api.isAdmin());
      await page.goto(srv.url + '#/m/settings');
      await page.waitForSelector('.modal-admin');
      assert.deepEqual((await H.pickItems(page, '.modal-admin')).map((i) => i.id).sort(), ['S7', id].sort());
      await H.managerLogin(page, id, NEW_PIN);
      await page.waitForSelector('.m-set-staff');
      assert.deepEqual(await page.evaluate(() => { const a = Api.adminInfo(); return [a.kind, a.name]; }), ['staff', 'Вікторія Гончаренко']);
      // її PIN ніде на планшеті не збережено; знає його лише «таблиця» демо-сервера (як аркуш «Персонал» у Google-таблиці)
      await page.evaluate(() => LocalBackend.store.save());
      assert.deepEqual(await H.storageHits(page, NEW_PIN), [H.DEMO_DB]);
      assert.deepEqual(await H.storagePinProps(page, { skip: [H.DEMO_DB] }), []);

      // налаштування «Персонал і вхід»: адреса довідника з кнопкою, назви аркушів, три списки ролей, PIN на планшеті, строк входу
      const names = await page.$$eval('.m-set-staff [name]', (els) => els.map((e) => e.getAttribute('name')));
      assert.deepEqual(names, ['s_staff_source', 's_staff_ref_employees', 's_staff_ref_positions', 's_roles_use', 's_roles_admin', 's_roles_notify', 's_pin_policy', 's_operator_session_hours']);
      assert.match((await page.textContent('.m-set-staff .m-set-intro')).replace(/\s+/g, ' '), /Особистий вхід\..*Аварійний PIN власника \(у демо-режимі — 1234\)/);
      assert.deepEqual(await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.m-set-staff [name]')].map((e) => [e.name, e.value]))),
        { s_staff_source: '', s_staff_ref_employees: '_REF_Employees', s_staff_ref_positions: '_REF_Positions', s_roles_use: 'line.use mech.use mech.admin shift.master',
          s_roles_admin: 'line.admin mech.admin admin', s_roles_notify: 'line.admin mech.admin', s_pin_policy: 'if_set', s_operator_session_hours: '14' });
      assert.deepEqual(await page.$$eval('select[name="s_pin_policy"] option', (o) => o.map((x) => x.value + ':' + x.textContent.trim())),
        ['if_set:Питати PIN, якщо він є', 'required:Без PIN не працює ніхто', 'off:Не питати PIN']);
      assert.match(await page.textContent('[data-field="s_roles_use"] .field-hint'), /Ролі з довідника або ID посад через пробіл.*«-» — ніхто/);
      assert.equal(await page.$eval('.m-src-st', (e) => e.getAttribute('data-src-state')), 'manual');
      assert.equal(await H.exists(page, '[data-m="staff-connect"]'), true, 'кнопка «Перевірити й підключити»');

      // зберігаються лише змінені значення; службові ключі (sheet_url, staff_synced_at, staff_sync_note) не надсилаються ніколи
      await page.evaluate(() => {
        window.__sent = [];
        const orig = LocalBackend.handle;
        LocalBackend.handle = (req) => { if (req && req.action === 'settings_save') window.__sent.push(JSON.parse(JSON.stringify(req.values))); return orig(req); };
      });
      await page.fill('input[name="s_roles_admin"]', 'Line Admin!');
      await page.click('.m-set-act [data-m="save"]');
      assert.match(await page.textContent('[data-field="s_roles_admin"] .field-err'), /не схоже на роль чи ID посади/);
      assert.deepEqual(await page.evaluate(() => window.__sent), [], 'з помилкою у формі нічого не надсилається');
      await page.fill('input[name="s_roles_admin"]', 'line.admin, admin');            // коми — теж роздільники
      await page.fill('input[name="s_roles_notify"]', '-');                           // «-» — ніхто
      await page.selectOption('select[name="s_pin_policy"]', 'off');
      await page.fill('input[name="s_operator_session_hours"]', '10');
      await page.click('.m-set-act [data-m="save"]');
      await page.waitForFunction(() => App.state.settings.pin_policy === 'off' && App.state.settings.operator_session_hours === 10, null, { timeout: 15000 });
      assert.deepEqual(await page.evaluate(() => window.__sent), [{ roles_admin: 'line.admin admin', roles_notify: '-', pin_policy: 'off', operator_session_hours: 10 }]);

      // адреса довідника: перевірка формату; у демо-режимі підключати нікуди — сервер пояснює чому, режим не змінюється
      await page.fill('input[name="s_staff_source"]', 'не адреса');
      await page.click('[data-m="staff-connect"]');
      assert.match(await page.textContent('[data-field="s_staff_source"] .field-err'), /посилання на Google-таблицю довідника або її ID/);
      await page.fill('input[name="s_staff_source"]', H.REF_SOURCE);
      await page.click('[data-m="staff-connect"]');
      await page.waitForSelector('.m-src-res .m-sync[data-sync="err"]');
      assert.match(await page.textContent('.m-src-res .m-sync[data-sync="err"]'), /у демо-режимі людей ведуть вручну/);
      assert.equal(await page.$eval('.m-src-st', (e) => e.getAttribute('data-src-state')), 'manual');
      assert.deepEqual((await page.evaluate(() => window.__sent)).at(-1), { staff_source: H.REF_SOURCE }, 'кнопка надсилає лише адресу довідника');
      assert.equal(await page.evaluate(() => App.state.settings.staff_ref), false);
      await page.fill('input[name="s_staff_source"]', '');
      await page.click('.m-set-act [data-m="save"]');
      await waitToast(page, /Змін немає/);

      // «Не питати PIN»: на планшеті людина з PIN входить без клавіатури — рівень «без PIN»
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status');
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      assert.ok((await H.pickItems(page)).every((i) => !i.pin), 'PIN не питають ні в кого');
      await H.pickOperator(page, 'S7');
      const op = await H.waitLevel(page, 'none');
      assert.match(op.token, /^t1\|S7\|\d+\|\d+\|none\|/);
      assert.ok(Math.abs((Date.parse(op.exp) - Date.now()) / 3600e3 - 10) < 0.1, 'вхід діє 10 год: ' + op.exp);
    }));

    test('персонал із довідника: вибір за посадами і PIN із довідника → «Керівництво» за ролями → «Персонал» (змінюються лише «Лінії») → «Оновити зараз» → звільнена людина зникає зі зміни', T, () => run({
      config: () => H.localConfig(), storage: () => H.referenceDemo({ lines: { E101: ['L1'] } }).storage
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile', { timeout: 30000 });
      assert.equal(await page.evaluate(() => App.state.settings.staff_ref), true, 'демо-дані — з підключеним довідником');

      // планшет: лише активні люди з доступом до ліній (за ролями довідника), групами за посадою; PIN — у кого він є
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      assert.deepEqual(await page.$$eval('.modal-operator .section-title', (e) => e.map((x) => x.textContent.trim())),
        ['Оператор лінії фасування', 'Майстер зміни', 'Слюсар-ремонтник', 'Головний механік']);
      assert.deepEqual((await H.pickItems(page)).map((i) => i.id + (i.pin ? '*' : '')), ['E102', 'E109', 'E101*', 'E103*', 'E104*', 'E105']);
      // PIN із довідника перевіряє сервер (у його таблиці — лише ключований хеш)
      await page.click('.modal-operator [data-staff="E101"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      assert.match(await page.textContent('.modal-keypad .kp-hint'), /PIN записано в довіднику персоналу/);
      assert.equal(await H.pinError(page, '11223344'), 'Невірний PIN');
      await H.enterPin(page, H.REF_PINS.E101);
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      let op = await H.waitLevel(page, 'pin');
      assert.deepEqual([op.staff_id, op.short_name, op.position], ['E101', 'Тарасенко Д. О.', 'Оператор лінії фасування']);
      assert.deepEqual(await chipOf(page), { level: 'pin', text: 'Тарасенко Д. О.', lock: true, dot: false });
      // «Лінії» обмежують, на яких планшетах людина в списку: закріпленої за лінією 1 на лінії 2 немає, на лінії 1 — перша
      const picker = async (line) => {
        await page.goto(srv.url + '#/line/' + line);
        await page.waitForSelector('.op-status');
        await page.click('#tbOp');
        await page.waitForSelector('.modal-operator');
        const ids = (await H.pickItems(page)).map((i) => i.id);
        await page.keyboard.press('Escape');
        await page.waitForSelector('.modal-operator', { state: 'detached' });
        return ids;
      };
      assert.deepEqual(await picker('L2'), ['E102', 'E109', 'E103', 'E104', 'E105']);
      assert.deepEqual(await picker('L1'), ['E101', 'E102', 'E109', 'E103', 'E104', 'E105']);
      // на зміну стає людина, яку згодом звільнять у довіднику. Робить це до входу керівника: коли зміну починає інша
      // людина, чужий вхід керівника на планшеті завершується
      await page.click('#tbOp');
      await H.pickOperator(page, 'E102');
      await H.waitLevel(page, 'none');

      // «Керівництво»: доступ — за ролями довідника; без PIN особистий вхід неможливий
      await page.goto(srv.url + '#/m/staff');
      await page.waitForSelector('.modal-admin');
      assert.deepEqual((await H.pickItems(page, '.modal-admin')).map((i) => i.id + (i.pin ? '*' : '') + (i.off ? ' (без PIN)' : '')), ['E103*', 'E105 (без PIN)', 'E108*']);
      await page.click('.modal-admin [data-staff="E105"]');
      assert.match(await page.textContent('.modal-admin .modal-err'), /не задано PIN/);
      assert.equal(await H.exists(page, '.modal-keypad'), false);
      await H.managerLogin(page, 'E103', H.REF_PINS.E103);
      await page.waitForSelector('[data-staff-ref]');

      // «Персонал» у режимі довідника: звідки список і коли оновлено; людей не додають; таблиця — з довідника
      assert.match(await page.textContent('[data-staff-ref]'), /Список береться з довідника персоналу/);
      assert.match(await page.textContent('[data-staff-ref] [data-synced]'), /^· оновлено (?:\d{2}\.\d{2}(?:\.\d{4})? )?\d{2}:\d{2}$/);    // сьогодні — лише час
      assert.match(await page.textContent('[data-m="staff-sync"]'), /Оновити зараз/);
      assert.equal(await H.exists(page, '[data-m="add-staff"]'), false, 'людей додає лише довідник');
      assert.deepEqual(await page.$$eval('.m-staff-ref thead th', (t) => t.map((x) => x.textContent.trim())), ['ПІБ', 'Посада', 'Ролі', 'Доступ', 'PIN', 'Лінії']);
      const rows = () => page.$$eval('.m-staff-ref tr[data-open]', (trs) => trs.map((tr) => [tr.getAttribute('data-open'),
        [...tr.querySelectorAll('[data-acc]')].map((e) => e.getAttribute('data-acc')).join('+'), tr.querySelector('[data-pin]').getAttribute('data-pin'),
        (tr.querySelector('.m-roles') || { textContent: '' }).textContent.trim()].join(' | ')));
      assert.deepEqual(await rows(), ['E102 | use | 0 | line.use', 'E109 | use | 0 | line.use', 'E101 | use | 1 | line.use', 'E103 | use+admin | 1 | line.admin line.use shift.master',
        'E104 | use | 1 | mech.use', 'E105 | use+admin | 0 | mech.admin mech.use', 'E106 | none | 0 | ', 'E108 | admin | 1 | admin']);
      assert.match((await page.textContent('.m-staff-ref tr[data-open="E103"]')).replace(/\s+/g, ' '), /Романюк Оксана Василівна.*Романюк О\. В\..*Майстер зміни.*Цех фасування/);

      // рядок → змінюються лише «Лінії»; решта — з довідника, лише для читання
      await page.click('.m-staff-ref tr[data-open="E102"]');
      await page.waitForSelector('.m-formm');
      assert.deepEqual(await page.$$eval('.m-formm input:not([type=hidden]), .m-formm select, .m-formm textarea', (els) => els.map((e) => e.name || e.type)), [], 'полів для введення немає');
      assert.deepEqual(await page.$$eval('.m-formm [data-chips]', (e) => e.map((x) => x.getAttribute('data-chips'))), ['line_ids']);
      const kv = await kvOf(page, '.m-formm');
      assert.deepEqual([kv['Посада'], kv['Підрозділ'], kv['Ролі'], kv['PIN'], kv['Статус у довіднику']], ['Оператор лінії фасування', 'Цех фасування', 'line.use', 'немає', 'працює']);
      await page.click('.m-formm [data-chips="line_ids"] [data-value="L2"]');
      await page.click('.m-formm .modal-foot .btn.primary');
      await page.waitForSelector('.m-formm', { state: 'detached', timeout: 15000 });
      await waitToast(page, /Лінії збережено/);
      await page.waitForFunction(() => { const s = App.staff('E102'); return !!s && s.line_ids.join() === 'L2'; });
      const l2 = await page.evaluate(() => App.line('L2').name);
      await page.waitForFunction((n) => document.querySelector('.m-staff-ref tr[data-open="E102"] .m-st-lines').textContent.includes(n), l2);

      // «Оновити зараз»: у демо-режимі довідника немає — сервер пояснює
      await page.click('[data-m="staff-sync"]');
      await page.waitForSelector('.m-sync[data-sync="err"]');
      assert.match(await page.textContent('.m-sync[data-sync="err"]'), /Довідник підключається на сервері \(у демо-режимі недоступно\)/);

      // далі сторінка грає роль хоста (як Server.gs): читає «аркуші» довідника й передає їх ядру разом із запитом.
      // У довіднику тим часом: E102 звільнено, E105 отримав PIN, зʼявилася E110; у E109 PIN досі з помилкою
      await page.evaluate((ref) => {
        const orig = LocalBackend.handle;
        LocalBackend.handle = (req) => (req && req.action === 'staff_sync'
          ? LocalBackend.init().then(() => LocalBackend.store.lock(() => LocalBackend.app.handle(Object.assign({}, req, { _ref: ref }), { admin: false, device: 'хост' })))
          : orig(req));
      }, H.refSheets((ref) => {
        const E = ref.employees, col = (name) => E[0].indexOf(name), row = (id) => E.find((r) => r[0] === id);
        row('E102')[col('Статус')] = 'Звільнений';
        row('E105')[col('PIN')] = '27182818';
        E.push(['E110', 'Мороз Артем Сергійович', 'Мороз А. С.', 'op_fill', 'Активний', '', '31415926', '', '']);
      }));
      await page.click('[data-m="staff-sync"]');
      await page.waitForSelector('.m-sync[data-sync="ok"]', { timeout: 15000 });
      const sum = (await page.textContent('.m-sync[data-sync="ok"]')).replace(/\s+/g, ' ');
      assert.match(sum, /Список персоналу оновлено з довідника\. Активних працівників: 8 \(додано 1, змінено 0, вимкнено 1\)\. З PIN: 6\. Доступ до ліній: 6, до «Керівництва»: 3\./);
      assert.match(sum, /Зауваження до довідника \(1\)/);
      assert.match((await page.textContent('.m-sync-issues')).replace(/\s+/g, ' '), /Ковальчук Зоя Марківна E109 — PIN має бути з 4–8 цифр/);
      await waitToast(page, /Список персоналу оновлено/);
      await page.waitForSelector('.m-staff-ref tr[data-open="E110"]');
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E102"]'), false, 'звільненої людини серед активних немає');
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E105"] [data-pin="1"]'), true, 'PIN зʼявився');
      await page.click('label.m-fl-chk');                      // «Показати вимкнені (1)»
      await page.waitForSelector('.m-staff-ref tr[data-open="E102"]');
      assert.match((await page.textContent('.m-staff-ref tr[data-open="E102"]')).replace(/\s+/g, ' '), /Гнатюк Павло Іванович не працює/);
      // планшет: звільнена людина була на зміні — сеанс завершується
      await page.waitForFunction(() => App.operator() === null, null, { timeout: 15000 });
      await waitToast(page, /Гнатюк Павло Іванович — немає в списку персоналу/);

      // хост не зміг прочитати довідник (немає доступу, аркуша …): причина — на екрані, діє попередній список
      await page.evaluate(() => { LocalBackend.app.staffSyncFailed('Немає доступу до таблиці довідника'); Manager.refreshCache(); });
      await page.goto(srv.url + '#/m/overview');
      await page.waitForSelector('.m-kpi');
      await page.goto(srv.url + '#/m/staff');
      await page.waitForSelector('.m-sync[data-sync="failed"]');
      assert.match((await page.textContent('.m-sync[data-sync="failed"]')).replace(/\s+/g, ' '), /Останнє оновлення не вдалося\. Не оновлено .*: Немає доступу до таблиці довідника\. Діє список, отриманий раніше/);
      // налаштування: довідник підключено, адреса — у полі
      await page.goto(srv.url + '#/m/settings');
      await page.waitForSelector('.m-set-staff .m-src-st[data-src-state="ref"]');
      assert.equal(await page.$eval('input[name="s_staff_source"]', (e) => e.value), H.REF_SOURCE);
      assert.match(await page.textContent('.m-src-res .m-sync[data-sync="failed"]'), /Останнє оновлення не вдалося/);

      // PIN-и не зберігаються ніде в браузері: у таблиці демо-сервера — лише ключовані хеші, на планшеті — нічого
      await page.evaluate(() => LocalBackend.store.save());
      for (const pin of [H.REF_PINS.E101, H.REF_PINS.E103, '11223344', '27182818', '31415926']) {
        assert.deepEqual(await H.storageHits(page, pin), [], 'PIN ' + pin.slice(0, 2) + '… у сховищах браузера');
      }
      assert.deepEqual(await H.storagePinProps(page, { skip: [H.DEMO_DB] }), []);

      // 360 px: «Персонал» у режимі довідника — без горизонтальної прокрутки
      await page.setViewportSize({ width: 360, height: 740 });
      await page.goto(srv.url + '#/m/staff');
      await page.waitForSelector('[data-staff-ref]');
      await page.waitForSelector('.m-staff-ref tr[data-open]');
      const o = await H.horizontalOverflow(page);
      assert.ok(o.over <= 1, '«Персонал» (довідник), 360 px: ' + JSON.stringify(o));
    }));

    test('360 px: вибір людини, клавіатура PIN, вхід керівника, «Персонал», «Налаштування», «Журнал», «Огляд» — без горизонтальної прокрутки; кнопки — під палець', T, () => run({
      viewport: { width: 360, height: 740 }, config: () => H.localConfig()
    }, async ({ page, srv }) => {
      const noScroll = async (what) => { const o = await H.horizontalOverflow(page); assert.ok(o.over <= 1, what + ': ширше за екран на ' + o.over + ' px ' + JSON.stringify(o.wide)); };
      const fits = async (sel, what) => assert.deepEqual(await modalOverflow(page, sel), [], what);
      const heights = (sel) => page.$$eval(sel, (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 30000 });
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      await fits('.modal-operator', 'вікно вибору людини');
      let h = await heights('.modal-operator [data-staff]');
      assert.ok(h.length === 5 && h.every((x) => x >= 56), 'кнопки людей не нижчі за 56 px: ' + h.join(', '));
      await page.click('.modal-operator [data-staff="S1"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      await H.pinError(page, '9999');
      await fits('.modal-keypad', 'клавіатура PIN з відмовою');
      h = await heights('.modal-keypad .kp-key');
      assert.ok(h.every((x) => x >= 52), 'клавіші не нижчі за 52 px: ' + h.join(', '));
      // низький екран (360×640): рядок відмови не ховає нижній ряд клавіш — усі клавіші й кнопки видно без прокрутки
      const keypadFits = () => page.evaluate(() => {
        const m = document.querySelector('.modal-keypad'), body = m.querySelector('.modal-body').getBoundingClientRect();
        const keys = [...m.querySelectorAll('.kp-key')].map((e) => e.getBoundingClientRect());
        const err = m.querySelector('.modal-err'), foot = m.querySelector('.modal-foot').getBoundingClientRect();
        return { keys: keys.length, low: Math.round(Math.min(...keys.map((k) => k.height))), hidden: Math.round(Math.max(...keys.map((k) => k.bottom)) - body.bottom),
          err: !!err && !err.hidden && err.getBoundingClientRect().top >= body.bottom - 1, foot: foot.bottom <= innerHeight + 1 };
      });
      await page.setViewportSize({ width: 360, height: 640 });
      let kf = await keypadFits();
      assert.ok(kf.keys === 12 && kf.hidden <= 1 && kf.err && kf.foot && kf.low >= 48, 'клавіатура PIN з відмовою, 360×640: ' + JSON.stringify(kf));
      await fits('.modal-keypad', 'клавіатура PIN з відмовою, 360×640');
      await page.setViewportSize({ width: 360, height: 740 });
      kf = await keypadFits();
      assert.ok(kf.hidden <= 1 && kf.err && kf.foot, 'клавіатура PIN з відмовою, 360×740: ' + JSON.stringify(kf));
      await H.enterPin(page, '1111');
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      await H.waitLevel(page, 'pin');
      await noScroll('екран лінії, оператор із замком у верхній панелі');

      await page.goto(srv.url + '#/m/staff');
      await page.waitForSelector('.modal-admin');
      await fits('.modal-admin', 'вхід для керівництва');
      h = await heights('.modal-admin [data-staff], .modal-admin [data-adm="emergency"]');
      assert.ok(h.every((x) => x >= 44), 'кнопки входу не нижчі за 44 px: ' + h.join(', '));
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForSelector('.m-staff tr[data-open]');
      await noScroll('«Персонал»');
      await page.click('[data-m="add-staff"]');
      await page.waitForSelector('.m-formm');
      await fits('.m-formm', 'форма людини');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.m-formm', { state: 'detached' });
      await page.goto(srv.url + '#/m/settings');
      await page.waitForSelector('.m-set-staff');
      await noScroll('«Налаштування»');
      await page.goto(srv.url + '#/m/journal?period=7&auth=weak');
      await page.waitForSelector('.m-jtbl tr[data-open]', { timeout: 20000 });
      await noScroll('«Журнал», лише слабкі');
      await page.goto(srv.url + '#/m/overview');
      await page.waitForSelector('a.m-kpi[href^="#/m/journal?period=7&auth=weak"]');
      await noScroll('«Огляд»');
      // на вузькому екрані «Вийти» в рядку розділів — далеко за краєм (рядок прокручується); вихід керівника є в головному меню
      await page.click('#tbMenu');
      await page.waitForSelector('.menu.main-menu');
      const items = await page.$$eval('.menu.main-menu .menu-item', (els) => els.map((e) => {
        const b = e.getBoundingClientRect();
        return { text: e.querySelector('.mi-l').firstChild.textContent.trim(), ok: b.left >= 0 && b.right <= innerWidth + 1 && b.top >= 0 && b.bottom <= innerHeight + 1 };
      }));
      assert.deepEqual(items[items.length - 1], { text: 'Вийти з режиму керівника', ok: true }, JSON.stringify(items));
      await page.click('.menu.main-menu .menu-item:last-child');
      await page.waitForFunction(() => location.hash === '#/' && !Api.isAdmin());
      await waitToast(page, /Вихід із режиму керівника/);
      assert.equal(await H.exists(page, '.m-kpi'), false);
    }));
  });

  describe('віддалений режим (dev-server: Server.gs над таблицею в памʼяті)', () => {
    test('майстер: адреса + токен + перевірка → лінії з таблиці → чек-лист запуску і запуск → рядки в аркушах', T, () => run({ seed: true }, async ({ page, srv }) => {
      const DEV = 'Планшет e2e · лінія 2';
      await H.setupRemote(page, srv.url, srv.endpoint, srv.token, DEV);
      const tiles = await tilesOf(page);
      assert.deepEqual(tiles.map((t) => t.id), ['L1', 'L2', 'L3']);
      assert.match(tiles[1].cls, /\bst-off\b/);
      assert.equal(await page.evaluate(() => App.mode()), 'remote');

      await page.click('.ltile[data-line="L2"]');
      await page.waitForSelector('.op-status.st-off');
      await page.click('[data-act=start]');
      await page.waitForSelector('.modal-operator');
      await page.click('.modal-operator [data-staff="S2"]');
      await page.waitForSelector('.op-ck');
      await H.fillChecklist(page);
      await page.fill('.op-ck input[name=product]', 'Кетчуп «Лагідний» 250 г');
      await page.click('[data-ck=go]');
      await page.waitForSelector('.op-sum-modal');
      await page.click('.op-sum-modal .modal-foot .btn.ok');
      const s = await H.waitState(page, 'L2', 'run', { settled: true });
      await H.waitQueueEmpty(page);

      const ev = byId((await H.sheet(srv, 'Журнал стану')).rows, s.event_id);
      assert.equal(ev.length, 1, 'подія запуску в «Журнал стану»');
      assert.equal(ev[0]['ID лінії'], 'L2');
      assert.equal(ev[0]['Стан'], 'Працює');
      assert.equal(ev[0]['Попередній стан'], 'Не працює');
      assert.equal(ev[0]['Оператор'], 'Ігор Мельник');
      assert.equal(ev[0]['ID працівника'], 'S2');
      assert.equal(ev[0]['Підтвердження особи'], 'Без PIN', 'людина зі списку ввійшла без PIN (його в неї немає) — це підтвердив токен сервера');
      assert.equal(ev[0]['Продукт / формат'], 'Кетчуп «Лагідний» 250 г');
      assert.equal(ev[0]['Пристрій'], DEV);
      assert.ok(!isNaN(Date.parse(ev[0]['Час'])), 'Час — дата');
      assert.equal(s.last_check.occasion, 'start');
      assert.equal(s.last_check.result, 'ok');
      const checks = byId((await H.sheet(srv, 'Чек-листи')).rows, s.last_check.id);
      assert.equal(checks.length, 1, 'чек-лист у «Чек-листи»');
      assert.equal(checks[0]['ID лінії'], 'L2');
      assert.equal(checks[0]['Пристрій'], DEV);
      assert.equal(checks[0]['Коли'], 'Запуск');
      assert.equal(checks[0]['Результат'], 'Норма');
      assert.equal(checks[0]['Оператор'], 'Ігор Мельник');
      assert.deepEqual([checks[0]['ID працівника'], checks[0]['Підтвердження особи']], ['S2', 'Без PIN']);
      const ans = (await H.sheet(srv, 'Чек-листи — відповіді')).rows.filter((r) => r['ID чек-листа'] === checks[0].ID);
      assert.equal(ans.length, checks[0]['Пунктів']);
      assert.ok(ans.some((a) => a['Значення'] === 'Норма'));
    }));

    test('«аварія» зʼєднання: простій і відновлення в черзі → оптимістичний стан → повтор без дублікатів', T, () => run({
      seed: true, allow: H.NET_NOISE,
      config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1', operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 20000 });
      await page.waitForFunction(() => Api.net().online === true);
      await H.waitLevel(page, 'none');                // сеанс версії 1.1 → тихий повторний вхід (PIN у людини немає)

      await H.control(srv, { down: true });
      await page.click('[data-act=stop]');
      await page.waitForSelector('.op-reasons');
      await page.click('.op-reasons .chip[data-value="Очікування"]');
      await page.click('.modal-foot .btn.primary');
      let s = await H.waitState(page, 'L1', 'stop');
      await page.waitForSelector('.op-status.st-stop');
      await page.waitForFunction(() => Api.net().online === false, null, { timeout: 15000 });
      await page.click('[data-act=resume]');
      s = await H.waitState(page, 'L1', 'run');
      assert.equal(s.pending, 2, 'обидві події в черзі');
      await page.waitForSelector('.op-status.st-run');
      await page.waitForFunction(() => !Api.net().flushing);
      const chip = await page.$eval('#tbNet', (e) => ({ cls: e.className, text: e.textContent.replace(/\s+/g, ' ').trim(), cnt: (e.querySelector('.cnt') || {}).textContent }));
      assert.match(chip.cls, /\bn-bad\b/);
      assert.match(chip.text, /Офлайн/);
      assert.equal(chip.cnt, '2');
      const ids = await page.evaluate(() => Api.queue().map((op) => op.params.id));
      assert.equal(ids.length, 2);
      // на головному екрані — оптимістичний стан і позначка синхронізації
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile[data-line="L1"].st-run.is-pending');
      // вузький екран з індикатором «Офлайн · 2» і позначками черги — без горизонтальної прокрутки
      await page.setViewportSize({ width: 360, height: 740 });
      let o = await H.horizontalOverflow(page);
      assert.ok(o.over <= 1, 'головний екран офлайн, 360 px: ' + JSON.stringify(o));
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run');
      o = await H.horizontalOverflow(page);
      assert.ok(o.over <= 1, 'екран лінії офлайн, 360 px: ' + JSON.stringify(o));
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile[data-line="L1"].is-pending');
      assert.equal((await H.sheet(srv, 'Журнал стану')).rows.filter((r) => ids.includes(r.ID)).length, 0, 'під час аварії на сервер нічого не потрапило');

      // звʼязок відновлено, але першу відповідь на запис «втрачено» (запис виконано) → повтор
      await H.control(srv, { down: false, loseResponses: 1 });
      await page.click('#tbNet');
      await page.waitForSelector('.queue-view');
      for (let i = 0; i < 4; i++) {
        if (await page.evaluate(() => Api.net().pending === 0)) break;
        await page.click('.modal-foot .btn.primary');
        await page.waitForFunction(() => !Api.net().flushing, null, { timeout: 15000 });
      }
      await H.waitQueueEmpty(page);
      await page.keyboard.press('Escape');
      const rows = (await H.sheet(srv, 'Журнал стану')).rows;
      for (const id of ids) assert.equal(byId(rows, id).length, 1, 'рядок ' + id + ' рівно один');
      assert.deepEqual(ids.map((id) => byId(rows, id)[0]['Стан']), ['Простій', 'Працює']);
      assert.equal(byId(rows, ids[0])[0]['Причина'], 'Очікування');
      assert.deepEqual(ids.map((id) => byId(rows, id)[0]['Підтвердження особи']), ['Без PIN', 'Без PIN'], 'записи з черги підтверджує токен входу, отриманий до «аварії»');
      const reqs = (await (await fetch(srv.url + '__requests')).json()).requests;
      assert.ok(reqs.some((r) => r.lost && r.action === 'batch'), 'була «втрачена» відповідь');
      assert.ok(reqs.some((r) => (r.results || []).includes('duplicate')), 'повтор розпізнано як дублікат');
      await page.waitForSelector('.ltile[data-line="L1"].st-run:not(.is-pending)');
      await page.waitForFunction(() => /\bn-ok\b/.test(document.getElementById('tbNet').className));
    }));

    test('мережа блокує POST → резервний канал JSONP: запис доходить у таблицю', T, () => run({
      seed: true, allow: H.NET_NOISE,
      config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет JSONP', operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, srv }) => {
      await H.control(srv, { blockPost: true });
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 20000 });
      await page.waitForFunction(() => Api.net().transport === 'jsonp' && Api.net().online === true, null, { timeout: 15000 });
      await H.waitLevel(page, 'none');                // сеанс версії 1.1 → тихий повторний вхід — теж резервним каналом
      await page.click('[data-act=stop]');
      await page.waitForSelector('.op-reasons');
      await page.click('.op-reasons .chip[data-value="Перерва"]');
      await page.click('.modal-foot .btn.primary');
      const s = await H.waitState(page, 'L1', 'stop', { settled: true });
      await H.waitQueueEmpty(page);
      const ev = byId((await H.sheet(srv, 'Журнал стану')).rows, s.event_id);
      assert.equal(ev.length, 1);
      assert.equal(ev[0]['Стан'], 'Простій');
      assert.equal(ev[0]['Пристрій'], 'Планшет JSONP');
      assert.deepEqual([ev[0]['ID працівника'], ev[0]['Підтвердження особи']], ['S4', 'Без PIN'], 'токен входу доїхав і резервним каналом');
      const reqs = (await (await fetch(srv.url + '__requests')).json()).requests;
      assert.ok(reqs.some((r) => r.method === 'GET' && r.action === 'login' && r.ok), 'вхід без PIN — GET-запитом (JSONP)');
      assert.ok(reqs.some((r) => r.method === 'GET' && r.action === 'batch' && r.ok), 'пакет записів надіслано GET-запитом (JSONP)');
      assert.ok(!reqs.some((r) => r.method === 'POST'), 'POST не дійшов до сервера');
    }));

    test('JSONP: запис, завеликий для адреси GET, не блокує чергу → POST знову працює → «Надіслати зараз» надсилає його основним каналом', T, () => run({
      seed: true, allow: H.NET_NOISE, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет JSONP' })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile[data-line="L2"]', { timeout: 20000 });
      await page.waitForFunction(() => Api.net().online === true && Api.net().transport === 'post');
      srv.blockPost(true);
      await page.evaluate(() => Api.call('ping', {}));
      assert.equal(await page.evaluate(() => Api.net().transport), 'jsonp', 'POST обривається → резервний канал');

      // ~1250 символів кирилиці: у адресі GET це ~7,5 КБ (%XX%XX на літеру) — більше за межу JSONP
      const desc = 'Замінено ущільнювачі клапана дозатора, перевірено тиск і хід поршня. '.repeat(18).slice(0, 1250).trim();
      const w = await page.evaluate((d) => Api.write('work', { line_id: 'L2', work_type: 'repair', title: 'Ремонт дозатора (довгий опис)',
        description: d, performer: 'Віктор Олійник', status: 'done' }, { wait: 1500 }), desc);
      assert.deepEqual([w.ok, w.queued], [true, true], 'великий запис лишився в черзі');
      const e = await page.evaluate(() => Api.write('event', { line_id: 'L2', state: 'clean', reason: 'Миття', operator: 'Тест' }, { wait: 10000 }));
      assert.deepEqual([e.ok, e.queued], [true, false], 'наступний запис підтверджено, не чекаючи великого: ' + JSON.stringify(e));
      const q = await page.evaluate(() => Api.queue().map((op) => ({ action: op.action, id: op.params.id, error: op.last_error && op.last_error.error })));
      assert.deepEqual(q, [{ action: 'work', id: w.op.params.id, error: 'TOO_LARGE' }], 'у черзі — лише великий запис');
      let reqs = (await (await fetch(srv.url + '__requests')).json()).requests;
      const withId = (id) => reqs.filter((r) => (r.ops || []).some((x) => x.id === id));
      assert.ok(withId(e.op.params.id).some((r) => r.method === 'GET' && r.action === 'batch' && r.ok), 'подію надіслано JSONP');
      assert.deepEqual(withId(w.op.params.id), [], 'великий запис на сервер не надсилався');
      assert.equal(byId((await H.sheet(srv, 'Журнал стану')).rows, e.op.params.id).length, 1, 'подія в «Журнал стану»');

      // мережа знову пропускає POST → «Надіслати зараз» (після postReprobeForceMs) перевіряє POST і надсилає великий запис
      srv.blockPost(false);
      await page.evaluate(() => { Api.options.postReprobeForceMs = 1000; });
      await page.waitForTimeout(1100);
      await page.evaluate(() => Api.flush(true));
      await H.waitQueueEmpty(page);
      assert.equal(await page.evaluate(() => Api.net().transport), 'post', 'канал — знову POST');
      reqs = (await (await fetch(srv.url + '__requests')).json()).requests;
      assert.ok(withId(w.op.params.id).some((r) => r.method === 'POST' && r.ok), 'великий запис надіслано POST');
      const works = byId((await H.sheet(srv, 'Журнал робіт')).rows, w.op.params.id);
      assert.equal(works.length, 1, 'рівно один рядок у «Журнал робіт»');
      assert.equal(works[0]['Опис'], desc);
    }));

    test('PWA: сервіс-воркер кешує оболонку → старт без мережі з кешу → запис у черзі → мережа є → рядок у таблиці', T, () => run({
      seed: true, serviceWorkers: 'allow', allow: H.NET_NOISE,
      config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, ctx, srv }) => {
      await page.goto(srv.url);
      await page.waitForSelector('.ltile');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
      await H.waitLevel(page, 'none');                // сеанс версії 1.1 → тихий повторний вхід, поки мережа є
      const cached = await page.evaluate(async () => {
        const keys = await caches.keys(), shell = keys.find((k) => /^fl-lines-shell-/.test(k));
        return shell ? (await (await caches.open(shell)).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search) : [];
      });
      // уся оболонка з sw.js (SHELL_FILES) — у кеші
      const shell = shellFiles().map((f) => { const u = new URL(f, srv.url); return u.pathname + u.search; });
      assert.ok(shell.includes('/assets/api.js?v=' + ASSET_V), 'SHELL_FILES з версією ' + ASSET_V);
      assert.deepEqual(shell.filter((u) => !cached.includes(u)), [], 'усі файли оболонки в кеші');

      // мережі немає по-справжньому: сервер обриває ВСІ зʼєднання (статика й /exec), а браузер — офлайн.
      // (Чи дійдуть запити самого сервіс-воркера до сервера, залежить від версії Chromium: старіші офлайн-режим
      // контексту до них не застосовували, новіші — застосовують; тому лічильник обірваних зʼєднань не перевіряємо.)
      await H.control(srv, { offline: true });
      await ctx.setOffline(true);                     // navigator.onLine = false на сторінці
      const before = await H.control(srv);
      await page.reload();
      await page.waitForSelector('.ltile[data-line="L1"].st-run', { timeout: 15000 });
      await page.waitForFunction(() => /\bn-bad\b/.test(document.getElementById('tbNet').className));
      assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'сторінкою керує сервіс-воркер');
      const during = await H.control(srv);
      assert.equal(during.static_served, before.static_served, 'жодного статичного файлу з мережі');
      // оболонка стартувала без мережі — з кешу: сторінку та всі її скрипти й стилі віддав сервіс-воркер (workerStart > 0),
      // а запит повз нього (службова адреса емулятора, яку воркер не обробляє) зі сторінки не проходить
      const net = await page.evaluate(async () => {
        const probe = await fetch('__control?probe=' + Date.now(), { cache: 'no-store' }).then((r) => 'відповідь ' + r.status, () => 'немає мережі');
        const nav = performance.getEntriesByType('navigation')[0];
        const files = performance.getEntriesByType('resource').filter((e) => new URL(e.name).origin === location.origin && /\/assets\/[^?]+\.(?:js|css)(?:\?|$)/.test(e.name));
        return { probe, nav: nav ? nav.workerStart : -1, files: files.length, viaSw: files.filter((e) => e.workerStart > 0).length, online: navigator.onLine };
      });
      assert.equal(net.probe, 'немає мережі', 'мережа недоступна й повз сервіс-воркер');
      assert.equal(net.online, false);
      assert.ok(net.nav > 0, 'сторінку віддав сервіс-воркер: ' + JSON.stringify(net));
      assert.ok(net.files >= 10 && net.viaSw === net.files, 'усі скрипти й стилі оболонки віддав сервіс-воркер: ' + JSON.stringify(net));
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run');
      await page.click('[data-act=stop]');
      await page.waitForSelector('.op-reasons');
      await page.click('.op-reasons .chip[data-value="Перерва"]');
      await page.click('.modal-foot .btn.primary');
      const s = await H.waitState(page, 'L1', 'stop');
      assert.equal(s.pending, 1);
      const id = await page.evaluate(() => Api.queue()[0].params.id);

      assert.equal((await H.control(srv)).static_served, before.static_served, 'офлайн: статика лише з кешу');
      await H.control(srv, { offline: false });
      await ctx.setOffline(false);                    // подія 'online' → надсилання черги
      await H.waitQueueEmpty(page, 30000);
      const ev = byId((await H.sheet(srv, 'Журнал стану')).rows, id);
      assert.equal(ev.length, 1);
      assert.equal(ev[0]['Стан'], 'Простій');
      assert.deepEqual([ev[0]['ID працівника'], ev[0]['Підтвердження особи']], ['S4', 'Без PIN'], 'запис, зроблений без мережі, підтверджує токен входу, отриманий раніше');
    }));

    test('ТО з екрана лінії: «Позначити виконаним» → строк стає «У нормі», робота в «Журнал робіт»', T, () => run({
      seed: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile');
      await H.waitLevel(page, 'none');                // сеанс версії 1.1 → тихий повторний вхід (PIN у людини немає)
      const d = await page.evaluate(() => App.state.due.filter((x) => x.status === 'due')[0]);
      assert.ok(d, 'у демо-даних є прострочена робота');
      await page.goto(srv.url + '#/line/' + d.line_id);
      const row = `.op-maint .op-due[data-rule="${d.rule_id}"]`;
      await page.waitForSelector(row + '.s-due');
      await page.click(row);
      await page.waitForSelector('.op-due-d');
      await page.click('.modal-foot .btn.primary');
      await page.waitForSelector('.op-wf-modal');
      // виконавець — зі списку персоналу, типово той, хто на зміні; вільного поля для імені немає
      assert.equal(await page.$eval('.op-wf-modal select[name="performer_id"]', (e) => e.value), 'S4');
      assert.equal(await H.exists(page, '.op-wf-modal input[name="performer"]'), false);
      await page.click('.op-wf-modal .modal-foot .btn.primary');
      await page.waitForSelector('.op-wf-modal', { state: 'detached' });
      await H.waitQueueEmpty(page);
      await page.waitForFunction((id) => App.state.due.some((x) => x.rule_id === id && x.status === 'ok'), d.rule_id, { timeout: 15000 });
      const cls = await page.$eval(`.op-maint .op-due[data-rule="${d.rule_id}"]`, (e) => e.className).catch(() => 'прихований');
      assert.doesNotMatch(cls, /\bs-due\b/);
      const works = (await H.sheet(srv, 'Журнал робіт')).rows.filter((r) => r['ID регламенту'] === d.rule_id && r['Виконавець'] === 'Сергій Ткаченко');
      assert.equal(works.length, 1);
      assert.equal(works[0]['Що зроблено'], d.title);
      assert.deepEqual([works[0]['ID виконавця'], works[0]['ID працівника'], works[0]['Підтвердження особи']], ['S4', 'S4', 'Без PIN']);
      // сервер теж вважає роботу виконаною
      const b = await (await fetch(srv.endpoint, { method: 'POST', body: JSON.stringify({ action: 'bootstrap', token: srv.token }) })).json();
      assert.equal(b.due.find((x) => x.rule_id === d.rule_id).status, 'ok');
    }));

    test('керівник (аварійний вхід PIN власника) анулює подію в журналі → рядок перекреслено, у таблиці «Анульовано»; робота, записана з цим входом, — без підтвердженої особи', T, () => run({
      seed: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Кабінет керівника' })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/m/journal');
      await H.emergencyLogin(page, PIN);
      assert.deepEqual(await page.evaluate(() => [Api.adminInfo(), sessionStorage.getItem('fl_lines_admin')]), [{ kind: 'pin' }, PIN]);
      await page.waitForSelector('.m-jtbl tr[data-open]', { timeout: 20000 });
      const idx = await page.$$eval('.m-jtbl tr[data-open]', (rows) => {
        const r = rows.find((x) => x.querySelector('.m-kind.k-events') && !x.classList.contains('is-void'));
        return r ? r.getAttribute('data-open') : null;
      });
      assert.ok(idx !== null, 'у журналі є події');
      await page.click(`.m-jtbl tr[data-open="${idx}"]`);
      await page.waitForSelector('.modal .m-danger-t');
      const id = (await page.textContent('.modal .kv .mono')).trim();
      await page.click('.modal .m-danger-t');
      await page.waitForSelector('textarea[name=void_note]');
      await page.fill('textarea[name=void_note]', 'Помилковий запис (e2e)');
      await page.click('.modal-overlay:last-child .modal-foot .btn.danger');
      await page.waitForSelector('.modal', { state: 'detached', timeout: 15000 });
      await page.waitForSelector('.m-jtbl tr.is-void', { timeout: 15000 });
      const deco = await page.$eval('.m-jtbl tr.is-void td', (td) => getComputedStyle(td).textDecorationLine);
      assert.match(deco, /line-through/);
      const ev = byId((await H.sheet(srv, 'Журнал стану')).rows, id);
      assert.equal(ev.length, 1, 'подія ' + id);
      assert.equal(ev[0]['Анульовано'], true);
      assert.equal(ev[0]['Причина анулювання'], 'Помилковий запис (e2e)');
      assert.equal(ev[0]['Хто анулював'], 'PIN власника', 'аварійний вхід — без імені');

      // ТО «Позначити виконаним» з аварійним входом: виконавець — зі списку персоналу, а той, хто записав, невідомий —
      // запис лишається без підтвердженої особи (тому керівникам і потрібен особистий вхід)
      await page.goto(srv.url + '#/m/maint');
      await page.waitForSelector('[data-due-done]', { timeout: 20000 });
      const ruleId = await page.$eval('[data-due-done]', (e) => e.getAttribute('data-due-done'));
      await page.click(`[data-due-done="${ruleId}"]`);
      await page.waitForSelector('.op-wf-modal select[name="performer_id"]');
      await page.selectOption('.op-wf-modal select[name="performer_id"]', 'S6');
      await page.click('.op-wf-modal .modal-foot .btn.primary');
      await page.waitForSelector('.op-wf-modal', { state: 'detached' });
      await H.waitQueueEmpty(page);
      const wk = (await H.sheet(srv, 'Журнал робіт')).rows.filter((r) => r['ID регламенту'] === ruleId).at(-1);
      assert.deepEqual([wk['Виконавець'], wk['ID виконавця'], wk['ID працівника'], wk['Підтвердження особи']], ['Віктор Олійник', 'S6', '', 'Немає в списку персоналу']);
    }));

    test('миття перед запуском не «витрачає» чек-лист і не знімає оператора; показник менший за попередній — лише «скинуто / замінено»', T, () => run({
      seed: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 2', operator: H.operatorFor('S2', 'Ігор Мельник') })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L2');
      await page.waitForSelector('.op-status.st-off', { timeout: 20000 });
      await page.click('[data-act=start]');
      if (await page.waitForSelector('.modal-operator', { timeout: 1500 }).catch(() => null)) await page.click('.modal-operator [data-staff="S2"]');
      await page.waitForSelector('.op-ck');
      await H.fillChecklist(page);
      await page.click('[data-ck=go]');
      await page.waitForSelector('.op-sum-modal');
      await page.click('.op-sum-modal .modal-foot button:has-text("Зберегти без запуску")');
      await page.waitForSelector('.op-status.st-off');
      await H.waitQueueEmpty(page);
      await page.waitForSelector('[data-act=run-direct]');
      // миття (підготовка) → «Миття завершено» → «Не працює»
      await page.click('[data-act=clean]');
      await page.click('.modal-foot .btn.primary');
      await H.waitState(page, 'L2', 'clean');
      await page.waitForSelector('[data-act=clean-done]');
      await page.click('[data-act=clean-done]');
      await page.waitForSelector('.op-wf-modal');
      await page.click('.op-wf-modal .modal-foot .btn.primary');
      await H.waitState(page, 'L2', 'off', { settled: true });
      await H.waitQueueEmpty(page);
      await page.evaluate(() => App.refresh());
      await page.waitForFunction(() => App.lineStatus('L2').start_check_valid === true && !App.lineStatus('L2').pending);
      assert.equal(await page.evaluate(() => (App.operator() || {}).name), 'Ігор Мельник', 'оператор лишається на планшеті');
      await page.waitForSelector('[data-act=run-direct]', { timeout: 10000 });
      await page.click('[data-act=run-direct]');
      const s = await H.waitState(page, 'L2', 'run', { settled: true });
      await H.waitQueueEmpty(page);
      const ev = byId((await H.sheet(srv, 'Журнал стану')).rows, s.event_id);
      assert.equal(ev[0]['Попередній стан'], 'Не працює');
      assert.equal(ev[0]['Позначка'], '', 'запуск покрито чек-листом, пройденим до миття');

      // лічильник: 5 замість ~684 тис.
      await afterDirectWrite(page);
      await page.click('[data-act=meters]');
      await page.waitForSelector('.op-meters');
      await page.fill('input[name=m_M3]', '5');
      await page.click('.modal-foot .btn.primary');
      await page.waitForSelector('.modal-confirm');
      assert.match(await page.textContent('.modal-confirm'), /Цикли дозатора.*5 цикл\..*а попередній/s);
      await page.click('.modal-confirm .modal-foot .btn.ghost');                    // «Виправити число»
      await page.waitForSelector('.modal-confirm', { state: 'detached' });
      assert.match(await page.textContent('.op-meters'), /Менше за попередній/);
      await page.click('.modal-foot .btn.primary');
      await page.waitForSelector('.modal-confirm');
      await page.click('.modal-confirm .modal-foot .btn.primary');                  // «Лічильник скинуто / замінено»
      await page.waitForSelector('.op-meters', { state: 'detached' });
      await H.waitQueueEmpty(page);
      const rd = (await H.sheet(srv, 'Показники лічильників')).rows.filter((r) => r['ID лічильника'] === 'M3').at(-1);
      assert.equal(rd['Значення'], 5);
      assert.equal(rd['Лічильник скинуто / замінено'], true);
      assert.deepEqual([rd['Оператор'], rd['ID працівника'], rd['Підтвердження особи']], ['Ігор Мельник', 'S2', 'Без PIN'], 'показник — теж із людиною зі списку й позначкою');
      const m3 = (await H.sheet(srv, 'Лічильники')).rows.find((r) => r.ID === 'M3');
      assert.equal(m3['Поточне значення'], 5);
      assert.ok(m3['Останнє скидання'], 'лічильник знає момент скидання');
      assert.deepEqual(await page.evaluate(() => Api.rejected().length), 0, 'сервер прийняв запис');
      // без позначки сервер такий показник не приймає
      const r = await (await fetch(srv.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ action: 'reading', token: srv.token, meter_id: 'M3', value: 1 }) })).json();
      assert.equal(r.error, 'BAD_REQUEST');
      assert.match(r.message, /менший за попередній/);
    }));

    test('давній чек-лист запуску, простій і відновлення — без хибного «без чек-листа»; «дані на» — за годинником сервера', T, () => run({
      seed: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 2' })
    }, async ({ page, srv }) => {
      const clock = srv.project.inspect.clock, MIN = 60e3;
      const api = async (action, params = {}) => {
        const j = await (await fetch(srv.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ action, token: srv.token, device: 'e2e', ...params }) })).json();
        assert.equal(j.ok, true, action + ': ' + JSON.stringify(j).slice(0, 300));
        return j;
      };
      const b0 = await api('bootstrap');
      assert.equal(b0.status.L2.state, 'off');
      const answers = b0.items.filter((it) => it.line_id === 'L2' && it.occasions.includes('start')).map((it) => ({ item_id: it.id,
        value: it.type === 'check' ? 'ok' : it.type === 'number' ? String(it.target ?? it.min ?? 1) : it.type === 'select' ? it.options.find((o) => !o.startsWith('!')) : 'ok' }));
      const at = () => clock.now().toISOString();
      clock.advance(MIN);
      await api('checklist', { id: 'e2e-c1', ts: at(), line_id: 'L2', occasion: 'start', answers, operator: 'Ігор Мельник' });  // «Зберегти без запуску»
      clock.advance(30 * MIN);
      assert.equal((await api('event', { id: 'e2e-r1', ts: at(), line_id: 'L2', state: 'run' })).event.flag, '');
      clock.advance(40 * MIN);
      await api('event', { id: 'e2e-p1', ts: at(), line_id: 'L2', state: 'stop', reason: 'Перерва' });
      clock.advance(60 * MIN);
      assert.equal((await api('event', { id: 'e2e-r2', ts: at(), line_id: 'L2', state: 'run' })).event.flag, '');
      clock.advance(600 * MIN);             // чек-лист — 12 год 11 хв тому, робота почалася 11 год 41 хв тому
      const st = (await api('bootstrap')).status.L2;
      assert.deepEqual([st.state, st.start_check_valid, st.start_uncovered], ['run', false, false]);

      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile[data-line="L2"].st-run', { timeout: 20000 });
      await page.waitForFunction(() => Math.abs(Api.skew()) > 3600e3, null, { timeout: 15000 });
      assert.doesNotMatch(await page.textContent('.ltile[data-line="L2"]'), /без чек-листа/);
      assert.equal(await page.evaluate(() => App.checkMissing(App.lineStatus('L2'))), false);
      // «дані на» — за годинником сервера (як App.now()), а не пристрою (різниця тут ≈ 12 год)
      const [sub, srvT, devT] = await page.evaluate(() => [document.querySelector('.page-head').textContent, UI.fmt.time(App.now()), UI.fmt.time(new Date())]);
      assert.notEqual(srvT, devT);
      assert.match(sub, new RegExp('дані на ' + srvT.replace(':', ':')));
      await page.goto(srv.url + '#/line/L2');
      await page.waitForSelector('.op-status.st-run');
      assert.equal(await H.exists(page, '.op-warn.bad [data-act=late-check]'), false, 'на екрані лінії немає «Лінія працює без чек-листа»');
    }));

    test('немає звʼязку: людину вибрано без перевірки PIN → записи з позначкою «офлайн» → звʼязок є → один раз пропонує ввести PIN → далі записи з PIN', T, () => run({
      seed: true, allow: H.NET_NOISE, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1' })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 20000 });
      await page.waitForFunction(() => Api.net().online === true);

      // сервер недоступний, і планшет про це вже знає
      await H.control(srv, { down: true });
      await page.evaluate(() => Api.call('ping', {}));
      await page.waitForFunction(() => Api.net().online === false, null, { timeout: 15000 });
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      assert.equal(await page.$eval('.modal-operator [data-staff="S1"]', (e) => e.getAttribute('data-pin')), '1', 'у людини є PIN');
      await page.click('.modal-operator [data-staff="S1"]');
      const t = await waitToast(page, /PIN не перевірено/);
      assert.deepEqual([t.tone, t.text], ['warn', 'Немає зв’язку — PIN не перевірено. Записи буде позначено.']);
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      assert.equal(await H.exists(page, '.modal-keypad'), false, 'без звʼязку PIN не питають — перевірити його нікому');
      let op = await H.waitLevel(page, 'offline');
      assert.deepEqual(Object.keys(op).sort(), ['level', 'name', 'position', 'short_name', 'since', 'staff_id'], 'сеанс без токена й без PIN');
      assert.deepEqual(await chipOf(page), { level: 'offline', text: 'Коваленко О.', lock: false, dot: true });

      // робота не зупиняється: запис стає в чергу з позначкою «вибрано без звʼязку»; вхід у чергу не потрапляє
      await page.click('[data-act=stop]');
      await page.waitForSelector('.op-reasons');
      await page.click('.op-reasons .chip[data-value="Перерва"]');
      await page.click('.modal-foot .btn.primary');
      let s = await H.waitState(page, 'L1', 'stop');
      assert.equal(s.pending, 1);
      const q = await page.evaluate(() => Api.queue().map((x) => [x.action, x.params.id, x.params.staff_id, x.params.auth_hint, x.params.op_token === undefined]));
      assert.deepEqual(q.map((x) => [x[0]].concat(x.slice(2))), [['event', 'S1', 'offline', true]]);
      assert.deepEqual((await requestsOf(srv)).filter((r) => r.action === 'login'), [], 'до сервера вхід не дійшов');

      // звʼязок є: запис доходить із позначкою «Офлайн, PIN не перевірено»
      await H.control(srv, { down: false });
      await page.evaluate(() => Api.flush(true));
      await H.waitQueueEmpty(page);
      let ev = byId((await H.sheet(srv, 'Журнал стану')).rows, q[0][1]);
      assert.equal(ev.length, 1);
      assert.deepEqual([ev[0]['Стан'], ev[0]['Оператор'], ev[0]['ID працівника'], ev[0]['Підтвердження особи']], ['Простій', 'Олена Коваленко', 'S1', 'Офлайн, PIN не перевірено']);

      // … і планшет ОДИН раз пропонує підтвердити PIN (нічого не блокуючи)
      const offer = await waitToast(page, /підтвердьте свій PIN/);
      assert.deepEqual([offer.tone, offer.action], ['warn', 'Ввести PIN']);
      assert.match(offer.text, /^Зв.язок є — підтвердьте свій PIN\. Поки що записи позначаються як непідтверджені\.$/);
      await page.evaluate(() => App.refresh());
      await page.evaluate(() => Api.call('ping', {}));
      assert.equal((await toastsOf(page)).filter((x) => /підтвердьте свій PIN/.test(x.text)).length, 1, 'удруге не пропонує');
      assert.equal(await page.evaluate(() => Api.config().operator.asked), true);
      await page.click('#toasts .t.toast-warn button');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      assert.equal(await H.pinError(page, '0000'), 'Невірний PIN');
      assert.equal((await H.waitLevel(page, 'offline')).staff_id, 'S1', 'невірний PIN зміну не перериває');
      await H.enterPin(page, '1111');
      await waitToast(page, /Особу підтверджено: Олена Коваленко/);
      op = await H.waitLevel(page, 'pin');
      assert.match(op.token, /^t1\|S1\|\d+\|\d+\|pin\|[0-9a-f]{40}$/);
      assert.deepEqual(await chipOf(page), { level: 'pin', text: 'Коваленко О.', lock: true, dot: false });

      // далі записи — з PIN
      s = await resumeLine(page, 'L1');
      await H.waitQueueEmpty(page);
      ev = byId((await H.sheet(srv, 'Журнал стану')).rows, s.event_id);
      assert.deepEqual([ev[0]['Стан'], ev[0]['ID працівника'], ev[0]['Підтвердження особи']], ['Працює', 'S1', 'PIN']);
      assert.deepEqual(await H.storagePinProps(page), [], 'властивості pin у сховищах планшета');
    }));

    test('PIN не зберігається на планшеті й сам повторно не надсилається: PIN задає керівник → вхід оператора → канал звʼязку змінився → аварійний PIN власника лише в sessionStorage', T, () => run({
      seed: true, adminPin: '90817263', allow: H.NET_NOISE, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1' })
    }, async ({ page, srv }) => {
      // 8-значні PIN-и: пошук по сховищах не дасть випадкових збігів
      const OWNER_PIN = '90817263', OP_PIN = '58392746', WRONG = '11223344';
      const logins = async () => (await requestsOf(srv)).filter((r) => r.action === 'login').map((r) => [r.method, r.ok, r.error].join(' ').trim());

      // керівник (аварійний вхід PIN власника) задає людині PIN у розділі «Персонал»
      await page.goto(srv.url + '#/m/staff');
      await H.emergencyLogin(page, OWNER_PIN);
      await page.waitForSelector('.m-staff tr[data-open="S4"]', { timeout: 20000 });
      await page.click('.m-staff tr[data-open="S4"]');
      await page.waitForSelector('.m-formm');
      await page.fill('.m-formm input[name=pin]', OP_PIN);
      await page.click('.m-formm .modal-foot .btn.primary');
      await page.waitForSelector('.m-formm', { state: 'detached', timeout: 15000 });
      await page.waitForFunction(() => App.staff('S4').has_pin === true, null, { timeout: 15000 });
      // поки триває аварійний вхід, PIN власника лежить у sessionStorage вкладки (і більше ніде) — як і раніше
      assert.deepEqual(await H.storageHits(page, OWNER_PIN), ['session:fl_lines_admin']);

      // планшет лінії: людина зі списку → PIN перевіряє сервер
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run');
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      await page.click('.modal-operator [data-staff="S4"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      assert.equal(await H.pinError(page, WRONG), 'Невірний PIN');
      assert.deepEqual(await logins(), ['POST false BAD_PIN']);

      // мережа перестала пропускати POST: вхід із PIN сам на резервний канал не переходить — PIN треба ввести ще раз
      srv.blockPost(true);
      assert.match(await H.pinError(page, OP_PIN), /^Зв.язок перемкнено на резервний канал — введіть PIN ще раз$/);
      assert.equal(await page.evaluate(() => Api.net().transport), 'jsonp');
      assert.deepEqual(await logins(), ['POST false BAD_PIN'], 'PIN удруге сам не надсилався');
      assert.equal(await page.evaluate(() => App.operator()), null);
      await H.enterPin(page, OP_PIN);
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      const op = await H.waitLevel(page, 'pin');
      assert.equal(op.staff_id, 'S4');
      assert.deepEqual(await logins(), ['POST false BAD_PIN', 'GET true'], 'друга спроба — лише після того, як людина ввела PIN ще раз');

      // запис — із підтвердженою особою (і резервним каналом теж)
      const s = await stopLine(page, 'L1');
      await H.waitQueueEmpty(page);
      const ev = byId((await H.sheet(srv, 'Журнал стану')).rows, s.event_id);
      assert.deepEqual([ev[0]['ID працівника'], ev[0]['Підтвердження особи']], ['S4', 'PIN']);
      srv.blockPost(false);

      // сховища браузера: жодного PIN — ні в налаштуваннях пристрою, ні в черзі, ні в кеші даних, ні в сеансах.
      // Аварійний вхід завершився, щойно зміну на планшеті почала інша людина, — PIN власника зі sessionStorage стерто
      const dump = await H.storageDump(page);
      assert.deepEqual(await H.storageHits(page, OP_PIN), [], 'PIN працівника (вводили і в «Персоналі», і на клавіатурі)');
      assert.deepEqual(await H.storageHits(page, WRONG), [], 'невірний PIN');
      assert.equal(await page.evaluate(() => Api.isAdmin()), false);
      assert.deepEqual(await H.storageHits(page, OWNER_PIN), [], 'PIN власника');
      assert.deepEqual([dump.session.fl_lines_admin, dump.session.fl_lines_admin_at], [undefined, undefined]);
      assert.deepEqual(await H.storagePinProps(page), [], 'властивості pin');
      assert.deepEqual(Object.keys(JSON.parse(dump.local.fl_lines_v1).operator).sort(), ['exp', 'level', 'name', 'position', 'short_name', 'since', 'staff_id', 'token']);
      assert.deepEqual(await page.evaluate(() => [Api.queue().length, Api.rejected().length]), [0, 0], 'вхід не стає ні в чергу, ні в журнал відхилених');
    }));

    test('«Налаштування пристрою» без входу керівника: є звʼязок — лише через вхід; сервер не приймає токен — тільки новий токен для того самого сервера; адресу й режим відкриває чинний токен планшета', T, () => run({
      seed: true, allow: H.NET_NOISE, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1' })
    }, async ({ page, srv }) => {
      const cfgOf = () => page.evaluate(() => { const c = Api.config(); return [c.mode, c.endpoint, c.token, c.device]; });
      const props = srv.project.globals.PropertiesService.getScriptProperties();
      const rotate = async (tok) => {                    // власник таблиці видав новий токен: старий сервер більше не приймає
        props.setProperty('API_TOKEN', tok);
        await page.evaluate(() => App.refresh());
        await page.waitForFunction(() => !!Api.net().paused, null, { timeout: 15000 });
      };
      const openLimited = async () => {
        await page.goto(srv.url + '#/device');
        await page.waitForSelector('a[href="#/setup"]');
        await page.click('a[href="#/setup"]');
        await page.waitForSelector('.wiz-card [data-g="skip"]');
        await page.click('.wiz-card [data-g="skip"]');
        await page.waitForSelector('[data-w-lim]');
      };
      const OLD = srv.token, NEW = 'e2e-new-token-9876543210', NEWER = 'e2e-newer-token-13579aceg';

      // звʼязок є: без входу керівника майстер не відкривається взагалі
      await page.goto(srv.url + '#/setup');
      await page.waitForSelector('.wiz-card [data-g="login"]', { timeout: 20000 });
      assert.equal(await H.exists(page, '.wiz-card [data-g="skip"]'), false, 'є звʼязок — «Змінити без входу» немає');
      assert.equal(await H.exists(page, '.wiz input'), false);

      // сервер не приймає токен планшета → PIN керівника перевірити нема де → обмежений майстер
      await rotate(NEW);
      await page.waitForSelector('.banner.err');
      await page.goto(srv.url + '#/device');
      await page.waitForSelector('a[href="#/setup"]');
      await page.click('a[href="#/setup"]');
      await page.waitForSelector('.wiz-card [data-g="skip"]');
      assert.match((await page.textContent('.wiz-card .box.warn')).replace(/\s+/g, ' '),
        /Сервер не приймає токен цього пристрою, тому PIN перевірити неможливо\. Без входу можна ввести новий токен доступу, змінити назву пристрою й лінію; адресу сервера й режим — лише після входу керівника або з чинним токеном доступу\./);
      await page.click('.wiz-card [data-g="skip"]');
      await page.waitForSelector('[data-w-lim]');
      // одразу крок «Підключення»: кроку «Режим» немає, адреса сервера — лише для читання, чинний токен у поле не підставлено
      assert.equal(await page.$eval('.wiz-steps li.on', (e) => e.textContent.trim()), '2Підключення');
      assert.equal(await H.exists(page, '[data-mode]'), false, 'вибору режиму (демо / таблиця) немає');
      assert.deepEqual(await page.$eval('input[name=endpoint]', (e) => [e.readOnly, e.value]), [true, srv.endpoint]);
      assert.equal(await page.$eval('input[name=token]', (e) => e.value), '');
      assert.match(await page.textContent('[data-w-lim]'), /Без входу керівника тут можна ввести лише новий токен для цього самого сервера/);
      // курсор — одразу в полі токена (єдине, що тут можна ввести), а не в адресі лише для читання
      await page.waitForFunction(() => !!document.activeElement && document.activeElement.name === 'token');
      // підміна адреси повз інтерфейс (зняли readonly, вписали чужий сервер) не діє: перевіряється і зберігається чинна адреса
      await page.$eval('input[name=endpoint]', (e) => { e.readOnly = false; e.removeAttribute('readonly'); e.value = 'http://127.0.0.1:9/exec'; });
      await page.fill('input[name=token]', NEW);
      await page.click('[data-w=test]');
      await page.waitForSelector('.conn-result .box.ok', { timeout: 20000 });
      assert.equal(await page.$eval('input[name=endpoint]', (e) => e.value), srv.endpoint, 'після перевірки в полі знову чинна адреса');
      await page.click('[data-w=next]');
      await page.waitForSelector('input[name=device]');
      await page.fill('input[name=device]', 'Планшет лінії 1 · новий токен');
      await page.click('[data-w=next]');
      await waitToast(page, /Налаштування збережено/);
      assert.deepEqual(await cfgOf(), ['remote', srv.endpoint, NEW, 'Планшет лінії 1 · новий токен']);
      await page.waitForFunction(() => !Api.net().paused && Api.net().online === true, null, { timeout: 15000 });
      await page.waitForSelector('.ltile');
      assert.equal(await H.exists(page, '.banner.err'), false, 'планшет знову на звʼязку з новим токеном');

      // «Назад» з обмеженого майстра веде на «Пристрій», а не до вибору режиму
      await rotate(NEWER);
      await openLimited();
      await page.click('[data-w=back]');
      await page.waitForFunction(() => location.hash === '#/device');
      assert.deepEqual(await cfgOf(), ['remote', srv.endpoint, NEW, 'Планшет лінії 1 · новий токен'], 'нічого не змінено');

      // «Сервер переїхав на іншу адресу»: обмеження знімає лише чинний токен цього планшета (його знає власник таблиці)
      await openLimited();
      await page.click('[data-w="unlock"]');
      await page.waitForSelector('.modal [name="prompt_value"]');
      assert.match(await page.textContent('.modal .modal-text'), /введіть токен доступу, з яким цей планшет працював досі/);
      await page.fill('.modal [name="prompt_value"]', OLD);                       // чужий / давній токен не підходить
      await page.click('.modal .modal-foot .btn.primary');
      await waitToast(page, /Токен не збігається з чинним токеном цього планшета/);
      assert.equal(await page.$eval('input[name=endpoint]', (e) => e.readOnly), true, 'обмеження лишилося');
      await page.click('[data-w="unlock"]');
      await page.waitForSelector('.modal [name="prompt_value"]');
      await page.fill('.modal [name="prompt_value"]', NEW);
      await page.click('.modal .modal-foot .btn.primary');
      await waitToast(page, /Адресу сервера й режим можна змінити/);
      await page.waitForSelector('[data-w-lim]', { state: 'detached' });
      assert.equal(await page.$eval('input[name=endpoint]', (e) => e.readOnly), false, 'адресу можна змінити');
      await page.click('[data-w=back]');                                          // тепер «Назад» веде до вибору режиму
      await page.waitForSelector('[data-mode="remote"]');
      assert.equal(await H.exists(page, '[data-mode="local"]'), true);
      // токен ніде не показано й у сховищах планшета лежить лише як налаштування підключення
      assert.deepEqual(await H.storageHits(page, NEW), ['local:fl_lines_v1']);
    }));

    test('відхилений сервером запис лежить на планшеті без токена входу; «надіслати ще раз» підтверджує його чинним сеансом тієї самої людини', T, () => run({
      seed: true, allow: H.NET_NOISE, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1' })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 20000 });
      await page.click('#tbOp');
      await H.pickOperator(page, 'S1', '1111');
      const op = await H.waitLevel(page, 'pin');
      assert.match(op.token, /^t1\|S1\|/);
      // запис, який сервер відхилить остаточно (такої лінії немає): він переходить у список відхилених
      const w = await page.evaluate(() => Api.write('event', { line_id: 'L-NEMA', state: 'stop', reason: 'Перерва', staff_id: 'S1' }, { wait: 15000 }));
      assert.deepEqual([w.ok, w.rejected, w.error], [false, true, 'NOT_FOUND'], JSON.stringify(w));
      const sent = (await requestsOf(srv)).filter((r) => r.action === 'batch').pop();
      assert.ok(sent, 'запис пішов на сервер пакетом');
      let rj = await page.evaluate(() => Api.rejected());
      assert.equal(rj.length, 1);
      assert.deepEqual([rj[0].params.staff_id, rj[0].params.line_id, rj[0].error, 'op_token' in rj[0].params], ['S1', 'L-NEMA', 'NOT_FOUND', false]);
      // токен входу (він діє до 14 годин) у списку відхилених не лежить — на пристрої він є лише в сеансі оператора
      assert.deepEqual(await H.storageHits(page, op.token), ['local:fl_lines_v1'], 'токен входу в сховищах планшета');
      assert.equal(/op_token/.test(String((await H.storageDump(page)).local.fl_lines_rejected)), false);

      // «надіслати ще раз», поки немає звʼязку: запис стає в чергу вже з підтвердженням чинного сеансу тієї самої людини
      srv.setDown(true);
      assert.equal(await page.evaluate((id) => Api.retryRejected(id), rj[0].op_id), 1);
      await page.waitForFunction(() => Api.queue().length === 1 && Api.rejected().length === 0);
      const q = await page.evaluate(() => Api.queue());
      assert.equal(q[0].params.op_token, op.token, 'повторний запис підтверджує сеанс оператора');
      srv.setDown(false);
      await page.evaluate(() => Api.flush(true));
      await page.waitForFunction(() => Api.queue().length === 0 && Api.rejected().length === 1, null, { timeout: 20000 });
      // інша людина на зміні: чужий запис повторно йде без підтвердження (токен іншої людини до нього не додається)
      await page.click('#tbOp');
      await H.pickOperator(page, 'S4');
      await H.waitLevel(page, 'none');
      srv.setDown(true);
      rj = await page.evaluate(() => Api.rejected());
      assert.equal('op_token' in rj[0].params, false);
      await page.evaluate((id) => Api.retryRejected(id), rj[0].op_id);
      await page.waitForFunction(() => Api.queue().length === 1);
      assert.deepEqual(await page.evaluate(() => { const p = Api.queue()[0].params; return [p.staff_id, 'op_token' in p, 'auth_hint' in p]; }), ['S1', false, false]);
      srv.setDown(false);
      await page.evaluate(() => Api.flush(true));
      await page.waitForFunction(() => Api.queue().length === 0 && Api.rejected().length === 1, null, { timeout: 20000 });
      // список відхилених, збережений попередньою версією застосунку (з токеном), очищується від токенів під час запуску
      await page.evaluate((tok) => {
        const l = JSON.parse(localStorage.getItem('fl_lines_rejected'));
        l[0].params.op_token = tok;
        localStorage.setItem('fl_lines_rejected', JSON.stringify(l));
      }, op.token);
      await page.reload();
      await page.waitForSelector('.op-status', { timeout: 20000 });
      assert.equal(/op_token/.test(String((await H.storageDump(page)).local.fl_lines_rejected)), false, 'токен зі старого списку прибрано');
      assert.equal(await page.evaluate(() => Api.rejected().length), 1, 'сам запис лишився');
    }));
  });

  describe('датчики ліній: віртуальний контролер → Server.gs → планшет і «Керівництво»', () => {
    const post = (srv, body) => fetch(srv.endpoint, { method: 'POST', body: JSON.stringify({ token: srv.token, device: 'e2e', ...body }) }).then((r) => r.json());
    const asAdmin = (srv, action, body = {}) => post(srv, { action, admin: PIN, ...body });
    /* контролер A5 з ключем і датчик на лінії; годинники сервера й контролера «перемотуються» разом (skip) */
    async function plant(srv, lineId) {
      assert.equal((await asAdmin(srv, 'save', { table: 'devices', row: { id: 'A5', name: 'Шафа · контролер ліній' } })).ok, true);
      const key = (await asAdmin(srv, 'device_key', { id: 'A5' })).key;
      assert.match(key, /^[A-Za-z0-9]{32}$/);
      assert.equal((await asAdmin(srv, 'save', { table: 'sensors', row: { id: 'SN1', device_id: 'A5', channel: 1, line_id: lineId, name: 'Вихід лінії' } })).ok, true);
      let off = 0;
      const now = () => Date.now() + off;
      srv.project.inspect.clock.set(now);
      return { key, now, vc: new VirtualController({ url: srv.endpoint, dev: 'A5', key, now }), skip(sec) { off += sec * 1000; } };
    }

    test('датчик фіксує простій → планшет просить причину → оператор її вказує → відновлення датчик фіксує сам; випуск — на екрані лінії й на плитці', T, () => run({
      seed: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1', operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, srv }) => {
      const P = await plant(srv, 'L1');
      // лінію запущено з планшета; контролер починає відлік і бачить продукцію
      assert.equal((await post(srv, { action: 'event', line_id: 'L1', state: 'run', operator: 'Сергій Ткаченко', staff_id: 'S4' })).ok, true);
      assert.equal((await P.vc.post()).ok, true);
      P.skip(60); P.vc.pulse(1, 42, { over: 55 });
      const lastPulse = P.now();                          // час сервера (годинник «перемотано» разом із контролером)
      assert.equal((await P.vc.post()).events, 0);
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run');
      await H.waitLevel(page, 'none');
      assert.match((await page.textContent('.op-st-out dd')).trim(), /^42 шт · 4[12] шт\/хв$/);
      assert.equal(await H.exists(page, '.op-need-reason'), false);

      // 130 с без продукції → «Простій» від останнього виробу; на планшеті — прохання вказати причину
      P.skip(130);
      assert.equal((await P.vc.post()).events, 1);
      await page.evaluate(() => App.refresh());
      await page.waitForSelector('.op-status.st-stop .op-need-reason');
      assert.match(await page.textContent('.op-need-reason'), /Датчик зафіксував зупинку о \d\d:\d\d\. Вкажіть причину простою/);
      assert.match(await page.textContent('.op-st-time small'), /за датчиком/);
      const st = await page.evaluate(() => App.lineStatus('L1'));
      assert.equal(st.need_reason, true); assert.equal(st.auth, 'sensor');
      assert.ok(Math.abs(new Date(st.since).getTime() - lastPulse) < 5000, 'простій почався з останнього виробу, а не з моменту виявлення');
      assert.deepEqual(await H.horizontalOverflow(page), { over: 0, wide: [] });
      // у «Сьогодні» рядок цього простою має три позначки — назву вони не стискають (вузька картка планшета)
      await page.waitForSelector('.op-today .op-rec.need-reason');
      const recMain = await page.evaluate(() => Math.round(document.querySelector('.op-today .op-rec.need-reason .op-rec-main').getBoundingClientRect().width));
      assert.ok(recMain >= 150, 'назва запису «Простій» не стиснута позначками: ' + recMain + ' px');
      await page.click('[data-act="stop-reason"]');
      await page.waitForSelector('.op-reasons');
      assert.match(await page.textContent('.op-dlg-intro'), /Чому зупинилася Лінія фасування №1/);
      await page.click('.modal-foot .btn.primary');                       // без причини не зберігається
      assert.equal(await H.exists(page, '.op-reasons'), true);
      await page.click('.op-reasons .chip[data-value="Перерва"]');
      await page.click('.modal-foot .btn.primary');
      await page.waitForSelector('.op-reasons', { state: 'detached' });
      await H.waitQueueEmpty(page);
      await page.waitForSelector('.op-need-reason', { state: 'detached' });
      assert.match(await page.textContent('.op-st-reason'), /Перерва/);
      const evs = (await H.sheet(srv, 'Журнал стану')).rows.filter((r) => r['ID лінії'] === 'L1');
      const stop = evs.at(-1);
      assert.deepEqual([stop['Стан'], stop['Причина'], stop['Хто вказав причину'], stop['Причину підтверджено'], stop['Підтвердження особи'], stop['Оператор']],
        ['Простій', 'Перерва', 'Сергій Ткаченко', 'Без PIN', 'Датчик', 'Сергій Ткаченко']);
      assert.match(stop['Пристрій'], /^Датчик · Шафа · контролер ліній · вхід 1$/);

      // продукція пішла знову → «Працює» без участі людини
      P.skip(200); P.vc.pulse(1, 5, { over: 20 });
      assert.equal((await P.vc.post()).events, 1);
      await page.evaluate(() => App.refresh());
      await page.waitForSelector('.op-status.st-run');
      assert.match(await page.textContent('.op-st-time small'), /за датчиком/);
      assert.match((await page.textContent('.op-st-out dd')).trim(), /^47 шт/);
      // у записах за сьогодні подія датчика має позначку «датчик»
      await page.waitForSelector('#opTodayBody .op-rec.k-event [data-auth="sensor"]');
      // плитка на головному екрані
      await page.goto(srv.url + '#/');
      await page.waitForSelector('.ltile[data-line="L1"] .lt-out');
      assert.match((await page.textContent('.ltile[data-line="L1"] .lt-out')).trim(), /^47 шт/);
      assert.equal(await page.$eval('.ltile[data-line="L1"]', (e) => /вкажіть причину/.test(e.textContent)), false);
      assert.equal(await H.exists(page, '.ltile[data-line="L2"] .lt-out'), false, 'лінія без датчика — без рядка «Випуск»');
      // контролер замовк довше порога → на плитці «датчик не на звʼязку»
      P.skip(15 * 60);
      await post(srv, { action: 'ping' });
      await page.evaluate(() => App.refresh());
      await page.waitForFunction(() => /датчик не на зв.язку/.test(document.querySelector('.ltile[data-line="L1"]').textContent));
    }));

    test('простій без причини можна пояснити й пізніше — із запису за сьогодні; причина йде через чергу планшета без звʼязку', T, () => run({
      seed: true, allow: H.NET_NOISE, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1', operator: H.operatorFor('S4', 'Сергій Ткаченко') })
    }, async ({ page, srv }) => {
      const P = await plant(srv, 'L1');
      assert.equal((await post(srv, { action: 'event', line_id: 'L1', state: 'run', operator: 'Сергій Ткаченко', staff_id: 'S4' })).ok, true);
      await P.vc.post();
      P.skip(60); P.vc.pulse(1, 30, { over: 50 }); await P.vc.post();
      P.skip(130); assert.equal((await P.vc.post()).events, 1);          // простій без причини
      P.skip(120); P.vc.pulse(1, 6, { over: 30 }); assert.equal((await P.vc.post()).events, 1);   // лінія вже знову працює
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run');
      await H.waitLevel(page, 'none');
      assert.equal(await H.exists(page, '.op-need-reason'), false, 'лінія працює — великого прохання немає');
      await page.waitForSelector('#opTodayBody button.op-rec.need-reason');
      // звʼязок зник: причина лягає в чергу, запис одразу перестає просити причину
      await H.control(srv, { down: true });
      await page.click('#opTodayBody button.op-rec.need-reason');
      await page.waitForSelector('.op-reasons');
      await page.click('.op-reasons .chip[data-value="Очікування"]');
      await page.click('.modal-foot .btn.primary');
      await page.waitForSelector('.op-reasons', { state: 'detached' });
      await page.waitForFunction(() => Api.queue().some((op) => op.action === 'event_reason'));
      await page.waitForSelector('#opTodayBody button.op-rec.need-reason', { state: 'detached' });
      assert.match(await page.textContent('#opTodayBody .op-rec.is-pending'), /Причина простою: Очікування/);
      await H.control(srv, { down: false });
      await page.evaluate(() => Api.resume());
      await H.waitQueueEmpty(page, 30000);
      const stops = (await H.sheet(srv, 'Журнал стану')).rows.filter((r) => r['ID лінії'] === 'L1' && r['Підтвердження особи'] === 'Датчик' && r['Стан'] === 'Простій');
      assert.equal(stops.length, 1);
      assert.deepEqual([stops[0]['Причина'], stops[0]['Хто вказав причину']], ['Очікування', 'Сергій Ткаченко']);
    }));

    test('керівник додає контролер, отримує ключ (його видно один раз і він ніде не зберігається), додає датчик; контролер із цим ключем приймається', T, () => run({
      seed: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Кабінет керівника' })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/m/equipment');
      await H.emergencyLogin(page, PIN);
      await page.waitForSelector('[data-m="add-device"]', { timeout: 20000 });
      assert.equal(await H.exists(page, '[data-m="add-sensor"]'), false, 'датчик додають після контролера');
      await page.click('[data-m="add-device"]');
      await page.waitForSelector('.m-formm input[name=id]');
      await page.fill('.m-formm input[name=id]', 'шафа 5');
      await page.fill('.m-formm input[name=name]', 'Шафа · контролер ліній');
      await page.click('.m-formm .modal-foot .btn.primary');
      assert.match(await page.textContent('.m-formm [data-field="id"] .field-err'), /Латинські літери/);
      await page.fill('.m-formm input[name=id]', 'A5');
      await page.click('.m-formm .modal-foot .btn.primary');
      await page.waitForSelector('.m-formm', { state: 'detached' });
      await page.waitForSelector('[data-m="device-key"][data-id="A5"]');
      assert.match(await page.textContent('#m-sensors ~ .m-card'), /ключа ще немає/);
      await page.click('[data-m="device-key"][data-id="A5"]');
      await page.waitForSelector('.modal-confirm');
      await page.click('.modal-confirm .modal-foot .btn.primary');
      await page.waitForSelector('.m-key code');
      const key = (await page.textContent('.m-key code')).trim();
      assert.match(key, /^[A-Za-z0-9]{32}$/);
      await page.click('.modal-overlay:last-child .modal-foot .btn.primary');
      await page.waitForSelector('.m-key', { state: 'detached' });
      // ключа немає ні в браузері, ні в таблиці (там лише хеш), ні в стані застосунку
      assert.deepEqual(await H.storageHits(page, key), []);
      assert.equal(await page.evaluate((k) => JSON.stringify(App.state).includes(k) || document.body.innerHTML.includes(k), key), false);
      const all = await (await fetch(srv.url + '__sheets')).json();
      assert.equal(JSON.stringify(all).includes(key), false, 'у таблиці ключа немає');
      const dev = (await H.sheet(srv, 'Контролери')).rows[0];
      assert.match(dev['Ключ (хеш)'], /^[0-9a-f]{64}$/);

      // датчик: лінія 2, вхід 3 (контролер один — уже вибраний)
      await page.waitForSelector('[data-m="add-sensor"]');
      await page.click('[data-m="add-sensor"]');
      await page.waitForSelector('.m-formm select[name=line_id]');
      await page.click('.m-formm .modal-foot .btn.primary');
      assert.match(await page.textContent('.m-formm [data-field="line_id"] .field-err'), /Оберіть лінію/);
      await page.selectOption('.m-formm select[name=line_id]', 'L2');
      assert.equal(await page.$eval('.m-formm select[name=device_id]', (e) => e.value), 'A5');
      await page.fill('.m-formm input[name=channel]', '3');
      await page.fill('.m-formm input[name=factor]', '12');
      await page.fill('.m-formm input[name=unit_label]', 'шт');
      assert.deepEqual(await modalOverflow(page, '.m-formm'), []);
      await page.click('.m-formm .modal-foot .btn.primary');
      await page.waitForSelector('.m-formm', { state: 'detached' });
      await page.waitForSelector('[data-m="edit-sensor"]');
      const sn = (await H.sheet(srv, 'Датчики')).rows[0];
      assert.deepEqual([sn['ID контролера'], sn['Вхід'], sn['ID лінії'], sn['Одиниць на імпульс'], sn['Назва']], ['A5', 3, 'L2', 12, 'Датчик · Лінія фасування №2 (дой-пак)']);

      // контролер із цим ключем приймається; з чужим — ні
      const vc = new VirtualController({ url: srv.endpoint, dev: 'A5', key });
      assert.equal((await vc.post()).ok, true);
      assert.equal((await new VirtualController({ url: srv.endpoint, dev: 'A5', key: key.slice(0, -1) + (key.endsWith('x') ? 'y' : 'x') }).post()).error, 'BAD_DEVICE');
      await page.click('[data-m="refresh-sensors"]');
      await page.waitForFunction(() => /на зв.язку ·/.test((document.querySelector('#m-sensors ~ .m-card') || document.body).textContent), null, { timeout: 20000 });
      assert.match(await page.textContent('#m-sensors ~ .m-card'), /virtual 1\.0 · Wi-Fi -\d+ дБм/);
      assert.deepEqual(await H.horizontalOverflow(page), { over: 0, wide: [] });

      // лінія 2 працює, датчик рахує ящики по 12: в «Огляді» — випуск у стані ліній і стовпець «Випуск (датчик)» у звіті
      let off = 0;
      srv.project.inspect.clock.set(() => Date.now() + off);
      vc.now = () => Date.now() + off;
      assert.equal((await post(srv, { action: 'event', line_id: 'L2', state: 'run', operator: 'Ігор Мельник', staff_id: 'S2' })).ok, true);
      off += 60000; vc.pulse(3, 25, { over: 50 });
      assert.equal((await vc.post()).ok, true);
      await page.goto(srv.url + '#/m/overview');
      await page.waitForSelector('.m-rep .m-rep-out b', { timeout: 20000 });
      const head = await page.$$eval('.m-rep thead th', (ths) => ths.map((th) => th.textContent.trim()));
      assert.ok(head.includes('Випуск (датчик)'), head.join(' | '));
      const cells = await page.$$eval('.m-rep tbody tr', (trs) => trs.map((tr) => [(tr.querySelector('.m-rt-main') || tr).textContent.trim(),
        tr.querySelector('.m-rep-out') ? tr.querySelector('.m-rep-out').textContent.replace(/\s+/g, ' ').trim() : null]));
      const l2 = cells.find((c) => /№2/.test(c[0]));
      assert.match(l2[1], /^300 шт/);
      assert.equal(cells.find((c) => /№1/.test(c[0]))[1], '—', 'лінія без датчика');
      // «Стан ліній» — з bootstrap планшета (оновлюється сам раз на refresh_sec; тут — одразу)
      await page.evaluate(() => App.refresh());
      await page.waitForFunction(() => /випуск 300 шт/.test(document.body.textContent), null, { timeout: 15000 });
      assert.deepEqual(await H.horizontalOverflow(page), { over: 0, wide: [] });
    }));
  });

  describe('довідник персоналу на сервері (dev-server {ref: true}: таблицю-довідник читає сам Server.gs)', () => {
    const P = (id) => REF_DEMO.people.find((p) => p.id === id);
    const logins = async (srv) => (await requestsOf(srv)).filter((r) => r.action === 'login').map((r) => [r.method, r.ok, r.error].join(' ').trim());
    const opNow = (page) => page.evaluate(() => { const o = App.operator(); return o ? [o.staff_id, App.sessionLevel(o)] : null; });
    /* запит до /exec повз застосунок (як планшет: токен доступу + назва пристрою) */
    const exec = async (srv, body) => (await fetch(srv.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: srv.token, device: 'e2e повз застосунок', ...body }) })).json();
    const eventOf = async (srv, id) => {
      const r = byId((await H.sheet(srv, 'Журнал стану')).rows, id);
      assert.equal(r.length, 1, 'один рядок події ' + id);
      return [r[0]['Стан'], r[0]['ID працівника'], r[0]['Підтвердження особи']];
    };
    const adminIds = async (page) => (await H.pickItems(page, '.modal-admin')).map((i) => i.id + (i.pin ? '*' : '')).sort();
    const syncText = async (page, sel) => (await page.textContent(sel)).replace(/\s+/g, ' ').trim();

    test('планшет: список і PIN — з довідника (PIN із нулем на початку, PIN-число, людина без PIN) → позначка довіри в аркуші → 5 невірних PIN — пауза лише для цієї людини → на планшет не потрапляє нічого зайвого', T, () => run({
      seed: true, ref: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет лінії 1' })
    }, async ({ page, srv }) => {
      await page.goto(srv.url + '#/line/L1');
      await page.waitForSelector('.op-status.st-run', { timeout: 20000 });
      assert.equal(await page.evaluate(() => App.state.settings.staff_ref), true, 'сервер працює в режимі довідника');

      // у списку — лише активні люди з довідника, чиї ролі дають роботу на лініях; PIN питатимуть у тих, у кого він є
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      const want = REF_DEMO.people.filter((p) => p.can_use).map((p) => p.id + (p.has_pin ? '*' : '')).sort();
      assert.equal(want.length, 10);
      assert.deepEqual((await H.pickItems(page)).map((i) => i.id + (i.pin ? '*' : '')).sort(), want);
      // … без ролі (E-110), звільненого (E-112) і людей, заведених колись уручну (S1), у списку немає
      for (const id of ['E-110', 'E-112', 'S1']) assert.equal(await H.exists(page, `.modal-operator [data-staff="${id}"]`), false, id + ' у списку вибору');

      // PIN із нулем на початку (у довіднику — текст): невірний → вірний
      await page.click('.modal-operator [data-staff="E-101"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      assert.match(await page.textContent('.modal-keypad .kp-hint'), /PIN записано в довіднику персоналу/);
      assert.equal(await H.pinError(page, '4270'), 'Невірний PIN');
      await H.enterPin(page, P('E-101').pin);
      await page.waitForSelector('.modal-operator', { state: 'detached', timeout: 15000 });
      const op = await H.waitLevel(page, 'pin');
      assert.match(op.token, /^t1\|E-101\|\d+\|\d+\|pin\|[0-9a-f]{40}$/);
      assert.deepEqual([op.staff_id, op.name, op.position], ['E-101', P('E-101').name, P('E-101').position]);
      let s = await stopLine(page, 'L1');
      await H.waitQueueEmpty(page);
      assert.deepEqual(await eventOf(srv, s.event_id), ['Простій', 'E-101', 'PIN']);

      // інша людина: у клітинці довідника її PIN — число, а не текст
      assert.equal(P('E-102').pin_number, true);
      await page.click('#tbOp');
      await H.pickOperator(page, 'E-102', P('E-102').pin);
      assert.deepEqual(await opNow(page), ['E-102', 'pin']);
      s = await resumeLine(page, 'L1');
      await H.waitQueueEmpty(page);
      assert.deepEqual(await eventOf(srv, s.event_id), ['Працює', 'E-102', 'PIN']);

      // людина без PIN у довіднику: клавіатури немає, записи — з позначкою «Без PIN»
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      await page.click('.modal-operator [data-staff="E-103"]');
      await page.waitForSelector('.modal-operator', { state: 'detached', timeout: 15000 });
      assert.equal(await H.exists(page, '.modal-keypad'), false, 'PIN не питають — його в довіднику немає');
      assert.deepEqual(await opNow(page), ['E-103', 'none']);
      s = await stopLine(page, 'L1');
      await H.waitQueueEmpty(page);
      assert.deepEqual(await eventOf(srv, s.event_id), ['Простій', 'E-103', 'Без PIN']);

      // підбір PIN: пʼять РІЗНИХ невірних — і сервер бере паузу для цієї людини на цьому планшеті (навіть для вірного PIN)
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      await page.click('.modal-operator [data-staff="E-107"]');
      await page.waitForSelector('.modal-keypad[data-kp="operator"]');
      for (const bad of ['1000', '1001', '1002', '1003', '1004']) assert.equal(await H.pinError(page, bad), 'Невірний PIN');
      // далі сервер PIN цієї людини з цього планшета не перевіряє. Лінію це не зупиняє: планшет пропонує працювати
      // без підтвердження — тоді кожен запис має позначку «Не підтверджено»
      await H.typePin(page, P('E-107').pin);
      await page.waitForSelector('.modal-confirm');
      assert.match((await page.textContent('.modal-confirm .modal-text')).trim(),
        /^Забагато невірних PIN — на цьому пристрої PIN цієї людини не перевіряється до \d\d:\d\d\. Працювати можна й без підтвердження/);
      assert.deepEqual((await logins(srv)).slice(-6), ['POST false BAD_PIN', 'POST false BAD_PIN', 'POST false BAD_PIN', 'POST false BAD_PIN', 'POST false BAD_PIN', 'POST false RATE_LIMIT']);
      assert.deepEqual(await opNow(page), ['E-103', 'none'], 'чужий невдалий вхід зміну не перериває');
      await page.click('.modal-confirm .modal-foot .btn.primary');
      await page.waitForSelector('.modal-operator', { state: 'detached' });
      assert.deepEqual(await opNow(page), ['E-107', 'unverified']);
      s = await resumeLine(page, 'L1');
      await H.waitQueueEmpty(page);
      assert.deepEqual(await eventOf(srv, s.event_id), ['Працює', 'E-107', 'Не підтверджено']);
      // під час паузи сервер PIN цієї людини з цього планшета не перевіряє взагалі — і для входу в «Керівництво» теж
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-107', pin: P('E-107').pin, scope: 'admin', device: 'Планшет лінії 1' })).error, 'RATE_LIMIT');
      // … а іншим людям на цьому ж планшеті пауза не заважає
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator');
      await page.click('.modal-operator [data-staff="E-104"]');
      await H.enterPin(page, P('E-104').pin);
      await page.waitForSelector('.modal-operator', { state: 'detached', timeout: 15000 });
      assert.deepEqual(await opNow(page), ['E-104', 'pin']);

      // на планшеті — лише потрібне для списку: ні PIN, ні його хешу, ні телефонів, дат народження чи паролів із довідника
      const staff = await page.evaluate(() => App.state.staff);
      assert.deepEqual(Object.keys(staff.find((x) => x.id === 'E-101')).sort(),
        ['active', 'can_admin', 'can_use', 'department', 'has_pin', 'id', 'line_ids', 'name', 'position', 'role', 'short_name', 'sort']);
      const seen = JSON.stringify([await page.evaluate(() => App.state), await H.storageDump(page)]);
      assert.equal(REF_DEMO.sentinel.test(seen), false, 'особисті дані довідника на планшеті');
      assert.equal(/pin_hash|"pin"\s*:/.test(seen), false, 'PIN або його хеш на планшеті');
      assert.deepEqual(await H.storageHits(page, P('E-104').pin), [], '8-значний PIN у сховищах браузера');
      assert.deepEqual(await H.storagePinProps(page), [], 'властивості pin у сховищах браузера');
      // … і в таблиці обліку PIN немає: на аркуші «Персонал» — лише ключований хеш
      const row = (await H.sheet(srv, 'Персонал')).rows.find((r) => r.ID === 'E-104');
      assert.equal(String(row['PIN'] || ''), '', 'стовпець PIN порожній');
      assert.match(String(row['PIN (хеш)']), /^[0-9a-f]{64}$/);
      assert.equal(JSON.stringify((await H.sheet(srv, 'Персонал')).rows).includes(P('E-104').pin), false, 'PIN відкритим текстом на аркуші «Персонал»');

      // відкрите вікно вибору показує свіжий список одразу: людину звільнили в довіднику, дані оновилися — її кнопки вже немає
      await page.click('#tbOp');
      await page.waitForSelector('.modal-operator [data-staff="E-101"]');
      srv.ref.edit({ set: { 'E-101': { status: 'Звільнений' } } });
      await srv.ref.sync();
      await page.evaluate(() => App.refresh());
      await page.waitForSelector('.modal-operator [data-staff="E-101"]', { state: 'detached', timeout: 15000 });
      assert.equal(await H.exists(page, '.modal-operator [data-staff="E-102"]'), true, 'вікно лишилося відкритим, решта людей на місці');
      assert.equal((await H.pickItems(page)).length, 9);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal-operator', { state: 'detached' });
    }));

    test('керівництво: особистий вхід за ролями довідника → зміни в довіднику діють після «Оновити зараз» → відібрана роль одразу забирає доступ → довідник недоступний: діє попередній список → відключити й підключити знову', T, () => run({
      seed: true, ref: true, config: (srv) => H.remoteConfig(srv.endpoint, srv.token, { device: 'Планшет майстра' })
    }, async ({ page, srv }) => {
      // доступ до «Керівництва» — за ролями довідника: у E-106 роль line.admin відібрано, тож її в списку немає
      await page.goto(srv.url + '#/m/staff');
      await page.waitForSelector('.modal-admin', { timeout: 20000 });
      assert.deepEqual(await adminIds(page), ['E-105*', 'E-109*']);
      await page.click('.modal-admin [data-staff="E-105"]');
      await page.waitForSelector('.modal-keypad[data-kp="manager"]');
      assert.equal(await H.pinError(page, '2211'), 'Невірний PIN');
      await H.enterPin(page, P('E-105').pin);
      await page.waitForSelector('.modal-admin', { state: 'detached', timeout: 15000 });
      await page.waitForSelector('[data-staff-ref]', { timeout: 20000 });
      let adm = await page.evaluate(() => Api.adminInfo());
      assert.deepEqual([adm.kind, adm.staff_id], ['staff', 'E-105']);

      // «Персонал»: усі активні люди довідника з доступом за ролями; звільнений E-112 сюди не потрапляв ніколи
      const rows = () => page.$$eval('.m-staff-ref tr[data-open]', (trs) => trs.map((tr) => [tr.getAttribute('data-open'),
        [...tr.querySelectorAll('[data-acc]')].map((e) => e.getAttribute('data-acc')).join('+'), tr.querySelector('[data-pin]').getAttribute('data-pin')].join(' | ')));
      await page.waitForSelector('.m-staff-ref tr[data-open]');
      assert.deepEqual((await rows()).sort(), REF_DEMO.people.filter((p) => p.active).map((p) =>
        [p.id, [p.can_use ? 'use' : '', p.can_admin ? 'admin' : ''].filter(Boolean).join('+') || 'none', p.has_pin ? '1' : '0'].join(' | ')).sort());
      assert.match(await page.textContent('[data-staff-ref] [data-synced]'), /^· оновлено /);

      // довідник змінився: E-103 отримала PIN, E-102 звільнено, E-106 повернули роль керівника, прийшла нова людина …
      const NEW_PIN = '60718293', HIRE_PIN = '31415926';
      srv.ref.edit({ set: { 'E-103': { pin: NEW_PIN }, 'E-102': { status: 'Звільнений' }, 'E-106': { roles_del: '' } },
        add: [{ id: 'E-120', name: 'Новенька Ганна Тестівна', short_name: 'Новенька Г. Т.', pos_id: 'POS-010', pin: HIRE_PIN }] });
      // … але в обліку це діє лише після синхронізації
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-120', pin: HIRE_PIN })).error, 'NOT_FOUND');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-102', pin: P('E-102').pin })).level, 'pin');
      await page.click('[data-m="staff-sync"]');
      await page.waitForSelector('.m-sync[data-sync="ok"]', { timeout: 20000 });
      assert.match(await syncText(page, '.m-sync[data-sync="ok"]'),
        /Список персоналу оновлено з довідника\. Активних працівників: 11 \(додано 1, змінено 1, вимкнено 1\)\. З PIN: 10\. Доступ до ліній: 10, до «Керівництва»: 3\. PIN — як у довіднику зараз \(зміни PIN у «змінено» не рахуються\)\./);
      await page.waitForSelector('.m-staff-ref tr[data-open="E-120"]');
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E-102"]'), false, 'звільненої людини серед активних немає');
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E-103"] [data-pin="1"]'), true, 'у E-103 зʼявився PIN');
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E-106"] [data-acc="admin"]'), true, 'E-106 повернули доступ до «Керівництва»');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-120', pin: HIRE_PIN })).level, 'pin', 'нова людина входить зі своїм PIN');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-102', pin: P('E-102').pin })).error, 'NOT_FOUND', 'звільнена — ні');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-103' })).error, 'PIN_REQUIRED', 'тепер PIN у E-103 питають');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-103', pin: NEW_PIN })).level, 'pin');

      // роль керівника в довіднику відібрали (синхронізує щогодинна задача сервера): вхід E-105 перестає діяти одразу
      srv.ref.edit({ set: { 'E-105': { roles_del: 'line.admin' } } });
      assert.equal((await srv.ref.sync()).ok, true);
      await page.click('[data-m="staff-sync"]');               // будь-яка дія керівника
      await waitToast(page, /Вхід керівника більше не діє/);
      await page.waitForSelector('.modal-admin', { timeout: 15000 });
      assert.equal(await page.evaluate(() => Api.adminInfo()), null, 'сеанс керівника знято');
      assert.deepEqual(await adminIds(page), ['E-106*', 'E-109*']);
      await H.managerLogin(page, 'E-109', P('E-109').pin);
      await page.waitForSelector('[data-staff-ref]', { timeout: 20000 });
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E-105"] [data-acc="use"]'), true);
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E-105"] [data-acc="admin"]'), false);

      // довідник став недоступний (забрали доступ до таблиці): причина — на екрані, діє список, отриманий раніше
      srv.ref.edit({ access: false });
      await page.click('[data-m="staff-sync"]');
      await page.waitForSelector('.m-sync[data-sync="err"]', { timeout: 20000 });
      assert.match(await syncText(page, '.m-sync[data-sync="err"]'), /Не вдалося відкрити довідник персоналу: таблицю не знайдено або до неї немає доступу/);
      await page.reload();
      await page.waitForSelector('.m-sync[data-sync="failed"]', { timeout: 20000 });
      assert.match(await syncText(page, '.m-sync[data-sync="failed"]'), /^Останнє оновлення не вдалося\. Не оновлено .*немає доступу.*Діє список, отриманий раніше\.$/);
      assert.equal(await H.exists(page, '.m-staff-ref tr[data-open="E-120"]'), true, 'список — попередній');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-101', pin: P('E-101').pin })).level, 'pin', 'вхід на планшетах працює далі');
      srv.ref.edit({ access: true });
      await page.click('[data-m="staff-sync"]');
      await page.waitForSelector('.m-sync[data-sync="ok"]', { timeout: 20000 });
      assert.equal(await H.exists(page, '.m-sync[data-sync="failed"]'), false, 'після вдалого оновлення попередження зникло');

      // налаштування: адреса чужої (неіснуючої) таблиці — сервер не зміг її прочитати, нічого не збережено
      await page.goto(srv.url + '#/m/settings');
      await page.waitForSelector('.m-set-staff .m-src-st[data-src-state="ref"]', { timeout: 20000 });
      assert.equal(await page.$eval('input[name="s_staff_source"]', (e) => e.value), srv.ref.url);
      await page.fill('input[name="s_staff_source"]', 'https://docs.google.com/spreadsheets/d/1NoSuchSpreadsheetForE2eTests0000000000000000/edit');
      await page.click('[data-m="staff-connect"]');
      await page.waitForSelector('.m-src-res .m-sync[data-sync="err"]', { timeout: 20000 });
      assert.match(await syncText(page, '.m-src-res .m-sync[data-sync="err"]'), /Не вдалося відкрити довідник персоналу/);
      assert.equal(await page.getAttribute('.m-src-st', 'data-src-state'), 'ref');
      const setting = async (key) => String(((await H.sheet(srv, 'Налаштування')).rows.find((r) => r['Параметр'] === key) || {})['Значення'] || '');
      assert.equal(await setting('staff_source'), srv.ref.url, 'адреса довідника в таблиці не змінилася');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-101', pin: P('E-101').pin })).level, 'pin');

      // відключення: порожня адреса → перепитує → ручний режим; вхід керівника «з довідника» перестає діяти
      await page.fill('input[name="s_staff_source"]', '');
      await page.click('[data-m="staff-connect"]');
      await page.waitForSelector('.modal-confirm');
      assert.match(await page.textContent('.modal-confirm'), /Відключити довідник персоналу\?/);
      await page.click('.modal-confirm .modal-foot .btn.danger');
      await waitToast(page, /Вхід керівника більше не діє/);
      await page.waitForSelector('.modal-admin', { timeout: 15000 });
      assert.equal(await setting('staff_source'), '');
      await page.waitForFunction(() => App.state.settings.staff_ref === false, null, { timeout: 15000 });
      // … діють люди, заведені вручну (демо-дані таблиці): керівник — Марина Кравченко зі своїм PIN
      assert.deepEqual(await adminIds(page), ['S7*']);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-101', pin: P('E-101').pin })).error, 'NOT_FOUND', 'люди з довідника в ручному режимі не діють');
      await H.managerLogin(page, 'S7', '1234');
      await page.waitForSelector('.m-set-staff .m-src-st[data-src-state="manual"]', { timeout: 20000 });

      // … і підключення знову: сервер читає довідник, оновлює «Персонал» і вмикає режим довідника
      await page.fill('input[name="s_staff_source"]', srv.ref.url);
      await page.click('[data-m="staff-connect"]');
      await page.waitForSelector('.m-src-res .m-sync[data-sync="ok"]', { timeout: 20000 });
      assert.match(await syncText(page, '.m-src-res .m-sync[data-sync="ok"]'), /Список персоналу оновлено з довідника\. Активних працівників: 11 .* З PIN: 10\. Доступ до ліній: 10, до «Керівництва»: 2\./);
      assert.equal(await setting('staff_source'), srv.ref.url);
      // керівник, заведений уручну, у режимі довідника вже не діє — вхід знову за ролями довідника
      await page.waitForSelector('.modal-admin', { timeout: 15000 });
      assert.deepEqual(await adminIds(page), ['E-106*', 'E-109*']);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-101', pin: P('E-101').pin })).level, 'pin');
      assert.equal(REF_DEMO.sentinel.test(JSON.stringify([await page.evaluate(() => App.state), await H.storageDump(page)])), false, 'особисті дані довідника в браузері керівника');
    }));
  });
}
