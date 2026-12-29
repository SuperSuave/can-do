/*
 * User preference loader for cluster OSD units (temperature C/F).
 */

#ifndef __CONFIG_SERVER_H__
#define __CONFIG_SERVER_H__

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

bool config_server_temperature_fahrenheit(void);
void config_server_load_preferences(void);
void config_server_set_temperature_fahrenheit(bool fahrenheit);

#ifdef __cplusplus
}
#endif

#endif // __CONFIG_SERVER_H__
