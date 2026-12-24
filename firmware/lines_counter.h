// Лінії — лічильник виробів для контролера на 8 дискретних входів (ESP32-S3, ESPHome на ESP-IDF).
// Підключається з lines-a5.yaml (esphome: includes:). Протокол обміну — docs/sensors.md, розділи 2–4.
//
// ЧЕРНЕТКА: логіку підрахунку, розкладу й розбору відповіді перевірено на комп'ютері з імітацією входів
// (test/run.sh), але під ESP32 код ще не збирався і на справжній платі не запускався.
//
// ЧОМУ ВХОДИ ОПИТУЄ ВЛАСНИЙ ТАЙМЕР, А НЕ binary_sensor ЧИ pulse_counter
//   • binary_sensor (gpio) з фільтрами й on_press живе в головному циклі ESPHome: навіть у режимі переривань він
//     лише запам'ятовує останній рівень, а зміну стану оголошує з loop(). Під час надсилання головний цикл
//     завмирає на секунди (пошук адреси, з'єднання й TLS-рукостискання в esp_http_client_open(), і так двічі,
//     бо Apps Script відповідає переадресацією). За цей час лінія на 5 виробів/с дала б десяток імпульсів,
//     і частина з них загубилася б — саме тоді, коли контролер про них звітує.
//   • pulse_counter (апаратний PCNT) рахує надійно, але в ESP32-S3 лише 4 таких лічильники на 8 входів, його
//     фільтр відсікає тільки мікросекундні сплески, «мінімального періоду» в ньому немає, і він не знає ні часу
//     останнього імпульсу, ні того, скільки секунд перекрито промінь.
//   Тому входи читає esp_timer раз на 1 мс у власному завданні з високим пріоритетом: воно не залежить від
//   головного циклу, мережі й веб-сторінки. Захист від брязкоту — за часом, а не за кількістю опитувань, тож
//   пропущений такт (запис у флеш) зсуває подію на мілісекунди, але не псує підрахунок.
//   Увесь час — 64-бітний esp_timer_get_time() (мікросекунди від запуску), переповнення немає.
//
// ДВА ПОТОКИ. Канали (Channel) змінює таймер, а читає й підтверджує головний цикл — завжди під g_mux.
// Під блокуванням лише копіюємо числа: жодних рядків, журналу чи виділення пам'яті.

#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <string>

#include "driver/gpio.h"
#include "esp_err.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"

#include "esphome/components/json/json_util.h"
#include "esphome/core/hal.h"
#include "esphome/core/helpers.h"
#include "esphome/core/log.h"

namespace lines {

static const char *const TAG = "lines";

inline constexpr int CHANNELS = 8;             // входів на платі: DI1…DI8
inline constexpr int64_t SECOND_US = 1000000;  // мікросекунд у секунді

// Розклад надсилання — docs/sensors.md, розділ 4. Змінювати лише разом із сервером.
inline constexpr int64_t POST_ACTIVE_US = 60 * SECOND_US;     // раз на 60 с, поки на будь-якому вході були імпульси…
inline constexpr int64_t ACTIVE_WINDOW_US = 600 * SECOND_US;  // …за останні 10 хв
inline constexpr int64_t POST_IDLE_US = 300 * SECOND_US;      // раз на 5 хв у спокої («я на зв'язку»)
inline constexpr int64_t WAKE_SILENCE_US = 120 * SECOND_US;   // «тиша понад 2 хв»: імпульси після неї — привід надіслати позачергово
inline constexpr int64_t POST_EARLY_US = 15 * SECOND_US;      // позачергово — не частіше ніж раз на 15 с
inline constexpr int64_t POST_FLOOR_US = 5 * SECOND_US;       // частіше ніж раз на 5 с сервер не обробляє (skipped)
// Уточнення прошивки (у межах того самого розкладу):
inline constexpr int64_t WAKE_HOLD_US = 30 * SECOND_US;       // чергове повідомлення чекає на позачергове не довше цього
                                                              // (див. due())
inline constexpr int64_t POST_STUCK_US = 300 * SECOND_US;     // запит без жодного результату довше цього вважаємо завислим
inline constexpr uint64_t SAMPLE_PERIOD_US = 1000;            // опитування входів — 1 кГц

struct Channel {
  // Налаштування: задаються в begin() до запуску таймера; далі змінюється лише mg_us (сервер, під блокуванням).
  gpio_num_t pin{GPIO_NUM_NC};
  bool object_when_active{false};
  int64_t debounce_us{5000};
  int64_t min_period_us{100000};
  int64_t mg_default_us{10 * SECOND_US};
  int64_t mg_us{10 * SECOND_US};          // чинний поріг мікропаузи
  // Стан входу.
  bool object{false};               // прийнятий стан: перед датчиком виріб (промінь перекрито)
  bool pending{false};              // рівень на вході відрізняється від прийнятого стану…
  int64_t pending_us{0};            // …починаючи з цього моменту
  int64_t blocked_us{-1};           // відколи промінь перекрито без перерви; -1 — вільний
  // Лічильники від запуску контролера.
  uint32_t n{0};
  int64_t last_us{-1};              // останній імпульс; -1 — ще не було
  uint32_t gaps{0};
  int64_t gap_total_us{0};
  // Для поля first: «перший імпульс після останнього повідомлення, яке сервер підтвердив».
  int64_t first_us{-1};             // перший імпульс, якого сервер ще не підтвердив
  int64_t fresh_us{-1};             // перший імпульс після останнього знімка (у те повідомлення він уже не потрапив)
  // Лінія «ожила» після тиші: про це ще треба повідомити позачергово (див. due()).
  bool wake{false};
  int64_t wake_us{0};               // ПЕРШИЙ імпульс після тиші — від нього відлічується затримка повідомлення
};

struct State {
  Channel ch[CHANNELS];
  bool started{false};
  int64_t wake_delay_us{30 * SECOND_US};  // позачергове повідомлення — через стільки після першого імпульсу
  std::string dev;
  std::string fw;
  // Надсилання — лише головний цикл, блокування не потрібне.
  uint32_t boot{0};                 // випадковий номер запуску; 0 — ще не обрано
  uint32_t seq{0};
  bool busy{false};                 // запит у дорозі: знімок зроблено, результату ще немає
  bool force{false};                // натиснуто «Надіслати зараз»
  bool retry_soon{false};           // остання спроба лишилася без відповіді сервера
  int64_t attempt_us{-1};           // початок останньої спроби
  int64_t done_us{-1};              // завершення останньої спроби
  int64_t ack_us{-1};               // остання відповідь ok: true
};

inline State g;
inline portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

struct Lock {
  Lock() { portENTER_CRITICAL(&g_mux); }
  ~Lock() { portEXIT_CRITICAL(&g_mux); }
  Lock(const Lock &) = delete;
  Lock &operator=(const Lock &) = delete;
};

// ───────────────────────────── опитування входів (завдання esp_timer) ─────────────────────────────

// Один такт одного входу. active — на вході DI є струм (оптопара відкрита).
inline void step_(Channel &c, bool active, int64_t now) {
  const bool object = (active == c.object_when_active);
  if (object == c.object) {
    c.pending = false;              // нічого не змінилося або брязкіт повернувся назад
    return;
  }
  if (!c.pending) {
    c.pending = true;
    c.pending_us = now;
  }
  if (now - c.pending_us < c.debounce_us)
    return;
  // Новий рівень протримався довше за захист від брязкоту. Час події — початок зміни, а не кінець очікування.
  const int64_t t = c.pending_us;
  c.pending = false;
  c.object = object;
  if (!object) {
    c.blocked_us = -1;              // виріб пройшов
    return;
  }
  c.blocked_us = t;
  // Фронт «з'явився виріб». Надто швидкий повтор — мерехтіння променя на прозорій пляшці, а не новий виріб:
  // відлік іде від попереднього ЗАРАХОВАНОГО імпульсу, тож частий брязкіт не може заблокувати підрахунок назавжди.
  if (c.last_us >= 0 && t - c.last_us < c.min_period_us)
    return;
  if (c.last_us >= 0) {
    const int64_t gap = t - c.last_us;
    if (gap >= c.mg_us) {           // мікропауза; верхньої межі немає — довгі паузи відкидає сервер
      c.gaps++;
      c.gap_total_us += gap;
    }
  }
  // Імпульс після тиші понад 2 хв — лінія «ожила». Перший імпульс від запуску контролера — теж: що було до
  // запуску, контролер не знає. Наступні імпульси цього потоку позначку часу вже не зсувають.
  if (c.last_us < 0 || t - c.last_us > WAKE_SILENCE_US) {
    c.wake = true;
    c.wake_us = t;
  }
  c.n++;
  c.last_us = t;
  if (c.first_us < 0)
    c.first_us = t;
  if (c.fresh_us < 0)
    c.fresh_us = t;
}

inline void sample_(void * /*arg*/) {
  bool active[CHANNELS];
  // Плата: вхід із підтяжкою, оптопара тягне його до землі, коли через DI тече струм, — тому «активний» = 0.
  for (int i = 0; i < CHANNELS; i++)
    active[i] = gpio_get_level(g.ch[i].pin) == 0;
  const int64_t now = esp_timer_get_time();
  Lock lock;
  for (int i = 0; i < CHANNELS; i++)
    step_(g.ch[i], active[i], now);
}

inline int64_t clamp_(int64_t v, int64_t lo, int64_t hi) { return v < lo ? lo : (v > hi ? hi : v); }

// Запуск: налаштування входів і таймера. Списки приходять із substitutions у lines-a5.yaml — рівно по 8 значень
// (DI1…DI8); інша кількість зупинить компіляцію, а не «тихо» зсуне входи.
template<size_t A, size_t B, size_t C, size_t D, size_t E>
inline void begin(const char *dev, const char *fw, const int (&pins)[A], const bool (&object_when_active)[B],
                  const int (&debounce_ms)[C], const int (&min_period_ms)[D], const int (&microgap_s)[E],
                  int wake_delay_s) {
  static_assert(A == CHANNELS && B == CHANNELS && C == CHANNELS && D == CHANNELS && E == CHANNELS,
                "lines-a5.yaml: кожен список у substitutions має містити рівно 8 значень (DI1…DI8)");
  if (g.started)
    return;
  g.dev = dev;
  g.fw = fw;
  if (g.fw.size() > 40)
    g.fw.resize(40);                // сервер приймає назву прошивки до 40 символів
  g.wake_delay_us = clamp_(wake_delay_s, 0, 600) * SECOND_US;
  for (int i = 0; i < CHANNELS; i++) {
    Channel &c = g.ch[i];
    c.pin = static_cast<gpio_num_t>(pins[i]);
    c.object_when_active = object_when_active[i];
    c.debounce_us = clamp_(debounce_ms[i], 1, 1000) * 1000;
    c.min_period_us = clamp_(min_period_ms[i], 0, 60000) * 1000;
    c.mg_default_us = clamp_(microgap_s[i], 1, 86400) * SECOND_US;
    c.mg_us = c.mg_default_us;
    // Так само, як ESPHome налаштовує пін із mode: INPUT_PULLUP (components/esp32/gpio.cpp).
    gpio_config_t conf{};
    conf.pin_bit_mask = 1ULL << static_cast<uint32_t>(c.pin);
    conf.mode = GPIO_MODE_INPUT;
    conf.pull_up_en = GPIO_PULLUP_ENABLE;
    conf.pull_down_en = GPIO_PULLDOWN_DISABLE;
    conf.intr_type = GPIO_INTR_DISABLE;
    gpio_config(&conf);
  }
  esphome::delay(2);                // підтяжка має встигнути підняти рівень до першого читання
  // Початковий стан беремо з входів як є: виріб, що вже стоїть перед датчиком під час запуску, — не імпульс.
  // Вільний вхід (без датчика) за типової полярності виглядає як «перекрито від запуску» — так і має бути.
  const int64_t now = esp_timer_get_time();
  for (int i = 0; i < CHANNELS; i++) {
    Channel &c = g.ch[i];
    c.object = ((gpio_get_level(c.pin) == 0) == c.object_when_active);
    c.blocked_us = c.object ? now : -1;
  }
  esp_timer_create_args_t args{};
  args.callback = &sample_;
  args.arg = nullptr;
  args.dispatch_method = ESP_TIMER_TASK;
  args.name = "lines";
  args.skip_unhandled_events = true;  // після затримки не наздоганяти пропущені такти пачкою
  esp_timer_handle_t timer = nullptr;
  esp_err_t err = esp_timer_create(&args, &timer);
  if (err == ESP_OK)
    err = esp_timer_start_periodic(timer, SAMPLE_PERIOD_US);
  g.started = (err == ESP_OK);
  if (g.started) {
    ESP_LOGI(TAG, "Опитування входів запущено: контролер %s, прошивка %s", g.dev.c_str(), g.fw.c_str());
  } else {
    ESP_LOGE(TAG, "Опитування входів НЕ запущено (%s) — імпульси не рахуються", esp_err_to_name(err));
  }
}

// ───────────────────────────── для веб-сторінки ─────────────────────────────

inline bool started() { return g.started; }

inline uint32_t count(int i) {
  if (i < 0 || i >= CHANNELS)
    return 0;
  Lock lock;
  return g.ch[i].n;
}

// Промінь перекрито вже секунду або довше. Миттєвий стан на сторінку не виводимо навмисно: на робочій лінії
// він блимав би кілька разів на секунду на кожному вході й лише навантажував би контролер.
inline bool blocked(int i) {
  if (i < 0 || i >= CHANNELS)
    return false;
  const int64_t now = esp_timer_get_time();
  Lock lock;
  return g.ch[i].blocked_us >= 0 && now - g.ch[i].blocked_us >= SECOND_US;
}

// Секунд від останньої відповіді сервера «ok: true»; NAN — такої ще не було.
inline float ack_age_s() {
  if (g.ack_us < 0)
    return NAN;
  return static_cast<float>((esp_timer_get_time() - g.ack_us) / SECOND_US);
}

inline const char *reset_reason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:
      return "Увімкнення живлення";
    case ESP_RST_EXT:
      return "Кнопка RESET";
    case ESP_RST_SW:
      return "Програмний перезапуск (оновлення або команда)";
    case ESP_RST_PANIC:
      return "Збій програми (panic)";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
      return "Сторожовий таймер (зависання)";
    case ESP_RST_BROWNOUT:
      return "Просідання живлення (brownout)";
    default:
      return "Інша причина";
  }
}

// ───────────────────────────── розклад (головний цикл) ─────────────────────────────

inline void request_now() { g.force = true; }

// Чи час надсилати. Викликається щосекунди.
inline bool due() {
  if (!g.started || g.busy)
    return false;
  const int64_t now = esp_timer_get_time();
  // Нижня межа для будь-якого повідомлення, зокрема з кнопки: частіше сервер однаково відповість skipped.
  if (g.done_us >= 0 && now - g.done_us < POST_FLOOR_US)
    return false;
  if (g.force || g.attempt_us < 0)
    return true;                    // кнопка або перше повідомлення після запуску
  bool recent = false, ripe = false, brewing = false;
  {
    Lock lock;
    for (const Channel &c : g.ch) {
      if (c.last_us >= 0 && now - c.last_us < ACTIVE_WINDOW_US)
        recent = true;
      if (c.wake) {
        const int64_t left = g.wake_delay_us - (now - c.wake_us);   // до позачергового повідомлення
        if (left <= 0) {
          ripe = true;
        } else if (left <= WAKE_HOLD_US) {
          brewing = true;
        }
      }
    }
  }
  const int64_t since = now - g.attempt_us;
  // Позачергово: після тиші понад 2 хв знову пішли імпульси. Надсилаємо не одразу, а через wake_delay (типово
  // 30 с) після ПЕРШОГО з них: сервер записує «Працює», лише коли потік триває не менше 20 с (sensor_resume_sec),
  // тож повідомлення з першими імпульсами нічого б не перемкнуло. І не частіше ніж раз на 15 с.
  if (ripe && since >= POST_EARLY_US)
    return true;
  // Після спроби без відповіді сервера повторюємо за хвилину навіть у спокої: інакше один збій розтягнув би
  // паузу між повідомленнями до 10 хв і сервер показав би «датчик не на зв'язку».
  const int64_t period = (recent || g.retry_soon) ? POST_ACTIVE_US : POST_IDLE_US;
  // brewing: лінія щойно ожила, і до позачергового повідомлення лишилося не більше WAKE_HOLD_US. Чергове чекає
  // на нього: інакше воно пішло б із першими імпульсами (сервер із них ще нічого не виснує), а позачергове
  // довелося б відсунути на 15 с. Затримка чергового — щонайбільше WAKE_HOLD_US, і лише коли лінія запускається.
  return since >= period && !brewing;
}

// Запит не завершився за розумний час (такого не має бути: кожен його крок має власний тайм-аут).
inline bool stuck() { return g.busy && esp_timer_get_time() - g.attempt_us > POST_STUCK_US; }

// Що заважає надсилати; nullptr — усе гаразд. Без адреси або ключа контролер не надсилає нічого.
inline std::string trim_(const std::string &s) {
  static const char *const WS = " \t\r\n";
  const size_t a = s.find_first_not_of(WS);
  if (a == std::string::npos)
    return std::string();
  return s.substr(a, s.find_last_not_of(WS) - a + 1);
}

inline const char *setup_problem(const std::string &url, const std::string &key) {
  const std::string u = trim_(url);
  if (u.empty() || trim_(key).empty())
    return "Не налаштовано: вкажіть адресу застосунку і ключ контролера";
  // Лише https: ключ іде в рядку запиту, відкритим з'єднанням його передавати не можна.
  if (u.size() < 12 || u.compare(0, 8, "https://") != 0)
    return "Адреса застосунку має починатися з https://";
  return nullptr;
}

// ───────────────────────────── повідомлення ─────────────────────────────

inline void put_(std::string &out, int64_t v) {
  // Власне перетворення замість printf("%lld"): скорочені варіанти printf на мікроконтролерах не всі вміють 64 біти.
  char buf[24];
  char *p = buf + sizeof(buf);
  uint64_t u = v < 0 ? 0 - static_cast<uint64_t>(v) : static_cast<uint64_t>(v);
  do {
    *--p = static_cast<char>('0' + u % 10);
    u /= 10;
  } while (u != 0);
  if (v < 0)
    *--p = '-';
  out.append(p, static_cast<size_t>(buf + sizeof(buf) - p));
}

inline void put_enc_(std::string &out, const std::string &in) {
  static const char DIGITS[] = "0123456789ABCDEF";
  for (const char ch : in) {
    const auto b = static_cast<unsigned char>(ch);
    if ((b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') || b == '-' || b == '_' ||
        b == '.' || b == '~') {
      out += ch;
    } else {
      out += '%';
      out += DIGITS[b >> 4];
      out += DIGITS[b & 15];
    }
  }
}

inline int64_t seconds_(int64_t us) { return us <= 0 ? 0 : us / SECOND_US; }

// Початок спроби: знімок лічильників і готова адреса запиту. Кожен виклик — нова спроба з новим seq.
// Викликати лише коли due() і setup_problem() == nullptr.
inline std::string start_post(const std::string &url, const std::string &key, int rssi) {
  struct Row {
    uint32_t n, gaps;
    int64_t idle, first, gap_s, blk;
  } row[CHANNELS];
  const int64_t now = esp_timer_get_time();
  {
    Lock lock;
    for (int i = 0; i < CHANNELS; i++) {
      Channel &c = g.ch[i];
      row[i].n = c.n;
      row[i].idle = c.last_us < 0 ? -1 : seconds_(now - c.last_us);
      row[i].first = c.first_us < 0 ? -1 : seconds_(now - c.first_us);
      row[i].gaps = c.gaps;
      row[i].gap_s = (c.gap_total_us + SECOND_US / 2) / SECOND_US;
      row[i].blk = c.blocked_us < 0 ? 0 : seconds_(now - c.blocked_us);
      // Від цієї миті стежимо за імпульсами, які в це повідомлення вже не потрапили: якщо сервер його
      // підтвердить, «перший непідтверджений» стане саме таким імпульсом, а не зникне (див. finish_post()).
      c.fresh_us = -1;
      // Позначку «ожила» знімає лише повідомлення, надіслане не раніше ніж через wake_delay після першого
      // імпульсу: раніше (кнопка «Надіслати зараз», чергове) воно ще не показує серверу, що потік триває.
      if (c.wake && now - c.wake_us >= g.wake_delay_us)
        c.wake = false;
    }
  }
  if (g.boot == 0) {
    // Обираємо тут, а не під час запуску: Wi-Fi вже працює, і апаратний генератор має справжню ентропію.
    g.boot = esphome::random_uint32() & 0x7FFFFFFF;
    if (g.boot == 0)
      g.boot = 1;
  }
  g.seq++;
  g.busy = true;
  g.force = false;
  g.attempt_us = now;

  std::string u = trim_(url);
  u.reserve(u.size() + 480);
  u += (u.find('?') == std::string::npos) ? '?' : '&';
  u += "action=ingest&dev=";
  put_enc_(u, g.dev);
  u += "&v=1&boot=";
  put_(u, g.boot);
  u += "&seq=";
  put_(u, g.seq);
  u += "&up=";
  put_(u, now / SECOND_US);
  if (rssi < 0 && rssi > -127) {    // рівень Wi-Fi відомий
    u += "&rssi=";
    put_(u, rssi);
  }
  u += "&fw=";
  put_enc_(u, g.fw);
  u += "&c=";
  for (int i = 0; i < CHANNELS; i++) {
    if (i != 0)
      u += '_';
    put_(u, row[i].n);
    u += '.';
    put_(u, row[i].idle);
    u += '.';
    put_(u, row[i].first);
    u += '.';
    put_(u, row[i].gaps);
    u += '.';
    put_(u, row[i].gap_s);
    u += '.';
    put_(u, row[i].blk);
  }
  // Ключ — останнім параметром. Для сервера порядок байдужий, а ESPHome у разі помилки пише в журнал перші
  // 255 символів адреси: так ключ у журнал (і на веб-сторінку з журналом) не потрапляє.
  u += "&key=";
  put_enc_(u, trim_(key));
  return u;
}

inline std::string result_(std::string text) {
  text += " · №";
  put_(text, g.seq);
  ESP_LOGI(TAG, "Надсилання: %s", text.c_str());
  return text;
}

// Сервер відповів (будь-яким кодом HTTP; status <= 0 — відповіді не дочекалися). Повертає текст для сторінки.
inline std::string finish_post(int status, const std::string &body) {
  if (!g.busy)
    return "Відповідь без запиту (пропущено)";
  const int64_t now = esp_timer_get_time();
  g.busy = false;
  g.done_us = now;

  bool json = false, ok = false, dup = false, skipped = false;
  int events = 0, failed = 0, mg_count = 0;
  float mg[CHANNELS] = {};
  std::string error;
  // Сторінку помилки Google (HTML замість JSON) навіть не пробуємо розбирати — parse_json лише насмітив би в журналі.
  const size_t at = body.find_first_not_of(" \t\r\n");
  if (status >= 200 && status < 300 && at != std::string::npos && body[at] == '{') {
    json = esphome::json::parse_json(body, [&](JsonObject root) -> bool {
      ok = root["ok"].is<bool>() && root["ok"].as<bool>();
      dup = root["dup"].is<bool>() && root["dup"].as<bool>();
      skipped = root["skipped"].is<bool>() && root["skipped"].as<bool>();
      if (root["error"].is<const char *>())
        error = root["error"].as<const char *>();
      if (root["events"].is<int>())
        events = root["events"].as<int>();
      if (root["failed"].is<int>())
        failed = root["failed"].as<int>();
      JsonArray arr = root["mg"];
      for (JsonVariant v : arr) {
        if (mg_count >= CHANNELS)
          break;
        mg[mg_count++] = v.is<float>() ? v.as<float>() : 0.0f;
      }
      return true;
    });
  }

  if (json && ok) {
    g.ack_us = now;
    g.retry_soon = false;
    {
      Lock lock;
      // «Перший непідтверджений імпульс» скидаємо лише тоді, коли сервер справді обробив цей знімок. Після
      // skipped (надто часто) і dup (повтор) дані знімка сервер не врахував, а failed означає, що для якогось
      // датчика обробка зірвалася (сервер врахує його з наступним повідомленням), — тож first має й далі
      // показувати на той самий імпульс. Так вимагає docs/sensors.md (розділ 3), так само чинить
      // tools/virtual-controller.mjs.
      if (!dup && !skipped && failed == 0) {
        for (Channel &c : g.ch)
          c.first_us = c.fresh_us;  // імпульс, що надійшов, поки запит був у дорозі, не губиться
      }
      // mg — «Мікрозупинка від, с» для кожного входу; 0 — «лишити значення прошивки», тобто типове з YAML.
      for (int i = 0; i < mg_count; i++) {
        Channel &c = g.ch[i];
        if (mg[i] > 0.0f) {
          const float s = mg[i] < 0.1f ? 0.1f : (mg[i] > 86400.0f ? 86400.0f : mg[i]);
          c.mg_us = static_cast<int64_t>(s * 1000.0f + 0.5f) * 1000;
        } else {
          c.mg_us = c.mg_default_us;
        }
      }
    }
    std::string text = "OK";
    if (dup)
      text += ", повтор (сервер уже мав ці дані)";
    if (skipped)
      text += ", сервер пропустив: надто часто";
    if (events > 0) {
      text += ", нових подій: ";
      put_(text, events);
    }
    if (failed > 0) {
      text += ", збій на сервері для датчиків: ";
      put_(text, failed);
    }
    return result_(text);
  }
  if (json) {
    // Сервер на зв'язку й відмовив сам (BAD_DEVICE, BAD_REQUEST, LOCKED…) — наступне повідомлення за розкладом.
    g.retry_soon = false;
    std::string text = "Відмова сервера: ";
    text += error.empty() ? "без коду помилки" : error;
    if (error == "BAD_DEVICE")
      text += " (перевірте ID контролера і ключ)";
    return result_(text);
  }
  g.retry_soon = true;
  std::string text;
  if (status >= 200 && status < 300) {
    text = "HTTP ";
    put_(text, status);
    text += ", але відповідь не JSON (перевірте адресу …/exec і доступ до застосунку)";
  } else if (status > 0) {
    text = "HTTP ";
    put_(text, status);
    if (status >= 300 && status < 400)
      text += " (забагато переадресацій)";
    if (status == 401 || status == 403 || status == 404)
      text += " (перевірте адресу застосунку)";
  } else {
    text = "Сервер не відповів (тайм-аут)";
  }
  return result_(text);
}

// З'єднатися не вдалося: немає мережі, не знайдено адресу, помилка TLS, тайм-аут з'єднання.
inline std::string fail_post() {
  if (!g.busy)
    return "Помилка без запиту (пропущено)";
  g.busy = false;
  g.done_us = esp_timer_get_time();
  g.retry_soon = true;
  return result_("Немає з'єднання із сервером (мережа, DNS або TLS)");
}

// Запит скасовано як завислий (див. stuck()).
inline std::string abort_post() {
  g.busy = false;
  g.done_us = esp_timer_get_time();
  g.retry_soon = true;
  return result_("Запит завис і його скасовано");
}

}  // namespace lines
