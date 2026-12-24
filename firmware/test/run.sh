#!/bin/sh
# Перевірка логіки lines_counter.h на комп'ютері: входи, час і відповіді сервера імітуються (stubs/), плата не потрібна.
# Потрібен g++ або clang++ із підтримкою C++20. ArduinoJson (один заголовок, ліцензія MIT) завантажується в .deps/
# під час першого запуску; контрольна сума перевіряється.
#   sh firmware/test/run.sh          або   CXX=clang++ sh firmware/test/run.sh
set -e
cd "$(dirname "$0")"
AJ=.deps/ArduinoJson.h
AJ_URL=https://github.com/bblanchon/ArduinoJson/releases/download/v7.4.3/ArduinoJson-v7.4.3.h
AJ_SHA=ab5fbb8268b846b5f4bc5a5fee11bb2c96f7b8b846f5bef6540afb6a9cc76a5b
if [ ! -f "$AJ" ]; then
  mkdir -p .deps
  curl -fsSL -o "$AJ.tmp" "$AJ_URL"
  echo "$AJ_SHA  $AJ.tmp" | sha256sum -c - >/dev/null || { echo "ArduinoJson.h: контрольна сума не збігається" >&2; rm -f "$AJ.tmp"; exit 1; }
  mv "$AJ.tmp" "$AJ"
fi
"${CXX:-g++}" -std=c++20 -O1 -I stubs -I .deps -I .. test_lines.cpp -o .deps/test_lines
./.deps/test_lines
# Ланцюжок «прошивка → сервер»: та сама логіка надсилає повідомлення справжньому Server.gs в емуляторі
# (tools/dev-server.mjs) і перевіряється, що саме сервер записав. Потрібен Node.js 20+.
"${CXX:-g++}" -std=c++20 -O1 -I stubs -I .deps -I .. chain.cpp -o .deps/chain
if command -v node >/dev/null 2>&1; then
  node --test chain.test.mjs
else
  echo "Node.js не знайдено — перевірку «прошивка → сервер» пропущено" >&2
fi
