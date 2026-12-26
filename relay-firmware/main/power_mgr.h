#pragma once

// Minimal power_mgr.h shim required by reused ../../firmware/main/core/mcp2518fd.cpp
// Maps relay standby state onto power_mgr_get_tier() without pulling primary S3 subsystems.

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    POWER_TIER_ACTIVE  = 0,
    POWER_TIER_STANDBY = 1,
    POWER_TIER_DEEP    = 2,
} power_tier_t;

power_tier_t power_mgr_get_tier(void);

#ifdef __cplusplus
}
#endif
