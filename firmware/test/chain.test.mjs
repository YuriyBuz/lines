// Ланцюжок «прошивка → сервер» без плати. Логіка lines_counter.h, зібрана для комп'ютера (chain.cpp), надсилає
// повідомлення справжньому Server.gs в емуляторі (tools/dev-server.mjs) — за власним розкладом, як на платі.
// Час один на двох: тест рухає і годинник прошивки, і годинник сервера. Запуск — sh firmware/test/run.sh
// (із LINES_CHAIN_LOG=1 — ще й покроковий журнал: що надсилав контролер і що записав сервер).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { startDevServer } from '../../tools/dev-server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = process.env.LINES_CHAIN_BIN || resolve(HERE, '.deps/chain');
const TOKEN = 'chain-token-0123456789ab', PIN = '4321';

/* прошивка: по одній команді — по одному рядку відповіді */
function firmware() {
  const p = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const rl = createInterface({ input: p.stdout });
  const waiting = [];
  rl.on('line', (l) => { const w = waiting.shift(); if (w) w(l); });
  return {
    cmd(s) { return new Promise((done) => { waiting.push(done); p.stdin.write(s + '\n'); }); },
    close() { p.stdin.end(); }
  };
}

test('прошивка (lines_counter.h) і Server.gs разом: відлік, простій від датчика, запуск за пів хвилини, мікрозупинка, перерва звʼязку, перезапуск контролера', {
  skip: existsSync(BIN) ? false : 'немає зібраної прошивки для комп\'ютера — запустіть sh firmware/test/run.sh'
}, async () => {
  const srv = await startDevServer({ port: 0, quiet: true, seed: true, token: TOKEN, adminPin: PIN });
  const fw = firmware();
  try {
    const post = (body) => fetch(srv.endpoint, { method: 'POST', body: JSON.stringify({ token: srv.token, device: 'chain', ...body }) }).then((r) => r.json());
    const admin = (action, body = {}) => post({ action, admin: PIN, ...body });
    const ok = (r, what) => { assert.equal(r && r.ok, true, what + ': ' + JSON.stringify(r).slice(0, 300)); return r; };

    // годинник: початок — друга хвилина наступної години, щоб сценарій на чверть години не перетнув межу години
    const base = (Math.floor(Date.now() / 3600000) + 1) * 3600000 + 120000;
    let elapsed = 0, online = true;
    const now = () => base + elapsed;
    srv.project.inspect.clock.set(now);

    ok(await admin('save', { table: 'devices', row: { id: 'A5', name: 'Шафа · контролер ліній' } }), 'контролер');
    const key = ok(await admin('device_key', { id: 'A5' }), 'ключ').key;
    ok(await admin('save', { table: 'sensors', row: { id: 'SN1', device_id: 'A5', channel: 1, line_id: 'L1', name: 'Вихід лінії 1' } }), 'датчик');

    const posts = [];                    // {at, n, boot, body, result} — усі спроби надсилання
    /* секунда за секундою, як щосекундна перевірка в lines-a5.yaml; rate — виробів за секунду на вході DI1 */
    async function step(sec, rate) {
      for (let i = 0; i < sec; i++) {
        assert.equal(await fw.cmd(rate > 0 ? `products 0 ${rate} ${Math.round(1000 / rate)}` : 'idle 1000'), 'ok');
        elapsed += 1000;
        if ((await fw.cmd('due')) !== '1') continue;
        const url = await fw.cmd(`post ${srv.endpoint} ${key}`);
        const q = new URL(url).searchParams;
        const sent = { at: now(), n: Number(q.get('c').split('_')[0].split('.')[0]), boot: q.get('boot') };
        if (!online) { posts.push({ ...sent, body: null, result: await fw.cmd('fail') }); continue; }
        const text = await (await fetch(url)).text();
        posts.push({ ...sent, body: JSON.parse(text), result: await fw.cmd('reply 200 ' + text) });
      }
    }
    const sheet = (name) => srv.project.inspect.sheet(name).records();
    const sensor = () => sheet('Датчики').find((r) => r['ID'] === 'SN1');
    const events = () => sheet('Журнал стану').filter((r) => r['ID лінії'] === 'L1' && r['Час'].getTime() >= base - 1000 && !r['Анульовано'])
      .sort((a, b) => a['Час'] - b['Час'] || a['Записано'] - b['Записано']);
    const near = (date, ms, what) => assert.ok(Math.abs(date.getTime() - ms) <= 2500, `${what}: ${date.toISOString()} проти ${new Date(ms).toISOString()}`);
    const lastOk = () => posts.filter((p) => p.body && p.body.ok && !p.body.dup && !p.body.skipped).at(-1);
    /* лічильник сервера збігається з лічильником прошивки на момент останнього обробленого повідомлення */
    const inSync = (what) => assert.equal(sensor()['Усього імпульсів'], lastOk().n, what);
    const gaps = () => {
      const out = sheet('Випуск').filter((r) => r['ID датчика'] === 'SN1');
      const s = sensor();
      return { n: out.reduce((a, r) => a + (r['Мікрозупинок'] || 0), 0) + (s['Мікрозупинок за годину'] || 0),
        s: out.reduce((a, r) => a + (r['Мікрозупинки, с'] || 0), 0) + (s['Мікрозупинки за годину, с'] || 0) };
    };

    // 1. оператор запускає лінію; перше повідомлення контролера — лише початок відліку
    ok(await post({ action: 'event', line_id: 'L1', state: 'run', operator: 'Сергій Ткаченко', staff_id: 'S4' }), 'запуск');
    await step(2, 0);
    assert.equal(posts.length, 1, 'перше повідомлення — одразу після запуску контролера');
    assert.match(posts[0].result, /^OK · №1$/);
    assert.deepEqual(posts[0].body.mg, [0, 0, 0, 0, 0, 0, 0, 0]);

    // 2. три хвилини роботи, 2 вироби за секунду: позачергове повідомлення за пів хвилини, далі щохвилини
    await step(180, 2);
    assert.ok(posts.length >= 4 && posts.length <= 5, 'повідомлень за 3 хв: ' + posts.length);
    assert.ok(posts.every((p) => p.body.ok && !p.body.dup && !p.body.skipped && !p.body.events), 'жодних подій і пропусків: ' + JSON.stringify(posts.map((p) => p.result)));
    assert.ok(posts[1].at - base >= 31000 && posts[1].at - base <= 34000, 'позачергове — через 30 с після першого виробу');
    inSync('після трьох хвилин роботи');
    assert.ok(sensor()['Усього імпульсів'] >= 300);
    assert.deepEqual(events().map((e) => e['Стан']), ['Працює']);

    // 3. лінія стала: сервер сам записує «Простій» від останнього виробу; планшет просить причину
    const stoppedAt = now();
    await step(200, 0);
    let ev = events();
    assert.deepEqual(ev.map((e) => e['Стан']), ['Працює', 'Простій']);
    assert.equal(ev[1]['Підтвердження особи'], 'Датчик'); assert.equal(ev[1]['Причина'], '');
    near(ev[1]['Час'], stoppedAt - 500, 'простій — від останнього виробу');
    const seen = posts.find((p) => p.body && p.body.events === 1);
    assert.ok(seen.at - stoppedAt >= 120000 && seen.at - stoppedAt <= 181000, 'помічено за 2–3 хв тиші');
    let st = ok(await post({ action: 'bootstrap' }), 'bootstrap').status.L1;
    assert.equal(st.state, 'stop'); assert.equal(st.need_reason, true);

    // 4. лінія пішла: приблизно за пів хвилини сервер записує «Працює» від першого виробу
    const resumedAt = now();
    const before = posts.length;
    await step(45, 2);
    ev = events();
    assert.deepEqual(ev.map((e) => e['Стан']), ['Працює', 'Простій', 'Працює']);
    assert.equal(ev[2]['Підтвердження особи'], 'Датчик');
    near(ev[2]['Час'], resumedAt, 'запуск — від першого виробу');
    const woke = posts.slice(before).find((p) => p.body && p.body.events === 1);
    assert.ok(woke && woke.at - resumedAt >= 30000 && woke.at - resumedAt <= 34000, 'планшет дізнається про запуск за пів хвилини');
    st = ok(await post({ action: 'bootstrap' }), 'bootstrap').status.L1;
    assert.equal(st.state, 'run');
    assert.deepEqual(gaps(), { n: 0, s: 0 }, 'пауза, що стала простоєм, — не мікрозупинка');

    // 5. коротка пауза 15 с усередині роботи — мікрозупинка
    await step(30, 2); await step(15, 0); await step(70, 2);
    const g = gaps();
    assert.equal(g.n, 1); assert.ok(g.s >= 14 && g.s <= 17, 'мікрозупинка ≈ 15 с: ' + g.s);
    assert.deepEqual(events().map((e) => e['Стан']), ['Працює', 'Простій', 'Працює']);
    inSync('після мікрозупинки');

    // 6. лінія стала, а за хвилину зник звʼязок; лінія пішла знову, поки звʼязку не було. Після відновлення сервер
    //    записує і простій (від останнього виробу), і запуск (від першого) — заднім числом
    const paused = now();
    await step(70, 0);
    online = false;
    await step(80, 0);
    const back = now();
    await step(60, 2);
    assert.ok(posts.slice(-3).some((p) => p.body === null), 'поки звʼязку немає, спроби тривають');
    assert.deepEqual(events().map((e) => e['Стан']), ['Працює', 'Простій', 'Працює'], 'без звʼязку сервер нічого не знає');
    online = true;
    await step(70, 2);
    ev = events();
    assert.deepEqual(ev.map((e) => e['Стан']), ['Працює', 'Простій', 'Працює', 'Простій', 'Працює']);
    near(ev[3]['Час'], paused - 500, 'простій — від останнього виробу до паузи');
    assert.match(ev[3]['Примітка'], /після завершення паузи/);
    near(ev[4]['Час'], back, 'запуск — від першого виробу після паузи');
    assert.ok(posts.some((p) => p.body && p.body.events === 2), 'обидві події — одним повідомленням');
    inSync('після перерви звʼязку: вироби, пораховані без мережі, дійшли');
    assert.equal(gaps().n, 1, 'нових «мікрозупинок» перерва не додала');
    assert.equal(Number(await fw.cmd('count 0')) >= lastOk().n, true);

    // 7. шафу вимкнули на 20 с, лінія працювала далі: контролер починає відлік з нуля і з новим номером запуску.
    //    Сервер додає нові вироби до вже врахованих; вироби за час без живлення не пораховані; хибних подій немає
    await step(25, 2);
    const totalBefore = sensor()['Усього імпульсів'];
    inSync('перед вимкненням шафи');
    const bootBefore = lastOk().boot;
    assert.equal(await fw.cmd('reboot'), 'ok');
    elapsed += 20000;
    await step(100, 2);
    assert.notEqual(lastOk().boot, bootBefore, 'після перезапуску — інший номер запуску');
    assert.ok(lastOk().n < 250, 'відлік контролера почався з нуля: ' + lastOk().n);
    assert.equal(sensor()['Усього імпульсів'], totalBefore + lastOk().n, 'сервер продовжив свій лічильник');
    assert.deepEqual(events().map((e) => e['Стан']), ['Працює', 'Простій', 'Працює', 'Простій', 'Працює'], 'коротке вимкнення шафи — не простій');

    // 8. лінія стала, шафа без живлення 5 хв, лінія пішла — сервер записує простій від останнього відомого виробу
    //    (із приміткою про перезапуск контролера) і запуск від першого виробу після ввімкнення
    await step(70, 2);
    const lastKnown = lastOk().at;                       // останнє повідомлення до вимкнення: вироби йшли до цієї секунди
    assert.equal(await fw.cmd('reboot'), 'ok');
    elapsed += 300000;
    const powered = now();
    await step(50, 2);
    ev = events();
    assert.deepEqual(ev.map((e) => e['Стан']), ['Працює', 'Простій', 'Працює', 'Простій', 'Працює', 'Простій', 'Працює']);
    near(ev[5]['Час'], lastKnown - 500, 'простій — від останнього виробу, про який сервер знав');
    assert.match(ev[5]['Примітка'], /Контролер перезапускався/);
    near(ev[6]['Час'], powered + 1000, 'запуск — від першого виробу після ввімкнення');
    if (process.env.LINES_CHAIN_LOG) {                   // покроковий журнал: LINES_CHAIN_LOG=1 sh firmware/test/run.sh
      const at = (ms) => ((ms - base) / 1000).toFixed(0).padStart(4) + ' с';
      for (const p of posts) console.log(at(p.at), 'контролер →', 'n=' + p.n, '·', p.result);
      for (const e of events()) console.log(at(e['Час'].getTime()), 'сервер:', e['Стан'], '·', e['Підтвердження особи'], e['Причина'] ? '· ' + e['Причина'] : '', e['Примітка'] ? '· ' + e['Примітка'] : '');
    }
  } finally {
    fw.close();
    await srv.close();
  }
});
