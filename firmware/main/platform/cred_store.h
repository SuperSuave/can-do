#pragma once

#include <string>
#include <cstdint>
#include "esp_err.h"
#include "cJSON.h"

/**
 * Initialize NVS flash without burning any eFuse by default.
 *
 * On ESP32-S3 with CONFIG_NVS_ENCRYPTION + CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC:
 * - If an HMAC_UP eFuse key block is ALREADY provisioned on the chip, mounts the
 *   default NVS partition in encrypted mode via nvs_flash_secure_init().
 * - Otherwise, mounts the default NVS partition unencrypted via
 *   nvs_flash_init_partition("nvs") and touches ZERO eFuses.
 */
esp_err_t cred_store_init_nvs(void);

// Hardware NVS encryption status
bool cred_store_is_nvs_encrypted(void);
bool cred_store_is_hw_encryption_supported(void);
int cred_store_get_efuse_free_key_slots(void);
int cred_store_get_hmac_key_slot(void);

/**
 * Opt-in Hardware NVS Encryption (ESP32-S3 HMAC eFuse scheme).
 * Snapshots app NVS namespaces (cando_creds, cando_cfg, ble_cfg) into RAM,
 * burns 1 unused eFuse key slot with ESP_EFUSE_KEY_PURPOSE_HMAC_UP (or reuses
 * an existing HMAC_UP block), reformats the default NVS partition encrypted,
 * and restores the snapshotted entries.
 *
 * Caller should reboot the ESP32 cleanly after this returns true.
 */
bool cred_store_enable_hw_encryption(std::string& error_out, int* out_slot = nullptr);

// Credential CRUD (stored in dedicated NVS namespace "cando_creds")
bool cred_store_set_wifi_password(const std::string& ssid, const std::string& password);
bool cred_store_get_wifi_password(const std::string& ssid, std::string& out_password);
bool cred_store_delete_wifi_password(const std::string& ssid);
void cred_store_clear_wifi_passwords(void);

bool cred_store_set_ap_password(const std::string& password);
bool cred_store_get_ap_password(std::string& out_password);

bool cred_store_set_mqtt_password(const std::string& password);
bool cred_store_get_mqtt_password(std::string& out_password);

// Per-phone BLE GATT secret storage (32-byte key stored as hex under "bp_<phone_id>" in "cando_creds")
bool cred_store_set_ble_phone_key(const std::string& phone_id, const uint8_t key[32]);
bool cred_store_get_ble_phone_key(const std::string& phone_id, uint8_t out_key[32]);
bool cred_store_delete_ble_phone_key(const std::string& phone_id);
void cred_store_clear_ble_phone_keys(void);

// Per-relay BLE GATT secret storage (32-byte key stored as hex under "br_<relay_id>" in "cando_creds")
bool cred_store_set_ble_relay_key(const std::string& relay_id, const uint8_t key[32]);
bool cred_store_get_ble_relay_key(const std::string& relay_id, uint8_t out_key[32]);
bool cred_store_delete_ble_relay_key(const std::string& relay_id);
void cred_store_clear_ble_relay_keys(void);

// Portable HMAC-SHA256 (PSA Crypto on IDF 6.x / mbedTLS 3.x on IDF 5.x) & constant-time compare
bool cred_store_hmac_sha256(const uint8_t* key, size_t key_len,
                            const uint8_t* msg, size_t msg_len,
                            uint8_t out_mac[32]);
bool cred_store_ct_equal(const uint8_t* a, const uint8_t* b, size_t len);

// Passphrase-encrypted backup vault helpers (PBKDF2-SHA256 + AES-256-GCM)
// Wire-compatible with browser WebCrypto API (ciphertext = ct || 16-byte GCM tag).
cJSON* cred_store_encrypt_vault(const std::string& passphrase,
                                const std::string& plaintext_json,
                                std::string& error_out);

bool cred_store_decrypt_vault(const std::string& passphrase,
                              const cJSON* vault_obj,
                              std::string& out_plaintext_json,
                              std::string& error_out);
