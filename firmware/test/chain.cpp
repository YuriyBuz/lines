// Ланцюжок «прошивка → сервер» на комп'ютері: логіка lines_counter.h під керуванням chain.test.mjs.
// Команди приходять рядками у stdin, на кожну — рівно один рядок відповіді у stdout. Не частина прошивки.
//   idle <мс>                         — час іде, виробів немає
//   products <вхід 0…7> <n> <період>  — n виробів із заданим періодом, мс (40 мс промінь перекрито)
//   due                               — чи час надсилати (як щосекундна перевірка в lines-a5.yaml): 1 або 0
//   post <адреса> <ключ>              — початок спроби: повертає повну адресу запиту
//   reply <код HTTP> <тіло>           — відповідь сервера: повертає текст «Останнє надсилання»
//   fail                              — з'єднатися не вдалося
//   count <вхід>                      — лічильник входу
//   reboot                            — контролер перезапустився: лічильники з нуля, новий номер запуску
#include <iostream>
#include <sstream>
#include <string>

#include "fake.h"
#include "lines_counter.h"

static const int PINS[8] = {4, 5, 6, 7, 8, 9, 10, 11};

// типова полярність: виріб перекрив промінь → струму на вході немає → на ніжці 1
static void set_obj(int ch, bool present) { fake::level[PINS[ch]] = present ? 1 : 0; }
static void run_ms(long ms) {
  for (long i = 0; i < ms; i++) {
    fake::now_us += 1000;
    fake::timer_cb(fake::timer_arg);
  }
}

// запуск контролера з тими самими значеннями, що в lines-a5.yaml
static void boot() {
  lines::g = lines::State();
  fake::now_us = 1000000;
  fake::timer_cb = nullptr;
  for (int pin : PINS) fake::level[pin] = 0;     // промені вільні
  lines::begin("A5", "lines-8di/chain", {4, 5, 6, 7, 8, 9, 10, 11}, {false, false, false, false, false, false, false, false},
               {5, 5, 5, 5, 5, 5, 5, 5}, {100, 100, 100, 100, 100, 100, 100, 100}, {10, 10, 10, 10, 10, 10, 10, 10}, 30);
}

int main() {
  boot();
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream in(line);
    std::string cmd;
    in >> cmd;
    if (cmd == "idle") {
      long ms = 0;
      in >> ms;
      run_ms(ms);
      std::cout << "ok" << std::endl;
    } else if (cmd == "products") {
      int ch = 0;
      long n = 0, period = 0;
      in >> ch >> n >> period;
      if (ch < 0 || ch > 7 || period <= 40) {
        std::cout << "?" << std::endl;
        continue;
      }
      for (long i = 0; i < n; i++) {
        set_obj(ch, true);
        run_ms(40);
        set_obj(ch, false);
        run_ms(period - 40);
      }
      std::cout << "ok" << std::endl;
    } else if (cmd == "due") {
      std::cout << (lines::due() ? 1 : 0) << std::endl;
    } else if (cmd == "post") {
      std::string url, key;
      in >> url >> key;
      std::cout << lines::start_post(url, key, -61) << std::endl;
    } else if (cmd == "reply") {
      int status = 0;
      in >> status;
      std::string body;
      std::getline(in, body);
      std::cout << lines::finish_post(status, body) << std::endl;
    } else if (cmd == "fail") {
      std::cout << lines::fail_post() << std::endl;
    } else if (cmd == "count") {
      int ch = 0;
      in >> ch;
      std::cout << lines::count(ch) << std::endl;
    } else if (cmd == "reboot") {
      fake::rnd_next = fake::rnd_next * 1664525u + 1013904223u;   // на платі номер запуску — випадковий
      boot();
      std::cout << "ok" << std::endl;
    } else {
      std::cout << "?" << std::endl;
    }
  }
  return 0;
}
