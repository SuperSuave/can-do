cmake_minimum_required(VERSION 3.16)

if(NOT DEFINED CAN_DO_BOARD)
    set(CAN_DO_BOARD "wican-eb-s3")
endif()

if(CAN_DO_BOARD STREQUAL "devkit")
    if(NOT DEFINED SDKCONFIG_DEFAULTS)
        set(SDKCONFIG_DEFAULTS "sdkconfig.defaults;sdkconfig.defaults.s3_devkit")
    endif()
    add_compile_definitions(CAN_DO_BOARD_DEVKIT=1)
endif()

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(can-do)
