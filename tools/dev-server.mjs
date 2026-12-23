#!/usr/bin/env node
/* =====================================================================
   FOODLINE · Лінії — локальний емулятор (tools/dev-server.mjs), без залежностей.
   • роздає папку lines/ як статичний сайт (правильні MIME-типи, без кешування, / → index.html);
   • /exec — сумісна з Apps Script точка API: виконує СПРАВЖНІ core.js (Core.gs) і Server.gs
     через gas-mock (loadGasProject) над таблицею в памʼяті: POST text/plain JSON → doPost,
     GET (зокрема JSONP з callback=) → doGet;
   • службові адреси для тестів: POST /__control, GET /__sheets, /__mails, /__requests —
     лише з цього компʼютера (loopback) і лише з тієї ж адреси (без CORS; чужі Origin /
     Sec-Fetch-Site: cross-site і чужий Host (DNS rebinding) → 403). Команди — лише POST із
     Content-Type: application/json (з чужої сторінки такий запит без preflight не надіслати).

   ЗАПУСК
     npm run dev                                   # = node tools/dev-server.mjs --seed
     node tools/dev-server.mjs [--port 8787] [--host 127.0.0.1] [--seed] [--ref] [--token dev-token]
                               [--admin-pin 1234] [--latency 0] [--persist data.json] [--verbose]
                               [--expose-control]
     --ref — підключити ВИГАДАНИЙ довідник персоналу (окрема «таблиця» в памʼяті: REF_DEMO — 12 вигаданих людей,
     6 посад, ролі line.use / line.admin / mech.use …, у частини є PIN): setup → «Підключити довідник персоналу» →
     синхронізація. Люди та їхні PIN друкуються в консолі. Довідник щоразу створюється заново (у --persist не
     зберігається).
     На планшеті / в браузері: майстер → «Google-таблиця підприємства» → адреса http://…/exec і токен.
     --host 0.0.0.0 — щоб відкрити з планшета в тій самій мережі (сервіс-воркер працює лише
     на https або localhost — офлайн-кеш оболонки в такому разі недоступний). Службові адреси /__*
     і тоді відповідають лише цьому компʼютеру; --expose-control — дозволити їх з мережі (обережно:
     /__sheets віддає всю таблицю, зокрема PIN персоналу). Файл --persist статично не роздається.

   У КОДІ (тести)
     import { startDevServer } from '../tools/dev-server.mjs';
     const srv = await startDevServer({ port: 0, seed: true, token: 't', adminPin: '4321', latencyMs: 0,
                                        persistFile: null, quiet: true, ref: false });
     srv.url, srv.endpoint, srv.token, srv.adminPin, srv.port
     srv.setDown(true|false), srv.setOffline(true|false), srv.blockPost(true|false), srv.loseResponses(n), srv.setLatency(ms),
     srv.reset({seed}), srv.sheets(name?), srv.mails(), srv.requests(), srv.stats(),
     srv.run('hourlyJob'), srv.project → {ctx, inspect}, await srv.close()
     з {ref: true} (або --ref): srv.ref → {id, url, state(), edit(cmd), sheets(name?, withValues?), sync()} (без --ref — null);
       edit(cmd) — правка довідника (ті самі команди, що POST /__control {"ref": cmd}); sync() — «Оновити персонал з
       довідника» зараз (= srv.run('syncStaffNow')); srv.staffSync — підсумок першої синхронізації.
     import { REF_DEMO, refDemoSheets } from '../tools/dev-server.mjs' — сам вигаданий довідник: REF_DEMO.people
       [{id, name, short_name, pos_id, position, department, status, active, email, pin, pin_number, roles_add,
       roles_del, roles, has_pin, can_use, can_admin, phone, birth, password}], REF_DEMO.positions [{pos_id, name,
       department, roles}], REF_DEMO.id / url / sheets {employees, positions} / sentinel (RegExp «чутливих» значень);
       refDemoSheets(people?, positions?) → {'_REF_Employees': [[…]], '_REF_Positions': [[…]]} (значення аркушів).

   СЛУЖБОВІ АДРЕСИ (працюють і під час «аварії»; POST — з Content-Type: application/json)
     POST /__control  {"down":true|false}   — «аварія»: зʼєднання з /exec обривається (статика працює)
                      {"offline":true|false} — мережі немає зовсім: обриваються й /exec, і статичні файли
                                              (зокрема запити сервіс-воркера — оболонка лише з кешу)
                      {"blockPost":true}    — обривати лише POST (мережа, що блокує POST: клієнт
                                              переходить на резервний канал JSONP GET)
                      {"latency":мс}        — затримка відповіді /exec
                      {"loseResponses":N}   — наступні N записів виконати, але обірвати зʼєднання
                                              замість відповіді (перевірка ідемпотентності повторів)
                      {"reset":true[,"seed":bool]} — нова порожня таблиця (+ setup, + демо-дані)
                      {"run":"hourlyJob"}   — виконати серверну функцію (hourlyJob, dailyJob, refreshPlan,
                                              recomputeAll, checkDueNow, sendDigestNow, seedDemoData, setup,
                                              syncStaffNow)
                      {"ref":{…}}           — (лише з --ref) змінити вигаданий довідник персоналу; можна кілька дій разом:
                                                "set": {"E-101": {"pin":"9999","status":"Звільнений","name":…,"short_name":…,
                                                        "pos_id":…,"email":…,"roles_add":…,"roles_del":…}} — змінити людей;
                                                "add": [{"id":"E-900","name":"…","pos_id":"POS-010","pin":"1234"}] — додати;
                                                "remove": ["E-102"] — прибрати рядки;
                                                "positions": {"POS-010": {"roles":"line.use","name":…,"department":…}}
                                                             — змінити (або додати) посади;
                                                "values": {"_REF_Employees": [[…],[…]]} — вміст аркуша цілком, як є
                                                          (зіпсувати заголовки тощо; діє до наступної правки людей);
                                                "dropSheet": "_REF_Positions" — видалити аркуш;
                                                "access": false|true — «немає доступу до довідника»;
                                                "reset": true — повернути початковий довідник.
                                              Відповідь: "ref": {people, positions, access} (без PIN).
                      {"sync":true}         — (лише з --ref) одразу оновити персонал з довідника; результат — "sync"
                                              (щогодинна задача {"run":"hourlyJob"} теж синхронізує)
                      {} або GET /__control — стан (без токена й PIN); GET із параметрами → 405
                      стан: down, offline, block_post, latency, lose_responses, requests,
                            static_served, dropped_static, dropped_exec (лічильники з запуску / reset)
     GET  /__sheets[?name=Журнал стану][&values=1] — дані аркушів (дати — ISO-рядки)
     GET  /__sheets?book=ref[&name=_REF_Employees][&values=1] — (лише з --ref) аркуші вигаданого довідника
     GET  /__mails     — надіслані листи;  GET /__requests — журнал запитів до /exec (останні 500)
   ===================================================================== */
import http from 'node:http';
import { isIP } from 'node:net';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, extname, sep } from 'node:path';
import { loadGasProject } from './gas-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.gs': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.xml': 'application/xml; charset=utf-8'
};
const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate', Pragma: 'no-cache', Expires: '0' };
const RUNNABLE = ['hourlyJob', 'dailyJob', 'refreshPlan', 'recomputeAll', 'checkDueNow', 'sendDigestNow', 'seedDemoData', 'setup', 'syncStaffNow'];
const J = (x) => (x === undefined ? null : JSON.parse(JSON.stringify(x)));   // обʼєкти з vm → звичайні
const SERVICE = ['/__control', '/__sheets', '/__mails', '/__requests'];
/* клієнт на цьому ж компʼютері (127.0.0.0/8, ::1, IPv4 у IPv6) */
const isLoopback = (a) => /^(::ffff:)?127\./.test(String(a || '')) || a === '::1';
/* імʼя з заголовка Host: [::1]:8787 → ::1, localhost:8787 → localhost */
function hostName(h) {
  h = String(h || '').trim().toLowerCase();
  if (h[0] === '[') return h.slice(1, h.indexOf(']') > 0 ? h.indexOf(']') : undefined);
  return h.replace(/:\d*$/, '');
}
const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]';

/* ------------------------------ вигаданий довідник персоналу (--ref) ------------------------------ */
/* УСІ ЛЮДИ ВИГАДАНІ. Довідник імітує таблицю підприємства: крім потрібних застосунку стовпців у ньому є «чутливі»
   (телефон, дата народження, пароль) із заздалегідь фейковими значеннями — тести перевіряють, що жодне з них (і
   жоден PIN) не потрапляє ні в таблицю застосунку, ні у відповіді API.
   Очікування (roles, has_pin, can_use, can_admin) — для типових roles_use / roles_admin ядра:
     roles_use  = line.use mech.use mech.admin shift.master;  roles_admin = line.admin mech.admin admin */
const REF_ID = '1REFdemoFAKEstaffDirectory0000000000000000xyz';
const REF_POSITIONS = [
  { pos_id: 'POS-010', name: 'Оператор лінії', department: 'Виробництво', roles: 'line.use' },
  { pos_id: 'POS-020', name: 'Наладчик', department: 'Виробництво', roles: 'line.use' },
  { pos_id: 'POS-030', name: 'Майстер зміни', department: 'Виробництво', roles: 'line.use shift.master line.admin' },
  { pos_id: 'POS-040', name: 'Механік', department: 'Служба головного механіка', roles: 'mech.use' },
  { pos_id: 'POS-050', name: 'Головний механік', department: 'Служба головного механіка', roles: 'mech.admin' },
  { pos_id: 'POS-060', name: 'Комірник', department: 'Склад', roles: 'stock.use' }
];
/* [id, ПІБ повне, ПІБ короткий, pos_id, активний, email, PIN, ролі додатково, ролі відібрані, діючі ролі, лінії, Керівництво] */
const REF_PEOPLE_SRC = [
  ['E-101', 'Демченко Олена Тестівна', 'Демченко О. Т.', 'POS-010', true, '', '0427', '', '', 'line.use', true, false],
  ['E-102', 'Зразков Іван Прикладович', 'Зразков І. П.', 'POS-010', true, '', '2468', '', '', 'line.use', true, false],
  ['E-103', 'Вигадана Марія Іванівна', 'Вигадана М. І.', 'POS-010', true, '', '', '', '', 'line.use', true, false],
  ['E-104', 'Макетний Петро Сидорович', 'Макетний П. С.', 'POS-020', true, '', '13572468', '', '', 'line.use', true, false],
  ['E-105', 'Шаблонна Ірина Олегівна', 'Шаблонна І. О.', 'POS-030', true, 'master.demo@example.com', '1122', '', '', 'line.admin line.use shift.master', true, true],
  ['E-106', 'Умовний Андрій Васильович', 'Умовний А. В.', 'POS-030', true, '', '3344', '', 'line.admin', 'line.use shift.master', true, false],
  ['E-107', 'Пробний Степан Миколайович', 'Пробний С. М.', 'POS-040', true, '', '5566', '', '', 'mech.use', true, false],
  ['E-108', 'Тестовий Олег Романович', 'Тестовий О. Р.', 'POS-040', true, '', '', '', '', 'mech.use', true, false],
  ['E-109', 'Фіктивний Богдан Ярославович', 'Фіктивний Б. Я.', 'POS-050', true, 'mechanic.demo@example.com', '7788', '', '', 'mech.admin', true, true],
  ['E-110', 'Модельна Наталія Юріївна', 'Модельна Н. Ю.', 'POS-060', true, '', '9900', '', '', 'stock.use', false, false],
  ['E-111', 'Ескізна Світлана Павлівна', 'Ескізна С. П.', 'POS-060', true, '', '1212', 'line.use', '', 'line.use stock.use', true, false],
  ['E-112', 'Колишній Роман Тарасович', 'Колишній Р. Т.', 'POS-010', false, 'former.demo@example.com', '4545', '', '', 'line.use', true, false]
];
const deepFreeze = (o) => { Object.values(o).forEach((v) => { if (v && typeof v === 'object' && !(v instanceof RegExp)) deepFreeze(v); }); return Object.freeze(o); };
export const REF_DEMO = deepFreeze({
  id: REF_ID,
  url: 'https://docs.google.com/spreadsheets/d/' + REF_ID + '/edit',
  name: 'Довідник персоналу (ДЕМО, вигадані люди)',
  sheets: { employees: '_REF_Employees', positions: '_REF_Positions' },
  /* «чутливі» значення довідника — усі містять одну з цих позначок */
  sentinel: /TEL-FAKE|DOB-FAKE|PASSWORD-FAKE/,
  positions: REF_POSITIONS.map((x) => ({ ...x })),
  people: REF_PEOPLE_SRC.map((a, i) => {
    const pos = REF_POSITIONS.find((x) => x.pos_id === a[3]), k = String(i + 1).padStart(2, '0');
    return { id: a[0], name: a[1], short_name: a[2], pos_id: a[3], position: pos.name, department: pos.department,
      status: a[4] ? 'Активний' : 'Звільнений', active: a[4], email: a[5], pin: a[6],
      pin_number: a[0] === 'E-102',                  // у клітинці довідника PIN цієї людини — число, а не текст
      roles_add: a[7], roles_del: a[8], roles: a[9].split(' '),
      has_pin: a[4] && !!a[6], can_use: a[4] && a[10], can_admin: a[4] && a[11],
      phone: 'TEL-FAKE-000-00-' + k, birth: 'DOB-FAKE-1900-01-' + k, password: 'PASSWORD-FAKE-' + k + '-do-not-use' };
  })
});
const REF_EMP_HEAD = ['emp_id', 'ПІБ повне', 'ПІБ короткий', 'pos_id', 'Статус', 'Email', 'Телефон', 'Дата народження', 'PIN', 'Пароль',
  'Ролі додатково', 'Ролі відібрані'];
const REF_POS_HEAD = ['pos_id', 'Назва посади', 'Підрозділ', 'Ролі типові'];
/* значення двох аркушів довідника; на аркуші працівників над заголовками — рядок-назва (як у справжніх таблицях) */
export function refDemoSheets(people = REF_DEMO.people, positions = REF_DEMO.positions) {
  const cell = (v) => (v === undefined || v === null ? '' : v);
  return {
    [REF_DEMO.sheets.employees]: [
      ['Довідник працівників — ДЕМО (усі люди вигадані)'],
      REF_EMP_HEAD.slice(),
      ...people.map((x) => [cell(x.id), cell(x.name), cell(x.short_name), cell(x.pos_id),
        cell(x.status !== undefined ? x.status : (x.active === false ? 'Звільнений' : 'Активний')), cell(x.email), cell(x.phone), cell(x.birth),
        x.pin_number && /^\d+$/.test(String(x.pin)) ? Number(x.pin) : cell(x.pin), cell(x.password), cell(x.roles_add), cell(x.roles_del)])
    ],
    [REF_DEMO.sheets.positions]: [
      REF_POS_HEAD.slice(),
      ...positions.map((x) => [cell(x.pos_id), cell(x.name), cell(x.department), cell(x.roles)])
    ]
  };
}
/* довідник у mock-таблицях проєкту: модель (люди, посади) → аркуші; правки — команди {"ref": {...}} */
function createRef(inspect) {
  const model = { people: [], positions: [], access: true };
  const book = inspect.addSpreadsheet({ id: REF_DEMO.id, name: REF_DEMO.name, sheets: refDemoSheets() });
  const render = () => { const v = refDemoSheets(model.people, model.positions); for (const n of Object.keys(v)) book.setSheet(n, v[n]); };
  const load = () => {
    model.people = REF_DEMO.people.map((x) => ({ ...x }));
    model.positions = REF_DEMO.positions.map((x) => ({ ...x }));
    model.access = true;
    book.setAccess(true);
    render();
  };
  const PERSON_KEYS = ['name', 'short_name', 'pos_id', 'status', 'email', 'pin', 'pin_number', 'roles_add', 'roles_del', 'phone', 'birth', 'password'];
  const obj = (v, what) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('ref.' + what + ': очікується обʼєкт'); return v; };
  const patchPerson = (x, src) => { for (const k of PERSON_KEYS) if (Object.prototype.hasOwnProperty.call(src, k)) x[k] = src[k]; };
  load();
  return {
    id: REF_DEMO.id, url: REF_DEMO.url, book,
    state: () => ({ people: model.people.length, positions: model.positions.length, access: model.access }),
    edit(cmd) {
      obj(cmd, 'команда');
      if (cmd.reset) load();
      let dirty = false;
      if (cmd.positions !== undefined) {
        for (const [pid, src] of Object.entries(obj(cmd.positions, 'positions'))) {
          let x = model.positions.find((q) => q.pos_id === pid);
          if (!x) { x = { pos_id: pid, name: '', department: '', roles: '' }; model.positions.push(x); }
          for (const k of ['name', 'department', 'roles']) if (Object.prototype.hasOwnProperty.call(obj(src, 'positions.' + pid), k)) x[k] = src[k];
        }
        dirty = true;
      }
      if (cmd.set !== undefined) {
        for (const [id, src] of Object.entries(obj(cmd.set, 'set'))) {
          const x = model.people.find((q) => q.id === id);
          if (!x) throw new Error('ref.set: немає працівника ' + id);
          patchPerson(x, obj(src, 'set.' + id));
        }
        dirty = true;
      }
      if (cmd.add !== undefined) {
        if (!Array.isArray(cmd.add)) throw new Error('ref.add: очікується масив');
        for (const src of cmd.add) {
          obj(src, 'add[]');
          const x = { id: String(src.id === undefined ? '' : src.id), name: '', short_name: '', pos_id: '', status: 'Активний', email: '', pin: '', roles_add: '', roles_del: '',
            phone: 'TEL-FAKE-000-00-99', birth: 'DOB-FAKE-1900-01-99', password: 'PASSWORD-FAKE-99-do-not-use' };
          patchPerson(x, src);
          model.people.push(x);
        }
        dirty = true;
      }
      if (cmd.remove !== undefined) {
        if (!Array.isArray(cmd.remove)) throw new Error('ref.remove: очікується масив emp_id');
        model.people = model.people.filter((q) => cmd.remove.indexOf(q.id) < 0);
        dirty = true;
      }
      if (dirty) render();
      if (cmd.values !== undefined) {
        for (const [name, values] of Object.entries(obj(cmd.values, 'values'))) book.setSheet(name, values);
      }
      if (cmd.dropSheet !== undefined) book.removeSheet(String(cmd.dropSheet));
      if (cmd.access !== undefined) { model.access = !!cmd.access; book.setAccess(model.access); }
      return this.state();
    }
  };
}

/* ------------------------------ проєкт Apps Script у памʼяті ------------------------------ */
function createProject(o, saved) {
  const p = loadGasProject({ echo: !!o.verbose });
  const { ctx, globals, inspect } = p;
  if (saved && Array.isArray(saved.sheets)) restore(p, saved);
  const props = globals.PropertiesService.getScriptProperties();
  props.setProperty('API_TOKEN', o.token);
  props.setProperty('ADMIN_PIN', o.adminPin);
  // довідник має існувати ще до setup: таблиця з файлу (--persist) може бути вже підключена до нього
  const ref = o.ref ? createRef(inspect) : null;
  const setup = J(ctx.setup());
  if (!setup || !setup.ok) throw new Error('dev-server: setup() не вдалося: ' + JSON.stringify(setup));
  let seed = null;
  if (o.seed) seed = J(ctx.seedDemoData());
  let staffSync = null;
  if (ref) {
    // як власник таблиці: меню «Облік ліній → Підключити довідник персоналу»
    const r = J(ctx.connectStaffRef(ref.url));
    if (!r || !r.ok) throw new Error('dev-server: довідник персоналу не підключено: ' + JSON.stringify(r));
    staffSync = r.staff_sync;
  }
  return { ctx, globals, inspect, setup, seed, ref, staffSync };
}
/* таблиця з файлу: значення клітинок (дати — {"$d": мс}) і властивості скрипту */
function restore(p, saved) {
  const ss = p.globals.SpreadsheetApp.getActiveSpreadsheet();
  const FakeDate = p.globals.Date;
  for (const s of saved.sheets) {
    if (!s || !s.name) continue;
    if (!ss.getSheetByName(s.name)) ss.insertSheet(s.name);
    const I = p.inspect.sheet(s.name);
    (s.values || []).forEach((row, r) => (row || []).forEach((v, c) => {
      if (v === '' || v === null || v === undefined) return;
      I.raw(r + 1, c + 1, v && typeof v === 'object' && '$d' in v ? new FakeDate(v.$d) : v);
    }));
  }
  if (saved.properties) p.globals.PropertiesService.getScriptProperties().setProperties(saved.properties);
}
function snapshot(p) {
  return {
    format: 'foodline-lines-dev/1', saved_at: new Date().toISOString(),
    properties: p.inspect.properties(),
    sheets: p.inspect.sheetNames().map((name) => ({
      name, values: p.inspect.sheet(name).values().map((row) => row.map((v) => (isDate(v) ? { $d: v.getTime() } : v)))
    }))
  };
}
function cellOut(v) { return isDate(v) ? (isNaN(v.getTime()) ? null : v.toISOString()) : v; }
function sheetDump(p, name, withValues) {
  const I = p.inspect.sheet(name);
  if (!I) return null;
  const header = I.header().map(cellOut);
  const out = { name, header, rows: I.records().map((r) => { const o = {}; for (const k of Object.keys(r)) o[k] = cellOut(r[k]); return o; }) };
  if (withValues) out.values = I.values().map((row) => row.map(cellOut));
  return out;
}

/* аркуш довідника: заголовки — перший із п'яти верхніх рядків, де є emp_id / pos_id (над ними може бути назва) */
function refSheetDump(bk, name, withValues) {
  const I = bk.sheet(name);
  if (!I) return null;
  const values = I.values().map((row) => row.map(cellOut));
  let at = values.slice(0, 5).findIndex((row) => row.some((v) => /^(emp_id|pos_id)$/i.test(String(v).trim())));
  if (at < 0) at = 0;
  const header = (values[at] || []).map((v) => String(v === null ? '' : v));
  const out = { name, header, rows: values.slice(at + 1).map((row) => Object.fromEntries(header.map((h, i) => [h, row[i] === undefined ? '' : row[i]]).filter((x) => x[0] !== ''))) };
  if (withValues) out.values = values;
  return out;
}

/* ------------------------------ сервер ------------------------------ */
export async function startDevServer(options = {}) {
  const o = {
    port: 8787, host: '127.0.0.1', seed: false, token: 'dev-token', adminPin: '1234', latencyMs: 0,
    persistFile: null, verbose: false, quiet: false, root: ROOT, exposeControl: false, ref: false, ...options
  };
  o.ref = !!o.ref;
  o.root = resolve(String(o.root));
  o.token = String(o.token);
  o.adminPin = String(o.adminPin);
  const persist = o.persistFile ? resolve(String(o.persistFile)) : null;
  let saved = null;
  if (persist && existsSync(persist)) {
    try { saved = JSON.parse(readFileSync(persist, 'utf8')); } catch (e) { throw new Error('dev-server: не вдалося прочитати ' + persist + ': ' + e.message); }
  }
  let project = createProject(o, saved);
  const st = { down: false, offline: false, latencyMs: Math.max(0, Number(o.latencyMs) || 0), lose: 0, blockPost: false, reqs: [], seq: 0,
    staticServed: 0, droppedStatic: 0, droppedExec: 0 };
  const log = (...a) => { if (!o.quiet) console.log(...a); };

  /* збереження таблиці у файл (із затримкою, атомарно) */
  let saveTimer = null;
  function saveNow() {
    clearTimeout(saveTimer); saveTimer = null;
    if (!persist) return;
    const tmp = persist + '.tmp';
    writeFileSync(tmp, JSON.stringify(snapshot(project)));
    renameSync(tmp, persist);
  }
  function saveSoon() {
    if (!persist || saveTimer) return;
    saveTimer = setTimeout(() => { try { saveNow(); } catch (e) { console.error('dev-server: не збережено', e.message); } }, 300);
  }
  if (persist) saveNow();

  function reset(seed) {
    project = createProject({ ...o, seed: seed === undefined ? o.seed : !!seed }, null);
    Object.assign(st, { reqs: [], down: false, offline: false, lose: 0, blockPost: false, staticServed: 0, droppedStatic: 0, droppedExec: 0 });
    saveSoon();
    return project;
  }
  const stats = () => ({ down: st.down, offline: st.offline, block_post: st.blockPost, latency: st.latencyMs, lose_responses: st.lose,
    requests: st.reqs.length, static_served: st.staticServed, dropped_static: st.droppedStatic, dropped_exec: st.droppedExec });
  function run(name) {
    if (RUNNABLE.indexOf(name) < 0) throw new Error('Невідома функція: ' + name);
    const r = J(project.ctx[name]());
    saveSoon();
    return r;
  }
  const sheets = (name, withValues) => (name ? sheetDump(project, name, withValues)
    : Object.fromEntries(project.inspect.sheetNames().map((n) => [n, sheetDump(project, n, withValues)])));
  const mails = () => J(project.inspect.mails);
  /* вигаданий довідник персоналу (--ref): аркуші, правки, синхронізація */
  const needRef = () => { if (!project.ref) throw new Error('Довідник персоналу не підключено: запустіть сервер із --ref (startDevServer({ref: true}))'); return project.ref; };
  const refDump = (name, withValues) => {
    const bk = needRef().book;
    return name ? refSheetDump(bk, name, withValues) : Object.fromEntries(bk.sheetNames().map((n) => [n, refSheetDump(bk, n, withValues)]));
  };
  const refEdit = (cmd) => needRef().edit(cmd);
  const refSync = () => { needRef(); return run('syncStaffNow'); };

  /* ---------- /exec ---------- */
  function paramsOf(url) {
    const parameter = {}, parameters = {};
    for (const [k, v] of url.searchParams) {
      if (!Object.prototype.hasOwnProperty.call(parameter, k)) parameter[k] = v;   // як у GAS: перше значення
      (parameters[k] || (parameters[k] = [])).push(v);
    }
    return { parameter, parameters, queryString: url.search.replace(/^\?/, '') };
  }
  function noteRequest(method, req, text) {
    let res = null;
    try { res = JSON.parse(text.replace(/^\/\*\*\/[\w$]+\(([\s\S]*)\);$/, '$1')); } catch (e) { res = null; }
    const rec = { n: ++st.seq, at: new Date().toISOString(), method, action: req && req.action ? String(req.action) : '',
      device: req && req.device ? String(req.device) : '', ok: !!(res && res.ok), error: res && res.error ? res.error : '' };
    if (req && Array.isArray(req.ops)) {
      rec.ops = req.ops.map((x) => ({ op_id: x && x.op_id, action: x && x.action, id: x && x.id }));
      if (res && Array.isArray(res.results)) rec.results = res.results.map((x) => (x.ok ? (x.duplicate || (x.data && x.data.duplicate) ? 'duplicate' : 'ok') : x.error));
    }
    st.reqs.push(rec);
    if (st.reqs.length > 500) st.reqs.splice(0, st.reqs.length - 500);
    return rec;
  }
  function execute(method, url, body) {
    const ctx = project.ctx, info = paramsOf(url);
    let out, req = null;
    if (method === 'POST') {
      try { req = JSON.parse(body || '{}'); } catch (e) { req = null; }
      out = ctx.doPost({ ...info, postData: { contents: body, type: 'text/plain', length: Buffer.byteLength(body), name: 'postData' },
        contentLength: Buffer.byteLength(body), contextPath: '' });
    } else {
      try { req = { ...info.parameter, ...JSON.parse(info.parameter.payload || '{}') }; } catch (e) { req = { ...info.parameter }; }
      out = ctx.doGet({ ...info, contentLength: -1, contextPath: '' });
    }
    const text = String(out.getContent());
    const mime = String(out.getMimeType() || 'text/plain');
    const rec = noteRequest(method, req, text);
    const a = project.ctx.LinesCore && project.ctx.LinesCore.ACTIONS;
    const write = !!(a && req && req.action && a[req.action] && a[req.action].write);
    if (write) saveSoon();
    if (o.verbose) log('  /exec', method, rec.action, rec.ok ? 'ok' : rec.error, rec.results ? JSON.stringify(rec.results) : '');
    return { text, mime, write, rec };
  }

  function send(res, status, headers, body) {
    res.writeHead(status, { ...NO_CACHE, ...headers });
    res.end(body);
  }
  /* службові відповіді — без CORS: читати їх може лише та сама адреса (не чужа сторінка в браузері) */
  const sendJson = (res, status, obj, headers) => send(res, status, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers }, JSON.stringify(obj, null, 1));
  function readBody(req) {
    return new Promise((ok, fail) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
      req.on('error', fail);
    });
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function handleExec(req, res, url) {
    if (req.method === 'OPTIONS') { send(res, 405, { 'Content-Type': 'text/html; charset=utf-8' }, '<html><body>Method Not Allowed</body></html>'); return; }
    if (req.method !== 'GET' && req.method !== 'POST') { send(res, 405, { 'Content-Type': 'text/plain', Allow: 'GET, POST' }, 'Method Not Allowed'); return; }
    const body = req.method === 'POST' ? await readBody(req) : '';
    if (st.down || st.offline || (st.blockPost && req.method === 'POST')) { st.droppedExec++; req.socket.destroy(); return; }
    if (st.latencyMs) {
      await wait(st.latencyMs);
      if (st.down || st.offline) { st.droppedExec++; req.socket.destroy(); return; }
    }
    let r;
    try { r = execute(req.method, url, body); } catch (e) {
      // як у Google: помилка скрипту — HTML-сторінка
      console.error('dev-server: помилка виконання', e);
      send(res, 500, { 'Content-Type': 'text/html; charset=utf-8' }, '<!DOCTYPE html><html><body><p>Script error: ' +
        String(e && e.message || e).replace(/[<>&]/g, '') + '</p></body></html>');
      return;
    }
    // «втрачена відповідь»: запис виконано, але клієнт відповіді не отримає (перевірка ідемпотентності)
    if (r.write && st.lose > 0) { st.lose--; r.rec.lost = true; req.socket.destroy(); return; }
    send(res, 200, { 'Content-Type': r.mime + '; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, r.text);
  }

  /* службові адреси: лише цей компʼютер (або --expose-control), лише своя адреса (Host), без чужих сторінок
     (Origin / Sec-Fetch-Site) → null або {status, error, message} */
  function serviceDenied(req) {
    const deny = (message) => ({ status: 403, error: 'FORBIDDEN', message });
    if (!o.exposeControl && !isLoopback(req.socket.remoteAddress)) {
      return deny('Службові адреси доступні лише з цього компʼютера (дозволити з мережі: --expose-control)');
    }
    const host = req.headers.host;
    if (host !== undefined) {
      const h = hostName(host);
      // імʼя, що не є IP і не localhost, — ознака DNS rebinding (чужий домен, що вказує на цей компʼютер)
      if (!(h === 'localhost' || /\.localhost$/.test(h) || isIP(h) || h === String(o.host).toLowerCase())) return deny('Невідома адреса сервера (Host)');
    }
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== 'http://' + host) return deny('Запит з іншої сторінки (Origin) відхилено');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return deny('Запит з іншого сайту відхилено');
    return null;
  }

  async function handleControl(req, res, url) {
    let cmd = {};
    if (req.method === 'POST') {
      // лише JSON: з чужої сторінки браузер не надішле application/json без preflight (а preflight тут не підтримано)
      if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || ''))) {
        sendJson(res, 415, { ok: false, error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Команди — лише POST з Content-Type: application/json' });
        return;
      }
      const b = await readBody(req);
      try { cmd = b ? JSON.parse(b) : {}; } catch (e) { sendJson(res, 400, { ok: false, error: 'BAD_REQUEST', message: 'Тіло має бути JSON' }); return; }
      if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) { sendJson(res, 400, { ok: false, error: 'BAD_REQUEST', message: 'Тіло має бути JSON-обʼєктом' }); return; }
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      // GET — лише стан: команди з адресного рядка (чи <img src>) не виконуються
      if ([...url.searchParams.keys()].length) {
        sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Команди — лише POST з Content-Type: application/json' }, { Allow: 'POST' });
        return;
      }
    } else {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Лише GET (стан) або POST (команди)' }, { Allow: 'GET, POST' });
      return;
    }
    const out = { ok: true };
    try {
      if (cmd.reset) { reset(cmd.seed); out.reset = true; }
      if (cmd.down !== undefined) st.down = !!cmd.down;
      if (cmd.offline !== undefined) st.offline = !!cmd.offline;
      if (cmd.latency !== undefined) st.latencyMs = Math.max(0, Number(cmd.latency) || 0);
      if (cmd.blockPost !== undefined) st.blockPost = !!cmd.blockPost;
      if (cmd.loseResponses !== undefined) st.lose = Math.max(0, Math.floor(Number(cmd.loseResponses) || 0));
      if (cmd.ref !== undefined) out.ref = refEdit(cmd.ref);
      if (cmd.sync) out.sync = refSync();
      if (cmd.run) out.result = run(String(cmd.run));
    } catch (e) { sendJson(res, 400, { ok: false, error: 'BAD_REQUEST', message: String(e && e.message || e) }); return; }
    // токен і PIN сюди не потрапляють: вони друкуються при старті й повертаються startDevServer()
    Object.assign(out, stats());
    sendJson(res, 200, out);
  }

  async function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }, 'Method Not Allowed'); return; }
    let path;
    try { path = decodeURIComponent(url.pathname); } catch (e) { send(res, 400, { 'Content-Type': 'text/plain' }, 'Bad Request'); return; }
    if (path.indexOf('\0') >= 0) { send(res, 400, { 'Content-Type': 'text/plain' }, 'Bad Request'); return; }
    let file = resolve(o.root, '.' + path);
    if (file !== o.root && !file.startsWith(o.root + sep)) { send(res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden'); return; }
    // файл --persist (токен, PIN, уся таблиця) міг опинитися в корені сайту — не роздаємо
    const secret = (f) => !!persist && (f === persist || f === persist + '.tmp');
    try {
      let s = await stat(file);
      if (s.isDirectory()) { file = join(file, 'index.html'); s = await stat(file); }
      if (secret(file)) throw new Error('persist');
      const buf = await readFile(file);
      const type = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
      send(res, 200, { 'Content-Type': type, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff' }, req.method === 'HEAD' ? undefined : buf);
    } catch (e) {
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Не знайдено: ' + path);
    }
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch (e) { send(res, 400, { 'Content-Type': 'text/plain' }, 'Bad Request'); return; }
    try {
      const p = url.pathname;
      if (SERVICE.includes(p)) {
        const no = serviceDenied(req);
        if (no) { sendJson(res, no.status, { ok: false, error: no.error, message: no.message }); return; }
        if (p !== '/__control' && req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Лише GET' }, { Allow: 'GET' });
          return;
        }
      } else if (st.offline) {
        // «мережі немає»: обриваємо все, крім службових адрес, — і запити сервіс-воркера теж
        if (p === '/exec' || /\/exec\/?$/.test(p)) st.droppedExec++; else st.droppedStatic++;
        req.socket.destroy();
        return;
      }
      if (p === '/exec' || /\/exec\/?$/.test(p)) return await handleExec(req, res, url);
      if (p === '/__control') return await handleControl(req, res, url);
      if (p === '/__sheets') {
        const name = url.searchParams.get('name'), bookName = url.searchParams.get('book');
        if (bookName !== null && bookName !== '' && bookName !== 'main') {
          // ?book=ref — аркуші вигаданого довідника персоналу (лише з --ref)
          if (bookName !== 'ref' || !project.ref) {
            sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: bookName === 'ref' ? 'Довідник персоналу не підключено: запустіть сервер із --ref' : 'Невідома таблиця «' + bookName + '» (є: main' + (project.ref ? ', ref' : '') + ')' });
            return;
          }
          const names = project.ref.book.sheetNames(), rd = refDump(name, url.searchParams.has('values'));
          if (name && !rd) { sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: 'У довіднику немає аркуша «' + name + '»', names }); return; }
          sendJson(res, 200, name ? { ok: true, book: 'ref', sheet: rd } : { ok: true, book: 'ref', names, sheets: rd });
          return;
        }
        const d = sheets(name, url.searchParams.has('values'));
        if (name && !d) { sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: 'Немає аркуша «' + name + '»', names: project.inspect.sheetNames() }); return; }
        sendJson(res, 200, name ? { ok: true, sheet: d } : { ok: true, names: project.inspect.sheetNames(), sheets: d });
        return;
      }
      if (p === '/__mails') { sendJson(res, 200, { ok: true, mails: mails() }); return; }
      if (p === '/__requests') { sendJson(res, 200, { ok: true, requests: st.reqs }); return; }
      st.staticServed++;
      return await handleStatic(req, res, url);
    } catch (e) {
      console.error('dev-server:', e);
      if (!res.headersSent) send(res, 500, { 'Content-Type': 'text/plain' }, 'Internal error');
      else res.destroy();
    }
  });
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(o.port, o.host, () => { server.off('error', fail); ok(); });
  });
  const port = server.address().port;
  const shownHost = o.host === '0.0.0.0' || o.host === '::' ? 'localhost' : o.host === '127.0.0.1' ? 'localhost' : o.host;
  const base = 'http://' + (shownHost.indexOf(':') >= 0 ? '[' + shownHost + ']' : shownHost) + ':' + port + '/';

  let closed = false;
  const api = {
    port, url: base, endpoint: base + 'exec', token: o.token, adminPin: o.adminPin,
    get project() { return project; },
    setup: project.setup, seed: project.seed,
    /* підсумок підключення довідника (числа); після reset() — нового проєкту */
    get staffSync() { return project.staffSync; },
    /* вигаданий довідник персоналу (лише з {ref: true}); після reset() — той самий обʼєкт, довідник — початковий */
    ref: o.ref ? {
      id: REF_DEMO.id, url: REF_DEMO.url,
      state: () => needRef().state(),
      edit: (cmd) => refEdit(cmd),
      sheets: (name, withValues) => J(refDump(name, withValues)),
      sync: () => refSync()
    } : null,
    setDown(v) { st.down = !!v; },
    setOffline(v) { st.offline = !!v; },
    stats,
    loseResponses(n) { st.lose = Math.max(0, Math.floor(Number(n) || 0)); },
    blockPost(v) { st.blockPost = !!v; },
    setLatency(ms) { st.latencyMs = Math.max(0, Number(ms) || 0); },
    reset(opts = {}) { reset(opts.seed); },
    run, sheets: (name, withValues) => J(sheets(name, withValues)), mails, requests: () => J(st.reqs), save: saveNow,
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      try { saveNow(); } catch (e) { console.error('dev-server: не збережено', e.message); }
      return new Promise((ok) => { server.close(() => ok()); for (const s of sockets) s.destroy(); });
    }
  };

  log('FOODLINE · Лінії — локальний емулятор Apps Script');
  log('  Застосунок:     ' + base);
  log('  API (/exec):    ' + api.endpoint);
  log('  Токен доступу:  ' + o.token);
  log('  PIN керівника:  ' + o.adminPin);
  if (project.seed) log('  Демо-дані:      ' + (project.seed.ok ? '' : 'не додано — ') + (project.seed.message || JSON.stringify(project.seed)));
  if (project.ref) {
    const ss = project.staffSync || {};
    log('  Довідник персоналу (ВИГАДАНИЙ, --ref): активних — ' + ss.active + ', з PIN — ' + ss.with_pin + ', на лініях — ' + ss.can_use + ', «Керівництво» — ' + ss.can_admin);
    log('    ' + REF_DEMO.url);
    for (const x of REF_DEMO.people) {
      log('    ' + x.id + '  ' + x.name.padEnd(30) + ' ' + x.position.padEnd(17) + ' PIN ' + (x.pin || '—').padEnd(9) +
        (x.active ? (x.can_use ? ' лінії' : ' без доступу до ліній') + (x.can_admin ? ' + Керівництво' : '') + (x.pin ? '' : ' (без PIN)') : ' звільнений — увійти не може'));
    }
  }
  if (persist) log('  Таблиця у файлі: ' + persist + (saved ? ' (завантажено)' : ' (нова)'));
  if (o.host === '0.0.0.0' || o.host === '::') log('  Слухає всі мережеві інтерфейси (порт ' + port + ')');
  log('  Службові адреси' + (o.exposeControl ? ' (УВАГА: доступні з мережі — --expose-control)' : ' (лише з цього компʼютера)') +
    ': POST /__control {down|offline|blockPost|latency|loseResponses|reset|run' + (o.ref ? '|ref|sync' : '') + '} · GET /__sheets' +
    (o.ref ? '[?book=ref]' : '') + ' · /__mails · /__requests');
  return api;
}

/* ------------------------------ командний рядок ------------------------------ */
function parseArgs(argv) {
  const o = {};
  const val = (i, name) => { if (i >= argv.length || /^--/.test(argv[i])) throw new Error('Для ' + name + ' потрібне значення'); return argv[i]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const k = eq > 0 ? a.slice(0, eq) : a;
    const inline = eq > 0 ? a.slice(eq + 1) : undefined;
    const next = () => (inline !== undefined ? inline : val(++i, k));
    switch (k) {
      case '--port': case '-p': o.port = Number(next()); break;
      case '--host': o.host = next(); break;
      case '--seed': o.seed = true; break;
      case '--ref': o.ref = true; break;
      case '--token': o.token = next(); break;
      case '--admin-pin': case '--pin': o.adminPin = next(); break;
      case '--latency': o.latencyMs = Number(next()); break;
      case '--persist': o.persistFile = next(); break;
      case '--verbose': case '-v': o.verbose = true; break;
      case '--expose-control': o.exposeControl = true; break;
      case '--quiet': case '-q': o.quiet = true; break;
      case '--help': case '-h': o.help = true; break;
      default: throw new Error('Невідомий параметр: ' + a);
    }
  }
  if (o.port !== undefined && !(o.port >= 0 && o.port < 65536)) throw new Error('Невірний порт');
  return o;
}
const HELP = `Локальний емулятор FOODLINE · Лінії (статичні файли + Apps Script /exec над таблицею в памʼяті)

  node tools/dev-server.mjs [параметри]
    --port N          порт (типово 8787; 0 — будь-який вільний)
    --host H          адреса (типово 127.0.0.1; 0.0.0.0 — доступ з мережі)
    --seed            заповнити демо-даними (seedDemoData)
    --ref             підключити вигаданий довідник персоналу (12 вигаданих людей, ролі, PIN — друкуються в консолі);
                      правки довідника — POST /__control {"ref":{…}}, синхронізація — {"sync":true}
    --token T         токен доступу (типово dev-token)
    --admin-pin P     PIN керівника (типово 1234)
    --latency MS      затримка відповіді /exec, мс
    --persist FILE    зберігати таблицю у JSON-файлі між запусками
    --verbose         друкувати запити й журнал сервера
    --expose-control  службові адреси /__* доступні з мережі (типово — лише з цього компʼютера)
    --quiet           без повідомлень`;

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message + '\n\n' + HELP); process.exit(2); }
  if (args.help) { console.log(HELP); process.exit(0); }
  startDevServer(args).then((srv) => {
    const stop = () => { srv.close().then(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }, (e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
}
