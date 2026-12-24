/* Датчики ліній (v1.3): контролер → ingest, автоматичні «Працює / Простій», випуск по годинах, мікрозупинки,
   показник лічильника за добу, причина простою (event_reason), ключ контролера.
   Перша частина — ядро над MemoryStore; друга — справжній Server.gs над емулятором Apps Script (HTTP, блокування). */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import LinesCore from './load-core.mjs';
import { loadGasProject } from '../tools/gas-mock.mjs';

const { MemoryStore, createApp, norm, SCHEMA, ACTIONS, LABELS, DEFAULT_SETTINGS, TABLES } = LinesCore;
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const ms = (v) => new Date(v).getTime();
const iso = (v) => new Date(v).toISOString();
const SECRET = 'секрет-хоста-лише-для-тестів-датчиків-0123456789';
const KEY_RE = /^[A-Za-z0-9]{32}$/;

/* ------------------------------------------------------------------ фікстури ядра */

function fixture(nowIso = '2026-09-15T06:00:00Z') {
  const store = new MemoryStore();
  let clock = ms(nowIso), seq = 0;
  const app = createApp(store, { now: () => new Date(clock), uuid: () => 'gen' + (++seq), secret: SECRET });
  const ADMIN = { admin: true, device: 'Тест' };
  const f = {
    store, app,
    get t() { return clock; },
    setNow(v) { clock = ms(v); },
    tick(sec) { clock += sec * 1000; },
    call: (action, params = {}, ctx = { device: 'Планшет' }) => app.handle({ action, ...params }, ctx),
    admin: (action, params = {}) => app.handle({ action, ...params }, ADMIN),
    ok(r) { assert.equal(r.ok, true, 'очікувався ok: ' + JSON.stringify(r).slice(0, 500)); return r; },
    fail(r, code) { assert.equal(r.ok, false, 'очікувалась помилка: ' + JSON.stringify(r).slice(0, 300)); if (code) assert.equal(r.error, code); return r; },
    save(table, row) { return f.ok(f.admin('save', { table, row })).row; },
    ev(state, extra = {}) { return f.ok(f.call('event', { line_id: 'L1', state, ts: iso(clock), ...extra })).event; },
    rows(table) { return store.all(table).map((r) => norm(table, r)); },
    row(table, id) { return f.rows(table).find((r) => r.id === id); },
    events(line = 'L1') { return f.rows('events').filter((e) => e.line_id === line).sort((a, b) => a.ts - b.ts || a.created - b.created); },
    sensor(id = 'S1') { return f.row('sensors', id); },
    line(id = 'L1') { return f.row('lines', id); }
  };
  return f;
}

/* імітація контролера: наростаючі лічильники каналів, як у прошивці (docs/sensors.md) */
function controller(f, key, id = 'A5', channels = 8) {
  const blank = () => ({ n: 0, last: null, first: null, gaps: 0, gap_s: 0, blk: 0 });
  const c = {
    id, key, boot: 1001, seq: 0, ch: Array.from({ length: channels }, blank),
    /* count імпульсів на вході i: перший — over секунд тому, останній — ago секунд тому (типово щойно) */
    pulse(i, count, over = 0, ago = 0) {
      const x = c.ch[i - 1];
      x.n += count; x.last = f.t - ago * 1000;
      if (x.first === null) x.first = f.t - over * 1000;
      return c;
    },
    gap(i, sec) { const x = c.ch[i - 1]; x.gaps += 1; x.gap_s += sec; return c; },
    block(i, sec) { c.ch[i - 1].blk = sec; return c; },
    reboot() { c.boot += 1; c.seq = 0; c.ch = Array.from({ length: channels }, blank); return c; },
    arrays() {
      const ago = (v) => (v === null ? -1 : Math.round((f.t - v) / 1000));
      return c.ch.map((x) => [x.n, ago(x.last), ago(x.first), x.gaps, x.gap_s, x.blk]);
    },
    request(extra = {}) { return { dev: c.id, key: c.key, v: 1, boot: c.boot, seq: ++c.seq, up: 100, rssi: -60, fw: 'test 1.0', ch: c.arrays(), ...extra }; },
    post(extra = {}) {
      const r = f.call('ingest', c.request(extra));
      if (r.ok && !r.dup && !r.failed) c.ch.forEach((x) => { x.first = null; });
      return r;
    }
  };
  return c;
}

/* лінії L1 / L2, контролер A5 з ключем, датчик S1 (вхід 1 → L1) */
function plant(nowIso, sensor = {}) {
  const f = fixture(nowIso);
  f.save('lines', { id: 'L1', name: 'Лінія 1', sort: 10 });
  f.save('lines', { id: 'L2', name: 'Лінія 2', sort: 20 });
  f.save('devices', { id: 'A5', name: 'Шафа · A5' });
  f.key = f.ok(f.admin('device_key', { id: 'A5' })).key;
  f.save('sensors', { id: 'S1', device_id: 'A5', channel: 1, line_id: 'L1', name: 'Вихід лінії 1', ...sensor });
  f.ctl = controller(f, f.key);
  return f;
}
/* лінія «Працює» (ручний запуск) і перше повідомлення контролера — початок відліку датчика */
function running(nowIso, sensor) {
  const f = plant(nowIso, sensor);
  f.ev('run', { operator: 'Олена' });
  f.ok(f.ctl.post());
  return f;
}

/* ================================================================== ядро */

describe('датчики: схема, налаштування, дії', () => {
  test('таблиці «Контролери», «Датчики», «Випуск»; нові стовпці подій; дії й типові пороги', () => {
    for (const t of ['devices', 'sensors', 'output']) assert.ok(TABLES.includes(t), t);
    assert.equal(SCHEMA.devices.sheet, 'Контролери');
    assert.equal(SCHEMA.sensors.sheet, 'Датчики');
    assert.equal(SCHEMA.output.sheet, 'Випуск');
    const kh = SCHEMA.devices.cols.find((c) => c.k === 'key_hash');
    assert.equal(kh.service && kh.secret, true, 'хеш ключа — службовий і секретний стовпець');
    assert.ok(!SCHEMA.devices.cols.some((c) => c.k === 'key'), 'самого ключа в таблиці немає');
    const ev = SCHEMA.events.cols.map((c) => c.k);
    assert.ok(ev.includes('reason_by') && ev.includes('reason_auth'));
    assert.equal(LABELS.auth.sensor, 'Датчик');
    assert.deepEqual(ACTIONS.ingest, { write: true, device: true, solo: true });
    assert.deepEqual(ACTIONS.event_reason, { write: true });
    assert.deepEqual(ACTIONS.device_key, { admin: true, write: true, solo: true });
    assert.equal(DEFAULT_SETTINGS.sensor_stop_sec, 120);
    assert.equal(DEFAULT_SETTINGS.sensor_start_count, 3);
    assert.equal(DEFAULT_SETTINGS.sensor_offline_min, 12);
    assert.equal(DEFAULT_SETTINGS.sensor_block_sec, 30);
    assert.equal(DEFAULT_SETTINGS.sensor_tail_sec, 90);
    assert.equal(DEFAULT_SETTINGS.sensor_resume_sec, 20);
    assert.equal(DEFAULT_SETTINGS.sensor_confirm_sec, 180);
    const ig = SCHEMA.sensors.cols.find((c) => c.k === 'ignored');
    assert.equal(ig && ig.service, true, '«Не враховано імпульсів» — службовий стовпець');
  });
});

describe('датчики: ключ контролера', () => {
  test('device_key — лише керівник; ключ видно один раз, у сховищі — тільки хеш; новий ключ скасовує попередній', () => {
    const f = plant();
    assert.match(f.key, KEY_RE);
    f.fail(f.call('device_key', { id: 'A5' }), 'ADMIN_REQUIRED');
    f.fail(f.admin('device_key', { id: 'нема' }), 'NOT_FOUND');
    const raw = JSON.stringify(f.store.toJSON());
    assert.ok(!raw.includes(f.key), 'ключа немає в жодній таблиці');
    const d = f.row('devices', 'A5');
    assert.match(d.key_hash, /^[0-9a-f]{64}$/);
    assert.equal(d.key_hash, LinesCore.hmac(SECRET, 'dev|A5|' + f.key));
    assert.equal(iso(d.key_set), iso(f.t));
    // клієнтам хеш не віддається: керівнику — has_key, планшетам контролери не потрібні взагалі
    const adminBoot = f.ok(f.admin('bootstrap'));
    assert.equal(adminBoot.devices.length, 1);
    assert.equal(adminBoot.devices[0].has_key, true);
    assert.ok(!('key_hash' in adminBoot.devices[0]));
    assert.ok(!JSON.stringify(adminBoot).includes(d.key_hash));
    assert.equal(adminBoot.sensor_rows.length, 1);
    const tablet = f.ok(f.call('bootstrap'));
    assert.equal(tablet.devices, undefined);
    assert.equal(tablet.sensor_rows, undefined);
    assert.ok(!('key_hash' in f.ok(f.admin('save', { table: 'devices', row: { id: 'A5', place: 'Цех 2' } })).row));
    // хеш через save не підмінити
    f.admin('save', { table: 'devices', row: { id: 'A5', key_hash: 'x'.repeat(64) } });
    assert.equal(f.row('devices', 'A5').key_hash, d.key_hash);
    f.ok(f.ctl.post());
    const key2 = f.ok(f.admin('device_key', { id: 'A5' })).key;
    assert.notEqual(key2, f.key);
    f.fail(f.ctl.post(), 'BAD_DEVICE');
    f.ctl.key = key2;
    f.ok(f.ctl.post());
    // пакетом ключ не видається й дані контролера не приймаються
    const b = f.ok(f.admin('batch', { ops: [{ op_id: 1, action: 'device_key', id: 'A5' }, { op_id: 2, action: 'ingest', ...f.ctl.request() }] }));
    assert.deepEqual(b.results.map((x) => x.ok), [false, false]);
  });

  test('ingest: невідомий / вимкнений контролер, без ключа, чужий ключ — одна відповідь BAD_DEVICE; без boot / seq / каналів — BAD_REQUEST', () => {
    const f = plant();
    const good = () => f.ctl.request();
    f.fail(f.call('ingest', { ...good(), key: f.key.slice(0, -1) + (f.key.endsWith('A') ? 'B' : 'A') }), 'BAD_DEVICE');
    f.fail(f.call('ingest', { ...good(), key: '' }), 'BAD_DEVICE');
    f.fail(f.call('ingest', { ...good(), dev: 'A6' }), 'BAD_DEVICE');
    f.fail(f.call('ingest', { ...good(), dev: '' }), 'BAD_DEVICE');
    f.save('devices', { id: 'B1', name: 'Без ключа' });
    f.fail(f.call('ingest', { ...good(), dev: 'B1' }), 'BAD_DEVICE');
    f.fail(f.call('ingest', { ...good(), dev: 'B1', key: '' }), 'BAD_DEVICE');
    const msgs = new Set([f.call('ingest', { ...good(), dev: 'A6' }).message, f.call('ingest', { ...good(), key: 'x' }).message]);
    assert.equal(msgs.size, 1, 'за відповіддю не видно, чи існує контролер');
    f.fail(f.call('ingest', { ...good(), boot: '' }), 'BAD_REQUEST');
    f.fail(f.call('ingest', { ...good(), seq: undefined }), 'BAD_REQUEST');
    f.fail(f.call('ingest', { ...good(), ch: undefined }), 'BAD_REQUEST');
    f.fail(f.call('ingest', { ...good(), ch: [] }), 'BAD_REQUEST');
    f.fail(f.call('ingest', { ...good(), ch: [['x']] }), 'BAD_REQUEST');
    f.fail(f.call('ingest', { ...good(), ch: Array.from({ length: 17 }, () => [0]) }), 'BAD_REQUEST');
    assert.equal(f.row('devices', 'A5').seen, null, 'жоден із цих запитів нічого не записав');
    f.ok(f.admin('remove', { table: 'devices', id: 'A5' }));
    f.fail(f.ctl.post(), 'BAD_DEVICE');
  });
});

describe('датчики: лічильники', () => {
  test('перші дані — лише початок відліку; далі — приріст; повтор і запізніле повідомлення не враховуються двічі', () => {
    const f = plant();
    f.ev('run');                                            // лінія працює: імпульси одразу йдуть у випуск
    f.ctl.pulse(1, 500, 300);
    const r0 = f.ok(f.ctl.post());
    assert.equal(r0.dev, 'A5');
    assert.equal(r0.t, Math.floor(f.t / 1000));
    assert.equal(r0.events, 0);
    let s = f.sensor();
    assert.equal(s.total, 0, 'накопичене контролером до підключення у випуск не йде');
    assert.equal(s.raw, 500);
    assert.equal(iso(s.seen), iso(f.t));
    const d = f.row('devices', 'A5');
    assert.equal(iso(d.seen), iso(f.t));
    assert.equal(d.boot, '1001'); assert.equal(d.seq, 1); assert.equal(d.fw, 'test 1.0'); assert.equal(d.rssi, -60); assert.equal(d.up, 100);
    f.tick(60); f.ctl.pulse(1, 40, 50);
    f.ok(f.ctl.post());
    s = f.sensor();
    assert.equal(s.total, 40); assert.equal(s.raw, 540); assert.equal(s.h_pulses, 40); assert.equal(s.day_qty, 40);
    assert.equal(iso(s.last_pulse), iso(f.t));
    // повтор того самого повідомлення і старіше повідомлення (менший seq)
    const again = f.call('ingest', { ...f.ctl.request(), seq: f.ctl.seq - 1 });
    assert.equal(again.ok, true); assert.equal(again.dup, true);
    const stale = f.call('ingest', { ...f.ctl.request(), seq: 1, ch: [[9999, 0, 0]] });
    assert.equal(stale.dup, true);
    assert.equal(f.sensor().total, 40);
    // лічильник зменшився без перезапуску — приросту немає, відлік від нового значення
    f.tick(60);
    f.ok(f.call('ingest', f.ctl.request({ ch: [[100, 5, 20]] })));
    assert.equal(f.sensor().total, 40); assert.equal(f.sensor().raw, 100);
    // перезапуск контролера: усе від запуску — нове
    f.tick(60); f.ctl.reboot().pulse(1, 25, 30);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().total, 65); assert.equal(f.sensor().raw, 25);
    assert.equal(f.row('devices', 'A5').boot, '1002');
    // запізніле повідомлення ПОПЕРЕДНЬОГО запуску (прийшло вже після перезапуску) — не «новий запуск», а повтор
    f.tick(20);
    const late = f.ok(f.call('ingest', { dev: 'A5', key: f.key, boot: 1001, seq: 500, ch: [[9000, 0, 30]] }));
    assert.equal(late.dup, true);
    assert.equal(f.sensor().total, 65); assert.equal(f.sensor().raw, 25);
    assert.equal(f.row('devices', 'A5').boot, '1002');
    f.tick(40); f.ctl.pulse(1, 5, 10);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().total, 70, 'чинний запуск рахується далі без подвоєння');
    // версію прошивки й сигнал можна не надсилати щоразу — лишаються попередні; uptime оновлюється
    f.tick(60);
    f.ok(f.call('ingest', { dev: 'A5', key: f.key, boot: f.ctl.boot, seq: ++f.ctl.seq, up: 777, ch: f.ctl.arrays() }));
    const d2 = f.row('devices', 'A5');
    assert.equal(d2.fw, 'test 1.0'); assert.equal(d2.rssi, -60); assert.equal(d2.up, 777); assert.equal(d2.boot_prev, '1001');
    // неймовірний приріст — збій лічильника, не продукція
    f.tick(60);
    f.ok(f.call('ingest', f.ctl.request({ ch: [[5000000, 0, 10]] })));
    assert.equal(f.sensor().total, 70);
  });

  test('стислий запис каналів c = «n.idle.first.gaps.gap_s.blk_…» рівнозначний масиву; відповідь несе пороги мікропауз', () => {
    const f = running(undefined, { micro_sec: 8 });
    f.save('sensors', { id: 'S2', device_id: 'A5', channel: 3, line_id: 'L2', name: 'Вихід лінії 2' });
    f.tick(60);
    const r = f.ok(f.call('ingest', { dev: 'A5', key: f.key, boot: '1001', seq: '7', c: '30.2.50.0.0.0_0.-1.-1_12.4.40' }));
    assert.deepEqual(r.mg, [8, 0, 0]);
    assert.equal(f.sensor('S1').total, 30);
    assert.equal(f.sensor('S2').total, 0, 'для другого датчика це перші дані');
    assert.equal(f.sensor('S2').raw, 12);
    assert.equal(iso(f.sensor('S1').last_pulse), iso(f.t - 2000));
    f.fail(f.call('ingest', { dev: 'A5', key: f.key, boot: '1001', seq: 8, c: 'abc' }), 'BAD_REQUEST');
    f.fail(f.call('ingest', { dev: 'A5', key: f.key, boot: '1001', seq: 8, c: Array(18).join('1_') + '1' }), 'BAD_REQUEST');
  });

  test('одиниць на імпульс: кількість = імпульси × коефіцієнт', () => {
    const f = running(undefined, { factor: 12, unit_label: 'шт' });
    f.tick(60); f.ctl.pulse(1, 10, 40);
    f.ok(f.ctl.post());
    const s = f.sensor();
    assert.equal(s.h_pulses, 10); assert.equal(s.h_qty, 120); assert.equal(s.day_qty, 120);
    assert.equal(s.rate, 120, '120 одиниць за хвилину між повідомленнями');
    assert.equal(f.ok(f.call('bootstrap')).sensors.L1.today, 120);
  });
});

describe('датчики: стан лінії', () => {
  test('«Працює» → продукції немає довше порога → «Простій» з часом останнього імпульсу; оператор і мотогодини — як у ручної події', () => {
    const f = running();
    const t0 = f.t;
    f.tick(60); f.ctl.pulse(1, 30, 50);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    const lastPulse = f.t;
    f.tick(60);
    assert.equal(f.ok(f.ctl.post()).events, 0, '60 с без продукції — ще не простій');
    assert.equal(f.line().cur_state, 'run');
    f.tick(60);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const evs = f.events();
    assert.equal(evs.length, 2);
    const stop = evs[1];
    assert.equal(stop.state, 'stop');
    assert.equal(iso(stop.ts), iso(lastPulse), 'простій почався з останнього імпульсу, а не з моменту виявлення');
    assert.equal(stop.auth, 'sensor');
    assert.equal(stop.reason, '');
    assert.equal(stop.prev_state, 'run');
    assert.equal(stop.operator, 'Олена', 'на лінії той самий оператор');
    assert.equal(stop.staff_id, '');
    assert.match(stop.device, /^Датчик · Шафа · A5 · вхід 1$/);
    assert.ok(Math.abs(stop.cum_h - (lastPulse - t0) / HOUR) < 1e-4, 'мотогодини — до останнього імпульсу');
    const l = f.line();
    assert.equal(l.cur_state, 'stop'); assert.equal(iso(l.cur_since), iso(lastPulse)); assert.equal(l.cur_event, stop.id);
    // далі тихо — нових подій немає
    f.tick(300);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.events().length, 2);
  });

  test('«Працює» вручну, а продукції не було зовсім → «Простій» від початку «Працює»', () => {
    const f = running();
    const t0 = f.t;
    f.tick(130);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const stop = f.events()[1];
    assert.equal(stop.state, 'stop'); assert.equal(iso(stop.ts), iso(t0)); assert.equal(stop.cum_h, 0);
    // причину такого простою датчик називає сам — людину про неї не питають
    assert.equal(stop.reason, 'Немає продукції після запуску'); assert.equal(stop.reason_by, 'Датчик'); assert.equal(stop.reason_auth, 'sensor');
    const st = f.ok(f.call('bootstrap')).status.L1;
    assert.equal(st.state, 'stop'); assert.equal(st.need_reason, false); assert.equal(st.auth, 'sensor');
    // людина все ж фіксує «Простій» зі своєю причиною — це вже новий запис, причина датчика не затирається
    f.tick(30);
    f.ev('stop', { reason: 'Перерва', operator: 'Олена' });
    const evs = f.events();
    assert.equal(evs.length, 3);
    assert.equal(evs[1].reason, 'Немає продукції після запуску'); assert.equal(evs[2].reason, 'Перерва'); assert.equal(evs[2].auth, 'unknown');
  });

  test('«Простій» → пішли імпульси → «Працює» з часом першого імпульсу; одного-двох імпульсів замало', () => {
    const f = running();
    f.tick(60); f.ev('stop', { reason: 'Перерва', operator: 'Олена' });
    f.tick(150); f.ctl.pulse(1, 2, 5);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 2);
    assert.equal(f.ok(f.call('bootstrap')).sensors.L1.pending, true);
    assert.equal(f.sensor().h_pulses || 0, 0, 'непідтверджені імпульси у випуск не йдуть');
    // потік не підтвердився: тиша довше порога — відлік скидається, імпульси лишаються «не врахованими»
    f.tick(60); f.ok(f.ctl.post());
    f.tick(60); f.ok(f.ctl.post());
    assert.equal(f.sensor().pend, 0);
    assert.equal(f.sensor().ignored, 2); assert.equal(f.sensor().total, 2); assert.equal(f.sensor().h_pulses || 0, 0);
    assert.equal(f.line().cur_state, 'stop');
    // справжній запуск
    f.tick(600); f.ctl.pulse(1, 3, 20);
    const first = f.t - 20000;
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const run = f.events().at(-1);
    assert.equal(run.state, 'run'); assert.equal(run.auth, 'sensor'); assert.equal(iso(run.ts), iso(first));
    assert.equal(run.prev_state, 'stop'); assert.equal(run.flag, '', 'це не запуск зміни — чек-лист не потрібен');
    assert.equal(run.starts, 1);
    assert.equal(f.sensor().pend, 0);
    assert.equal(f.sensor().h_pulses, 3, 'імпульси, що підтвердили запуск, — у випуску');
    assert.equal(f.line().cur_state, 'run');
  });

  test('після простою мало кількох імпульсів — потік має тривати (sensor_resume_sec): вироби, які хтось пересунув рукою, лінію не запускають', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    f.tick(130);
    assert.equal(f.ok(f.ctl.post()).events, 1);              // простій від датчика
    // оператор звільнив затор і пересунув повз датчик 4 пляшки за 6 секунд
    f.tick(200); f.ctl.pulse(1, 4, 6);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 4);
    f.tick(60); f.ok(f.ctl.post());
    f.tick(60); f.ok(f.ctl.post());
    assert.equal(f.line().cur_state, 'stop'); assert.equal(f.sensor().pend, 0); assert.equal(f.sensor().ignored, 4);
    assert.equal(f.events().length, 2, 'простій не розірвано коротким «запуском»');
    // справжнє відновлення: потік триває
    f.tick(60); f.ctl.pulse(1, 2, 4);
    const first = f.t - 4000;
    assert.equal(f.ok(f.ctl.post()).events, 0, 'перші секунди потоку');
    f.tick(30); f.ctl.pulse(1, 15, 28);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    assert.equal(iso(f.events().at(-1).ts), iso(first), '«Працює» — з першого виробу, а не з моменту підтвердження');
    assert.equal(f.sensor().h_pulses, 30 + 17);
    // поріг можна змінити в налаштуваннях: 0 — досить самої кількості імпульсів
    const g = running();
    g.ok(g.admin('settings_save', { values: { sensor_resume_sec: 0 } }));
    g.tick(130); g.ok(g.ctl.post());
    g.tick(100); g.ctl.pulse(1, 3, 2);
    assert.equal(g.ok(g.ctl.post()).events, 1);
  });

  test('власний поріг датчика (stop_sec / start_count) і загальні налаштування', () => {
    const f = running(undefined, { stop_sec: 30, start_count: 6 });
    f.tick(40);
    assert.equal(f.ok(f.ctl.post()).events, 1, 'поріг датчика 30 с');
    f.tick(60); f.ctl.pulse(1, 5, 10);
    assert.equal(f.ok(f.ctl.post()).events, 0, '5 імпульсів із 6');
    f.tick(10); f.ctl.pulse(1, 1, 0);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const g = running();
    g.ok(g.admin('settings_save', { values: { sensor_stop_sec: 300 } }));
    g.tick(200);
    assert.equal(g.ok(g.ctl.post()).events, 0);
    g.tick(110);
    assert.equal(g.ok(g.ctl.post()).events, 1);
  });

  test('з «Не працює»: лише тривалий потік (≥ 10 імпульсів і ≥ 180 с) → «Працює» з позначкою «Запуск без чек-листа»', () => {
    const f = plant();
    f.ok(f.ctl.post());
    assert.equal(f.line().cur_state, 'off');
    f.tick(60); f.ctl.pulse(1, 12, 30);
    const first = f.t - 30000;
    assert.equal(f.ok(f.ctl.post()).events, 0, '12 імпульсів, але лише 30 с потоку');
    assert.equal(f.sensor().pend, 12);
    f.tick(60); f.ctl.pulse(1, 20, 55);
    assert.equal(f.ok(f.ctl.post()).events, 0, '90 с потоку');
    f.tick(60); f.ctl.pulse(1, 20, 55);
    assert.equal(f.ok(f.ctl.post()).events, 0, '150 с потоку');
    assert.equal(f.sensor().h_pulses || 0, 0, 'до підтвердження запуску у випуск нічого не йде');
    f.tick(60); f.ctl.pulse(1, 20, 55);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const run = f.events()[0];
    assert.equal(run.state, 'run'); assert.equal(run.auth, 'sensor'); assert.equal(iso(run.ts), iso(first));
    assert.equal(run.prev_state, 'off'); assert.equal(run.flag, 'no_checklist'); assert.equal(run.starts, 1);
    assert.equal(run.operator, '');
    assert.equal(f.sensor().h_pulses, 72, 'після підтвердження — усі вироби від першого');
    assert.equal(f.sensor().ignored || 0, 0);
    const st = f.ok(f.call('bootstrap')).status.L1;
    assert.equal(st.state, 'run'); assert.equal(st.start_uncovered, true);
    // поріг — у налаштуваннях
    const g = plant();
    g.ok(g.admin('settings_save', { values: { sensor_confirm_sec: 60 } }));
    g.ok(g.ctl.post());
    g.tick(60); g.ctl.pulse(1, 12, 30);
    assert.equal(g.ok(g.ctl.post()).events, 0);
    g.tick(45); g.ctl.pulse(1, 9, 40);
    assert.equal(g.ok(g.ctl.post()).events, 1);
  });

  test('з «Налаштування»: пробні вироби лінію не запускають і у випуск не йдуть; тривалий потік — запускає', () => {
    const f = plant();
    f.ev('setup');
    f.ok(f.ctl.post());
    f.tick(200); f.ctl.pulse(1, 6, 20);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 6);
    f.tick(60); f.ok(f.ctl.post());
    f.tick(60); f.ok(f.ctl.post());
    assert.equal(f.sensor().pend, 0, 'пробні вироби забуто після тиші');
    assert.equal(f.sensor().ignored, 6); assert.equal(f.sensor().h_pulses || 0, 0); assert.equal(f.sensor().day_qty || 0, 0);
    assert.equal(f.line().cur_state, 'setup');
    for (let i = 0; i < 3; i++) {
      f.tick(60); f.ctl.pulse(1, 8, 50);
      assert.equal(f.ok(f.ctl.post()).events, 0, 'потік ще не 180 с');
    }
    f.tick(60); f.ctl.pulse(1, 8, 50);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    assert.equal(f.line().cur_state, 'run');
    assert.equal(f.sensor().h_pulses, 32);
  });

  test('миття: шланг і руки перед датчиком — ні запуску, ні випуску', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 40, 55);
    f.ok(f.ctl.post());
    f.tick(10); f.ev('clean', { operator: 'Олена' });
    for (let i = 0; i < 6; i++) {                               // 6 хвилин миття: щохвилини кілька перекриттів променя, з паузами
      f.tick(150); f.ctl.pulse(1, 7, 40);
      assert.equal(f.ok(f.ctl.post()).events, 0);
      f.tick(130); f.ok(f.ctl.post());
    }
    assert.equal(f.line().cur_state, 'clean');
    assert.equal(f.events().length, 2);
    assert.equal(f.sensor().h_pulses + (f.rows('output').reduce((a, r) => a + r.pulses, 0)), 40, 'у випуску — лише справжня продукція');
    assert.equal(f.sensor().ignored, 42); assert.equal(f.sensor().total, 82);
  });

  test('імпульси, що сталися до ручного «Простою», запуску не підтверджують; після нього — підтверджують', () => {
    const f = running();
    f.tick(30); f.ctl.pulse(1, 10, 20);
    f.tick(10); f.ev('stop', { reason: 'Перерва' });
    f.tick(20);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 0);
    assert.equal(f.sensor().total, 10, 'у випуск імпульси потрапили');
    assert.equal(f.line().cur_state, 'stop');
    assert.equal(f.sensor().h_pulses, 10);
    f.tick(120); f.ctl.pulse(1, 4, 25);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    assert.equal(f.line().cur_state, 'run');
  });

  test('стан змінили вручну, поки потік ще не підтверджено, — відлік потоку починається заново', () => {
    const f = running();
    f.tick(10); f.ev('stop', { reason: 'Перерва' });
    f.tick(100); f.ctl.pulse(1, 2, 5);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().pend, 2);
    f.tick(10); f.ev('setup');
    f.tick(20);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().pend, 0, 'імпульси до «Налаштування» не рахуються');
    assert.equal(f.sensor().ignored, 2);
    f.tick(100); f.ctl.pulse(1, 2, 5);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().pend, 2);
    assert.equal(f.line().cur_state, 'setup');
  });

  test('людина натиснула «Простій», а з транспортера ще сходять вироби: «хвіст» (sensor_tail_sec) лінію не запускає, але у випуск іде', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 40, 55);
    f.ok(f.ctl.post());
    f.tick(5); f.ev('stop', { reason: 'Немає сировини / тари', operator: 'Олена' });
    const pressed = f.t;
    f.tick(55); f.ctl.pulse(1, 9, 50, 12);             // 9 виробів: з 5-ї по 43-тю секунду після натискання
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 0);
    assert.equal(f.sensor().total, 49); assert.equal(f.sensor().h_pulses, 49, 'у випуск вони потрапили');
    assert.equal(f.sensor().ignored || 0, 0);
    f.tick(300);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    const l = f.line();
    assert.equal(l.cur_state, 'stop'); assert.equal(iso(l.cur_since), iso(pressed));
    assert.deepEqual(f.events().map((e) => e.state), ['run', 'stop'], 'жодних зайвих «Працює» / «Простій»');
    // справжнє відновлення — пізніше: рахується
    f.tick(60); f.ctl.pulse(1, 6, 30);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    assert.equal(f.line().cur_state, 'run');
  });

  test('лінія відновилася невдовзі після ручного «Простою» — запуск фіксується, щойно потік триває довше «хвоста»', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 40, 55);
    f.ok(f.ctl.post());
    f.tick(5); f.ev('stop', { reason: 'Перерва' });
    const pressed = f.t;
    f.tick(50); f.ctl.pulse(1, 8, 20);                 // пішла знову через 30 с
    assert.equal(f.ok(f.ctl.post()).events, 0, 'перші півтори хвилини після натискання — ще не доказ');
    f.tick(60); f.ctl.pulse(1, 30, 58);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const run = f.events().at(-1);
    assert.equal(run.state, 'run');
    assert.ok(run.ts.getTime() > pressed && run.ts.getTime() <= pressed + 60e3, 'початок роботи — у межах хвилини після натискання');
    assert.equal(f.sensor().h_pulses, 78, 'усі вироби — у випуску');
  });

  test('«хвіст» буває лише після ручної зміни стану: після простою, який зафіксував сам датчик, вироби рахуються одразу', () => {
    const f = running();
    f.ok(f.admin('settings_save', { values: { sensor_tail_sec: 600 } }));
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    f.tick(130);
    assert.equal(f.ok(f.ctl.post()).events, 1);              // простій від датчика (почався 130 с тому)
    f.tick(40); f.ctl.pulse(1, 6, 30);
    assert.equal(f.ok(f.ctl.post()).events, 1, 'після простою датчика «хвоста» немає');
    assert.equal(f.line().cur_state, 'run');
    // а після ручного «Простою» з тим самим налаштуванням 600 с — вироби через 5 хв ще «хвіст»
    f.tick(30); f.ctl.pulse(1, 10, 20); f.ok(f.ctl.post());
    f.tick(5); f.ev('stop', { reason: 'Перерва' });
    f.tick(300); f.ctl.pulse(1, 8, 40);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 0); assert.equal(f.line().cur_state, 'stop');
    assert.equal(f.sensor().h_pulses, 30 + 6 + 10 + 8);
  });

  test('людина натиснула «Працює», поки датчик ще чекав підтвердження: вироби перед натисканням — теж у випуску', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    f.tick(130); f.ok(f.ctl.post());                          // простій від датчика
    f.tick(100); f.ctl.pulse(1, 2, 5);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 2); assert.equal(f.sensor().h_pulses, 30);
    f.tick(5); f.ev('run', { operator: 'Олена' });
    f.tick(55); f.ctl.pulse(1, 35, 50);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.equal(f.sensor().pend, 0); assert.equal(f.sensor().h_pulses, 67); assert.equal(f.sensor().ignored || 0, 0);
  });

  test('пауза, довша за поріг, закінчилася ще до повідомлення (вмістилася між повідомленнями) — простій і відновлення записуються заднім числом', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    const lastBefore = f.t;
    f.tick(110);
    assert.equal(f.ok(f.ctl.post()).events, 0, '110 с тиші — ще не простій');
    // через 40 с лінія пішла знову: пауза 150 с не потрапила на жодну перевірку
    f.tick(100); f.ctl.pulse(1, 25, 60).gap(1, 150);
    const first = f.t - 60000;
    assert.equal(f.ok(f.ctl.post()).events, 2);
    const evs = f.events();
    assert.deepEqual(evs.map((e) => e.state), ['run', 'stop', 'run']);
    assert.equal(iso(evs[1].ts), iso(lastBefore)); assert.equal(evs[1].auth, 'sensor'); assert.equal(evs[1].reason, '');
    assert.match(evs[1].note, /після завершення паузи/);
    assert.equal(iso(evs[2].ts), iso(first)); assert.equal(evs[2].auth, 'sensor');
    assert.equal(f.line().cur_state, 'run');
    assert.equal(f.sensor().h_pulses, 55);
    assert.equal(f.sensor().h_gaps || 0, 0, 'пауза, що стала простоєм, — не мікрозупинка');
    assert.equal(f.ok(f.call('bootstrap')).status.L1.need_reason, false, 'лінія працює — про причину минулого простою не питаємо');
  });

  test('контролер був не на звʼязку, а лінія в цей час стояла: простій — від останнього виробу, запуск — коли потік підтвердиться', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    const lastBefore = f.t;
    f.tick(1500); f.ctl.pulse(1, 1, 5);                        // 25 хв без повідомлень; щойно пройшов один виріб
    const one = f.t - 5000;
    assert.equal(f.ok(f.ctl.post()).events, 1);
    let evs = f.events();
    assert.deepEqual(evs.map((e) => e.state), ['run', 'stop']);
    assert.equal(iso(evs[1].ts), iso(lastBefore));
    assert.equal(f.sensor().pend, 1);
    assert.equal(f.ok(f.call('bootstrap')).status.L1.need_reason, true);
    f.tick(30); f.ctl.pulse(1, 20, 28);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    evs = f.events();
    assert.equal(evs[2].state, 'run'); assert.equal(iso(evs[2].ts), iso(one));
    assert.equal(f.sensor().h_pulses, 51);
    // а якщо виріб так і лишився один — лінія стоїть далі
    const g = running();
    g.tick(60); g.ctl.pulse(1, 30, 50); g.ok(g.ctl.post());
    g.tick(1500); g.ctl.pulse(1, 1, 5);
    assert.equal(g.ok(g.ctl.post()).events, 1);
    g.tick(130); g.ok(g.ctl.post());
    assert.equal(g.line().cur_state, 'stop'); assert.equal(g.events().length, 2); assert.equal(g.sensor().ignored, 1);
  });

  test('людина натиснула «Працює», звʼязку з контролером не було, продукція пішла лише за 10 хв — «Немає продукції після запуску» заднім числом', () => {
    const f = plant();
    f.ok(f.ctl.post());
    f.tick(60); f.ev('run', { operator: 'Олена' });
    const pressed = f.t;
    f.tick(660); f.ctl.pulse(1, 40, 55);
    const first = f.t - 55000;
    assert.equal(f.ok(f.ctl.post()).events, 2);
    const evs = f.events();
    assert.deepEqual(evs.map((e) => e.state), ['run', 'stop', 'run']);
    assert.equal(iso(evs[1].ts), iso(pressed)); assert.match(evs[1].reason, /Немає продукції після запуску/); assert.equal(evs[1].reason_auth, 'sensor');
    assert.equal(iso(evs[2].ts), iso(first));
  });

  test('контролер перезапустився (зникало живлення), лінію після цього запустили: простій — від останнього виробу до першого після запуску', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    const lastBefore = f.t;
    f.tick(3600); f.ctl.reboot().pulse(1, 18, 40);             // годину не було живлення; після запуску — 18 виробів
    const first = f.t - 40000;
    assert.equal(f.ok(f.ctl.post()).events, 2);
    const evs = f.events();
    assert.deepEqual(evs.map((e) => e.state), ['run', 'stop', 'run']);
    assert.equal(iso(evs[1].ts), iso(lastBefore)); assert.match(evs[1].note, /Контролер перезапускався/);
    assert.equal(iso(evs[2].ts), iso(first));
    assert.equal(f.sensor().h_pulses + f.rows('output').reduce((a, r) => a + r.pulses, 0), 48);
    // без живлення була лише шафа, лінія працювала: керівник анулює обидві події — лінія знову «Працює» від початку,
    // і датчик їх не відтворює
    const started = evs[0].ts;
    f.ok(f.admin('void', { table: 'events', id: evs[2].id, ts: evs[2].ts }));
    f.ok(f.admin('void', { table: 'events', id: evs[1].id, ts: evs[1].ts }));
    assert.equal(f.line().cur_state, 'run'); assert.equal(iso(f.line().cur_since), iso(started));
    f.tick(60); f.ctl.pulse(1, 30, 55);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.deepEqual(f.events().filter((e) => !e.void).map((e) => e.state), ['run']);
  });

  test('пауза почалася й закінчилася, поки звʼязку не було, а перед нею були ще не передані вироби: простоєм її не записати — час видно в мікрозупинках', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    // 6 хв без звʼязку: 30 с роботи, 4 хв паузи, 90 с роботи — контролер знає лише перший і останній виріб та паузу
    f.tick(360); f.ctl.pulse(1, 60, 355).gap(1, 240);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.deepEqual(f.events().map((e) => e.state), ['run']);
    const s = f.sensor();
    assert.equal(s.h_pulses, 90); assert.equal(s.h_gaps, 1); assert.equal(s.h_gap_s, 240);
    // контролер не може нарахувати пауз більше, ніж минуло часу
    f.tick(60); f.ctl.pulse(1, 30, 55).gap(1, 5000);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().h_gaps, 2); assert.equal(f.sensor().h_gap_s, 240 + 60);
  });

  test('відповідь сервера до контролера не дійшла (first лишився старим): де була пауза — невідомо, хибного простою немає', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.call('ingest', f.ctl.request()));                   // сервер обробив, контролер відповіді не отримав
    f.tick(110); f.ok(f.call('ingest', f.ctl.request()));      // 110 с тиші — ще не простій; відповідь знову загубилась
    f.tick(100); f.ctl.pulse(1, 25, 60).gap(1, 150);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    assert.deepEqual(f.events().map((e) => e.state), ['run']);
    assert.equal(f.sensor().h_pulses, 55); assert.equal(f.sensor().h_gaps, 1); assert.equal(f.sensor().h_gap_s, 150);
  });

  test('сервер двічі поспіль не зміг обробити датчик (failed), а лінія працювала: контролер не обнуляє first — вироби враховано, хибного простою немає', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    // збій читання таблиці «Лінії» під час обробки датчика: інші датчики контролера оброблено б, цей — ні
    const all = f.store.all.bind(f.store);
    let broken = true;
    f.store.all = (t) => { if (broken && t === 'lines') throw new Error('збій читання'); return all(t); };
    for (let i = 0; i < 2; i++) {
      f.tick(60); f.ctl.pulse(1, 30, 55);
      const r = f.ok(f.ctl.post());
      assert.equal(r.failed, 1); assert.equal(r.events, 0);
      assert.notEqual(f.ctl.ch[0].first, null, 'first лишився на першому необробленому виробі');
    }
    assert.equal(f.sensor().h_pulses, 30, 'лічильники датчика не оновлено');
    broken = false;
    f.tick(60); f.ctl.pulse(1, 30, 55);
    const r = f.ok(f.ctl.post());
    assert.equal(r.failed, undefined); assert.equal(r.events, 0);
    assert.deepEqual(f.events().map((e) => e.state), ['run'], 'від останнього відомого виробу минуло 3 хв, але вироби йшли весь час');
    assert.equal(f.sensor().h_pulses, 120); assert.equal(f.sensor().total, 120);
    assert.equal(f.ctl.ch[0].first, null);
  });

  test('датчик зупинив лінію, а людина невдовзі ставить «Ремонт» / «Миття» / завершує зміну — причина простою береться з цього стану', () => {
    const stopped = () => {
      const f = running();
      f.tick(60); f.ctl.pulse(1, 30, 50);
      f.ok(f.ctl.post());
      f.tick(130);
      assert.equal(f.ok(f.ctl.post()).events, 1);
      assert.equal(f.ok(f.call('bootstrap')).status.L1.need_reason, true);
      return f;
    };
    let f = stopped();
    f.tick(300); f.ev('repair', { reason: 'Не подаються кришки', operator: 'Олена' });
    let evs = f.events();
    assert.deepEqual(evs.map((e) => e.state), ['run', 'stop', 'repair']);
    assert.equal(evs[1].reason, 'Ремонт: Не подаються кришки'); assert.equal(evs[1].reason_by, 'Олена'); assert.equal(evs[1].reason_auth, 'unknown');
    assert.equal(evs[1].auth, 'sensor', 'час простою — як і був, за датчиком');
    assert.equal(evs[2].reason, 'Не подаються кришки');
    f = stopped();
    f.tick(120); f.ev('clean');
    assert.equal(f.events()[1].reason, 'Миття');
    // завершення зміни — через чек-лист завершення (подія «Не працює» успадковує підтвердження чек-листа)
    f = stopped();
    f.tick(600);
    f.ok(f.call('checklist', { line_id: 'L1', occasion: 'end', operator: 'Олена', answers: [], then_event: { state: 'off' } }));
    evs = f.events();
    assert.deepEqual(evs.map((e) => e.state), ['run', 'stop', 'off']);
    assert.equal(evs[1].reason, 'Завершення роботи'); assert.equal(evs[1].reason_by, 'Олена');
    assert.equal(evs[1].reason_auth, evs[2].auth);
    // уже вказану причину наступний стан не замінює
    f = stopped();
    f.ok(f.call('event_reason', { event_id: f.line().cur_event, reason: 'Перерва', operator: 'Олена' }));
    f.tick(60); f.ev('repair', { reason: 'Поломка' });
    assert.equal(f.events()[1].reason, 'Перерва');
    // лінія простояла без пояснення довше 30 хв — наступний стан цього вже не пояснює: причина лишається невказаною
    f = stopped();
    f.tick(40 * 60); f.ev('off');
    assert.equal(f.events()[1].reason, '');
    // «Простій» від людини (не датчика) наступний стан не чіпає
    const g = running();
    g.tick(60); g.ev('stop');
    g.tick(60); g.ev('repair', { reason: 'Поломка' });
    assert.equal(g.events()[1].reason, '');
  });

  test('датчик уже зафіксував простій, а людина натискає «Простій» із причиною (планшет ще не оновився): один запис, причина — від людини', () => {
    const f = running();
    f.save('staff', { id: 'P1', name: 'Олена Коваленко', role: 'operator' });
    f.tick(60); f.ctl.pulse(1, 30, 50);
    f.ok(f.ctl.post());
    const lastPulse = f.t;
    f.tick(130);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    const sensorStop = f.events()[1];
    assert.equal(f.ok(f.call('bootstrap')).status.L1.need_reason, true);
    f.tick(20);
    const tok = f.ok(f.call('login', { staff_id: 'P1' })).token;
    const req = { id: 'ev-manual-1', line_id: 'L1', state: 'stop', ts: iso(f.t), reason: 'Немає сировини / тари', note: 'кришки', staff_id: 'P1', op_token: tok };
    const r = f.ok(f.call('event', req));
    assert.equal(r.merged, true); assert.equal(r.event.id, sensorStop.id); assert.equal(r.auth, 'none');
    assert.equal(r.status.reason, 'Немає сировини / тари'); assert.equal(r.status.need_reason, false);
    assert.equal(iso(r.status.since), iso(lastPulse), 'початок простою — за датчиком');
    let evs = f.events();
    assert.equal(evs.length, 2, 'нової події немає');
    assert.equal(evs[1].reason, 'Немає сировини / тари'); assert.equal(evs[1].note, 'кришки');
    assert.equal(evs[1].reason_by, 'Олена Коваленко'); assert.equal(evs[1].reason_auth, 'none'); assert.equal(evs[1].auth, 'sensor');
    // повтор із черги планшета — без змін і без нової події
    const again = f.ok(f.call('event', req));
    assert.equal(again.duplicate, true); assert.equal(again.merged, true);
    assert.equal(f.events().length, 2);
    // інша причина пізніше — це вже окремий запис людини (як і раніше для «Простій» → «Простій»)
    f.tick(60);
    f.ok(f.call('event', { line_id: 'L1', state: 'stop', ts: iso(f.t), reason: 'Перерва', staff_id: 'P1', op_token: tok }));
    evs = f.events();
    assert.equal(evs.length, 3); assert.equal(evs[2].reason, 'Перерва'); assert.equal(evs[2].auth, 'none');
    assert.equal(evs[1].reason, 'Немає сировини / тари');
    // «Простій» без причини подію датчика не чіпає
    const g = running();
    g.tick(60); g.ctl.pulse(1, 30, 50); g.ok(g.ctl.post());
    g.tick(130); g.ok(g.ctl.post());
    g.tick(10); g.ev('stop');
    assert.equal(g.events().length, 3);
    assert.equal(g.events()[1].reason, '');
  });

  test('контролер був без звʼязку: запуск і зупинка за цей час відновлюються одним повідомленням', () => {
    const f = running();
    const t0 = f.t;
    f.tick(10); f.ev('stop', { reason: 'Очікування' });
    f.tick(50); f.ok(f.ctl.post());
    // година без звʼязку: продукція йшла з 10-ї по 50-ту хвилину
    f.setNow(t0 + 50 * MIN); f.ctl.pulse(1, 600, 40 * 60);
    f.setNow(t0 + HOUR);
    const r = f.ok(f.ctl.post());
    assert.equal(r.events, 2);
    const [run, stop] = f.events().slice(-2);
    assert.equal(run.state, 'run'); assert.equal(iso(run.ts), iso(t0 + 10 * MIN));
    assert.equal(stop.state, 'stop'); assert.equal(iso(stop.ts), iso(t0 + 50 * MIN));
    assert.ok(Math.abs(stop.cum_h - (10 / 3600 + 40 / 60)) < 1e-3, 'мотогодини: 10 с до ручного простою + 40 хв');
    assert.equal(f.line().cur_state, 'stop');
    assert.equal(f.sensor().total, 600);
  });

  test('лінія «Працює» з давніх-давен (старіше 45 днів): датчик закриває її без помилки', () => {
    const f = plant();
    f.setNow(f.t - 44 * DAY); f.ev('run');
    f.setNow(f.t + 74 * DAY);
    f.ok(f.ctl.post());
    f.tick(60);
    const r = f.ok(f.ctl.post());
    assert.equal(r.events, 1); assert.equal(r.failed, undefined);
    const stop = f.events().at(-1);
    assert.equal(stop.state, 'stop');
    assert.ok(f.t - stop.ts.getTime() <= 45 * DAY);
  });

  test('неактивна лінія або датчик без лінії в таблиці — лише рахує; вимкнений датчик не обробляється', () => {
    const f = running();
    f.ok(f.admin('remove', { table: 'lines', id: 'L1' }));
    f.tick(200);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    f.tick(60); f.ctl.pulse(1, 5, 10);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().total, 5);
    assert.equal(f.events().length, 1);
    f.ok(f.admin('remove', { table: 'sensors', id: 'S1' }));
    f.tick(60); f.ctl.pulse(1, 5, 10);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().total, 5);
  });
});

describe('датчики: випуск по годинах, мікрозупинки, доба', () => {
  test('імпульси на межі години діляться між годинами; завершена година → «Випуск», поточна — у «Датчики»', () => {
    const f = running('2026-09-15T05:58:00Z');
    f.tick(180); f.ctl.pulse(1, 120, 120);          // 05:59:00 … 06:01:00
    f.ok(f.ctl.post());
    let out = f.rows('output');
    assert.equal(out.length, 1);
    assert.equal(out[0].id, 'S1.2026091505');
    assert.equal(iso(out[0].ts), '2026-09-15T05:00:00.000Z');
    assert.equal(out[0].line_id, 'L1'); assert.equal(out[0].sensor_id, 'S1');
    assert.equal(out[0].pulses, 60); assert.equal(out[0].qty, 60);
    const s = f.sensor();
    assert.equal(iso(s.h_ts), '2026-09-15T06:00:00.000Z'); assert.equal(s.h_pulses, 60);
    // сторінка лінії: обидві години, поточна — live
    const view = f.ok(f.call('line', { line_id: 'L1', days: 2 }));
    assert.deepEqual(view.output.map((r) => [r.ts, r.qty, r.live]), [['2026-09-15T05:00:00.000Z', 60, false], ['2026-09-15T06:00:00.000Z', 60, true]]);
    assert.equal(view.sensor.id, 'S1');
    // огляд керівника
    const d = f.ok(f.admin('dashboard', { days: 2 }));
    assert.equal(d.output.L1.qty, 120); assert.equal(d.output.L1.pulses, 120);
    assert.deepEqual(d.output.L1.by_day, { '2026-09-15': 120 });
    assert.equal(d.output.L2, undefined, 'лінія без датчика у випуску не показується');
    assert.equal(d.sensors.L1.today, 120);
    // година минула без нових імпульсів — поточна година переходить у «Випуск» із найближчим повідомленням
    f.setNow('2026-09-15T07:03:00Z');
    f.ok(f.ctl.post());
    out = f.rows('output');
    assert.deepEqual(out.map((r) => [r.id, r.pulses]), [['S1.2026091505', 60], ['S1.2026091506', 60]]);
    assert.equal(f.sensor().h_ts, null);
    assert.equal(f.ok(f.admin('dashboard', { days: 2 })).output.L1.qty, 120, 'нічого не подвоїлось');
  });

  test('повтор рядка «Випуск» з тим самим id (збій між записами) не подвоює випуск: діє останній', () => {
    const f = running('2026-09-15T05:58:00Z');
    f.tick(180); f.ctl.pulse(1, 120, 120);
    f.ok(f.ctl.post());
    const row = f.store.all('output')[0];
    f.store.insert('output', [{ ...row, pulses: 70, qty: 70 }]);
    assert.equal(f.ok(f.admin('dashboard', { days: 2 })).output.L1.qty, 130);
  });

  test('мікрозупинки рахуються лише всередині «Працює»; пауза, що стала простоєм, — ні', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 20, 50).gap(1, 15);
    f.ok(f.ctl.post());
    let s = f.sensor();
    assert.equal(s.h_gaps, 1); assert.equal(s.h_gap_s, 15);
    // довга пауза → простій; коли продукція пішла знову, контролер «дозвітує» цю паузу як мікропаузу — її відкидаємо
    f.tick(200);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    f.tick(100); f.ctl.pulse(1, 3, 25).gap(1, 275);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    s = f.sensor();
    assert.equal(s.h_gaps, 1); assert.equal(s.h_gap_s, 15);
    f.tick(60); f.ctl.pulse(1, 30, 55).gap(1, 12).gap(1, 20);
    f.ok(f.ctl.post());
    s = f.sensor();
    assert.equal(s.h_gaps, 3); assert.equal(s.h_gap_s, 47);
    const d = f.ok(f.admin('dashboard', { days: 1 }));
    assert.equal(d.output.L1.gaps, 3); assert.equal(d.output.L1.gap_s, 47);
  });

  test('пауза, що почалася до нинішнього «Працює» (ручний простій, початок зміни), — не мікрозупинка; довша за поріг простою — теж', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 20, 50);
    f.ok(f.ctl.post());
    // оператор сам зупинив лінію на 5 хв і сам запустив: контролер «дозвітує» цю паузу як мікропаузу
    f.tick(5); f.ev('stop', { reason: 'Перерва' });
    f.tick(300); f.ev('run', { operator: 'Олена' });
    f.tick(35); f.ctl.pulse(1, 12, 25).gap(1, 315);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    let s = f.sensor();
    assert.equal(s.h_gaps || 0, 0); assert.equal(s.h_gap_s || 0, 0);
    // справжня мікрозупинка після цього рахується
    f.tick(60); f.ctl.pulse(1, 30, 55).gap(1, 14);
    f.ok(f.ctl.post());
    s = f.sensor();
    assert.equal(s.h_gaps, 1); assert.equal(s.h_gap_s, 14);
    // «Працює» натиснули вже після першого виробу — пауза перед ним однаково не мікрозупинка
    f.tick(5); f.ev('stop', { reason: 'Перерва' });
    f.tick(200); f.ctl.pulse(1, 1, 0);
    f.tick(4); f.ev('run', { operator: 'Олена' });
    f.tick(30); f.ctl.pulse(1, 15, 34).gap(1, 209);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    s = f.sensor();
    assert.equal(s.h_gaps, 1); assert.equal(s.h_gap_s, 14);
    // у тому самому повідомленні — пауза від попереднього стану і справжня мікрозупинка: лишається одна, розумної тривалості
    f.tick(60); f.ctl.pulse(1, 30, 55); f.ok(f.ctl.post());
    f.tick(5); f.ev('stop', { reason: 'Перерва' });
    f.tick(300); f.ev('run', { operator: 'Олена' });
    f.tick(50); f.ctl.pulse(1, 12, 40).gap(1, 315).gap(1, 16);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    s = f.sensor();
    assert.equal(s.h_gaps, 2);
    assert.ok(s.h_gap_s >= 14 + 10 && s.h_gap_s <= 14 + 30, 'друга мікрозупинка ≈ 16 с, а не 5 хв: ' + s.h_gap_s);
    // початок зміни наступного дня: пауза від учорашнього останнього виробу — не «мікрозупинка на 14 годин»
    const g = running('2026-09-15T15:00:00Z');
    g.tick(60); g.ctl.pulse(1, 20, 50); g.ok(g.ctl.post());
    g.tick(60); g.ok(g.call('checklist', { line_id: 'L1', occasion: 'end', operator: 'Олена', answers: [], then_event: { state: 'off' } }));
    g.setNow('2026-09-16T05:00:00Z'); g.ok(g.ctl.post());
    g.tick(60); g.ev('run', { operator: 'Олена' });
    g.tick(40); g.ctl.pulse(1, 10, 30).gap(1, 50450);
    assert.equal(g.ok(g.ctl.post()).events, 0);
    assert.equal(g.sensor().h_gaps || 0, 0); assert.equal(g.sensor().h_gap_s || 0, 0);
    assert.equal(g.rows('output').reduce((a, r) => a + r.gaps, 0), 0);
  });

  test('запуск підтвердився вже після межі години: рядок попередньої години не перезаписується, запізнілі вироби — у поточній', () => {
    const f = running('2026-09-15T06:40:00Z');
    f.tick(60); f.ctl.pulse(1, 100, 50);
    f.ok(f.ctl.post());                                         // 06:41 — 100 шт за годину 06
    f.setNow('2026-09-15T06:50:00Z');
    assert.equal(f.ok(f.ctl.post()).events, 1);                 // простій від датчика
    // лінія пішла о 06:59:50; перше повідомлення нової години бачить лише початок потоку
    f.setNow('2026-09-15T07:00:05Z'); f.ctl.pulse(1, 3, 15, 2);
    assert.equal(f.ok(f.ctl.post()).events, 0);
    let out = f.rows('output');
    assert.equal(out.length, 1); assert.equal(out[0].id, 'S1.2026091506'); assert.equal(out[0].pulses, 100);
    assert.equal(f.sensor().pend, 3);
    // наступне повідомлення підтверджує запуск «заднім числом» — з 06:59:50
    f.setNow('2026-09-15T07:01:05Z'); f.ctl.pulse(1, 40, 0, 2);
    assert.equal(f.ok(f.ctl.post()).events, 1);
    assert.equal(iso(f.events().at(-1).ts), '2026-09-15T06:59:50.000Z');
    out = f.rows('output');
    assert.deepEqual(out.map((r) => [r.id, r.pulses]), [['S1.2026091506', 100]], 'рядок за годину 06 — той самий, один');
    const s = f.sensor();
    assert.equal(iso(s.h_ts), '2026-09-15T07:00:00.000Z'); assert.equal(s.h_pulses, 43);
    const d = f.ok(f.admin('dashboard', { days: 1 }));
    assert.equal(d.output.L1.pulses, 143, 'нічого не загублено й не подвоєно');
    // те саме, коли «Працює» натиснула людина, а непідтверджені вироби були ще в попередній годині
    const g = running('2026-09-15T06:40:00Z');
    g.tick(60); g.ctl.pulse(1, 100, 50);
    g.ok(g.ctl.post());
    g.setNow('2026-09-15T06:50:00Z'); g.ok(g.ctl.post());
    g.setNow('2026-09-15T07:00:05Z'); g.ctl.pulse(1, 2, 15, 12);
    g.ok(g.ctl.post());
    g.tick(5); g.ev('run', { operator: 'Олена' });
    g.tick(60); g.ctl.pulse(1, 30, 50);
    g.ok(g.ctl.post());
    assert.deepEqual(g.rows('output').map((r) => [r.id, r.pulses]), [['S1.2026091506', 100]]);
    assert.equal(g.sensor().h_pulses, 32);
    assert.equal(g.ok(g.admin('dashboard', { days: 1 })).output.L1.pulses, 132);
  });

  test('доба минула → показник «Приріст» повʼязаного лічильника (один раз), регламент за лічильником його бачить', () => {
    const f = plant('2026-09-15T20:00:00Z');                    // 23:00 за Києвом
    f.save('meters', { id: 'M1', line_id: 'L1', name: 'Вироблено, шт', unit_label: 'шт', mode: 'inc' });
    f.save('rules', { id: 'R1', line_id: 'L1', title: 'Заміна ножів', work_type: 'to', meter_id: 'M1', interval_meter: 150 });
    f.save('sensors', { id: 'S1', meter_id: 'M1' });
    f.ev('run');
    f.ok(f.ctl.post());
    f.tick(60); f.ctl.pulse(1, 100, 50);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().day, '2026-09-15'); assert.equal(f.sensor().day_qty, 100);
    assert.equal(f.rows('readings').length, 0);
    f.setNow('2026-09-15T21:05:00Z');                           // 00:05 наступної доби
    f.ok(f.ctl.post());
    let rd = f.rows('readings');
    assert.equal(rd.length, 1);
    assert.equal(rd[0].id, 'sn.S1.2026-09-15'); assert.equal(rd[0].meter_id, 'M1'); assert.equal(rd[0].value, 100);
    assert.equal(rd[0].mode, 'inc'); assert.equal(rd[0].auth, 'sensor');
    assert.equal(iso(rd[0].ts), '2026-09-15T20:59:59.000Z');
    assert.match(rd[0].note, /Автоматично з датчика «Вихід лінії 1»/);
    assert.equal(f.row('meters', 'M1').cur_value, 100);
    assert.equal(f.sensor().day, ''); assert.equal(f.sensor().day_qty, 0);
    f.tick(300); f.ok(f.ctl.post());
    assert.equal(f.rows('readings').length, 1, 'повторного показника немає');
    // наступна доба: ще 80 → регламент (інтервал 150) прострочено
    f.tick(60); f.ev('run');
    f.tick(60); f.ctl.pulse(1, 80, 50);
    f.ok(f.ctl.post());
    f.setNow('2026-09-16T21:10:00Z');
    f.ok(f.ctl.post());
    rd = f.rows('readings');
    assert.deepEqual(rd.map((r) => [r.id, r.value]), [['sn.S1.2026-09-15', 100], ['sn.S1.2026-09-16', 80]]);
    assert.equal(f.row('meters', 'M1').cur_value, 180);
    const due = f.ok(f.call('bootstrap')).due.find((x) => x.rule_id === 'R1');
    assert.equal(due.status, 'due');
  });
});

describe('датчики: щоденний звіт', () => {
  test('випуск за вчора з темпом і мікрозупинками; контролер, що замовк, — попередження і привід надіслати лист', () => {
    const f = plant('2026-09-15T07:00:00Z');                    // 10:00 за Києвом
    f.ev('run');
    f.ok(f.ctl.post());
    for (let i = 0; i < 30; i++) { f.tick(60); f.ctl.pulse(1, 40, 55); if (i === 12) f.ctl.gap(1, 25); f.ok(f.ctl.post()); }
    f.tick(60); f.ev('off');
    f.setNow('2026-09-16T05:00:00Z');                           // наступного ранку контролер на звʼязку
    f.ok(f.ctl.post());
    let d = f.app.buildDigest();
    assert.match(d.text, /ДАТЧИКИ ЛІНІЙ: ВИПУСК ЗА ВЧОРА \(15\.09\.2026\)\n— Лінія 1: 1\s200 шт \(роботи: 0,5 год · 2\s3\d\d шт за годину роботи · мікрозупинок: 1 \(25 с\)\)/);
    assert.match(d.html, /<b>1\s200 шт<\/b>/);
    assert.equal(d.counts.output_lines, 1); assert.equal(d.counts.devices_offline, 0);
    assert.doesNotMatch(d.text, /не на звʼязку/);
    // контролер мовчить довше порога (12 хв) → попередження; лист іде, навіть якщо інших приводів немає
    f.tick(20 * 60);
    d = f.app.buildDigest();
    assert.match(d.text, /УВАГА\. Контролер «Шафа · A5» не на звʼязку з 16\.09\.2026 08:00: стан його ліній ведуть кнопками на планшеті/);
    assert.match(d.html, /не на звʼязку з 16\.09\.2026 08:00/);
    assert.equal(d.counts.devices_offline, 1);
    assert.equal(d.has_content, true);
    // контролер, який ще жодного разу не підключався, порушенням не вважається; вимкнений — теж
    f.ok(f.admin('save', { table: 'devices', row: { id: 'B1', name: 'Новий контролер' } }));
    f.ok(f.admin('save', { table: 'sensors', row: { id: 'S9', device_id: 'B1', channel: 1, line_id: 'L2' } }));
    assert.equal(f.app.buildDigest().counts.devices_offline, 1);
    f.ok(f.admin('save', { table: 'devices', row: { id: 'A5', active: false } }));
    assert.equal(f.app.buildDigest().counts.devices_offline, 0);
  });
  test('тихий день: контролер на звʼязку — листа без приводу немає; замовк — це вже привід', () => {
    const f = plant('2026-09-15T07:00:00Z');
    f.ok(f.ctl.post());
    let d = f.app.buildDigest();
    assert.equal(d.has_content, false);
    assert.doesNotMatch(d.text, /ДАТЧИКИ ЛІНІЙ/, 'випуску за вчора немає — розділу немає');
    f.tick(13 * 60);
    d = f.app.buildDigest();
    assert.equal(d.has_content, true);
    assert.match(d.text, /ДАТЧИКИ ЛІНІЙ: ВИПУСК ЗА ВЧОРА \(14\.09\.2026\)\nУВАГА\. Контролер «Шафа · A5» не на звʼязку з 15\.09\.2026 10:00/);
  });
  test('без датчиків розділу у звіті немає', () => {
    const f = fixture('2026-09-15T07:00:00Z');
    const d = f.app.buildDigest();
    assert.doesNotMatch(d.text, /ДАТЧИКИ ЛІНІЙ/);
    assert.equal(d.counts.output_lines, 0); assert.equal(d.counts.devices_offline, 0);
  });
});

describe('датчики: довідник «Датчики»', () => {
  test('перевірки: контролер, вхід 1–16, лінія, один активний датчик на вхід і на лінію, лічильник тієї ж лінії', () => {
    const f = plant();
    const bad = (row, re) => { const r = f.fail(f.admin('save', { table: 'sensors', row }), 'BAD_REQUEST'); assert.match(r.message, re); };
    bad({ id: 'S2', channel: 2, line_id: 'L2' }, /контролер/i);
    bad({ id: 'S2', device_id: 'ZZ', channel: 2, line_id: 'L2' }, /Контролер не знайдено/);
    bad({ id: 'S2', device_id: 'A5', channel: 0, line_id: 'L2' }, /від 1 до 16/);
    bad({ id: 'S2', device_id: 'A5', channel: 2.5, line_id: 'L2' }, /від 1 до 16/);
    bad({ id: 'S2', device_id: 'A5', channel: 17, line_id: 'L2' }, /від 1 до 16/);
    bad({ id: 'S2', device_id: 'A5', channel: 2 }, /лінію/i);
    bad({ id: 'S2', device_id: 'A5', channel: 1, line_id: 'L2' }, /Вхід 1 цього контролера вже зайнятий/);
    bad({ id: 'S2', device_id: 'A5', channel: 2, line_id: 'L1' }, /вже є активний датчик/);
    bad({ id: 'S2', device_id: 'A5', channel: 2, line_id: 'L2', stop_sec: 5 }, /Простій після/);
    bad({ id: 'S2', device_id: 'A5', channel: 2, line_id: 'L2', factor: 0 }, /Одиниць на імпульс/);
    f.save('meters', { id: 'M1', line_id: 'L1', name: 'Вироблено', mode: 'inc' });
    bad({ id: 'S2', device_id: 'A5', channel: 2, line_id: 'L2', meter_id: 'M1' }, /іншій лінії/);
    bad({ id: 'S2', device_id: 'A5', channel: 2, line_id: 'L2', meter_id: 'нема' }, /Лічильник не знайдено/);
    const s2 = f.save('sensors', { device_id: 'A5', channel: 2, line_id: 'L2' });
    assert.equal(s2.name, 'Датчик · Лінія 2', 'назва за замовчуванням — за лінією');
    // вимкнений датчик місця не займає
    f.ok(f.admin('remove', { table: 'sensors', id: s2.id }));
    f.save('sensors', { id: 'S3', device_id: 'A5', channel: 2, line_id: 'L2' });
    f.fail(f.call('save', { table: 'sensors', row: { id: 'S9', device_id: 'A5', channel: 5, line_id: 'L2' } }), 'ADMIN_REQUIRED');
  });

  test('датчик перенесли на інший вхід / лінію — відлік починається заново, службові значення клієнт задати не може', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 50, 40);
    f.ok(f.ctl.post());
    assert.equal(f.sensor().total, 50);
    f.admin('save', { table: 'sensors', row: { id: 'S1', total: 999999, raw: 1, seen: null } });
    assert.equal(f.sensor().total, 50, 'службові стовпці через save не змінюються');
    assert.equal(f.sensor().raw, 50);
    f.save('sensors', { id: 'S1', channel: 4 });
    let s = f.sensor();
    assert.equal(s.seen, null); assert.equal(s.raw, null); assert.equal(s.h_ts, null);
    assert.equal(s.total, 50, 'загальний лічильник імпульсів зберігається');
    f.tick(60); f.ctl.pulse(4, 300, 30);
    f.ok(f.ctl.post());
    s = f.sensor();
    assert.equal(s.total, 50, 'перші дані нового входу — лише початок відліку');
    assert.equal(s.raw, 300);
    // зміна лише назви чи порогів відліку не скидає
    f.save('sensors', { id: 'S1', name: 'Нова назва', stop_sec: 90 });
    assert.equal(f.sensor().raw, 300);
  });
});

describe('датчики: причина простою (event_reason)', () => {
  test('причину простою від датчика вказує людина: час і стан події не змінюються, уже вказану причину не замінити', () => {
    const f = running();
    f.save('staff', { id: 'P1', name: 'Олена Коваленко', role: 'operator' });
    f.tick(60); f.ctl.pulse(1, 20, 40); f.ok(f.ctl.post());
    f.tick(130); f.ok(f.ctl.post());
    const stop = f.events()[1];
    const st0 = f.ok(f.call('bootstrap')).status.L1;
    assert.equal(st0.state, 'stop'); assert.equal(st0.reason, ''); assert.equal(st0.event_id, stop.id);
    assert.equal(st0.need_reason, true); assert.equal(st0.auth, 'sensor');
    f.fail(f.call('event_reason', { reason: 'Перерва' }), 'BAD_REQUEST');
    f.fail(f.call('event_reason', { event_id: stop.id, ts: iso(stop.ts), reason: ' ' }), 'BAD_REQUEST');
    f.fail(f.call('event_reason', { event_id: 'нема', reason: 'Перерва' }), 'NOT_FOUND');
    f.fail(f.call('event_reason', { event_id: f.events()[0].id, reason: 'Перерва' }), 'BAD_REQUEST');
    f.tick(45);
    const tok = f.ok(f.call('login', { staff_id: 'P1' })).token;
    const r = f.ok(f.call('event_reason', { event_id: stop.id, ts: iso(stop.ts), reason: 'Немає сировини / тари', note: 'чекаємо кришки', staff_id: 'P1', op_token: tok }));
    assert.equal(r.event.reason, 'Немає сировини / тари');
    assert.equal(r.status.reason, 'Немає сировини / тари'); assert.equal(r.status.need_reason, false);
    assert.equal(r.auth, 'none', 'як підтверджено особу того, хто вказав причину');
    const saved = f.events()[1];
    assert.equal(saved.reason, 'Немає сировини / тари'); assert.equal(saved.note, 'чекаємо кришки');
    assert.equal(saved.reason_by, 'Олена Коваленко'); assert.equal(saved.reason_auth, 'none');
    assert.equal(saved.auth, 'sensor', 'подію створив датчик — це не змінюється');
    assert.equal(iso(saved.ts), iso(stop.ts)); assert.equal(saved.state, 'stop'); assert.equal(saved.operator, stop.operator);
    // повтор тієї самої причини (черга планшета) — без змін; іншу причину вже не записати
    const again = f.ok(f.call('event_reason', { event_id: stop.id, ts: iso(stop.ts), reason: 'Немає сировини / тари', staff_id: 'P1' }));
    assert.equal(again.duplicate, true);
    const other = f.fail(f.call('event_reason', { event_id: stop.id, ts: iso(stop.ts), reason: 'Перерва', staff_id: 'P1' }), 'BAD_REQUEST');
    assert.match(other.message, /вже вказано/);
    assert.equal(f.events()[1].reason_by, 'Олена Коваленко');
  });

  test('без входу причина приймається з позначкою «Не підтверджено»; працює і в пакеті, і для ручного простою без причини', () => {
    const f = running();
    f.tick(60); f.ctl.pulse(1, 20, 40); f.ok(f.ctl.post());
    f.tick(130); f.ok(f.ctl.post());
    const stop = f.events()[1];
    const b = f.ok(f.call('batch', { ops: [{ op_id: 'a', action: 'event_reason', event_id: stop.id, ts: iso(stop.ts), reason: 'Очікування', operator: 'Хтось' }] }));
    assert.equal(b.results[0].ok, true);
    const saved = f.events()[1];
    assert.equal(saved.reason, 'Очікування'); assert.equal(saved.reason_by, 'Хтось'); assert.equal(saved.reason_auth, 'unknown');
    f.tick(60); f.ctl.pulse(1, 5, 10); f.ok(f.ctl.post());
    f.tick(10);
    const manual = f.ev('stop');
    f.ok(f.call('event_reason', { event_id: manual.id, ts: iso(manual.ts), reason: 'Перерва' }));
    assert.equal(f.events().at(-1).reason, 'Перерва');
    // анульовану подію не доповнити
    f.tick(60); f.ctl.pulse(1, 5, 10); f.ok(f.ctl.post());
    f.tick(130); f.ok(f.ctl.post());
    const last = f.events().at(-1);
    f.ok(f.admin('void', { table: 'events', id: last.id, ts: iso(last.ts), note: 'тест' }));
    f.fail(f.call('event_reason', { event_id: last.id, ts: iso(last.ts), reason: 'Перерва' }), 'NOT_FOUND');
  });
});

describe('датчики: стан для планшета', () => {
  test('bootstrap.sensors: звʼязок, сьогодні / за годину / темп, «перекрито»; без звʼязку довше порога — «не на звʼязку»', () => {
    const f = running('2026-09-15T06:10:00Z');
    let v = f.ok(f.call('bootstrap')).sensors;
    assert.deepEqual(Object.keys(v), ['L1']);
    assert.equal(v.L1.online, true); assert.equal(v.L1.today, 0); assert.equal(v.L1.unit_label, 'шт');
    assert.equal(v.L1.blocked, false); assert.equal(v.L1.pending, false); assert.equal(v.L1.line_id, 'L1');
    f.tick(60); f.ctl.pulse(1, 42, 55).block(1, 35);
    f.ok(f.ctl.post());
    v = f.ok(f.call('bootstrap')).sensors.L1;
    assert.equal(v.today, 42); assert.equal(v.hour, 42); assert.equal(v.rate, 42); assert.equal(v.blocked, true);
    assert.equal(v.last_pulse, iso(f.t)); assert.equal(v.seen, iso(f.t));
    f.ctl.block(1, 0);
    f.tick(60); f.ok(f.ctl.post());
    v = f.ok(f.call('bootstrap')).sensors.L1;
    assert.equal(v.blocked, false); assert.equal(v.rate, 0);
    f.tick(13 * 60);
    v = f.ok(f.call('bootstrap')).sensors.L1;
    assert.equal(v.online, false); assert.equal(v.rate, null); assert.equal(v.blocked, false);
    assert.equal(v.today, 42, 'лічильник за день видно й без звʼязку');
    // неактивна лінія планшетам не показується
    f.ok(f.admin('remove', { table: 'lines', id: 'L1' }));
    assert.deepEqual(f.ok(f.call('bootstrap')).sensors, {});
  });
});

/* ================================================================== сервер (Apps Script) */

const NOW = '2026-09-25T06:00:00Z';
const J = (x) => JSON.parse(JSON.stringify(x));

function project(opts = {}) {
  const { ctx: G, inspect: I } = loadGasProject({ now: NOW, ...opts });
  const out = (o) => { assert.equal(o.getMimeType(), 'application/json'); return JSON.parse(o.getContent()); };
  const P = {
    G, I,
    get token() { return I.properties().API_TOKEN; },
    get pin() { return I.properties().ADMIN_PIN; },
    now: () => I.clock.now().getTime(),
    advance: (sec) => I.clock.advance(sec * 1000),
    post: (req) => out(G.doPost({ postData: { contents: JSON.stringify(req), type: 'text/plain' }, parameter: {} })),
    get: (parameter) => out(G.doGet({ parameter })),
    call: (action, params = {}) => P.post({ action, token: P.token, device: 'Планшет лінії 1', ...params }),
    admin: (action, params = {}) => P.post({ action, token: P.token, device: 'Кабінет керівника', admin: P.pin, ...params }),
    ok(r) { assert.equal(r.ok, true, 'очікувався ok: ' + JSON.stringify(r).slice(0, 600)); return r; },
    save(table, row) { return P.ok(P.admin('save', { table, row })).row; },
    sheet: (table) => I.sheet(SCHEMA[table].sheet),
    rows: (table) => I.sheet(SCHEMA[table].sheet).records(),
    row: (table, id) => P.rows(table).find((r) => r.ID === id)
  };
  G.setup();
  P.save('lines', { id: 'L1', name: 'Лінія фасування №1' });
  P.save('devices', { id: 'A5', name: 'Шафа · A5' });
  P.key = P.ok(P.admin('device_key', { id: 'A5' })).key;
  P.save('sensors', { id: 'S1', device_id: 'A5', channel: 1, line_id: 'L1', name: 'Вихід лінії 1' });
  P.seq = 0;
  P.ingest = (ch, extra = {}) => P.post({ action: 'ingest', dev: 'A5', key: P.key, boot: 77, seq: ++P.seq, ch, ...extra });
  return P;
}
const allCells = (P) => JSON.stringify(P.I.sheetNames().map((n) => P.I.sheet(n).values()));

describe('сервер: контролер через HTTP', () => {
  test('ingest працює без токена планшетів — за ключем контролера; чужий ключ — BAD_DEVICE; інші дії без токена — як і раніше', () => {
    const P = project();
    const r = P.ok(P.ingest([[100, 5, -1]]));
    assert.equal(r.dev, 'A5'); assert.equal(r.events, 0); assert.deepEqual(r.mg, [0]);
    assert.equal(P.post({ action: 'ingest', dev: 'A5', key: 'не той ключ', boot: 77, seq: 99, ch: [[1]] }).error, 'BAD_DEVICE');
    assert.equal(P.post({ action: 'ingest', dev: 'A5', boot: 77, seq: 99, ch: [[1]] }).error, 'BAD_DEVICE');
    // токен планшетів ключа контролера не замінює, а ключ контролера не відкриває інших дій
    assert.equal(P.post({ action: 'ingest', token: P.token, dev: 'A5', boot: 77, seq: 99, ch: [[1]] }).error, 'BAD_DEVICE');
    assert.equal(P.post({ action: 'bootstrap', dev: 'A5', key: P.key }).error, 'BAD_TOKEN');
    assert.equal(P.post({ action: 'event', dev: 'A5', key: P.key, line_id: 'L1', state: 'run' }).error, 'BAD_TOKEN');
    assert.equal(P.post({ action: 'device_key', dev: 'A5', key: P.key, id: 'A5' }).error, 'BAD_TOKEN');
    assert.equal(P.call('device_key', { id: 'A5' }).error, 'ADMIN_REQUIRED');
    const d = P.row('devices', 'A5');
    assert.ok(d['Останній звʼязок'] instanceof Date);
    assert.equal(P.row('sensors', 'S1')['Лічильник контролера'], 100);
  });

  test('повний цикл через /exec: ручний запуск → імпульси → простій від датчика → причина з планшета → запуск від датчика', () => {
    const P = project();
    P.ok(P.call('event', { line_id: 'L1', state: 'run', operator: 'Олена' }));
    P.ok(P.ingest([[0, -1, -1]]));
    P.advance(60);
    P.ok(P.ingest([[45, 0, 50, 1, 14, 0]]));
    const lastPulse = P.now();
    P.advance(130);
    const r = P.ok(P.ingest([[45, 130, -1, 1, 14, 0]]));
    assert.equal(r.events, 1);
    let evs = P.rows('events');
    assert.equal(evs.length, 2);
    assert.equal(evs[1]['Стан'], 'Простій'); assert.equal(evs[1]['Підтвердження особи'], 'Датчик');
    assert.equal(evs[1]['Час'].getTime(), lastPulse);
    assert.equal(evs[1]['Оператор'], 'Олена');
    const boot = P.ok(P.call('bootstrap'));
    assert.equal(boot.status.L1.state, 'stop'); assert.equal(boot.status.L1.reason, '');
    assert.equal(boot.status.L1.need_reason, true); assert.equal(boot.status.L1.auth, 'sensor');
    assert.equal(boot.sensors.L1.online, true); assert.equal(boot.sensors.L1.today, 45);
    assert.equal(boot.devices, undefined);
    P.ok(P.call('event_reason', { event_id: boot.status.L1.event_id, ts: boot.status.L1.since, reason: 'Перерва', operator: 'Олена' }));
    evs = P.rows('events');
    assert.equal(evs[1]['Причина'], 'Перерва'); assert.equal(evs[1]['Хто вказав причину'], 'Олена');
    assert.equal(evs[1]['Причину підтверджено'], 'Немає в списку персоналу');
    P.advance(300);
    assert.equal(P.ok(P.ingest([[49, 2, 30, 2, 444, 0]])).events, 1);
    evs = P.rows('events');
    assert.equal(evs[2]['Стан'], 'Працює'); assert.equal(evs[2]['Час'].getTime(), P.now() - 30000);
    const s = P.row('sensors', 'S1');
    assert.equal(s['Усього імпульсів'], 49); assert.equal(s['Мікрозупинок за годину'], 1, 'пауза, що стала простоєм, мікрозупинкою не рахується');
    assert.equal(P.row('lines', 'L1')['Поточний стан'], 'Працює');
  });

  test('GET зі стислими каналами (як надсилає прошивка) і JSONP-обгортка не потрібна', () => {
    const P = project();
    P.ok(P.get({ action: 'ingest', dev: 'A5', key: P.key, v: '1', boot: '555', seq: '1', up: '12', rssi: '-71', fw: 'lines-a5 1.0', c: '10.3.-1.0.0.0_0.-1.-1.0.0.0' }));
    P.advance(60);
    const r = P.ok(P.get({ action: 'ingest', dev: 'A5', key: P.key, v: '1', boot: '555', seq: '2', c: '70.1.55.0.0.0_0.-1.-1.0.0.0' }));
    assert.deepEqual(r.mg, [0, 0]);
    assert.equal(P.row('sensors', 'S1')['Усього імпульсів'], 60);
    const d = P.row('devices', 'A5');
    assert.equal(d['Прошивка'], 'lines-a5 1.0'); assert.equal(d['Wi-Fi, дБм'], -71); assert.equal(String(d['Запуск контролера']), '555');
    assert.equal(P.get({ action: 'ingest', dev: 'A5', key: 'xx', boot: '555', seq: '3', c: '70' }).error, 'BAD_DEVICE');
  });

  test('той самий контролер частіше ніж раз на 5 с не обробляється (skipped), пізніше — так; повтор seq — dup', () => {
    const P = project();
    P.ok(P.ingest([[0, -1, -1]]));
    const quick = P.ok(P.ingest([[10, 0, 1]]));
    assert.equal(quick.skipped, true);
    assert.equal(P.row('sensors', 'S1')['Лічильник контролера'], 0);
    // невірний ключ «skipped» не отримує
    assert.equal(P.post({ action: 'ingest', dev: 'A5', key: 'zz', boot: 77, seq: 50, ch: [[1]] }).error, 'BAD_DEVICE');
    P.advance(6);
    const r = P.ok(P.ingest([[10, 5, 6]]));
    assert.equal(r.skipped, undefined);
    assert.equal(P.row('sensors', 'S1')['Усього імпульсів'], 10);
    P.advance(6);
    const dup = P.ok(P.post({ action: 'ingest', dev: 'A5', key: P.key, boot: 77, seq: 1, ch: [[999, 0, 0]] }));
    assert.equal(dup.dup, true);
    assert.equal(P.row('sensors', 'S1')['Усього імпульсів'], 10);
  });

  test('запис контролера йде під блокуванням: зайняте блокування → LOCKED, дані не втрачаються (наростаючий лічильник)', () => {
    const P = project();
    P.ok(P.ingest([[0, -1, -1]]));
    P.advance(60);
    P.I.lock.hold();
    assert.equal(P.ingest([[30, 1, 40]]).error, 'LOCKED');
    P.I.lock.release();
    P.advance(60);
    P.ok(P.ingest([[55, 1, 100]]));
    assert.equal(P.row('sensors', 'S1')['Усього імпульсів'], 55);
  });

  test('ключ контролера ніде не зберігається й не журналюється: клітинки, кеш, журнал виконання, відповіді', () => {
    const P = project();
    P.ok(P.ingest([[0, -1, -1]]));
    P.advance(60);
    P.ok(P.ingest([[20, 1, 30]]));
    P.post({ action: 'ingest', dev: 'A5', key: P.key + 'x', boot: 77, seq: 9, ch: [[1]] });
    const hash = P.row('devices', 'A5')['Ключ (хеш)'];
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.ok(!allCells(P).includes(P.key), 'клітинки');
    assert.ok(!JSON.stringify(P.I.logs).includes(P.key), 'журнал виконання');
    assert.ok(!P.I.cache.keys().some((k) => k.includes(P.key) || String(P.I.cache.get(k)).includes(P.key)), 'кеш');
    for (const r of [P.call('bootstrap'), P.admin('bootstrap'), P.admin('dashboard'), P.call('line', { line_id: 'L1' })]) {
      const text = JSON.stringify(P.ok(r));
      assert.ok(!text.includes(P.key) && !text.includes(hash));
    }
    const kc = P.sheet('devices').col('Ключ (хеш)');
    assert.match(P.sheet('devices').noteAt(1, kc), /хеш ключа контролера/);
  });

  test('меню «Ключ контролера»: ключ показано у вікні один раз, у журнал не потрапляє; невідомий контролер — помилка', () => {
    const P = project({ ui: true });
    P.I.ui.reply('A5');
    const r = J(P.G.newDeviceKey());
    assert.equal(r.ok, true);
    assert.match(r.key, KEY_RE);
    assert.notEqual(r.key, P.key);
    const alert = P.I.ui.alerts.at(-1);
    assert.ok(JSON.stringify(alert).includes(r.key));
    assert.ok(!JSON.stringify(P.I.logs).includes(r.key));
    assert.ok(!allCells(P).includes(r.key));
    assert.equal(P.ingest([[1]]).error, 'BAD_DEVICE', 'попередній ключ більше не діє');
    P.key = r.key;
    P.ok(P.ingest([[1]]));
    assert.equal(J(P.G.newDeviceKey('нема')).ok, false);
    P.G.onOpen({});
    const item = P.I.ui.menus.at(-1).items.find((x) => x.fn === 'newDeviceKey');
    assert.equal(item.caption, 'Ключ контролера (датчики ліній)');
    // вікно закрили без відповіді — ключ не змінюється
    const cancelled = J(P.G.newDeviceKey());
    assert.equal(cancelled.ok, false); assert.equal(cancelled.cancelled, true);
    P.ok(P.ingest([[2]]));
  });

  test('setup створює аркуші «Контролери», «Датчики», «Випуск»; година випуску записується рядком', () => {
    const P = project();
    for (const t of ['devices', 'sensors', 'output']) assert.ok(P.I.sheetNames().includes(SCHEMA[t].sheet), t);
    assert.deepEqual(P.sheet('output').header(), SCHEMA.output.cols.map((c) => c.t));
    P.ok(P.call('event', { line_id: 'L1', state: 'run' }));
    P.ok(P.ingest([[0, -1, -1]]));
    P.advance(60);
    P.ok(P.ingest([[30, 1, 50]]));
    P.advance(3600);
    P.ok(P.ingest([[30, 3601, -1]]));
    const out = P.rows('output');
    assert.equal(out.length, 1);
    assert.equal(out[0]['Імпульсів'], 30); assert.equal(out[0]['ID лінії'], 'L1'); assert.equal(out[0]['ID датчика'], 'S1');
    const d = P.ok(P.admin('dashboard', { days: 1 }));
    assert.equal(d.output.L1.qty, 30);
  });
});
