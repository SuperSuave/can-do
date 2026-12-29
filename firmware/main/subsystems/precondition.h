/*
 * Native CAN Do E-GMP battery preconditioning subsystem.
 * Originally adapted from L1Z3/wicant-i-precondition (GPL-3.0) and streamlined
 * for CAN Do (https://github.com/SuperSuave/can-do).
 */

#ifndef __PRECONDITION_H__
#define __PRECONDITION_H__

#include "hsm.h"
#include "can.h"
#include "driver/twai.h"

#ifdef __cplusplus
extern "C" {
#endif

void precondition_init(void);
void precondition_can_rx_hook(twai_message_t *to_push, can_bus_t rx_bus);
fwd_result_t precondition_fwd_hook(twai_message_t *to_send, can_bus_t fwd_bus);
void precondition_tick(void);
void precondition_execute_action(const char *mode, const char *action);
const char *precondition_get_active_option_label(void);

#ifdef __cplusplus
}
#endif

#endif
