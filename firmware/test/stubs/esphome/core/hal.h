#pragma once
#include <cstdint>
#include "fake.h"
namespace esphome {
inline void delay(uint32_t ms) { fake::now_us += static_cast<int64_t>(ms) * 1000; }
}  // namespace esphome
