#pragma once
#include <cstdint>
#include "fake.h"
namespace esphome {
inline uint32_t random_uint32() { return fake::rnd_next; }
}  // namespace esphome
