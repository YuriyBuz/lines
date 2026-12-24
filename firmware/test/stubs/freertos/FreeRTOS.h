#pragma once
#include "fake.h"
typedef struct { unsigned owner; unsigned count; } portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED { .owner = 0xB33FFFFF, .count = 0 }
inline void fake_enter(portMUX_TYPE *m) { assert(m != nullptr); assert(fake::crit_depth == 0); fake::crit_depth++; fake::crit_enters++; }
inline void fake_exit(portMUX_TYPE *m) { assert(m != nullptr); assert(fake::crit_depth == 1); fake::crit_depth--; }
#define portENTER_CRITICAL(mux) fake_enter(mux)
#define portEXIT_CRITICAL(mux) fake_exit(mux)
