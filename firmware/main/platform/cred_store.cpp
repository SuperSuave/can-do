#include "cred_store.h"
#include "sdkconfig.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "esp_log.h"
#include "esp_random.h"
#if defined(MBEDTLS_MAJOR_VERSION) && (MBEDTLS_MAJOR_VERSION >= 4)
#include "psa/crypto.h"
#define CANDO_USE_PSA_CRYPTO 1
#else
#include "mbedtls/sha256.h"
#include "mbedtls/md.h"
#include "mbedtls/pkcs5.h"
#include "mbedtls/gcm.h"
#define CANDO_USE_PSA_CRYPTO 0
#endif
#include "mbedtls/base64.h"
#include "mbedtls/platform_util.h"
#include <atomic>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <vector>

#if CONFIG_IDF_TARGET_ESP32S3
#include "esp_efuse.h"
#include "esp_efuse_table.h"
#if CONFIG_NVS_ENCRYPTION && CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC
#include "nvs_sec_provider.h"
#define CANDO_HW_NVS_ENC_AVAILABLE 1
#else
#define CANDO_HW_NVS_ENC_AVAILABLE 0
#endif
#else
#define CANDO_HW_NVS_ENC_AVAILABLE 0
#endif

static const char* TAG = "CRED_STORE";
static constexpr const char* CRED_NVS_NS = "cando_creds";
static constexpr const char* KEY_AP_PASS = "ap_pass";
static constexpr const char* KEY_MQTT_PASS = "mqtt_pass";

// PBKDF2-HMAC-SHA256 + AES-256-GCM vault parameters (wire-compatible with WebCrypto)
static constexpr uint32_t kVaultDefaultIterations = 60000;
static constexpr uint32_t kVaultMinIterations = 10000;
static constexpr uint32_t kVaultMaxIterations = 600000;
static constexpr size_t kVaultSaltLen = 16;
static constexpr size_t kVaultIvLen = 12;
static constexpr size_t kVaultTagLen = 16;
static constexpr size_t kVaultKeyLen = 32;
static constexpr size_t kVaultMinPassphraseLen = 8;
static constexpr size_t kVaultMaxCiphertextBytes = 16384;

static std::mutex s_cred_mutex;
static std::atomic<bool> s_nvs_encrypted{false};
static std::atomic<int> s_hmac_key_slot{-1};

static void secure_zero_string(std::string& s) {
    if (!s.empty()) {
        mbedtls_platform_zeroize(&s[0], s.size());
        s.clear();
    }
}

// Deterministic <= 14-char NVS key for arbitrary SSID (1..32 bytes): "w_" + 12 hex chars of SHA-256
static void make_wifi_nvs_key(const std::string& ssid, char out_key[16]) {
    unsigned char digest[32] = {0};
#if CANDO_USE_PSA_CRYPTO
    size_t out_len = 0;
    psa_hash_compute(PSA_ALG_SHA_256,
                     reinterpret_cast<const uint8_t*>(ssid.data()), ssid.size(),
                     digest, sizeof(digest), &out_len);
#else
    mbedtls_sha256(reinterpret_cast<const unsigned char*>(ssid.data()), ssid.size(), digest, 0);
#endif
    snprintf(out_key, 16, "w_%02x%02x%02x%02x%02x%02x",
             digest[0], digest[1], digest[2], digest[3], digest[4], digest[5]);
}

#if CANDO_HW_NVS_ENC_AVAILABLE
static esp_err_t init_encrypted_nvs_with_cfg(nvs_sec_cfg_t* sec_cfg) {
    esp_err_t ret = nvs_flash_secure_init(sec_cfg);
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "Encrypted NVS partition requires erase (%s); reformatting...", esp_err_to_name(ret));
        esp_err_t erase_err = nvs_flash_erase_partition(NVS_DEFAULT_PART_NAME);
        if (erase_err != ESP_OK) {
            return erase_err;
        }
        ret = nvs_flash_secure_init(sec_cfg);
    }
    return ret;
}
#endif

esp_err_t cred_store_init_nvs(void) {
#if CANDO_HW_NVS_ENC_AVAILABLE
    esp_efuse_block_t hmac_block = EFUSE_BLK_KEY_MAX;
    if (esp_efuse_find_purpose(ESP_EFUSE_KEY_PURPOSE_HMAC_UP, &hmac_block)) {
        const int key_id_int = static_cast<int>(hmac_block) - static_cast<int>(EFUSE_BLK_KEY0);
        if (key_id_int >= 0 && key_id_int < static_cast<int>(HMAC_KEY_MAX)) {
            nvs_sec_config_hmac_t hmac_cfg = {};
            hmac_cfg.hmac_key_id = static_cast<hmac_key_id_t>(key_id_int);

            nvs_sec_scheme_t* scheme_handle = nullptr;
            esp_err_t reg_err = nvs_sec_provider_register_hmac(&hmac_cfg, &scheme_handle);
            if (reg_err == ESP_OK && scheme_handle != nullptr) {
                nvs_sec_cfg_t sec_cfg = {};
                esp_err_t read_err = nvs_flash_read_security_cfg_v2(scheme_handle, &sec_cfg);
                if (read_err == ESP_OK) {
                    esp_err_t init_err = init_encrypted_nvs_with_cfg(&sec_cfg);
                    mbedtls_platform_zeroize(&sec_cfg, sizeof(sec_cfg));
                    if (init_err == ESP_OK) {
                        // Keep scheme_handle registered so downstream components (e.g. NimBLEDevice::init)
                        // calling nvs_flash_init() under ESP-IDF 6.x succeed with the active HMAC scheme.
                        s_nvs_encrypted.store(true, std::memory_order_release);
                        s_hmac_key_slot.store(key_id_int, std::memory_order_release);
                        ESP_LOGI(TAG, "NVS initialized in hardware-encrypted mode (HMAC eFuse slot %d)", key_id_int);
                        return ESP_OK;
                    }
                    nvs_sec_provider_deregister(scheme_handle);
                    ESP_LOGE(TAG, "Encrypted NVS init failed (%s); falling back to erase+secure init failed", esp_err_to_name(init_err));
                    return init_err;
                }
                nvs_sec_provider_deregister(scheme_handle);
                mbedtls_platform_zeroize(&sec_cfg, sizeof(sec_cfg));
                ESP_LOGE(TAG, "Failed deriving NVS keys from HMAC eFuse slot %d: %s", key_id_int, esp_err_to_name(read_err));
            } else {
                ESP_LOGE(TAG, "Failed registering HMAC NVS security provider: %s", esp_err_to_name(reg_err));
            }
        }
    }

    // Default path: ZERO eFuses burned — mount default "nvs" partition unencrypted
    esp_err_t ret = nvs_flash_init_partition(NVS_DEFAULT_PART_NAME);
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase_partition(NVS_DEFAULT_PART_NAME));
        ret = nvs_flash_init_partition(NVS_DEFAULT_PART_NAME);
    }
    s_nvs_encrypted.store(false, std::memory_order_release);
    s_hmac_key_slot.store(-1, std::memory_order_release);
    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "NVS initialized in standard mode (0 eFuses burned; opt-in hardware encryption ready)");
    }
    return ret;
#else
    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    s_nvs_encrypted.store(false, std::memory_order_release);
    s_hmac_key_slot.store(-1, std::memory_order_release);
    return ret;
#endif
}

bool cred_store_is_nvs_encrypted(void) {
    return s_nvs_encrypted.load(std::memory_order_acquire);
}

bool cred_store_is_hw_encryption_supported(void) {
#if CANDO_HW_NVS_ENC_AVAILABLE
    return true;
#else
    return false;
#endif
}

int cred_store_get_efuse_free_key_slots(void) {
#if CONFIG_IDF_TARGET_ESP32S3
    int free_slots = 0;
    for (int blk = static_cast<int>(EFUSE_BLK_KEY0); blk < static_cast<int>(EFUSE_BLK_KEY_MAX); ++blk) {
        if (esp_efuse_key_block_unused(static_cast<esp_efuse_block_t>(blk))) {
            ++free_slots;
        }
    }
    return free_slots;
#else
    return 0;
#endif
}

int cred_store_get_hmac_key_slot(void) {
    return s_hmac_key_slot.load(std::memory_order_acquire);
}

static bool cred_set_string_locked(const char* key, const std::string& val, bool erase_if_empty) {
    nvs_handle_t handle;
    esp_err_t err = nvs_open(CRED_NVS_NS, NVS_READWRITE, &handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed opening NVS namespace '%s' for write: %s", CRED_NVS_NS, esp_err_to_name(err));
        return false;
    }

    if (erase_if_empty && val.empty()) {
        err = nvs_erase_key(handle, key);
        if (err == ESP_ERR_NVS_NOT_FOUND) {
            err = ESP_OK;
        }
    } else {
        err = nvs_set_str(handle, key, val.c_str());
    }

    if (err == ESP_OK) {
        err = nvs_commit(handle);
    }
    nvs_close(handle);

    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed writing credential key '%s' to NVS: %s", key, esp_err_to_name(err));
        return false;
    }
    return true;
}

static bool cred_get_string_locked(const char* key, std::string& out_val) {
    out_val.clear();
    nvs_handle_t handle;
    esp_err_t err = nvs_open(CRED_NVS_NS, NVS_READONLY, &handle);
    if (err != ESP_OK) {
        return false;
    }

    size_t required_size = 0;
    err = nvs_get_str(handle, key, nullptr, &required_size);
    if (err != ESP_OK || required_size == 0) {
        nvs_close(handle);
        return false;
    }

    std::string buf(required_size, '\0');
    err = nvs_get_str(handle, key, &buf[0], &required_size);
    nvs_close(handle);
    if (err != ESP_OK) {
        secure_zero_string(buf);
        return false;
    }

    // Trim trailing NUL terminator written by nvs_get_str
    if (!buf.empty() && buf.back() == '\0') {
        buf.pop_back();
    }
    out_val = std::move(buf);
    return true;
}

bool cred_store_set_wifi_password(const std::string& ssid, const std::string& password) {
    if (ssid.empty()) return false;
    char key[16];
    make_wifi_nvs_key(ssid, key);
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_set_string_locked(key, password, true);
}

bool cred_store_get_wifi_password(const std::string& ssid, std::string& out_password) {
    out_password.clear();
    if (ssid.empty()) return false;
    char key[16];
    make_wifi_nvs_key(ssid, key);
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_get_string_locked(key, out_password);
}

bool cred_store_delete_wifi_password(const std::string& ssid) {
    if (ssid.empty()) return false;
    char key[16];
    make_wifi_nvs_key(ssid, key);
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_set_string_locked(key, "", true);
}

void cred_store_clear_wifi_passwords(void) {
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    std::vector<std::string> keys_to_erase;
    nvs_iterator_t it = nullptr;
    esp_err_t res = nvs_entry_find(NVS_DEFAULT_PART_NAME, CRED_NVS_NS, NVS_TYPE_STR, &it);
    while (res == ESP_OK) {
        nvs_entry_info_t info;
        nvs_entry_info(it, &info);
        if (strncmp(info.key, "w_", 2) == 0) {
            keys_to_erase.emplace_back(info.key);
        }
        res = nvs_entry_next(&it);
    }
    nvs_release_iterator(it);

    if (keys_to_erase.empty()) return;

    nvs_handle_t handle;
    if (nvs_open(CRED_NVS_NS, NVS_READWRITE, &handle) == ESP_OK) {
        for (const auto& k : keys_to_erase) {
            nvs_erase_key(handle, k.c_str());
        }
        nvs_commit(handle);
        nvs_close(handle);
    }
}

bool cred_store_set_ap_password(const std::string& password) {
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    // Do NOT erase when empty so an explicit open SoftAP persists instead of reverting to default
    return cred_set_string_locked(KEY_AP_PASS, password, false);
}

bool cred_store_get_ap_password(std::string& out_password) {
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_get_string_locked(KEY_AP_PASS, out_password);
}

bool cred_store_set_mqtt_password(const std::string& password) {
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_set_string_locked(KEY_MQTT_PASS, password, true);
}

bool cred_store_get_mqtt_password(std::string& out_password) {
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_get_string_locked(KEY_MQTT_PASS, out_password);
}

static bool is_valid_ble_entity_id(const std::string& id) {
    if (id.size() != 12) return false;
    for (char c : id) {
        bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
        if (!ok) return false;
    }
    return true;
}

static void make_ble_prefixed_nvs_key(const char* prefix, const std::string& id, char out_key[16]) {
    snprintf(out_key, 16, "%s%s", prefix, id.c_str());
}

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool cred_store_set_ble_key_prefixed(const char* prefix, const std::string& id, const uint8_t key[32]) {
    if (!key || !is_valid_ble_entity_id(id)) return false;
    char nvs_key[16];
    make_ble_prefixed_nvs_key(prefix, id, nvs_key);
    static const char kHex[] = "0123456789abcdef";
    std::string hex(64, '\0');
    for (size_t i = 0; i < 32; ++i) {
        hex[i * 2]     = kHex[(key[i] >> 4) & 0x0F];
        hex[i * 2 + 1] = kHex[key[i] & 0x0F];
    }
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    bool ok = cred_set_string_locked(nvs_key, hex, false);
    secure_zero_string(hex);
    return ok;
}

static bool cred_store_get_ble_key_prefixed(const char* prefix, const std::string& id, uint8_t out_key[32]) {
    if (!out_key || !is_valid_ble_entity_id(id)) return false;
    memset(out_key, 0, 32);
    char nvs_key[16];
    make_ble_prefixed_nvs_key(prefix, id, nvs_key);
    std::string hex;
    {
        std::lock_guard<std::mutex> lock(s_cred_mutex);
        if (!cred_get_string_locked(nvs_key, hex)) {
            return false;
        }
    }
    if (hex.size() != 64) {
        secure_zero_string(hex);
        return false;
    }
    for (size_t i = 0; i < 32; ++i) {
        int hi = hex_nibble(hex[i * 2]);
        int lo = hex_nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) {
            mbedtls_platform_zeroize(out_key, 32);
            secure_zero_string(hex);
            return false;
        }
        out_key[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    secure_zero_string(hex);
    return true;
}

static bool cred_store_delete_ble_key_prefixed(const char* prefix, const std::string& id) {
    if (!is_valid_ble_entity_id(id)) return false;
    char nvs_key[16];
    make_ble_prefixed_nvs_key(prefix, id, nvs_key);
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    return cred_set_string_locked(nvs_key, "", true);
}

static void cred_store_clear_ble_keys_prefixed(const char* prefix) {
    const size_t plen = strlen(prefix);
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    std::vector<std::string> keys_to_erase;
    nvs_iterator_t it = nullptr;
    esp_err_t res = nvs_entry_find(NVS_DEFAULT_PART_NAME, CRED_NVS_NS, NVS_TYPE_STR, &it);
    while (res == ESP_OK) {
        nvs_entry_info_t info;
        nvs_entry_info(it, &info);
        if (strncmp(info.key, prefix, plen) == 0) {
            keys_to_erase.emplace_back(info.key);
        }
        res = nvs_entry_next(&it);
    }
    nvs_release_iterator(it);

    if (keys_to_erase.empty()) return;

    nvs_handle_t handle;
    if (nvs_open(CRED_NVS_NS, NVS_READWRITE, &handle) == ESP_OK) {
        for (const auto& k : keys_to_erase) {
            nvs_erase_key(handle, k.c_str());
        }
        nvs_commit(handle);
        nvs_close(handle);
    }
}

bool cred_store_set_ble_phone_key(const std::string& phone_id, const uint8_t key[32]) {
    return cred_store_set_ble_key_prefixed("bp_", phone_id, key);
}

bool cred_store_get_ble_phone_key(const std::string& phone_id, uint8_t out_key[32]) {
    return cred_store_get_ble_key_prefixed("bp_", phone_id, out_key);
}

bool cred_store_delete_ble_phone_key(const std::string& phone_id) {
    return cred_store_delete_ble_key_prefixed("bp_", phone_id);
}

void cred_store_clear_ble_phone_keys(void) {
    cred_store_clear_ble_keys_prefixed("bp_");
}

bool cred_store_set_ble_relay_key(const std::string& relay_id, const uint8_t key[32]) {
    return cred_store_set_ble_key_prefixed("br_", relay_id, key);
}

bool cred_store_get_ble_relay_key(const std::string& relay_id, uint8_t out_key[32]) {
    return cred_store_get_ble_key_prefixed("br_", relay_id, out_key);
}

bool cred_store_delete_ble_relay_key(const std::string& relay_id) {
    return cred_store_delete_ble_key_prefixed("br_", relay_id);
}

void cred_store_clear_ble_relay_keys(void) {
    cred_store_clear_ble_keys_prefixed("br_");
}

bool cred_store_hmac_sha256(const uint8_t* key, size_t key_len,
                            const uint8_t* msg, size_t msg_len,
                            uint8_t out_mac[32]) {
    if (!key || key_len == 0 || !out_mac) return false;
    if (msg_len > 0 && !msg) return false;
    memset(out_mac, 0, 32);
#if CANDO_USE_PSA_CRYPTO
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_HMAC);
    psa_set_key_bits(&attr, key_len * 8);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);
    psa_set_key_algorithm(&attr, PSA_ALG_HMAC(PSA_ALG_SHA_256));
    psa_key_id_t key_id = 0;
    psa_status_t st = psa_import_key(&attr, key, key_len, &key_id);
    if (st != PSA_SUCCESS) {
        ESP_LOGE(TAG, "PSA HMAC import_key failed: %d", (int)st);
        return false;
    }
    size_t mac_len = 0;
    st = psa_mac_compute(key_id, PSA_ALG_HMAC(PSA_ALG_SHA_256),
                         msg ? msg : reinterpret_cast<const uint8_t*>(""), msg_len,
                         out_mac, 32, &mac_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || mac_len != 32) {
        mbedtls_platform_zeroize(out_mac, 32);
        return false;
    }
    return true;
#else
    const mbedtls_md_info_t* md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    if (!md) return false;
    int rc = mbedtls_md_hmac(md, key, key_len,
                             msg ? msg : reinterpret_cast<const unsigned char*>(""), msg_len,
                             out_mac);
    if (rc != 0) {
        mbedtls_platform_zeroize(out_mac, 32);
        return false;
    }
    return true;
#endif
}

bool cred_store_ct_equal(const uint8_t* a, const uint8_t* b, size_t len) {
    if (!a || !b) return false;
    volatile uint8_t diff = 0;
    for (size_t i = 0; i < len; ++i) {
        diff |= static_cast<uint8_t>(a[i] ^ b[i]);
    }
    return diff == 0;
}

// ---------------------------------------------------------------------------
// Opt-in Hardware NVS Encryption (ESP32-S3 HMAC eFuse)
// ---------------------------------------------------------------------------

#if CANDO_HW_NVS_ENC_AVAILABLE
struct NvsSnapshotItem {
    std::string ns;
    std::string key;
    nvs_type_t type = NVS_TYPE_ANY;
    uint64_t num_val = 0;
    std::string str_val;
    std::vector<uint8_t> blob_val;

    NvsSnapshotItem() = default;
    NvsSnapshotItem(NvsSnapshotItem&&) noexcept = default;
    NvsSnapshotItem& operator=(NvsSnapshotItem&&) noexcept = default;
    NvsSnapshotItem(const NvsSnapshotItem&) = delete;
    NvsSnapshotItem& operator=(const NvsSnapshotItem&) = delete;

    ~NvsSnapshotItem() {
        if (!str_val.empty()) {
            mbedtls_platform_zeroize(&str_val[0], str_val.size());
        }
        if (!blob_val.empty()) {
            mbedtls_platform_zeroize(blob_val.data(), blob_val.size());
        }
    }
};

static void snapshot_nvs_namespace(const char* ns, std::vector<NvsSnapshotItem>& out) {
    nvs_handle_t handle;
    if (nvs_open(ns, NVS_READONLY, &handle) != ESP_OK) {
        return;
    }

    nvs_iterator_t it = nullptr;
    esp_err_t res = nvs_entry_find(NVS_DEFAULT_PART_NAME, ns, NVS_TYPE_ANY, &it);
    while (res == ESP_OK) {
        nvs_entry_info_t info;
        nvs_entry_info(it, &info);

        NvsSnapshotItem item;
        item.ns = ns;
        item.key = info.key;
        item.type = info.type;
        bool ok = false;

        switch (info.type) {
            case NVS_TYPE_U8: { uint8_t v = 0; ok = (nvs_get_u8(handle, info.key, &v) == ESP_OK); item.num_val = v; break; }
            case NVS_TYPE_I8: { int8_t v = 0; ok = (nvs_get_i8(handle, info.key, &v) == ESP_OK); item.num_val = static_cast<uint8_t>(v); break; }
            case NVS_TYPE_U16: { uint16_t v = 0; ok = (nvs_get_u16(handle, info.key, &v) == ESP_OK); item.num_val = v; break; }
            case NVS_TYPE_I16: { int16_t v = 0; ok = (nvs_get_i16(handle, info.key, &v) == ESP_OK); item.num_val = static_cast<uint16_t>(v); break; }
            case NVS_TYPE_U32: { uint32_t v = 0; ok = (nvs_get_u32(handle, info.key, &v) == ESP_OK); item.num_val = v; break; }
            case NVS_TYPE_I32: { int32_t v = 0; ok = (nvs_get_i32(handle, info.key, &v) == ESP_OK); item.num_val = static_cast<uint32_t>(v); break; }
            case NVS_TYPE_U64: { uint64_t v = 0; ok = (nvs_get_u64(handle, info.key, &v) == ESP_OK); item.num_val = v; break; }
            case NVS_TYPE_I64: { int64_t v = 0; ok = (nvs_get_i64(handle, info.key, &v) == ESP_OK); item.num_val = static_cast<uint64_t>(v); break; }
            case NVS_TYPE_STR: {
                size_t sz = 0;
                if (nvs_get_str(handle, info.key, nullptr, &sz) == ESP_OK && sz > 0) {
                    item.str_val.resize(sz, '\0');
                    if (nvs_get_str(handle, info.key, &item.str_val[0], &sz) == ESP_OK) {
                        if (!item.str_val.empty() && item.str_val.back() == '\0') {
                            item.str_val.pop_back();
                        }
                        ok = true;
                    }
                }
                break;
            }
            case NVS_TYPE_BLOB: {
                size_t sz = 0;
                if (nvs_get_blob(handle, info.key, nullptr, &sz) == ESP_OK && sz > 0) {
                    item.blob_val.resize(sz);
                    if (nvs_get_blob(handle, info.key, item.blob_val.data(), &sz) == ESP_OK) {
                        ok = true;
                    }
                }
                break;
            }
            default:
                break;
        }

        if (ok) {
            out.push_back(std::move(item));
        }
        res = nvs_entry_next(&it);
    }
    nvs_release_iterator(it);
    nvs_close(handle);
}

static bool restore_nvs_snapshot(const std::vector<NvsSnapshotItem>& items) {
    bool all_ok = true;
    for (const auto& item : items) {
        nvs_handle_t handle;
        if (nvs_open(item.ns.c_str(), NVS_READWRITE, &handle) != ESP_OK) {
            all_ok = false;
            continue;
        }
        esp_err_t err = ESP_FAIL;
        switch (item.type) {
            case NVS_TYPE_U8: err = nvs_set_u8(handle, item.key.c_str(), static_cast<uint8_t>(item.num_val)); break;
            case NVS_TYPE_I8: err = nvs_set_i8(handle, item.key.c_str(), static_cast<int8_t>(item.num_val)); break;
            case NVS_TYPE_U16: err = nvs_set_u16(handle, item.key.c_str(), static_cast<uint16_t>(item.num_val)); break;
            case NVS_TYPE_I16: err = nvs_set_i16(handle, item.key.c_str(), static_cast<int16_t>(item.num_val)); break;
            case NVS_TYPE_U32: err = nvs_set_u32(handle, item.key.c_str(), static_cast<uint32_t>(item.num_val)); break;
            case NVS_TYPE_I32: err = nvs_set_i32(handle, item.key.c_str(), static_cast<int32_t>(item.num_val)); break;
            case NVS_TYPE_U64: err = nvs_set_u64(handle, item.key.c_str(), item.num_val); break;
            case NVS_TYPE_I64: err = nvs_set_i64(handle, item.key.c_str(), static_cast<int64_t>(item.num_val)); break;
            case NVS_TYPE_STR: err = nvs_set_str(handle, item.key.c_str(), item.str_val.c_str()); break;
            case NVS_TYPE_BLOB: err = nvs_set_blob(handle, item.key.c_str(), item.blob_val.data(), item.blob_val.size()); break;
            default: break;
        }
        if (err == ESP_OK) {
            err = nvs_commit(handle);
        }
        nvs_close(handle);
        if (err != ESP_OK) {
            all_ok = false;
            ESP_LOGW(TAG, "Failed restoring NVS entry %s/%s: %s", item.ns.c_str(), item.key.c_str(), esp_err_to_name(err));
        }
    }
    return all_ok;
}
#endif

bool cred_store_enable_hw_encryption(std::string& error_out, int* out_slot) {
    error_out.clear();
#if !CANDO_HW_NVS_ENC_AVAILABLE
    (void)out_slot;
    error_out = "Hardware NVS encryption requires ESP32-S3 firmware built with HMAC NVS encryption support.";
    return false;
#else
    std::lock_guard<std::mutex> lock(s_cred_mutex);
    if (s_nvs_encrypted.load(std::memory_order_acquire)) {
        if (out_slot) *out_slot = s_hmac_key_slot.load(std::memory_order_acquire);
        return true;
    }

    // 1. Locate existing HMAC_UP eFuse slot or allocate an unused eFuse key block BEFORE modifying NVS
    esp_efuse_block_t target_block = EFUSE_BLK_KEY_MAX;
    bool already_burned = esp_efuse_find_purpose(ESP_EFUSE_KEY_PURPOSE_HMAC_UP, &target_block);
    if (!already_burned) {
        target_block = esp_efuse_find_unused_key_block();
        if (target_block == EFUSE_BLK_KEY_MAX) {
            error_out = "No unused eFuse key slots available on this ESP32-S3 (0 of 6 free).";
            return false;
        }
    }

    const int key_id_int = static_cast<int>(target_block) - static_cast<int>(EFUSE_BLK_KEY0);
    if (key_id_int < 0 || key_id_int >= static_cast<int>(HMAC_KEY_MAX)) {
        error_out = "Resolved eFuse key slot index is out of range.";
        return false;
    }

    // 2. Snapshot app NVS namespaces to RAM (automatically zeroized when vector goes out of scope)
    std::vector<NvsSnapshotItem> snapshot;
    snapshot_nvs_namespace(CRED_NVS_NS, snapshot);
    snapshot_nvs_namespace("cando_cfg", snapshot);
    snapshot_nvs_namespace("ble_cfg", snapshot);
    ESP_LOGI(TAG, "Snapshotted %u NVS entries before enabling hardware NVS encryption", (unsigned)snapshot.size());

    // 3. Register HMAC NVS security provider and derive (or generate+burn) key
    nvs_sec_config_hmac_t hmac_cfg = {};
    hmac_cfg.hmac_key_id = static_cast<hmac_key_id_t>(key_id_int);
    nvs_sec_scheme_t* scheme_handle = nullptr;
    esp_err_t err = nvs_sec_provider_register_hmac(&hmac_cfg, &scheme_handle);
    if (err != ESP_OK || scheme_handle == nullptr) {
        error_out = std::string("Failed to register HMAC security provider: ") + esp_err_to_name(err);
        return false;
    }

    nvs_sec_cfg_t sec_cfg = {};
    if (already_burned) {
        err = nvs_flash_read_security_cfg_v2(scheme_handle, &sec_cfg);
    } else {
        ESP_LOGW(TAG, "Burning 1 eFuse key slot (KEY%d) with HMAC_UP purpose for hardware NVS encryption...", key_id_int);
        err = nvs_flash_generate_keys_v2(scheme_handle, &sec_cfg);
    }
    nvs_sec_provider_deregister(scheme_handle);

    if (err != ESP_OK) {
        mbedtls_platform_zeroize(&sec_cfg, sizeof(sec_cfg));
        error_out = std::string("Failed to provision HMAC eFuse key: ") + esp_err_to_name(err);
        return false;
    }

    // 4. Reformat default NVS partition in encrypted mode and restore snapshotted entries
    nvs_flash_deinit_partition(NVS_DEFAULT_PART_NAME);
    err = nvs_flash_erase_partition(NVS_DEFAULT_PART_NAME);
    if (err != ESP_OK) {
        mbedtls_platform_zeroize(&sec_cfg, sizeof(sec_cfg));
        error_out = std::string("Failed erasing NVS partition for encryption migration: ") + esp_err_to_name(err);
        return false;
    }

    err = nvs_flash_secure_init(&sec_cfg);
    mbedtls_platform_zeroize(&sec_cfg, sizeof(sec_cfg));
    if (err != ESP_OK) {
        error_out = std::string("Failed initializing encrypted NVS partition: ") + esp_err_to_name(err);
        return false;
    }

    if (!restore_nvs_snapshot(snapshot)) {
        ESP_LOGW(TAG, "One or more NVS entries could not be restored after enabling encryption");
    }

    s_nvs_encrypted.store(true, std::memory_order_release);
    s_hmac_key_slot.store(key_id_int, std::memory_order_release);
    if (out_slot) *out_slot = key_id_int;
    ESP_LOGI(TAG, "Hardware NVS encryption enabled (HMAC eFuse slot %d); restored %u entries", key_id_int, (unsigned)snapshot.size());
    return true;
#endif
}

// ---------------------------------------------------------------------------
// Passphrase-Encrypted Backup Vault (PBKDF2-HMAC-SHA256 + AES-256-GCM)
// ---------------------------------------------------------------------------

static bool base64_encode_str(const uint8_t* data, size_t len, std::string& out) {
    size_t olen = 0;
    mbedtls_base64_encode(nullptr, 0, &olen, data, len);
    if (olen == 0) return false;
    std::string buf(olen, '\0');
    if (mbedtls_base64_encode(reinterpret_cast<unsigned char*>(&buf[0]), buf.size(), &olen, data, len) != 0) {
        return false;
    }
    buf.resize(olen);
    out = std::move(buf);
    return true;
}

static bool base64_decode_vec(const char* b64, std::vector<uint8_t>& out, size_t max_bytes) {
    if (!b64) return false;
    size_t in_len = strlen(b64);
    if (in_len == 0) return false;
    size_t olen = 0;
    int ret = mbedtls_base64_decode(nullptr, 0, &olen, reinterpret_cast<const unsigned char*>(b64), in_len);
    if (ret != MBEDTLS_ERR_BASE64_BUFFER_TOO_SMALL && ret != 0) {
        return false;
    }
    if (olen == 0 || olen > max_bytes) {
        return false;
    }
    out.resize(olen);
    ret = mbedtls_base64_decode(out.data(), out.size(), &olen, reinterpret_cast<const unsigned char*>(b64), in_len);
    if (ret != 0) {
        out.clear();
        return false;
    }
    out.resize(olen);
    return true;
}

static bool derive_pbkdf2_sha256(const std::string& passphrase,
                                 const uint8_t* salt, size_t salt_len,
                                 uint32_t iterations,
                                 uint8_t* out_key, size_t key_len) {
#if CANDO_USE_PSA_CRYPTO
    psa_key_derivation_operation_t op = PSA_KEY_DERIVATION_OPERATION_INIT;
    psa_status_t st = psa_key_derivation_setup(&op, PSA_ALG_PBKDF2_HMAC(PSA_ALG_SHA_256));
    if (st == PSA_SUCCESS) {
        st = psa_key_derivation_input_integer(&op, PSA_KEY_DERIVATION_INPUT_COST, iterations);
    }
    if (st == PSA_SUCCESS) {
        st = psa_key_derivation_input_bytes(&op, PSA_KEY_DERIVATION_INPUT_SALT, salt, salt_len);
    }
    if (st == PSA_SUCCESS) {
        st = psa_key_derivation_input_bytes(
            &op, PSA_KEY_DERIVATION_INPUT_PASSWORD,
            reinterpret_cast<const uint8_t*>(passphrase.data()), passphrase.size());
    }
    if (st == PSA_SUCCESS) {
        st = psa_key_derivation_output_bytes(&op, out_key, key_len);
    }
    psa_key_derivation_abort(&op);
    return (st == PSA_SUCCESS);
#else
    return mbedtls_pkcs5_pbkdf2_hmac_ext(
        MBEDTLS_MD_SHA256,
        reinterpret_cast<const unsigned char*>(passphrase.data()), passphrase.size(),
        salt, salt_len,
        iterations,
        key_len,
        out_key
    ) == 0;
#endif
}

cJSON* cred_store_encrypt_vault(const std::string& passphrase,
                                const std::string& plaintext_json,
                                std::string& error_out) {
    error_out.clear();
    if (passphrase.size() < kVaultMinPassphraseLen) {
        error_out = "Passphrase must be at least 8 characters.";
        return nullptr;
    }
    if (plaintext_json.empty() || plaintext_json.size() > kVaultMaxCiphertextBytes - kVaultTagLen) {
        error_out = "Credentials payload size is out of bounds.";
        return nullptr;
    }

    uint8_t salt[kVaultSaltLen];
    uint8_t iv[kVaultIvLen];
    uint8_t key[kVaultKeyLen];
    esp_fill_random(salt, sizeof(salt));
    esp_fill_random(iv, sizeof(iv));

    if (!derive_pbkdf2_sha256(passphrase, salt, sizeof(salt), kVaultDefaultIterations, key, sizeof(key))) {
        mbedtls_platform_zeroize(key, sizeof(key));
        error_out = "Failed to derive vault encryption key.";
        return nullptr;
    }

    // Store ciphertext || 16-byte GCM authentication tag (standard WebCrypto AES-GCM layout)
    std::vector<uint8_t> ct_and_tag(plaintext_json.size() + kVaultTagLen, 0);
    bool enc_ok = false;
#if CANDO_USE_PSA_CRYPTO
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_ENCRYPT);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_key_id_t key_id = 0;
    if (psa_import_key(&attr, key, sizeof(key), &key_id) == PSA_SUCCESS) {
        size_t out_len = 0;
        if (psa_aead_encrypt(key_id, PSA_ALG_GCM, iv, sizeof(iv),
                             nullptr, 0,
                             reinterpret_cast<const uint8_t*>(plaintext_json.data()), plaintext_json.size(),
                             ct_and_tag.data(), ct_and_tag.size(), &out_len) == PSA_SUCCESS &&
            out_len == ct_and_tag.size()) {
            enc_ok = true;
        }
        psa_destroy_key(key_id);
    }
#else
    mbedtls_gcm_context gcm;
    mbedtls_gcm_init(&gcm);
    int ret = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 256);
    if (ret == 0) {
        ret = mbedtls_gcm_crypt_and_tag(
            &gcm,
            MBEDTLS_GCM_ENCRYPT,
            plaintext_json.size(),
            iv, sizeof(iv),
            nullptr, 0,
            reinterpret_cast<const unsigned char*>(plaintext_json.data()),
            ct_and_tag.data(),
            kVaultTagLen,
            ct_and_tag.data() + plaintext_json.size()
        );
    }
    mbedtls_gcm_free(&gcm);
    enc_ok = (ret == 0);
#endif
    mbedtls_platform_zeroize(key, sizeof(key));

    if (!enc_ok) {
        error_out = "AES-256-GCM encryption failed.";
        return nullptr;
    }

    std::string salt_b64, iv_b64, ct_b64;
    if (!base64_encode_str(salt, sizeof(salt), salt_b64) ||
        !base64_encode_str(iv, sizeof(iv), iv_b64) ||
        !base64_encode_str(ct_and_tag.data(), ct_and_tag.size(), ct_b64)) {
        error_out = "Base64 encoding of encrypted vault failed.";
        return nullptr;
    }

    cJSON* vault = cJSON_CreateObject();
    if (!vault) {
        error_out = "Out of memory allocating vault JSON.";
        return nullptr;
    }
    cJSON_AddNumberToObject(vault, "v", 1);
    cJSON_AddStringToObject(vault, "kdf", "PBKDF2-SHA256");
    cJSON_AddNumberToObject(vault, "iterations", kVaultDefaultIterations);
    cJSON_AddStringToObject(vault, "cipher", "AES-256-GCM");
    cJSON_AddStringToObject(vault, "salt_b64", salt_b64.c_str());
    cJSON_AddStringToObject(vault, "iv_b64", iv_b64.c_str());
    cJSON_AddStringToObject(vault, "ciphertext_b64", ct_b64.c_str());
    return vault;
}

bool cred_store_decrypt_vault(const std::string& passphrase,
                              const cJSON* vault_obj,
                              std::string& out_plaintext_json,
                              std::string& error_out) {
    out_plaintext_json.clear();
    error_out.clear();

    if (passphrase.empty()) {
        error_out = "Vault passphrase is required.";
        return false;
    }
    if (!vault_obj || !cJSON_IsObject(vault_obj)) {
        error_out = "Missing or invalid encrypted vault object.";
        return false;
    }

    const cJSON* ver_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "v");
    if (ver_item != nullptr && (!cJSON_IsNumber(ver_item) || ver_item->valueint != 1)) {
        error_out = "Unsupported credentials vault version.";
        return false;
    }

    const cJSON* kdf_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "kdf");
    const cJSON* cipher_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "cipher");
    const cJSON* iter_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "iterations");
    const cJSON* salt_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "salt_b64");
    const cJSON* iv_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "iv_b64");
    const cJSON* ct_item = cJSON_GetObjectItemCaseSensitive(vault_obj, "ciphertext_b64");

    if (!cJSON_IsString(kdf_item) || strcmp(kdf_item->valuestring, "PBKDF2-SHA256") != 0 ||
        !cJSON_IsString(cipher_item) || strcmp(cipher_item->valuestring, "AES-256-GCM") != 0 ||
        !cJSON_IsNumber(iter_item) || !cJSON_IsString(salt_item) ||
        !cJSON_IsString(iv_item) || !cJSON_IsString(ct_item)) {
        error_out = "Unsupported or malformed credentials vault format.";
        return false;
    }

    double iter_d = iter_item->valuedouble;
    if (iter_d < static_cast<double>(kVaultMinIterations) || iter_d > static_cast<double>(kVaultMaxIterations)) {
        error_out = "Vault PBKDF2 iteration count is outside allowed bounds.";
        return false;
    }
    uint32_t iterations = static_cast<uint32_t>(iter_d);

    std::vector<uint8_t> salt, iv, ct_and_tag;
    if (!base64_decode_vec(salt_item->valuestring, salt, 64) || salt.size() != kVaultSaltLen ||
        !base64_decode_vec(iv_item->valuestring, iv, 32) || iv.size() != kVaultIvLen ||
        !base64_decode_vec(ct_item->valuestring, ct_and_tag, kVaultMaxCiphertextBytes) ||
        ct_and_tag.size() <= kVaultTagLen) {
        error_out = "Invalid base64 salt, IV, or ciphertext in encrypted vault.";
        return false;
    }

    uint8_t key[kVaultKeyLen];
    if (!derive_pbkdf2_sha256(passphrase, salt.data(), salt.size(), iterations, key, sizeof(key))) {
        mbedtls_platform_zeroize(key, sizeof(key));
        error_out = "Failed deriving key for vault decryption.";
        return false;
    }

    const size_t ct_len = ct_and_tag.size() - kVaultTagLen;
    std::string plaintext(ct_len, '\0');
    bool dec_ok = false;
#if CANDO_USE_PSA_CRYPTO
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DECRYPT);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_key_id_t key_id = 0;
    if (psa_import_key(&attr, key, sizeof(key), &key_id) == PSA_SUCCESS) {
        size_t out_len = 0;
        if (psa_aead_decrypt(key_id, PSA_ALG_GCM, iv.data(), iv.size(),
                             nullptr, 0,
                             ct_and_tag.data(), ct_and_tag.size(),
                             reinterpret_cast<uint8_t*>(&plaintext[0]), plaintext.size(),
                             &out_len) == PSA_SUCCESS &&
            out_len == ct_len) {
            dec_ok = true;
        }
        psa_destroy_key(key_id);
    }
#else
    const uint8_t* tag_ptr = ct_and_tag.data() + ct_len;
    mbedtls_gcm_context gcm;
    mbedtls_gcm_init(&gcm);
    int ret = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 256);
    if (ret == 0) {
        ret = mbedtls_gcm_auth_decrypt(
            &gcm,
            ct_len,
            iv.data(), iv.size(),
            nullptr, 0,
            tag_ptr, kVaultTagLen,
            ct_and_tag.data(),
            reinterpret_cast<unsigned char*>(&plaintext[0])
        );
    }
    mbedtls_gcm_free(&gcm);
    dec_ok = (ret == 0);
#endif
    mbedtls_platform_zeroize(key, sizeof(key));

    if (!dec_ok) {
        secure_zero_string(plaintext);
        error_out = "Incorrect passphrase or corrupted credentials vault.";
        return false;
    }

    out_plaintext_json = std::move(plaintext);
    return true;
}
