#!/usr/bin/env node
/* =====================================================================
   FOODLINE · Лінії — віртуальний контролер датчиків (tools/virtual-controller.mjs), без залежностей.
   Надсилає серверу ті самі повідомлення, що й справжній контролер у шафі (протокол — docs/sensors.md):
   наростаючі лічильники входів, час останнього й першого імпульсу, мікропаузи. Ним можна перевірити
   весь ланцюжок — сервер, планшети, звіти — ще до того, як шафу зібрано й датчики встановлено.

   ЗАПУСК
     node tools/virtual-controller.mjs --url <адреса …/exec> --dev <ID контролера> --key <ключ контролера>
          [--channels 1,2,3]   входи, на яких «іде продукція» (типово 1)
          [--rate 40]          виробів за хвилину на кожному вході
          [--every 60]         як часто надсилати, с (сервер ігнорує частіше ніж раз на 5 с)
          [--plan run:600,stop:240]   сценарій по колу: скільки секунд лінія працює і стоїть (типово — працює весь час)
          [--micro 0.02]       імовірність мікропаузи 10–40 с за кожну секунду роботи
     Ключ можна передати й змінною середовища LINES_DEVICE_KEY (щоб він не лишався в історії команд).
     Локальний емулятор: npm run dev → у «Керівництво → Обладнання» додайте контролер, створіть ключ, додайте датчик →
       node tools/virtual-controller.mjs --url http://127.0.0.1:8787/exec --dev A5 --key … --plan run:120,stop:150 --every 15
     Зупинка — Ctrl+C. Дані, які він надішле, — справжні записи в таблиці: для проби заведіть окрему тестову лінію
     або потім вимкніть тестовий датчик.

   У КОДІ (тести)
     import { VirtualController } from '../tools/virtual-controller.mjs';
     const vc = new VirtualController({ url, dev: 'A5', key, channels: 8, now: () => Date.now() });
     vc.pulse(1, 30, { over: 50 });   // 30 імпульсів на вході 1: перший 50 с тому, останній щойно
     vc.gap(1, 15); vc.block(1, 40); vc.reboot();
     const r = await vc.post();       // відповідь сервера {ok, t, dev, events, mg} (або {ok:false, error})
   ===================================================================== */

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export class VirtualController {
  constructor(o = {}) {
    this.url = String(o.url || '');
    this.dev = String(o.dev || '');
    this.key = String(o.key || '');
    this.fw = o.fw || 'virtual 1.0';
    this.now = o.now || (() => Date.now());
    this.fetch = o.fetch || globalThis.fetch;
    this.n = Math.max(1, Math.min(16, o.channels || 8));
    this.startedAt = this.now();
    this.reboot();
  }
  /* перезапуск: лічильники з нуля, новий номер запуску */
  reboot() {
    this.boot = 1 + Math.floor(Math.random() * 0xfffffffe);
    this.seq = 0;
    this.startedAt = this.now();
    this.ch = Array.from({ length: this.n }, () => ({ n: 0, last: null, first: null, gaps: 0, gap_s: 0, blk: 0 }));
    return this;
  }
  /* count імпульсів на вході i (з 1): перший — over секунд тому, останній — ago секунд тому */
  pulse(i, count, o = {}) {
    const x = this.ch[i - 1], t = this.now();
    if (!x || !(count > 0)) return this;
    x.n += Math.floor(count);
    x.last = t - (o.ago || 0) * 1000;
    if (x.first === null) x.first = t - (o.over || o.ago || 0) * 1000;
    return this;
  }
  /* мікропауза sec секунд між імпульсами на вході i */
  gap(i, sec) { const x = this.ch[i - 1]; if (x) { x.gaps += 1; x.gap_s += Math.round(sec); } return this; }
  /* промінь датчика на вході i перекрито вже sec секунд (0 — вільний) */
  block(i, sec) { const x = this.ch[i - 1]; if (x) x.blk = Math.max(0, Math.round(sec)); return this; }
  /* стислий запис каналів: n.idle.first.gaps.gap_s.blk через «_» (−1 — «немає») */
  compact() {
    const t = this.now(), ago = (v) => (v === null ? -1 : Math.max(0, Math.round((t - v) / 1000)));
    return this.ch.map((x) => [x.n, ago(x.last), ago(x.first), x.gaps, x.gap_s, x.blk].join('.')).join('_');
  }
  params() {
    return { action: 'ingest', dev: this.dev, key: this.key, v: 1, boot: this.boot, seq: ++this.seq,
      up: Math.max(0, Math.round((this.now() - this.startedAt) / 1000)), rssi: -55 - Math.floor(Math.random() * 15), fw: this.fw, c: this.compact() };
  }
  /* надіслати лічильники (GET, як прошивка) → відповідь сервера; мережева помилка → {ok:false, error:'NETWORK'} */
  async post() {
    const q = new URLSearchParams();
    const p = this.params();
    Object.keys(p).forEach((k) => q.set(k, String(p[k])));
    let r;
    try {
      const res = await this.fetch(this.url + (this.url.includes('?') ? '&' : '?') + q.toString(), { redirect: 'follow' });
      r = await res.json();
    } catch (e) {
      return { ok: false, error: 'NETWORK', message: String(e && e.message || e) };
    }
    // сервер прийняв дані — «перший імпульс» наступного повідомлення рахується заново
    if (r && r.ok && !r.dup && !r.skipped && !r.failed) this.ch.forEach((x) => { x.first = null; });
    return r;
  }
}

/* ------------------------------ запуск з командного рядка ------------------------------ */
function parseArgs(argv) {
  const o = { channels: [1], rate: 40, every: 60, plan: [], micro: 0.02 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === '--url') o.url = next();
    else if (a === '--dev') o.dev = next();
    else if (a === '--key') o.key = next();
    else if (a === '--channels') o.channels = String(next()).split(',').map(Number).filter((n) => n >= 1 && n <= 16);
    else if (a === '--rate') o.rate = Number(next());
    else if (a === '--every') o.every = Math.max(5, Number(next()));
    else if (a === '--micro') o.micro = Number(next());
    else if (a === '--plan') {
      o.plan = String(next()).split(',').map((s) => { const m = /^(run|stop):(\d+)$/.exec(s.trim()); return m ? { mode: m[1], sec: Number(m[2]) } : null; }).filter(Boolean);
    } else if (a === '--help' || a === '-h') o.help = true;
  }
  if (!o.key && process.env.LINES_DEVICE_KEY) o.key = process.env.LINES_DEVICE_KEY;
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || !o.url || !o.dev || !o.key) {
    console.log('Віртуальний контролер датчиків ліній.\n' +
      '  node tools/virtual-controller.mjs --url <…/exec> --dev <ID> --key <ключ> [--channels 1,2] [--rate 40] [--every 60] [--plan run:600,stop:240] [--micro 0.02]\n' +
      '  ключ можна задати змінною LINES_DEVICE_KEY. Докладніше — на початку цього файлу та в docs/sensors.md.');
    process.exit(o.help ? 0 : 1);
  }
  const vc = new VirtualController({ url: o.url, dev: o.dev, key: o.key, channels: Math.max(8, ...o.channels) });
  const st = o.channels.map(() => ({ acc: 0, pause: 0, pauseLen: 0 }));
  let phase = 0, left = o.plan.length ? o.plan[0].sec : Infinity, sinceSend = o.every - 3;
  const running = () => !o.plan.length || o.plan[phase].mode === 'run';
  console.log('Віртуальний контролер «' + o.dev + '»: входи ' + o.channels.join(', ') + ', ' + o.rate + ' виробів/хв, повідомлення кожні ' + o.every + ' с' +
    (o.plan.length ? ', сценарій ' + o.plan.map((p) => p.mode + ' ' + p.sec + ' с').join(' → ') : '') + '. Ctrl+C — зупинити.');
  const tick = async () => {
    if (running()) {
      o.channels.forEach((c, i) => {
        const s = st[i];
        if (s.pause > 0) { s.pause--; if (!s.pause) vc.gap(c, s.pauseLen); return; }
        if (Math.random() < o.micro) { s.pauseLen = 10 + Math.floor(Math.random() * 30); s.pause = s.pauseLen; return; }
        s.acc += o.rate / 60;
        const k = Math.floor(s.acc);
        if (k > 0) { s.acc -= k; vc.pulse(c, k); }
      });
    }
    if (--left <= 0 && o.plan.length) {
      phase = (phase + 1) % o.plan.length; left = o.plan[phase].sec;
      console.log(new Date().toLocaleTimeString() + '  лінія ' + (running() ? 'працює' : 'стоїть') + ' ' + o.plan[phase].sec + ' с');
    }
    if (++sinceSend >= o.every) {
      sinceSend = 0;
      const r = await vc.post();
      const counts = o.channels.map((c) => 'DI' + c + '=' + vc.ch[c - 1].n).join(' ');
      console.log(new Date().toLocaleTimeString() + '  ' + counts + '  → ' + (r && r.ok ? 'прийнято' + (r.events ? ', змін стану: ' + r.events : '') + (r.skipped ? ' (пропущено: зачасто)' : '') :
        'ПОМИЛКА ' + (r && (r.error || '')) + ' ' + (r && r.message || '')));
      if (r && r.error === 'BAD_DEVICE') { console.log('Сервер не прийняв ID або ключ контролера — перевірте їх у «Керівництво → Обладнання».'); process.exit(2); }
    }
  };
  setInterval(() => { tick().catch((e) => console.log('помилка: ' + e.message)); }, 1000);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
