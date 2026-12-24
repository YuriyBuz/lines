#pragma once
#include <cstdint>
#include "esp_err.h"
#include "fake.h"
typedef enum { GPIO_NUM_NC = -1, GPIO_NUM_0 = 0, GPIO_NUM_MAX = 49 } gpio_num_t;
typedef enum { GPIO_MODE_DISABLE = 0, GPIO_MODE_INPUT = 1, GPIO_MODE_OUTPUT = 2 } gpio_mode_t;
typedef enum { GPIO_PULLUP_DISABLE = 0, GPIO_PULLUP_ENABLE = 1 } gpio_pullup_t;
typedef enum { GPIO_PULLDOWN_DISABLE = 0, GPIO_PULLDOWN_ENABLE = 1 } gpio_pulldown_t;
typedef enum { GPIO_INTR_DISABLE = 0, GPIO_INTR_ANYEDGE = 3 } gpio_int_type_t;
typedef enum { GPIO_HYS_SOFT_DISABLE = 0 } gpio_hys_ctrl_mode_t;
typedef struct {
  uint64_t pin_bit_mask;
  gpio_mode_t mode;
  gpio_pullup_t pull_up_en;
  gpio_pulldown_t pull_down_en;
  gpio_int_type_t intr_type;
  gpio_hys_ctrl_mode_t hys_ctrl_mode;
} gpio_config_t;
inline esp_err_t gpio_config(const gpio_config_t *c) {
  assert(c->mode == GPIO_MODE_INPUT && c->intr_type == GPIO_INTR_DISABLE && c->pull_down_en == GPIO_PULLDOWN_DISABLE);
  fake::inputs |= c->pin_bit_mask;
  if (c->pull_up_en == GPIO_PULLUP_ENABLE) fake::pulled_up |= c->pin_bit_mask;
  return ESP_OK;
}
inline int gpio_get_level(gpio_num_t pin) { assert(pin >= 0 && pin < 64); assert(fake::inputs & (1ULL << pin)); return fake::level[pin]; }
