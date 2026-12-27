if(IDF_VERSION_MAJOR GREATER_EQUAL 6)
    set(EXTRA_COMPONENTS "esp_driver_gpio" "esp_driver_spi")
else()
    set(EXTRA_COMPONENTS "")
endif()

set(RELAY_SRCS
    "main.cpp"
    "relay_can_hal.cpp"
    "relay_proto.cpp"
    "relay_plan.cpp"
    "relay_rx_uds.cpp"
    "relay_power.cpp"
    "relay_ota.cpp"
    "relay_ble.cpp"
)

if(IDF_TARGET STREQUAL "esp32s3")
    list(APPEND RELAY_SRCS "../../firmware/main/core/mcp2518fd.cpp")
endif()

idf_component_register(
    SRCS ${RELAY_SRCS}
    INCLUDE_DIRS
        "."
        "../../firmware/main/core"
        "../../firmware/main/protocols"
    REQUIRES
        "nvs_flash"
        "app_update"
        "driver"
        "esp_timer"
        "esp_adc"
        "esp_pm"
        "efuse"
        "mbedtls"
        "bt"
        "h2zero__esp-nimble-cpp"
        ${EXTRA_COMPONENTS}
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error=cpp -Wno-cpp -Wno-deprecated-declarations)
