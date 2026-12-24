#pragma once
#include <cstdint>
#include "esp_err.h"
#include "fake.h"
typedef struct esp_timer *esp_timer_handle_t;
typedef void (*esp_timer_cb_t)(void *arg);
typedef enum { ESP_TIMER_TASK, ESP_TIMER_MAX } esp_timer_dispatch_t;
typedef struct {
  esp_timer_cb_t callback;
  void *arg;
  esp_timer_dispatch_t dispatch_method;
  const char *name;
  bool skip_unhandled_events;
} esp_timer_create_args_t;
inline esp_err_t esp_timer_create(const esp_timer_create_args_t *a, esp_timer_handle_t *out) {
  if (fake::timer_fail) return ESP_FAIL;
  assert(a->callback != nullptr && a->dispatch_method == ESP_TIMER_TASK && a->name != nullptr);
  fake::timer_cb = a->callback; fake::timer_arg = a->arg;
  *out = reinterpret_cast<esp_timer_handle_t>(&fake::timer_cb);
  return ESP_OK;
}
inline esp_err_t esp_timer_start_periodic(esp_timer_handle_t t, uint64_t period) {
  assert(t != nullptr); fake::timer_period = period; fake::timer_started = true; return ESP_OK;
}
inline int64_t esp_timer_get_time(void) { return fake::now_us; }
