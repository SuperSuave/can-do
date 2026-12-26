cmake_minimum_required(VERSION 3.16)

# Select board profile:
#   - esp32c3 target: WiCAN-OBD-C3 (single-port on-chip TWAI, 4MB flash)
#   - esp32s3 target (default): WiCAN-EB-S3 (hybrid TWAI + MCP2518FD, 16MB flash)
#   - esp32s3 target + -DCAN_DO_BOARD=devkit (or -DRELAY_BOARD=devkit):
#       ESP32-S3 DevKitC-1-N8R2 + Waveshare 2-CH CAN FD HAT (dual MCP2518FD, 8MB flash)

if(DEFINED RELAY_BOARD AND NOT DEFINED CAN_DO_BOARD)
    set(CAN_DO_BOARD "${RELAY_BOARD}")
endif()

if(NOT DEFINED CAN_DO_BOARD)
    set(CAN_DO_BOARD "auto")
endif()

if(CAN_DO_BOARD STREQUAL "devkit" OR CAN_DO_BOARD STREQUAL "s3_devkit" OR CAN_DO_BOARD STREQUAL "esp32s3-devkit")
    if(NOT DEFINED SDKCONFIG_DEFAULTS)
        set(SDKCONFIG_DEFAULTS "sdkconfig.defaults;sdkconfig.defaults.s3_devkit")
    endif()
    add_compile_definitions(CAN_DO_BOARD_DEVKIT=1)
endif()

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(can-do-relay)
