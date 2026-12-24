// Імітація заліза для перевірки lines_counter.h на комп'ютері (не частина прошивки).
#pragma once
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
namespace fake {
inline int64_t now_us = 0;
inline int level[64];                 // рівні на ніжках
inline unsigned long long pulled_up = 0, inputs = 0;
inline int crit_depth = 0;
inline long crit_enters = 0;
inline void (*timer_cb)(void *) = nullptr;
inline void *timer_arg = nullptr;
inline uint64_t timer_period = 0;
inline bool timer_started = false;
inline bool timer_fail = false;
inline uint32_t rnd_next = 0x9ABCDEF1u;
inline int reset_reason = 1;
inline long log_lines = 0;
inline bool log_echo = false;
}  // namespace fake
