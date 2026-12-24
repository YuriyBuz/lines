#pragma once
#include <cstdarg>
#include <cstdio>
#include "fake.h"
namespace esphome {
inline void fake_log(const char *lvl, const char *tag, const char *fmt, ...) __attribute__((format(printf, 3, 4)));
inline void fake_log(const char *lvl, const char *tag, const char *fmt, ...) {
  assert(fake::crit_depth == 0);   // журнал під блокуванням заборонено
  fake::log_lines++;
  if (!fake::log_echo) return;
  va_list ap; va_start(ap, fmt);
  fprintf(stderr, "[%s][%s] ", lvl, tag); vfprintf(stderr, fmt, ap); fputc('\n', stderr);
  va_end(ap);
}
}  // namespace esphome
#define ESP_LOGE(tag, ...) ::esphome::fake_log("E", tag, __VA_ARGS__)
#define ESP_LOGW(tag, ...) ::esphome::fake_log("W", tag, __VA_ARGS__)
#define ESP_LOGI(tag, ...) ::esphome::fake_log("I", tag, __VA_ARGS__)
#define ESP_LOGD(tag, ...) ::esphome::fake_log("D", tag, __VA_ARGS__)
