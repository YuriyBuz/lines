// Заміна esphome/components/json/json_util.h для перевірки на комп'ютері: лише той виклик, яким користується
// lines_counter.h, — розібрати рядок JSON (ArduinoJson) і передати кореневий об'єкт у функцію.
#pragma once
#include <functional>
#include <string>
#define ARDUINOJSON_ENABLE_STD_STRING 1
#define ARDUINOJSON_USE_LONG_LONG 1
#include <ArduinoJson.h>
namespace esphome::json {
inline bool parse_json(const std::string &data, const std::function<bool(JsonObject)> &f) {
  JsonDocument doc;
  if (data.empty() || deserializeJson(doc, data) != DeserializationError::Ok || !doc.is<JsonObject>())
    return false;
  return f(doc.as<JsonObject>());
}
}  // namespace esphome::json
