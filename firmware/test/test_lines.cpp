// Перевірка логіки lines_counter.h на комп'ютері з імітацією входів і часу. Не частина прошивки.
#include <cstring>
#include <map>
#include <new>
#include <string>
#include <vector>

#include "fake.h"

// Жодного виділення пам'яті під блокуванням.
void *operator new(std::size_t n) {
  assert(fake::crit_depth == 0);
  void *p = std::malloc(n ? n : 1);
  if (!p) throw std::bad_alloc();
  return p;
}
void operator delete(void *p) noexcept { std::free(p); }
void operator delete(void *p, std::size_t) noexcept { std::free(p); }

#include "lines_counter.h"

static int g_checks = 0, g_fail = 0;
#define CHECK(cond) \
  do { \
    g_checks++; \
    if (!(cond)) { g_fail++; fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); } \
  } while (0)
#define CHECK_EQ(a, b) \
  do { \
    g_checks++; \
    auto va = (a); auto vb = (b); \
    if (!(va == vb)) { g_fail++; fprintf(stderr, "FAIL %s:%d: %s == %s (%s vs %s)\n", __FILE__, __LINE__, #a, #b, str(va).c_str(), str(vb).c_str()); } \
  } while (0)

static std::string str(const std::string &s) { return s; }
static std::string str(const char *s) { return s ? s : "(null)"; }
static std::string str(long long v) { return std::to_string(v); }
static std::string str(unsigned long long v) { return std::to_string(v); }
static std::string str(long v) { return std::to_string(v); }
static std::string str(unsigned long v) { return std::to_string(v); }
static std::string str(int v) { return std::to_string(v); }
static std::string str(unsigned v) { return std::to_string(v); }
static std::string str(bool v) { return v ? "true" : "false"; }
static std::string str(double v) { return std::to_string(v); }

static const int PINS[8] = {4, 5, 6, 7, 8, 9, 10, 11};
static const char *URL = "https://script.example.invalid/macros/s/DEPLOYMENT/exec";
static const char *KEY = "KEY0123456789abcdefKEY0123456789";

static void set_obj(int ch, bool present, bool object_when_active = false) {
  // типова полярність: виріб перекрив промінь → струму на вході немає → на ніжці 1
  const bool active = (present == object_when_active);
  fake::level[PINS[ch]] = active ? 0 : 1;
}
static void run_ms(long ms) {
  for (long i = 0; i < ms; i++) {
    fake::now_us += 1000;
    fake::timer_cb(fake::timer_arg);
  }
}
static void run_s(long s) { run_ms(s * 1000); }
// один виріб: block_ms перекриття, потім gap_ms вільного променя
static void product(int ch, long block_ms = 40, long gap_ms = 160) {
  set_obj(ch, true);
  run_ms(block_ms);
  set_obj(ch, false);
  run_ms(gap_ms);
}
static void reset(long boot_ms = 1000, int unwired_mask = 0, int wake_delay_s = 25) {
  lines::g = lines::State();
  fake::now_us = boot_ms * 1000;
  fake::inputs = fake::pulled_up = 0;
  fake::timer_cb = nullptr;
  fake::timer_started = false;
  fake::timer_fail = false;
  for (int i = 0; i < 8; i++) fake::level[PINS[i]] = (unwired_mask >> i) & 1 ? 1 : 0;
  lines::begin("A5", "lines-8di/0.1.0", {4, 5, 6, 7, 8, 9, 10, 11}, {false, false, false, false, false, false, false, false},
               {5, 5, 5, 5, 5, 5, 5, 5}, {100, 100, 100, 100, 100, 100, 100, 100}, {10, 10, 10, 10, 10, 10, 10, 10}, wake_delay_s);
}
static std::map<std::string, std::string> query(const std::string &url) {
  std::map<std::string, std::string> m;
  size_t q = url.find('?');
  m["__base"] = url.substr(0, q);
  std::string rest = q == std::string::npos ? "" : url.substr(q + 1);
  size_t pos = 0;
  while (pos <= rest.size() && !rest.empty()) {
    size_t amp = rest.find('&', pos);
    std::string kv = rest.substr(pos, amp == std::string::npos ? std::string::npos : amp - pos);
    size_t eq = kv.find('=');
    m[kv.substr(0, eq)] = eq == std::string::npos ? "" : kv.substr(eq + 1);
    if (amp == std::string::npos) break;
    pos = amp + 1;
  }
  return m;
}
static std::vector<std::vector<long long>> chans(const std::string &c) {
  std::vector<std::vector<long long>> out;
  size_t pos = 0;
  while (true) {
    size_t us = c.find('_', pos);
    std::string one = c.substr(pos, us == std::string::npos ? std::string::npos : us - pos);
    std::vector<long long> f;
    size_t p = 0;
    while (true) {
      size_t dot = one.find('.', p);
      f.push_back(std::stoll(one.substr(p, dot == std::string::npos ? std::string::npos : dot - p)));
      if (dot == std::string::npos) break;
      p = dot + 1;
    }
    out.push_back(f);
    if (us == std::string::npos) break;
    pos = us + 1;
  }
  return out;
}
static std::vector<std::vector<long long>> post_chans(std::string *url_out = nullptr) {
  std::string u = lines::start_post(URL, KEY, -61);
  if (url_out) *url_out = u;
  return chans(query(u)["c"]);
}
static const char *OK_BODY = R"({"ok":true,"t":1766573600,"dev":"A5","events":0,"mg":[10,10,0,0,0,0,0,0]})";

static void t_begin() {
  reset();
  CHECK(lines::started());
  CHECK(fake::timer_started);
  CHECK_EQ(fake::timer_period, 1000ull);
  unsigned long long want = 0;
  for (int p : PINS) want |= 1ULL << p;
  CHECK_EQ(fake::inputs, want);
  CHECK_EQ(fake::pulled_up, want);
  CHECK_EQ(std::string(lines::reset_reason()), std::string("Увімкнення живлення"));
  // повторний begin нічого не ламає
  lines::begin("ZZ", "x", {4, 5, 6, 7, 8, 9, 10, 11}, {false, false, false, false, false, false, false, false},
               {5, 5, 5, 5, 5, 5, 5, 5}, {100, 100, 100, 100, 100, 100, 100, 100}, {10, 10, 10, 10, 10, 10, 10, 10}, 3);
  CHECK_EQ(lines::g.dev, std::string("A5"));
}

static void t_count_and_debounce() {
  reset();
  for (int i = 0; i < 5; i++) product(0);                 // 5 виробів за секунду
  CHECK_EQ(lines::count(0), 5u);
  CHECK_EQ(lines::count(1), 0u);
  set_obj(0, true); run_ms(4); set_obj(0, false); run_ms(200);   // сплеск 4 мс — не виріб
  CHECK_EQ(lines::count(0), 5u);
  set_obj(0, true); run_ms(6); set_obj(0, false); run_ms(200);   // 6 мс — виріб
  CHECK_EQ(lines::count(0), 6u);
  // брязкіт на фронті: 1 мс так, 1 мс ні … потім стабільно
  for (int i = 0; i < 6; i++) { set_obj(0, i % 2 == 0); run_ms(1); }
  set_obj(0, true); run_ms(50); set_obj(0, false); run_ms(200);
  CHECK_EQ(lines::count(0), 7u);
  // коротке «відпускання» всередині виробу (3 мс) не ділить його навпіл
  set_obj(0, true); run_ms(30); set_obj(0, false); run_ms(3); set_obj(0, true); run_ms(30); set_obj(0, false); run_ms(200);
  CHECK_EQ(lines::count(0), 8u);
  // усі 8 входів незалежні
  for (int ch = 0; ch < 8; ch++) set_obj(ch, true);
  run_ms(40);
  for (int ch = 0; ch < 8; ch++) set_obj(ch, false);
  run_ms(200);
  CHECK_EQ(lines::count(0), 9u);
  for (int ch = 1; ch < 8; ch++) CHECK_EQ(lines::count(ch), 1u);
  CHECK_EQ(lines::count(8), 0u);
  CHECK_EQ(lines::count(-1), 0u);
}

static void t_time_of_pulse() {
  reset();
  // імпульс датується початком перекриття, а не кінцем очікування захисту від брязкоту
  run_ms(500);
  const int64_t t0 = fake::now_us;
  set_obj(2, true); run_ms(40); set_obj(2, false); run_ms(100);
  CHECK_EQ((long long) lines::g.ch[2].last_us, (long long) (t0 + 1000));   // перший такт, що побачив новий рівень
  CHECK_EQ((long long) lines::g.ch[2].first_us, (long long) (t0 + 1000));
}

static void t_min_period() {
  reset();
  // мерехтіння: фронти кожні 60 мс (20 мс перекрито, 40 мс вільно); мінімальний період 100 мс
  for (int i = 0; i < 6; i++) product(0, 20, 40);          // фронти на 0, 60, 120, 180, 240, 300 мс
  CHECK_EQ(lines::count(0), 3u);                           // зараховано 0, 120, 240
  run_ms(500);
  // рівно на межі: 100 мс між фронтами — рахується
  product(1, 20, 80); product(1, 20, 80); product(1, 20, 80);
  CHECK_EQ(lines::count(1), 3u);
  // 5 виробів/с (період 200 мс) не страждає
  for (int i = 0; i < 50; i++) product(2, 30, 170);
  CHECK_EQ(lines::count(2), 50u);
  // 9 виробів/с (період ~111 мс) теж проходить
  for (int i = 0; i < 18; i++) product(3, 30, 81);
  CHECK_EQ(lines::count(3), 18u);
}

static void t_initial_state_and_blk() {
  reset(1000, 0x80 | 0x01);                                 // DI8 не підключено, на DI1 під час запуску стоїть виріб
  run_s(5);
  CHECK_EQ(lines::count(0), 0u);
  CHECK_EQ(lines::count(7), 0u);
  CHECK(lines::blocked(0));
  CHECK(lines::blocked(7));
  CHECK(!lines::blocked(1));
  auto c = post_chans();
  CHECK_EQ(c.size(), (size_t) 8);
  CHECK_EQ(c[0][0], 0ll); CHECK_EQ(c[0][1], -1ll); CHECK_EQ(c[0][2], -1ll); CHECK_EQ(c[0][5], 5ll);
  CHECK_EQ(c[7][5], 5ll);
  CHECK_EQ(c[1][5], 0ll);
  lines::finish_post(200, OK_BODY);
  // виріб поїхав: промінь звільнився — це не імпульс; наступний виріб — імпульс
  set_obj(0, false); run_ms(300);
  CHECK_EQ(lines::count(0), 0u);
  CHECK(!lines::blocked(0));
  product(0);
  CHECK_EQ(lines::count(0), 1u);
  // застряглий виріб: blk росте, blocked() вмикається за секунду
  set_obj(0, true); run_ms(900);
  CHECK(!lines::blocked(0));
  run_ms(200);
  CHECK(lines::blocked(0));
  run_s(41);
  fake::now_us += 0;
  CHECK_EQ(lines::count(0), 2u);
}

static void t_gaps() {
  reset();
  run_s(1);
  product(0, 40, 0);                 // імпульс у момент T
  run_ms(12000 - 40); product(0, 40, 0);    // +12 с → мікропауза
  run_ms(3000 - 40); product(0, 40, 0);     // +3 с → ні
  run_ms(10000 - 40); product(0, 40, 0);    // +10 с рівно → мікропауза (поріг включно)
  run_ms(9999 - 40); product(0, 40, 0);     // +9,999 с → ні
  CHECK_EQ(lines::count(0), 5u);
  CHECK_EQ(lines::g.ch[0].gaps, 2u);
  CHECK_EQ((long long) lines::g.ch[0].gap_total_us, 22000000ll);
  auto c = post_chans();
  CHECK_EQ(c[0][3], 2ll);
  CHECK_EQ(c[0][4], 22ll);
  // сервер міняє поріг: вхід 1 → 20 с, вхід 3 → 7,5 с, решта 0 = типове прошивки
  lines::finish_post(200, R"({"ok":true,"t":1,"dev":"A5","events":2,"mg":[20,0,7.5,0,0,0,0,0]})");
  CHECK_EQ((long long) lines::g.ch[0].mg_us, 20000000ll);
  CHECK_EQ((long long) lines::g.ch[1].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[2].mg_us, 7500000ll);
  run_ms(15000); product(0, 40, 0);         // 15 с < 20 с → уже не мікропауза
  CHECK_EQ(lines::g.ch[0].gaps, 2u);
  run_ms(8000); product(2, 40, 0); run_ms(8000 - 40); product(2, 40, 0);   // 8 с ≥ 7,5 с
  CHECK_EQ(lines::g.ch[2].gaps, 1u);
  // mg без входу 1 (0) → назад до типового 10 с; короткий масив не чіпає решту
  run_s(6);
  post_chans();
  lines::finish_post(200, R"({"ok":true,"mg":[0]})");
  CHECK_EQ((long long) lines::g.ch[0].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[2].mg_us, 7500000ll);
  // без mg — нічого не міняється; сміття в mg — як 0; надто великі й малі значення обмежуються
  run_s(6); post_chans();
  lines::finish_post(200, R"({"ok":true})");
  CHECK_EQ((long long) lines::g.ch[2].mg_us, 7500000ll);
  run_s(6); post_chans();
  lines::finish_post(200, R"({"ok":true,"mg":["x",null,1e30,0.00001,-5,{"a":1},[1],true,99]})");
  CHECK_EQ((long long) lines::g.ch[0].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[1].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[2].mg_us, 86400000000ll);
  CHECK_EQ((long long) lines::g.ch[3].mg_us, 100000ll);
  CHECK_EQ((long long) lines::g.ch[4].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[5].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[6].mg_us, 10000000ll);
  CHECK_EQ((long long) lines::g.ch[7].mg_us, 10000000ll);
}

static void t_url() {
  reset(1000, 0x80);
  run_ms(2000);                                   // 3,0 с від запуску
  for (int i = 0; i < 4; i++) product(0, 40, 160); // 4 вироби, останній фронт на 3,6 с (+1 мс)
  run_ms(2200);                                   // зараз 6,0 с
  std::string u;
  auto c = post_chans(&u);
  const std::string want = std::string(URL) +
      "?action=ingest&dev=A5&v=1&boot=448585457&seq=1&up=6&rssi=-61&fw=lines-8di%2F0.1.0"
      "&c=4.2.2.0.0.0_0.-1.-1.0.0.0_0.-1.-1.0.0.0_0.-1.-1.0.0.0_0.-1.-1.0.0.0_0.-1.-1.0.0.0_0.-1.-1.0.0.0_0.-1.-1.0.0.5"
      "&key=KEY0123456789abcdefKEY0123456789";
  CHECK_EQ(u, want);
  CHECK_EQ(lines::g.boot, 0x9ABCDEF1u & 0x7FFFFFFFu);
  CHECK(lines::g.boot == 448585457u);
  CHECK(c.size() == 8);
  lines::fail_post();
  // пробіли навколо адреси й ключа, адреса вже з «?», немає рівня Wi-Fi, ключ із небезпечними символами
  run_s(6);
  u = lines::start_post("  https://h.example.invalid/exec?x=1 \n", " a b&c=d/é ", 0);
  auto q = query(u);
  CHECK_EQ(q["__base"], std::string("https://h.example.invalid/exec"));
  CHECK_EQ(q["x"], std::string("1"));
  CHECK_EQ(q["seq"], std::string("2"));
  CHECK_EQ(q["boot"], std::string("448585457"));
  CHECK(q.find("rssi") == q.end());
  CHECK_EQ(q["key"], std::string("a%20b%26c%3Dd%2F%C3%A9"));
  {
    const std::string tail = "&key=a%20b%26c%3Dd%2F%C3%A9";
    CHECK(u.size() > tail.size() && u.compare(u.size() - tail.size(), tail.size(), tail) == 0);   // ключ — останній
  }
  lines::fail_post();
  // генератор дав 0 або лише старший біт → boot не 0
  reset();
  fake::rnd_next = 0x80000000u;
  u = lines::start_post(URL, KEY, -50);
  CHECK_EQ(query(u)["boot"], std::string("1"));
  fake::rnd_next = 0x9ABCDEF1u;
  lines::fail_post();
}

static void t_inflight_and_ack() {
  reset();
  run_s(2);
  product(0);                                     // імпульс A на ~2,0 с
  run_s(10);
  auto c = post_chans();                          // знімок 1: first ≈ 10
  CHECK_EQ(c[0][0], 1ll);
  CHECK_EQ(c[0][2], 10ll);
  CHECK(lines::g.busy);
  CHECK(!lines::due());                           // запит у дорозі — нового не починаємо
  run_s(1);
  product(0);                                     // імпульс B, поки запит у дорозі
  run_s(1);
  lines::finish_post(200, OK_BODY);               // сервер підтвердив знімок 1
  CHECK(!lines::g.busy);
  run_s(20);
  c = post_chans();                               // знімок 2: n=2, first показує на B (≈21 с тому), а не −1
  CHECK_EQ(c[0][0], 2ll);
  CHECK_EQ(c[0][2], 21ll);
  lines::finish_post(200, OK_BODY);
  run_s(10);
  c = post_chans();                               // нових імпульсів не було
  CHECK_EQ(c[0][2], -1ll);
  CHECK_EQ(c[0][1], 31ll);
  lines::finish_post(200, OK_BODY);

  // без підтвердження first лишається на першому непідтвердженому імпульсі
  product(1);                                     // імпульс C
  run_s(8);
  c = post_chans();
  CHECK_EQ(c[1][2], 8ll);
  lines::fail_post();                             // мережа впала
  run_s(8);
  product(1);
  c = post_chans();
  CHECK_EQ(c[1][0], 2ll);
  CHECK_EQ(c[1][2], 16ll);                        // усе ще C
  lines::finish_post(200, R"({"ok":true,"skipped":true,"dev":"A5","t":5})");   // сервер не обробив
  run_s(6);
  c = post_chans();
  CHECK_EQ(c[1][2], 22ll);                        // усе ще C
  lines::finish_post(200, R"({"ok":true,"dup":true,"t":5,"mg":[0,0,0,0,0,0,0,0]})");   // повтор — теж не скидаємо
  run_s(6);
  c = post_chans();
  CHECK_EQ(c[1][2], 28ll);
  lines::finish_post(200, R"({"ok":false,"error":"LOCKED"})");
  run_s(6);
  c = post_chans();
  CHECK_EQ(c[1][2], 34ll);
  // для якогось датчика обробка на сервері зірвалася (failed) — теж не скидаємо
  lines::finish_post(200, R"({"ok":true,"t":5,"dev":"A5","events":0,"failed":1,"mg":[0,0,0,0,0,0,0,0]})");
  run_s(6);
  c = post_chans();
  CHECK_EQ(c[1][2], 40ll);
  lines::finish_post(200, OK_BODY);               // нарешті оброблено
  run_s(6);
  c = post_chans();
  CHECK_EQ(c[1][2], -1ll);
  CHECK_EQ(c[1][0], 2ll);
  lines::finish_post(200, OK_BODY);
}

static void t_results() {
  reset();
  auto go = [](int status, const char *body) { run_s(6); lines::start_post(URL, KEY, -60); return lines::finish_post(status, body); };
  std::string r = go(200, OK_BODY);
  CHECK_EQ(r, std::string("OK · №1"));
  CHECK(!lines::g.retry_soon);
  CHECK(lines::ack_age_s() == 0.0f);
  run_s(7);
  CHECK(lines::ack_age_s() == 7.0f);
  r = lines::start_post(URL, KEY, -60), r = lines::finish_post(200, R"({"ok":true,"dup":true})");
  CHECK_EQ(r, std::string("OK, повтор (сервер уже мав ці дані) · №2"));
  r = go(200, R"({"ok":true,"skipped":true,"dev":"A5","t":1})");
  CHECK_EQ(r, std::string("OK, сервер пропустив: надто часто · №3"));
  r = go(200, R"( {"ok":true,"events":2,"failed":1,"mg":[]} )");
  CHECK_EQ(r, std::string("OK, нових подій: 2, збій на сервері для датчиків: 1 · №4"));
  r = go(200, R"({"ok":false,"error":"BAD_DEVICE"})");
  CHECK_EQ(r, std::string("Відмова сервера: BAD_DEVICE (перевірте ID контролера і ключ) · №5"));
  CHECK(!lines::g.retry_soon);
  r = go(200, R"({"ok":false,"error":"RATE_LIMIT","message":"x"})");
  CHECK_EQ(r, std::string("Відмова сервера: RATE_LIMIT · №6"));
  r = go(200, R"({"ok":"true"})");                 // ok не булеве — не підтвердження
  CHECK_EQ(r, std::string("Відмова сервера: без коду помилки · №7"));
  r = go(200, R"({"ok":1})");
  CHECK_EQ(r, std::string("Відмова сервера: без коду помилки · №8"));
  r = go(200, "<!DOCTYPE html><html><head><title>Sign in</title>");
  CHECK_EQ(r, std::string("HTTP 200, але відповідь не JSON (перевірте адресу …/exec і доступ до застосунку) · №9"));
  CHECK(lines::g.retry_soon);
  r = go(200, "");
  CHECK_EQ(r, std::string("HTTP 200, але відповідь не JSON (перевірте адресу …/exec і доступ до застосунку) · №10"));
  r = go(200, R"({"ok":true,"t":17)");            // обірваний JSON
  CHECK_EQ(r, std::string("HTTP 200, але відповідь не JSON (перевірте адресу …/exec і доступ до застосунку) · №11"));
  r = go(200, R"([{"ok":true}])");                // не об'єкт
  CHECK_EQ(r, std::string("HTTP 200, але відповідь не JSON (перевірте адресу …/exec і доступ до застосунку) · №12"));
  r = go(302, "<HTML>Moved Temporarily</HTML>");
  CHECK_EQ(r, std::string("HTTP 302 (забагато переадресацій) · №13"));
  r = go(404, R"({"ok":true})");                  // тіло помилки не читаємо як підтвердження
  CHECK_EQ(r, std::string("HTTP 404 (перевірте адресу застосунку) · №14"));
  r = go(500, "");
  CHECK_EQ(r, std::string("HTTP 500 · №15"));
  r = go(-1, "");
  CHECK_EQ(r, std::string("Сервер не відповів (тайм-аут) · №16"));
  run_s(6); lines::start_post(URL, KEY, -60);
  r = lines::fail_post();
  CHECK_EQ(r, std::string("Немає з'єднання із сервером (мережа, DNS або TLS) · №17"));
  CHECK(lines::g.retry_soon);
  // подвійний результат одного запиту не шкодить
  r = lines::finish_post(200, OK_BODY);
  CHECK_EQ(r, std::string("Відповідь без запиту (пропущено)"));
  CHECK(lines::g.retry_soon);
  r = lines::fail_post();
  CHECK_EQ(r, std::string("Помилка без запиту (пропущено)"));
  // завислий запит
  run_s(6); lines::start_post(URL, KEY, -60);
  CHECK(!lines::stuck());
  run_s(299); CHECK(!lines::stuck());
  run_s(2); CHECK(lines::stuck());
  r = lines::abort_post();
  CHECK_EQ(r, std::string("Запит завис і його скасовано · №18"));
  CHECK(!lines::g.busy && !lines::stuck());
}

static void t_setup_problem() {
  CHECK(lines::setup_problem("", "") != nullptr);
  CHECK(lines::setup_problem(URL, "") != nullptr);
  CHECK(lines::setup_problem("", KEY) != nullptr);
  CHECK(lines::setup_problem("   ", KEY) != nullptr);
  CHECK(lines::setup_problem(URL, " \t ") != nullptr);
  CHECK(lines::setup_problem("http://script.example.invalid/exec", KEY) != nullptr);
  CHECK(lines::setup_problem("script.example.invalid/exec", KEY) != nullptr);
  CHECK(lines::setup_problem("https://", KEY) != nullptr);
  CHECK(lines::setup_problem(URL, KEY) == nullptr);
  CHECK(lines::setup_problem(std::string("  ") + URL + "\n", std::string(" ") + KEY + " ") == nullptr);
  CHECK_EQ(std::string(lines::setup_problem("", "")), std::string("Не налаштовано: вкажіть адресу застосунку і ключ контролера"));
}

// секунд до наступного due(), якщо нічого не відбувається (не більше limit)
static long wait_due(long limit_s) {
  for (long s = 0; s <= limit_s; s++) {
    if (lines::due()) return s;
    run_s(1);
  }
  return -1;
}
static void ok_post() { lines::start_post(URL, KEY, -60); run_ms(1500); lines::finish_post(200, OK_BODY); }

static void t_schedule() {
  reset();
  CHECK(lines::due());                             // перше повідомлення — одразу
  ok_post();
  CHECK(!lines::due());
  CHECK_EQ(wait_due(1000), 299l);                  // спокій: 300 с від початку попередньої спроби (1,5 с уже минуло)
  ok_post();
  // кнопка: не раніше ніж за 5 с після завершення попереднього
  lines::request_now();
  CHECK(!lines::due());
  CHECK_EQ(wait_due(100), 5l);
  ok_post();
  CHECK(!lines::g.force);

  // лінія працює вже під час запуску контролера: перший імпульс від запуску — теж «ожила» (що було до запуску,
  // контролер не знає) → позачергове через 25 с після нього, далі раз на 60 с
  reset();
  ok_post();                                       // спроба в 1,0 с, результат у 2,5 с
  for (int i = 0; i < 20; i++) product(0);         // 4 с роботи: перший імпульс у ~2,5 с
  CHECK(lines::g.ch[0].wake);
  CHECK(!lines::due());
  long w = wait_due(1000);
  CHECK(w >= 21 && w <= 22);                       // 2,5 + 25 = 27,5 с; зараз 6,5 с
  auto c0 = post_chans();
  CHECK_EQ(c0[0][0], 20ll);
  CHECK(c0[0][2] >= 25 && c0[0][2] <= 26);         // first: від першого імпульсу
  CHECK(c0[0][1] >= 21 && c0[0][1] <= 23);         // idle: лінія вже ~22 с як стоїть
  run_ms(1500);
  lines::finish_post(200, OK_BODY);
  CHECK(!lines::g.ch[0].wake);                     // про пробудження повідомлено
  w = wait_due(1000);
  CHECK_EQ(w, 59l);                                // далі — звичайні 60 с від початку попередньої спроби
  ok_post();
  // імпульси скінчилися: ще 10 хв по 60 с, далі по 300 с
  long first_idle = -1;
  for (int k = 0; k < 14; k++) {
    w = wait_due(1000);
    if (w > 100 && first_idle < 0) first_idle = k;
    ok_post();
  }
  CHECK(first_idle >= 7 && first_idle <= 9);

  // пробудження після тиші: позачергове — через 25 с після ПЕРШОГО імпульсу, а не одразу
  reset();
  ok_post();
  run_s(200);                                      // тиша > 2 хв; до чергового (300 с) ще ~100 с
  CHECK(!lines::due());
  product(0);                                      // 1-й імпульс
  CHECK(lines::g.ch[0].wake);
  CHECK(!lines::due());                            // «активний» розклад уже дозволяє (60 с від спроби минули), але чергове чекає позачергового
  for (int i = 0; i < 123; i++) product(0);        // потік триває: 24,8 с від першого імпульсу
  CHECK(!lines::due());
  product(0); product(0);                          // 25,2 с
  CHECK(lines::due());
  auto c1 = post_chans();
  CHECK_EQ(c1[0][0], 126ll);
  CHECK_EQ(c1[0][2], 25ll);                        // first = 25 с: сервер бачить потік ≥ 20 с
  CHECK_EQ(c1[0][1], 0ll);                         // idle = 0: потік триває
  lines::finish_post(200, OK_BODY);
  CHECK(!lines::g.ch[0].wake);
  CHECK(!lines::due());
}

static void t_schedule_holdoff() {
  // кнопка «Надіслати зараз» одразу після першого імпульсу позачергового повідомлення не скасовує
  reset();
  ok_post();
  run_s(200);
  product(0);                                      // перший імпульс: T
  lines::request_now();
  CHECK(lines::due());
  auto c = post_chans();                           // T + 0,2 с
  CHECK_EQ(c[0][0], 1ll);
  lines::finish_post(200, OK_BODY);
  CHECK(lines::g.ch[0].wake);                      // 25 с ще не минуло — позначка лишається
  for (int i = 0; i < 123; i++) product(0);        // T + 24,8 с
  CHECK(!lines::due());
  product(0); product(0);                          // T + 25,2 с (від попередньої спроби 25 с ≥ 15 с)
  CHECK(lines::due());
  ok_post();
  CHECK(!lines::g.ch[0].wake);

  // …але не частіше ніж раз на 15 с: кнопка на 20-й секунді відсуває позачергове на 35-ту
  reset();
  ok_post();
  run_s(200);
  for (int i = 0; i < 100; i++) product(0);        // T … T + 20 с
  lines::request_now();
  CHECK(lines::due());
  ok_post();                                       // спроба в T + 20 с, результат у T + 21,5 с
  CHECK(lines::g.ch[0].wake);
  for (int i = 0; i < 20; i++) product(0);         // T + 25,5 с: 25 с минуло, але від спроби лише 5,5 с
  CHECK(!lines::due());
  long w = wait_due(100);
  CHECK(w >= 9 && w <= 10);                        // T + 35 с
  ok_post();
  CHECK(!lines::g.ch[0].wake);

  // поодинокий імпульс після тиші (рука перед датчиком): одне позачергове через 25 с, далі за розкладом
  reset();
  ok_post();
  run_s(130);
  product(3, 40, 0);
  w = wait_due(1000);
  CHECK(w >= 24 && w <= 25);
  c = post_chans();
  CHECK_EQ(c[3][0], 1ll);
  CHECK(c[3][1] >= 24 && c[3][1] <= 25);           // idle ≈ first: сервер бачить, що потоку немає
  CHECK(c[3][2] >= 24 && c[3][2] <= 25);
  lines::finish_post(200, OK_BODY);
  CHECK(!lines::g.ch[3].wake);
  w = wait_due(1000);
  CHECK_EQ(w, 60l);                                // далі — звичайні 60 с (імпульс був за останні 10 хв)
  ok_post();

  // два входи ожили з різницею 10 с: друге позачергове — не раніше ніж за 15 с після першого
  reset();
  ok_post();
  run_s(200);
  for (int i = 0; i < 50; i++) product(0);         // вхід 1 ожив у T, працює 10 с
  for (int i = 0; i < 74; i++) product(1);         // вхід 2 ожив у T + 10 с; зараз T + 24,8 с
  CHECK(!lines::due());
  product(1); product(1);                          // T + 25,2 с: вхід 1 «дозрів»
  CHECK(lines::due());
  ok_post();                                       // спроба в T + 25,2 с
  CHECK(!lines::g.ch[0].wake);
  CHECK(lines::g.ch[1].wake);                      // вхід 2: від його першого імпульсу лише 15,2 с
  for (int i = 0; i < 43; i++) product(1);         // T + 35,3 с: вхід 2 «дозрів», але від спроби лише 10,1 с
  CHECK(!lines::due());
  w = wait_due(100);
  CHECK(w >= 4 && w <= 5);                         // T + 40,2 с
  ok_post();
  CHECK(!lines::g.ch[1].wake);

  // поріг тиші: пауза до 2 хв — не «пробудження», понад 2 хв — так
  reset();
  ok_post();
  product(0);                                      // перший імпульс від запуску
  run_s(30);
  ok_post();                                       // позначку знято (25 с минуло)
  CHECK(!lines::g.ch[0].wake);
  run_s(88);                                       // від імпульсу: 0,2 + 30 + 1,5 + 88 = 119,7 с
  product(0);
  CHECK(!lines::g.ch[0].wake);
  run_s(121);
  product(0);
  CHECK(lines::g.ch[0].wake);

  // довша затримка (wake_delay_s = 100): чергове повідомлення чекає на позачергове не довше 30 с
  reset(1000, 0, 100);
  ok_post();
  run_s(200);
  product(0);                                      // T: до позачергового 100 с — чергове («активний» розклад) іде одразу
  CHECK(lines::due());
  ok_post();                                       // T + 0,2 с
  CHECK(lines::g.ch[0].wake);
  w = wait_due(1000);
  CHECK(w >= 58 && w <= 59);                       // чергове: T + 60,2 с (до позачергового ще 40 с > 30 с)
  ok_post();
  CHECK(lines::g.ch[0].wake);
  w = wait_due(1000);
  CHECK(w >= 37 && w <= 39);                       // позачергове: T + 100 с
  ok_post();
  CHECK(!lines::g.ch[0].wake);

  // затримка 0: позачергове одразу з першим імпульсом (як до появи sensor_resume_sec)
  reset(1000, 0, 0);
  ok_post();
  run_s(200);
  product(0);
  CHECK(lines::due());
  ok_post();
  CHECK(!lines::g.ch[0].wake);
}

static void t_schedule_retry() {
  reset();
  lines::start_post(URL, KEY, -60); run_s(2); lines::fail_post();       // мережа не працює, лінії стоять
  CHECK_EQ(wait_due(1000), 58l);                   // повтор за 60 с від початку спроби, а не за 300 с
  lines::start_post(URL, KEY, -60); run_s(1); lines::finish_post(200, R"({"ok":false,"error":"BAD_DEVICE"})");
  CHECK_EQ(wait_due(1000), 299l);                  // відмова сервера — за розкладом
  lines::start_post(URL, KEY, -60); run_s(1); lines::finish_post(-1, "");
  CHECK_EQ(wait_due(1000), 59l);
  ok_post();
  CHECK_EQ(wait_due(1000), 299l);
  // запуск таймера не вдався → нічого не надсилаємо
  lines::g = lines::State();
  fake::timer_fail = true;
  fake::timer_started = false;
  lines::begin("A5", "f", {4, 5, 6, 7, 8, 9, 10, 11}, {false, false, false, false, false, false, false, false},
               {5, 5, 5, 5, 5, 5, 5, 5}, {100, 100, 100, 100, 100, 100, 100, 100}, {10, 10, 10, 10, 10, 10, 10, 10}, 3);
  CHECK(!lines::started());
  CHECK(!lines::due());
  fake::timer_fail = false;
}

static void t_polarity_and_limits() {
  // вхід 2 з оберненою полярністю: виріб = вхід активний
  lines::g = lines::State();
  fake::now_us = 1000000;
  for (int i = 0; i < 8; i++) fake::level[PINS[i]] = 0;
  fake::level[PINS[1]] = 1;                        // DI2: неактивний = вільно за оберненої полярності
  lines::begin("A5", "0123456789012345678901234567890123456789EXTRA", {4, 5, 6, 7, 8, 9, 10, 11},
               {false, true, false, false, false, false, false, false}, {5, 20, 5, 5, 5, 5, 5, 5},
               {100, 0, 100, 100, 100, 100, 100, 100}, {10, 10, 10, 10, 10, 10, 10, 10}, 0);
  CHECK_EQ(lines::g.fw.size(), (size_t) 40);
  CHECK_EQ((long long) lines::g.wake_delay_us, 0ll);
  CHECK(!lines::g.ch[1].object);
  fake::level[PINS[1]] = 0; run_ms(19); fake::level[PINS[1]] = 1; run_ms(50);     // 19 мс < 20 мс
  CHECK_EQ(lines::count(1), 0u);
  fake::level[PINS[1]] = 0; run_ms(30); fake::level[PINS[1]] = 1; run_ms(25);
  fake::level[PINS[1]] = 0; run_ms(30); fake::level[PINS[1]] = 1; run_ms(25);     // мін. період 0 — рахуємо все
  CHECK_EQ(lines::count(1), 2u);
  // дуже довга робота: 100 років — без переповнень
  fake::now_us = 100LL * 365 * 24 * 3600 * 1000000;
  run_ms(10);
  product(0);
  std::string u;
  auto c = post_chans(&u);
  CHECK_EQ(query(u)["up"], std::string("3153600000"));
  CHECK_EQ(c[0][0], 1ll);
  CHECK_EQ(c[0][3], 0ll);
  lines::finish_post(200, OK_BODY);
  // найдовша можлива адреса запиту (лічильники на межі) — для вибору buffer_size_tx
  for (auto &ch : lines::g.ch) { ch.n = UINT32_MAX; ch.gaps = UINT32_MAX; ch.gap_total_us = INT64_MAX / 2; ch.last_us = 1; ch.first_us = 1; ch.blocked_us = 1; }
  lines::g.seq = UINT32_MAX - 1;
  run_s(6);
  u = lines::start_post(std::string("https://") + std::string(247, 'u'), std::string(64, 'K'), -100);
  fprintf(stderr, "    найдовша адреса запиту: %zu символів\n", u.size());
  CHECK(u.size() < 1500);
  lines::fail_post();
  std::string s;
  lines::put_(s, INT64_MIN); s += ' '; lines::put_(s, INT64_MAX); s += ' '; lines::put_(s, 0); s += ' '; lines::put_(s, -1);
  CHECK_EQ(s, std::string("-9223372036854775808 9223372036854775807 0 -1"));
}

int main() {
  t_begin();
  t_count_and_debounce();
  t_time_of_pulse();
  t_min_period();
  t_initial_state_and_blk();
  t_gaps();
  t_url();
  t_inflight_and_ack();
  t_results();
  t_setup_problem();
  t_schedule();
  t_schedule_holdoff();
  t_schedule_retry();
  t_polarity_and_limits();
  fprintf(stderr, "%d перевірок, %d помилок, входів у критичну секцію: %ld, рядків журналу: %ld\n", g_checks, g_fail, fake::crit_enters, fake::log_lines);
  return g_fail == 0 ? 0 : 1;
}
