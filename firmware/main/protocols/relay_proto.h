#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

// ============================================================================
// CAN Do Multi-Bus BLE Relay — Shared Versioned Binary Wire Protocol (v1)
//
// Single source of truth included by both:
//   - Primary S3 firmware  (firmware/main/net/relay_link.cpp, ble_gatt_srv.cpp, ble_mgr.cpp)
//   - Relay firmware       (relay-firmware/main/relay_proto.cpp, relay_ble.cpp, relay_plan.cpp)
//
// Zero ESP-IDF dependencies so host unit tests can include this header directly.
// ============================================================================

// BLE Service & Characteristic UUIDs (CA11D000-xxxx-4E47-4D50-43414E444F00)
static constexpr const char* RELAY_PRIMARY_SVC_UUID   = "CA11D000-0001-4E47-4D50-43414E444F00";
static constexpr const char* RELAY_SERVICE_UUID       = "CA11D000-0100-4E47-4D50-43414E444F00";
static constexpr const char* RELAY_CHAR_INFO_UUID     = "CA11D000-0101-4E47-4D50-43414E444F00";
static constexpr const char* RELAY_CHAR_AUTH_UUID     = "CA11D000-0102-4E47-4D50-43414E444F00";
static constexpr const char* RELAY_CHAR_CTRL_UUID     = "CA11D000-0103-4E47-4D50-43414E444F00";
static constexpr const char* RELAY_CHAR_STATUS_UUID   = "CA11D000-0104-4E47-4D50-43414E444F00";
static constexpr const char* RELAY_CHAR_OTA_UUID      = "CA11D000-0105-4E47-4D50-43414E444F00";

static constexpr uint8_t  RELAY_PROTO_VER                = 1;
static constexpr uint8_t  RELAY_MFG_COMPANY_LO           = 0xFF;
static constexpr uint8_t  RELAY_MFG_COMPANY_HI           = 0xFF;

// Advertising flags
static constexpr uint8_t  RELAY_ADV_FLAG_UNPAIRED        = 0x01;
static constexpr uint8_t  RELAY_ADV_FLAG_BTN_PRESSED     = 0x02;
static constexpr uint8_t  PRIMARY_ADV_FLAG_RELAY_PAIRING = 0x10;

// Passive discovery proximity floor (dBm)
static constexpr int8_t   RELAY_DISCOVERY_MIN_RSSI       = -75;

// Transport chunk framing flags (shared with ble_gatt_srv.cpp)
static constexpr uint8_t  RELAY_CHUNK_FLAG_START         = 0x01;
static constexpr uint8_t  RELAY_CHUNK_FLAG_END           = 0x02;

// Safety & protocol bounds (docs/relay_architecture.md §5.3)
static constexpr uint8_t  RELAY_MAX_PORTS                = 2;
static constexpr uint8_t  RELAY_MAX_PLAN_ENTRIES         = 64;
static constexpr uint16_t RELAY_MAX_PLAN_OFFSET_MS       = 20000;
static constexpr uint16_t RELAY_MIN_LEAD_MS              = 50;
static constexpr uint16_t RELAY_MAX_LEAD_MS              = 2000;
static constexpr uint8_t  RELAY_CLASSIC_MAX_DLC          = 8;
static constexpr uint8_t  RELAY_FD_MAX_DLC               = 64;
static constexpr size_t   RELAY_ENVELOPE_OVERHEAD        = 6;    // [ver|flags][op][msg_id:2] ... [crc16:2]
static constexpr size_t   RELAY_MAX_CTRL_MSG_LEN         = 1280; // 64 classic entries = 1104B; headroom for FD plans
static constexpr size_t   RELAY_MAX_STATUS_MSG_LEN       = 244;  // Single ATT write at MTU 247

// Frame flags bitfield (TX_SINGLE & PLAN_INSTALL entries)
static constexpr uint8_t  RELAY_FRAME_FLAG_EXTD          = 0x01; // 29-bit extended ID
static constexpr uint8_t  RELAY_FRAME_FLAG_FDF           = 0x02; // CAN FD frame
static constexpr uint8_t  RELAY_FRAME_FLAG_BRS           = 0x04; // Bit Rate Switch
static constexpr uint8_t  RELAY_FRAME_FLAG_RTR           = 0x08; // Remote Transmission Request
static constexpr uint8_t  RELAY_FRAME_FLAG_SS            = 0x10; // Single-shot (0 = hardware retransmit)

// Hardware profile IDs (docs/relay_architecture.md §2.2)
enum class RelayHwType : uint8_t {
    UNKNOWN      = 0x00,
    WICAN_OBD_C3 = 0x01,
    WICAN_EB_S3  = 0x02,
    S3_DEVKIT    = 0x03,
    GENERIC_C3   = 0x04,
    GENERIC_S3   = 0x05,
};

inline const char* relay_hw_type_to_str(RelayHwType hw) {
    switch (hw) {
        case RelayHwType::WICAN_OBD_C3: return "wican_obd_c3";
        case RelayHwType::WICAN_EB_S3:  return "wican_eb_s3";
        case RelayHwType::S3_DEVKIT:    return "s3_devkit";
        case RelayHwType::GENERIC_C3:   return "generic_c3";
        case RelayHwType::GENERIC_S3:   return "generic_s3";
        default:                        return "unknown";
    }
}

static constexpr uint16_t RELAY_ESP_CHIP_ID_C3 = 0x0005U;
static constexpr uint16_t RELAY_ESP_CHIP_ID_S3 = 0x0009U;

inline constexpr uint16_t relay_hw_type_to_chip_id(RelayHwType hw) {
    switch (hw) {
        case RelayHwType::WICAN_OBD_C3:
        case RelayHwType::GENERIC_C3:
            return RELAY_ESP_CHIP_ID_C3;
        case RelayHwType::WICAN_EB_S3:
        case RelayHwType::S3_DEVKIT:
        case RelayHwType::GENERIC_S3:
            return RELAY_ESP_CHIP_ID_S3;
        default:
            return 0U;
    }
}

inline const char* relay_hw_type_to_target_str(RelayHwType hw) {
    switch (hw) {
        case RelayHwType::WICAN_OBD_C3:
        case RelayHwType::GENERIC_C3:
            return "esp32c3";
        case RelayHwType::WICAN_EB_S3:
        case RelayHwType::GENERIC_S3:
            return "esp32s3";
        case RelayHwType::S3_DEVKIT:
            return "esp32s3-devkit";
        default:
            return "";
    }
}

// Physical CAN transceiver/controller mode (BUS_CONFIG)
enum class RelayPhyMode : uint8_t {
    OFF          = 0,
    CLASSIC_500K = 1,
    FD_500K_2M   = 2,
};

// Runtime port state reported in STATUS_HEARTBEAT
enum class RelayPortState : uint8_t {
    OFF           = 0,
    RUNNING       = 1,
    BUS_OFF       = 2,
    ERROR_PASSIVE = 3,
    STANDBY       = 4,
};

inline const char* relay_port_state_to_str(RelayPortState st) {
    switch (st) {
        case RelayPortState::RUNNING:       return "running";
        case RelayPortState::BUS_OFF:       return "bus_off";
        case RelayPortState::ERROR_PASSIVE: return "error_passive";
        case RelayPortState::STANDBY:       return "standby";
        case RelayPortState::OFF:
        default:                            return "off";
    }
}

// Binary wire protocol opcodes (docs/relay_architecture.md §5.2)
enum class RelayOpcode : uint8_t {
    HELLO            = 0x01, // Relay -> S3
    BUS_CONFIG       = 0x02, // S3 -> Relay
    TX_SINGLE        = 0x03, // S3 -> Relay
    PLAN_INSTALL     = 0x04, // S3 -> Relay
    PLAN_ABORT       = 0x05, // S3 -> Relay
    IDENTIFY         = 0x06, // S3 -> Relay
    STANDBY_HINT     = 0x07, // S3 -> Relay

    STATUS_HEARTBEAT = 0x10, // Relay -> S3
    PLAN_ACK         = 0x11, // Relay -> S3
    PLAN_DONE        = 0x12, // Relay -> S3

    // Reserved Phase 2 opcodes
    RX_FILTER_SET    = 0x20, // S3 -> Relay
    RX_BATCH         = 0x21, // Relay -> S3
    UDS_QUERY        = 0x30, // S3 -> Relay
    UDS_RESP         = 0x31, // Relay -> S3
};

// PLAN_ACK status codes (§5.2)
enum class RelayPlanAckStatus : uint8_t {
    OK               = 0,
    ERR_LIMIT        = 1,
    ERR_PORT_OFFLINE = 2,
    ERR_BUS_OFF      = 3,
    ERR_FD_UNSUP     = 4,
    ERR_CRC          = 5,
};

// PLAN_DONE end reason codes (§5.2)
enum class RelayPlanEndReason : uint8_t {
    COMPLETE = 0,
    ABORTED  = 1,
    REPLACED = 2,
    BUS_OFF  = 3,
};

// Binary auth characteristic (0102) message types
enum class RelayAuthOp : uint8_t {
    PAIR_REQ = 0x01, // Relay -> S3: [0x01][mac:6][hw_type][ports_fd][fw_maj][fw_min][fw_pat] (12 B)
    AUTH_REQ = 0x02, // Relay -> S3: [0x02][mac:6][hmac_sha256:32] (39 B)
    PAIR_OK  = 0x81, // S3 -> Relay: [0x81][relay_key:32][primary_id_len:1][primary_id:16] (50 B)
    AUTH_OK  = 0x82, // S3 -> Relay: [0x82][primary_id_len:1][primary_id:16] (18 B)
    ERR      = 0xFF, // S3 -> Relay: [0xFF][err_code:1] (2 B)
};

enum class RelayAuthErr : uint8_t {
    NONE            = 0,
    ENC_REQUIRED    = 1,
    PAIRING_CLOSED  = 2,
    TARGET_MISMATCH = 3,
    MAX_RELAYS      = 4,
    STORAGE_FAILED  = 5,
    UNKNOWN_RELAY   = 6,
    INVALID_MAC     = 7,
    BAD_PAYLOAD     = 8,
    NO_SESSION      = 9,
};

// Characteristic payload lengths
static constexpr size_t RELAY_INFO_CHAR_LEN     = 21; // [ver][pairing_open][target_suffix:2][pid_len][pid:16]
static constexpr size_t RELAY_AUTH_READ_LEN     = 18; // [ver][pairing_open][nonce:16]
static constexpr size_t RELAY_AUTH_PAIR_REQ_LEN = 12;
static constexpr size_t RELAY_AUTH_AUTH_REQ_LEN = 39;
static constexpr size_t RELAY_AUTH_PAIR_OK_LEN  = 50;
static constexpr size_t RELAY_AUTH_AUTH_OK_LEN  = 18;
static constexpr size_t RELAY_AUTH_ERR_LEN      = 2;
static constexpr size_t RELAY_BEACON_MFG_LEN    = 8;  // [FF][FF][ver][hw][ports_fd][flags][mac4][mac5]

// ============================================================================
// Little-Endian Helpers & CRC-16-CCITT (poly 0x1021, init 0xFFFF)
// ============================================================================
inline constexpr void relay_copy_bytes(uint8_t* dst, const uint8_t* src, size_t n) {
    for (size_t i = 0; i < n; ++i) {
        dst[i] = src[i];
    }
}

inline constexpr void relay_zero_bytes(uint8_t* dst, size_t n) {
    for (size_t i = 0; i < n; ++i) {
        dst[i] = 0;
    }
}

inline constexpr void relay_put_u16_le(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFFU);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFFU);
}

inline constexpr uint16_t relay_get_u16_le(const uint8_t* p) {
    return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

inline constexpr void relay_put_u32_le(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFFU);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFFU);
    p[2] = static_cast<uint8_t>((v >> 16) & 0xFFU);
    p[3] = static_cast<uint8_t>((v >> 24) & 0xFFU);
}

inline constexpr uint32_t relay_get_u32_le(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) |
           (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}

inline constexpr uint16_t relay_crc16_ccitt(const uint8_t* data, size_t len) {
    uint16_t crc = 0xFFFFU;
    for (size_t i = 0; i < len; ++i) {
        crc ^= static_cast<uint16_t>(data[i]) << 8;
        for (int bit = 0; bit < 8; ++bit) {
            if (crc & 0x8000U) {
                crc = static_cast<uint16_t>((crc << 1) ^ 0x1021U);
            } else {
                crc = static_cast<uint16_t>(crc << 1);
            }
        }
    }
    return crc;
}

// Standard IEEE 802.3 CRC-32 (zero lookup-table RAM cost for 4 KB BLE OTA windows)
inline constexpr uint32_t relay_crc32(const uint8_t* data, size_t len, uint32_t init = 0xFFFFFFFFU) {
    uint32_t crc = init;
    for (size_t i = 0; i < len; ++i) {
        crc ^= static_cast<uint32_t>(data[i]);
        for (int bit = 0; bit < 8; ++bit) {
            if (crc & 1U) {
                crc = (crc >> 1) ^ 0xEDB88320U;
            } else {
                crc >>= 1;
            }
        }
    }
    return crc ^ 0xFFFFFFFFU;
}

inline constexpr uint8_t relay_pack_ports_fd(uint8_t ports, uint8_t fd_mask) {
    return static_cast<uint8_t>((ports & 0x0FU) | ((fd_mask & 0x0FU) << 4));
}

inline constexpr uint8_t relay_unpack_ports(uint8_t ports_fd) {
    return static_cast<uint8_t>(ports_fd & 0x0FU);
}

inline constexpr uint8_t relay_unpack_fd_mask(uint8_t ports_fd) {
    return static_cast<uint8_t>((ports_fd >> 4) & 0x0FU);
}

inline constexpr bool relay_frame_flags_valid(uint8_t frame_flags) {
    const bool is_fd  = (frame_flags & RELAY_FRAME_FLAG_FDF) != 0;
    const bool is_brs = (frame_flags & RELAY_FRAME_FLAG_BRS) != 0;
    const bool is_rtr = (frame_flags & RELAY_FRAME_FLAG_RTR) != 0;
    if (is_brs && !is_fd) return false;
    if (is_rtr && is_fd) return false;
    return true;
}

// ============================================================================
// Unpaired Relay Advertising Beacon (31-byte Primary ADV Manufacturer Data)
// ============================================================================
struct RelayBeaconData {
    uint8_t     proto_ver = RELAY_PROTO_VER;
    RelayHwType hw_type   = RelayHwType::UNKNOWN;
    uint8_t     ports     = 0;
    uint8_t     fd_mask   = 0;
    uint8_t     flags     = 0;
    uint8_t     mac_suffix[2] = {0, 0};
};

inline constexpr void relay_beacon_encode_mfg(const RelayBeaconData& d, uint8_t out_mfg[RELAY_BEACON_MFG_LEN]) {
    out_mfg[0] = RELAY_MFG_COMPANY_LO;
    out_mfg[1] = RELAY_MFG_COMPANY_HI;
    out_mfg[2] = d.proto_ver;
    out_mfg[3] = static_cast<uint8_t>(d.hw_type);
    out_mfg[4] = relay_pack_ports_fd(d.ports, d.fd_mask);
    out_mfg[5] = d.flags;
    out_mfg[6] = d.mac_suffix[0];
    out_mfg[7] = d.mac_suffix[1];
}

inline constexpr bool relay_beacon_decode_mfg(const uint8_t* mfg, size_t len, RelayBeaconData& out) {
    if (!mfg || len < RELAY_BEACON_MFG_LEN) return false;
    if (mfg[0] != RELAY_MFG_COMPANY_LO || mfg[1] != RELAY_MFG_COMPANY_HI) return false;
    if (mfg[2] != RELAY_PROTO_VER) return false;
    const uint8_t ports = relay_unpack_ports(mfg[4]);
    if (ports == 0 || ports > RELAY_MAX_PORTS) return false;
    out.proto_ver     = mfg[2];
    out.hw_type       = static_cast<RelayHwType>(mfg[3]);
    out.ports         = ports;
    out.fd_mask       = relay_unpack_fd_mask(mfg[4]);
    out.flags         = mfg[5];
    out.mac_suffix[0] = mfg[6];
    out.mac_suffix[1] = mfg[7];
    return true;
}

// ============================================================================
// Envelope Framing: [ver:4|flags:4][opcode][msg_id:2][payload:N][crc16:2]
// ============================================================================
struct RelayEnvelopeView {
    uint8_t        version     = 0;
    uint8_t        flags       = 0;
    RelayOpcode    opcode      = static_cast<RelayOpcode>(0);
    uint16_t       msg_id      = 0;
    const uint8_t* payload     = nullptr;
    size_t         payload_len = 0;
};

inline constexpr size_t relay_encode_envelope(RelayOpcode opcode,
                                              uint16_t msg_id,
                                              const uint8_t* payload,
                                              size_t payload_len,
                                              uint8_t* out_buf,
                                              size_t out_cap,
                                              uint8_t flags = 0) {
    if (!out_buf) return 0;
    if (payload_len > 0 && !payload) return 0;
    const size_t total = RELAY_ENVELOPE_OVERHEAD + payload_len;
    if (total > out_cap) return 0;

    out_buf[0] = static_cast<uint8_t>(((RELAY_PROTO_VER & 0x0FU) << 4) | (flags & 0x0FU));
    out_buf[1] = static_cast<uint8_t>(opcode);
    relay_put_u16_le(out_buf + 2, msg_id);
    if (payload_len > 0) {
        relay_copy_bytes(out_buf + 4, payload, payload_len);
    }
    const uint16_t crc = relay_crc16_ccitt(out_buf, 4 + payload_len);
    relay_put_u16_le(out_buf + 4 + payload_len, crc);
    return total;
}

inline constexpr bool relay_decode_envelope(const uint8_t* buf, size_t len, RelayEnvelopeView& out) {
    if (!buf || len < RELAY_ENVELOPE_OVERHEAD) return false;
    const uint8_t ver = static_cast<uint8_t>((buf[0] >> 4) & 0x0FU);
    if (ver != RELAY_PROTO_VER) return false;

    const size_t payload_len = len - RELAY_ENVELOPE_OVERHEAD;
    const uint16_t expected_crc = relay_crc16_ccitt(buf, 4 + payload_len);
    const uint16_t actual_crc = relay_get_u16_le(buf + 4 + payload_len);
    if (expected_crc != actual_crc) return false;

    out.version     = ver;
    out.flags       = static_cast<uint8_t>(buf[0] & 0x0FU);
    out.opcode      = static_cast<RelayOpcode>(buf[1]);
    out.msg_id      = relay_get_u16_le(buf + 2);
    out.payload     = (payload_len > 0) ? (buf + 4) : nullptr;
    out.payload_len = payload_len;
    return true;
}

// ============================================================================
// Message Payloads (v1 Opcodes)
// ============================================================================

// 0x01 HELLO (Relay -> S3, 9 B base + optional trailing [ver_len:1][fw_version:ver_len])
static constexpr size_t RELAY_HELLO_PAYLOAD_LEN     = 9;
static constexpr size_t RELAY_HELLO_MAX_VER_LEN     = 31;
static constexpr size_t RELAY_HELLO_MAX_PAYLOAD_LEN = RELAY_HELLO_PAYLOAD_LEN + 1 + RELAY_HELLO_MAX_VER_LEN;

struct RelayHelloPayload {
    RelayHwType hw_type          = RelayHwType::UNKNOWN;
    uint8_t     ports            = 0;
    uint8_t     fd_mask          = 0;
    uint8_t     max_plan_entries = RELAY_MAX_PLAN_ENTRIES;
    uint8_t     fw_major         = 0;
    uint8_t     fw_minor         = 0;
    uint8_t     fw_patch         = 0;
    uint8_t     mac_suffix[2]    = {0, 0};
    char        fw_version[32]   = {0}; // Optional PROJECT_VER string (e.g. "2026.12.27-r003")
};

inline constexpr size_t relay_encode_hello(const RelayHelloPayload& h, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_HELLO_PAYLOAD_LEN) return 0;
    out[0] = static_cast<uint8_t>(h.hw_type);
    out[1] = h.ports;
    out[2] = h.fd_mask;
    out[3] = h.max_plan_entries;
    out[4] = h.fw_major;
    out[5] = h.fw_minor;
    out[6] = h.fw_patch;
    out[7] = h.mac_suffix[0];
    out[8] = h.mac_suffix[1];

    size_t vlen = 0;
    while (vlen < RELAY_HELLO_MAX_VER_LEN && h.fw_version[vlen] != '\0') {
        ++vlen;
    }
    if (vlen > 0 && cap >= RELAY_HELLO_PAYLOAD_LEN + 1U + vlen) {
        out[9] = static_cast<uint8_t>(vlen);
        for (size_t i = 0; i < vlen; ++i) {
            out[10 + i] = static_cast<uint8_t>(h.fw_version[i]);
        }
        return RELAY_HELLO_PAYLOAD_LEN + 1U + vlen;
    }
    return RELAY_HELLO_PAYLOAD_LEN;
}

inline constexpr bool relay_decode_hello(const uint8_t* in, size_t len, RelayHelloPayload& out) {
    if (!in || len < RELAY_HELLO_PAYLOAD_LEN) return false;
    if (in[1] == 0 || in[1] > RELAY_MAX_PORTS) return false;
    out.hw_type          = static_cast<RelayHwType>(in[0]);
    out.ports            = in[1];
    out.fd_mask          = in[2];
    out.max_plan_entries = in[3];
    out.fw_major         = in[4];
    out.fw_minor         = in[5];
    out.fw_patch         = in[6];
    out.mac_suffix[0]    = in[7];
    out.mac_suffix[1]    = in[8];
    for (size_t i = 0; i < sizeof(out.fw_version); ++i) {
        out.fw_version[i] = '\0';
    }
    if (len >= RELAY_HELLO_PAYLOAD_LEN + 1U) {
        const size_t vlen = in[9];
        if (vlen > 0 && vlen <= RELAY_HELLO_MAX_VER_LEN &&
            len >= RELAY_HELLO_PAYLOAD_LEN + 1U + vlen) {
            bool printable = true;
            for (size_t i = 0; i < vlen; ++i) {
                const uint8_t ch = in[10 + i];
                if (ch < 0x20U || ch > 0x7EU) {
                    printable = false;
                    break;
                }
            }
            if (printable) {
                for (size_t i = 0; i < vlen; ++i) {
                    out.fw_version[i] = static_cast<char>(in[10 + i]);
                }
                out.fw_version[vlen] = '\0';
            }
        }
    }
    return true;
}

// 0x02 BUS_CONFIG (S3 -> Relay, 4 B)
struct RelayBusConfigPayload {
    uint8_t      port        = 0;
    uint8_t      logical_bus = 0; // Matches LogicalBus enum (0=NONE, 1=M_CAN..8=P_CAN)
    RelayPhyMode phy_mode    = RelayPhyMode::OFF;
    uint8_t      listen_only = 0;
};

static constexpr size_t RELAY_BUS_CONFIG_PAYLOAD_LEN = 4;

inline constexpr size_t relay_encode_bus_config(const RelayBusConfigPayload& c, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_BUS_CONFIG_PAYLOAD_LEN) return 0;
    if (static_cast<uint8_t>(c.phy_mode) > static_cast<uint8_t>(RelayPhyMode::FD_500K_2M)) return 0;
    out[0] = c.port;
    out[1] = c.logical_bus;
    out[2] = static_cast<uint8_t>(c.phy_mode);
    out[3] = c.listen_only ? 1 : 0;
    return RELAY_BUS_CONFIG_PAYLOAD_LEN;
}

inline constexpr bool relay_decode_bus_config(const uint8_t* in, size_t len, RelayBusConfigPayload& out) {
    if (!in || len < RELAY_BUS_CONFIG_PAYLOAD_LEN) return false;
    if (in[2] > static_cast<uint8_t>(RelayPhyMode::FD_500K_2M)) return false;
    out.port        = in[0];
    out.logical_bus = in[1];
    out.phy_mode    = static_cast<RelayPhyMode>(in[2]);
    out.listen_only = in[3] ? 1 : 0;
    return true;
}

// 0x03 TX_SINGLE (S3 -> Relay, 7 + len B)
struct RelayTxSinglePayload {
    uint8_t  port        = 0;
    uint8_t  frame_flags = 0;
    uint32_t can_id      = 0;
    uint8_t  len         = 0;
    uint8_t  data[RELAY_FD_MAX_DLC] = {0};
};

inline constexpr size_t relay_encode_tx_single(const RelayTxSinglePayload& f, uint8_t* out, size_t cap) {
    if (!relay_frame_flags_valid(f.frame_flags)) return 0;
    const uint8_t max_len = (f.frame_flags & RELAY_FRAME_FLAG_FDF) ? RELAY_FD_MAX_DLC : RELAY_CLASSIC_MAX_DLC;
    if (!out || f.len > max_len || cap < static_cast<size_t>(7 + f.len)) return 0;
    out[0] = f.port;
    out[1] = f.frame_flags;
    relay_put_u32_le(out + 2, f.can_id);
    out[6] = f.len;
    if (f.len > 0) {
        relay_copy_bytes(out + 7, f.data, f.len);
    }
    return static_cast<size_t>(7 + f.len);
}

inline constexpr bool relay_decode_tx_single(const uint8_t* in, size_t len, RelayTxSinglePayload& out) {
    if (!in || len < 7) return false;
    const uint8_t flags = in[1];
    if (!relay_frame_flags_valid(flags)) return false;
    const uint8_t dlen = in[6];
    const uint8_t max_len = (flags & RELAY_FRAME_FLAG_FDF) ? RELAY_FD_MAX_DLC : RELAY_CLASSIC_MAX_DLC;
    if (dlen > max_len || len != static_cast<size_t>(7 + dlen)) return false;
    out.port        = in[0];
    out.frame_flags = flags;
    out.can_id      = relay_get_u32_le(in + 2);
    out.len         = dlen;
    relay_zero_bytes(out.data, sizeof(out.data));
    if (dlen > 0) {
        relay_copy_bytes(out.data, in + 7, dlen);
    }
    return true;
}

// 0x04 PLAN_INSTALL (S3 -> Relay, variable length)
struct RelayPlanEntry {
    uint16_t offset_ms   = 0;
    uint8_t  port        = 0;
    uint8_t  frame_flags = 0;
    uint32_t can_id      = 0;
    uint8_t  len         = 0;
    uint8_t  data[RELAY_FD_MAX_DLC] = {0};
};

struct RelayPlanHeader {
    uint16_t plan_id     = 0;
    uint16_t lead_ms     = 400;
    uint8_t  entry_count = 0;
};

static constexpr size_t RELAY_PLAN_HDR_LEN = 5;

inline constexpr size_t relay_encode_plan_install(uint16_t plan_id,
                                                  uint16_t lead_ms,
                                                  const RelayPlanEntry* entries,
                                                  uint8_t entry_count,
                                                  uint8_t* out,
                                                  size_t cap) {
    if (!out || !entries || entry_count == 0 || entry_count > RELAY_MAX_PLAN_ENTRIES) return 0;
    if (cap < RELAY_PLAN_HDR_LEN) return 0;
    relay_put_u16_le(out + 0, plan_id);
    relay_put_u16_le(out + 2, lead_ms);
    out[4] = entry_count;
    size_t pos = RELAY_PLAN_HDR_LEN;
    for (uint8_t i = 0; i < entry_count; ++i) {
        const RelayPlanEntry& e = entries[i];
        if (!relay_frame_flags_valid(e.frame_flags)) return 0;
        const uint8_t max_len = (e.frame_flags & RELAY_FRAME_FLAG_FDF) ? RELAY_FD_MAX_DLC : RELAY_CLASSIC_MAX_DLC;
        if (e.len > max_len || pos + 9 + e.len > cap) return 0;
        relay_put_u16_le(out + pos + 0, e.offset_ms);
        out[pos + 2] = e.port;
        out[pos + 3] = e.frame_flags;
        relay_put_u32_le(out + pos + 4, e.can_id);
        out[pos + 8] = e.len;
        if (e.len > 0) {
            relay_copy_bytes(out + pos + 9, e.data, e.len);
        }
        pos += static_cast<size_t>(9 + e.len);
    }
    return pos;
}

inline constexpr RelayPlanAckStatus relay_decode_and_validate_plan(const uint8_t* in,
                                                                   size_t len,
                                                                   uint8_t hw_ports,
                                                                   uint8_t fd_mask,
                                                                   RelayPlanHeader& out_hdr,
                                                                   RelayPlanEntry* out_entries,
                                                                   uint8_t max_entries) {
    if (!in || !out_entries || len < RELAY_PLAN_HDR_LEN) {
        return RelayPlanAckStatus::ERR_LIMIT;
    }
    out_hdr.plan_id     = relay_get_u16_le(in + 0);
    out_hdr.lead_ms     = relay_get_u16_le(in + 2);
    out_hdr.entry_count = in[4];

    if (out_hdr.entry_count == 0 ||
        out_hdr.entry_count > RELAY_MAX_PLAN_ENTRIES ||
        out_hdr.entry_count > max_entries) {
        return RelayPlanAckStatus::ERR_LIMIT;
    }
    if (out_hdr.lead_ms < RELAY_MIN_LEAD_MS || out_hdr.lead_ms > RELAY_MAX_LEAD_MS) {
        return RelayPlanAckStatus::ERR_LIMIT;
    }

    size_t pos = RELAY_PLAN_HDR_LEN;
    uint16_t prev_offset = 0;
    for (uint8_t i = 0; i < out_hdr.entry_count; ++i) {
        if (pos + 9 > len) {
            return RelayPlanAckStatus::ERR_LIMIT;
        }
        RelayPlanEntry& e = out_entries[i];
        e.offset_ms   = relay_get_u16_le(in + pos + 0);
        e.port        = in[pos + 2];
        e.frame_flags = in[pos + 3];
        e.can_id      = relay_get_u32_le(in + pos + 4);
        e.len         = in[pos + 8];
        pos += 9;

        if (e.offset_ms > RELAY_MAX_PLAN_OFFSET_MS || (i > 0 && e.offset_ms < prev_offset)) {
            return RelayPlanAckStatus::ERR_LIMIT;
        }
        prev_offset = e.offset_ms;

        if (!relay_frame_flags_valid(e.frame_flags)) {
            return RelayPlanAckStatus::ERR_LIMIT;
        }

        if (e.port >= hw_ports) {
            return RelayPlanAckStatus::ERR_PORT_OFFLINE;
        }
        const bool is_fd = (e.frame_flags & RELAY_FRAME_FLAG_FDF) != 0;
        if (is_fd) {
            if ((fd_mask & static_cast<uint8_t>(1U << e.port)) == 0) {
                return RelayPlanAckStatus::ERR_FD_UNSUP;
            }
            if (e.len > RELAY_FD_MAX_DLC) {
                return RelayPlanAckStatus::ERR_LIMIT;
            }
        } else if (e.len > RELAY_CLASSIC_MAX_DLC) {
            return RelayPlanAckStatus::ERR_LIMIT;
        }

        if (pos + e.len > len) {
            return RelayPlanAckStatus::ERR_LIMIT;
        }
        relay_zero_bytes(e.data, sizeof(e.data));
        if (e.len > 0) {
            relay_copy_bytes(e.data, in + pos, e.len);
        }
        pos += e.len;
    }
    if (pos != len) {
        return RelayPlanAckStatus::ERR_LIMIT;
    }
    return RelayPlanAckStatus::OK;
}

// 0x05 PLAN_ABORT (S3 -> Relay, 2 B)
static constexpr uint16_t RELAY_PLAN_ABORT_ANY = 0xFFFFU;

inline constexpr size_t relay_encode_plan_abort(uint16_t plan_id, uint8_t* out, size_t cap) {
    if (!out || cap < 2) return 0;
    relay_put_u16_le(out, plan_id);
    return 2;
}

inline constexpr bool relay_decode_plan_abort(const uint8_t* in, size_t len, uint16_t& out_plan_id) {
    if (!in || len < 2) return false;
    out_plan_id = relay_get_u16_le(in);
    return true;
}

// 0x06 IDENTIFY (S3 -> Relay, 2 B)
inline constexpr size_t relay_encode_identify(uint16_t duration_ms, uint8_t* out, size_t cap) {
    if (!out || cap < 2) return 0;
    relay_put_u16_le(out, duration_ms);
    return 2;
}

inline constexpr bool relay_decode_identify(const uint8_t* in, size_t len, uint16_t& out_duration_ms) {
    if (!in || len < 2) return false;
    out_duration_ms = relay_get_u16_le(in);
    return true;
}

// 0x07 STANDBY_HINT (S3 -> Relay, 1 B legacy or 3 B with optional low_vbat_cutoff_mv LE u16; 0 = disabled)
static constexpr size_t RELAY_STANDBY_HINT_V2_LEN = 3;

inline constexpr size_t relay_encode_standby_hint(bool standby, uint8_t* out, size_t cap) {
    if (!out || cap < 1) return 0;
    out[0] = standby ? 1 : 0;
    return 1;
}

inline constexpr size_t relay_encode_standby_hint_ext(bool standby,
                                                      uint16_t low_vbat_cutoff_mv,
                                                      uint8_t* out,
                                                      size_t cap) {
    if (!out || cap < RELAY_STANDBY_HINT_V2_LEN) return 0;
    out[0] = standby ? 1 : 0;
    relay_put_u16_le(out + 1, low_vbat_cutoff_mv);
    return RELAY_STANDBY_HINT_V2_LEN;
}

inline constexpr bool relay_decode_standby_hint(const uint8_t* in, size_t len, bool& out_standby) {
    if (!in || len < 1) return false;
    out_standby = (in[0] != 0);
    return true;
}

inline constexpr bool relay_decode_standby_hint_ext(const uint8_t* in,
                                                    size_t len,
                                                    bool& out_standby,
                                                    bool& out_has_cutoff,
                                                    uint16_t& out_low_vbat_cutoff_mv) {
    if (!in || len < 1) return false;
    out_standby = (in[0] != 0);
    if (len >= RELAY_STANDBY_HINT_V2_LEN) {
        out_has_cutoff = true;
        out_low_vbat_cutoff_mv = relay_get_u16_le(in + 1);
    } else {
        out_has_cutoff = false;
        out_low_vbat_cutoff_mv = 0;
    }
    return true;
}

// 0x10 STATUS_HEARTBEAT (Relay -> S3, 12 + port_count * 7 B)
struct RelayPortStatusSample {
    RelayPortState state         = RelayPortState::OFF;
    uint8_t        tec           = 0;
    uint8_t        rec           = 0;
    uint16_t       tx_ok_delta   = 0;
    uint16_t       tx_fail_delta = 0;
};

struct RelayHeartbeatPayload {
    uint32_t              uptime_s       = 0;
    uint16_t              vbat_mv        = 0;
    uint16_t              active_plan_id = 0;
    uint16_t              last_plan_id   = 0;
    uint8_t               last_plan_err  = 0;
    uint8_t               port_count     = 0;
    RelayPortStatusSample ports[RELAY_MAX_PORTS];
};

static constexpr size_t RELAY_HB_FIXED_LEN = 12;
static constexpr size_t RELAY_HB_PORT_LEN  = 7;

inline constexpr size_t relay_encode_heartbeat(const RelayHeartbeatPayload& hb, uint8_t* out, size_t cap) {
    const uint8_t pc = (hb.port_count > RELAY_MAX_PORTS) ? RELAY_MAX_PORTS : hb.port_count;
    const size_t total = RELAY_HB_FIXED_LEN + static_cast<size_t>(pc) * RELAY_HB_PORT_LEN;
    if (!out || cap < total) return 0;

    relay_put_u32_le(out + 0, hb.uptime_s);
    relay_put_u16_le(out + 4, hb.vbat_mv);
    relay_put_u16_le(out + 6, hb.active_plan_id);
    relay_put_u16_le(out + 8, hb.last_plan_id);
    out[10] = hb.last_plan_err;
    out[11] = pc;

    for (uint8_t i = 0; i < pc; ++i) {
        uint8_t* p = out + RELAY_HB_FIXED_LEN + static_cast<size_t>(i) * RELAY_HB_PORT_LEN;
        p[0] = static_cast<uint8_t>(hb.ports[i].state);
        p[1] = hb.ports[i].tec;
        p[2] = hb.ports[i].rec;
        relay_put_u16_le(p + 3, hb.ports[i].tx_ok_delta);
        relay_put_u16_le(p + 5, hb.ports[i].tx_fail_delta);
    }
    return total;
}

inline constexpr bool relay_decode_heartbeat(const uint8_t* in, size_t len, RelayHeartbeatPayload& out) {
    if (!in || len < RELAY_HB_FIXED_LEN) return false;
    const uint8_t pc = in[11];
    if (pc > RELAY_MAX_PORTS) return false;
    const size_t need = RELAY_HB_FIXED_LEN + static_cast<size_t>(pc) * RELAY_HB_PORT_LEN;
    if (len < need) return false;

    out.uptime_s       = relay_get_u32_le(in + 0);
    out.vbat_mv        = relay_get_u16_le(in + 4);
    out.active_plan_id = relay_get_u16_le(in + 6);
    out.last_plan_id   = relay_get_u16_le(in + 8);
    out.last_plan_err  = in[10];
    out.port_count     = pc;

    for (uint8_t i = 0; i < pc; ++i) {
        const uint8_t* p = in + RELAY_HB_FIXED_LEN + static_cast<size_t>(i) * RELAY_HB_PORT_LEN;
        out.ports[i].state         = static_cast<RelayPortState>(p[0]);
        out.ports[i].tec           = p[1];
        out.ports[i].rec           = p[2];
        out.ports[i].tx_ok_delta   = relay_get_u16_le(p + 3);
        out.ports[i].tx_fail_delta = relay_get_u16_le(p + 5);
    }
    return true;
}

// 0x11 PLAN_ACK (Relay -> S3, 5 B)
struct RelayPlanAckPayload {
    uint16_t           plan_id          = 0;
    RelayPlanAckStatus status           = RelayPlanAckStatus::OK;
    uint16_t           anchored_lead_ms = 0;
};

static constexpr size_t RELAY_PLAN_ACK_PAYLOAD_LEN = 5;

inline constexpr size_t relay_encode_plan_ack(const RelayPlanAckPayload& a, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_PLAN_ACK_PAYLOAD_LEN) return 0;
    relay_put_u16_le(out + 0, a.plan_id);
    out[2] = static_cast<uint8_t>(a.status);
    relay_put_u16_le(out + 3, a.anchored_lead_ms);
    return RELAY_PLAN_ACK_PAYLOAD_LEN;
}

inline constexpr bool relay_decode_plan_ack(const uint8_t* in, size_t len, RelayPlanAckPayload& out) {
    if (!in || len < RELAY_PLAN_ACK_PAYLOAD_LEN) return false;
    out.plan_id          = relay_get_u16_le(in + 0);
    out.status           = static_cast<RelayPlanAckStatus>(in[2]);
    out.anchored_lead_ms = relay_get_u16_le(in + 3);
    return true;
}

// 0x12 PLAN_DONE (Relay -> S3, 5 B)
struct RelayPlanDonePayload {
    uint16_t           plan_id    = 0;
    uint8_t            sent_count = 0;
    uint8_t            fail_count = 0;
    RelayPlanEndReason end_reason = RelayPlanEndReason::COMPLETE;
};

static constexpr size_t RELAY_PLAN_DONE_PAYLOAD_LEN = 5;

inline constexpr size_t relay_encode_plan_done(const RelayPlanDonePayload& d, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_PLAN_DONE_PAYLOAD_LEN) return 0;
    relay_put_u16_le(out + 0, d.plan_id);
    out[2] = d.sent_count;
    out[3] = d.fail_count;
    out[4] = static_cast<uint8_t>(d.end_reason);
    return RELAY_PLAN_DONE_PAYLOAD_LEN;
}

inline constexpr bool relay_decode_plan_done(const uint8_t* in, size_t len, RelayPlanDonePayload& out) {
    if (!in || len < RELAY_PLAN_DONE_PAYLOAD_LEN) return false;
    out.plan_id    = relay_get_u16_le(in + 0);
    out.sent_count = in[2];
    out.fail_count = in[3];
    out.end_reason = static_cast<RelayPlanEndReason>(in[4]);
    return true;
}

// ============================================================================
// Info (0101) & Auth (0102) Binary Helpers
// ============================================================================
struct RelayInfoCharData {
    uint8_t proto_ver = RELAY_PROTO_VER;
    bool    pairing_open = false;
    uint8_t target_mac_suffix[2] = {0, 0};
    char    primary_id[17] = {0};
};

inline constexpr void relay_encode_info_char(const RelayInfoCharData& info, uint8_t out[RELAY_INFO_CHAR_LEN]) {
    relay_zero_bytes(out, RELAY_INFO_CHAR_LEN);
    out[0] = info.proto_ver;
    out[1] = info.pairing_open ? 1 : 0;
    out[2] = info.target_mac_suffix[0];
    out[3] = info.target_mac_suffix[1];
    size_t pid_len = 0;
    while (pid_len < 16 && info.primary_id[pid_len] != '\0') {
        ++pid_len;
    }
    out[4] = static_cast<uint8_t>(pid_len);
    for (size_t i = 0; i < pid_len; ++i) {
        out[5 + i] = static_cast<uint8_t>(info.primary_id[i]);
    }
}

inline constexpr bool relay_decode_info_char(const uint8_t* in, size_t len, RelayInfoCharData& out) {
    if (!in || len < RELAY_INFO_CHAR_LEN) return false;
    if (in[0] != RELAY_PROTO_VER) return false;
    out.proto_ver = in[0];
    out.pairing_open = (in[1] != 0);
    out.target_mac_suffix[0] = in[2];
    out.target_mac_suffix[1] = in[3];
    size_t pid_len = in[4];
    if (pid_len > 16) pid_len = 16;
    for (size_t i = 0; i < sizeof(out.primary_id); ++i) {
        out.primary_id[i] = '\0';
    }
    for (size_t i = 0; i < pid_len; ++i) {
        out.primary_id[i] = static_cast<char>(in[5 + i]);
    }
    return true;
}

// ============================================================================
// Zero-Heap Chunk Reassembler for `ctrl` (0103)
// ============================================================================
class RelayChunkReassembler {
public:
    constexpr void reset() {
        m_active = false;
        m_seq = 0;
        m_len = 0;
        m_end_rx_us = 0;
    }

    // Feed a single chunk `[seq][flags][body...]`.
    // Returns true when a complete message is ready in data()/size().
    constexpr bool feed(const uint8_t* pkt, size_t pkt_len, int64_t rx_us = 0) {
        if (!pkt || pkt_len < 2) {
            reset();
            return false;
        }
        const uint8_t seq = pkt[0];
        const uint8_t flags = pkt[1];
        const uint8_t* body = pkt + 2;
        const size_t body_len = pkt_len - 2;

        if (flags & RELAY_CHUNK_FLAG_START) {
            if (body_len > sizeof(m_buf)) {
                reset();
                return false;
            }
            m_active = true;
            m_seq = seq;
            m_len = body_len;
            if (body_len > 0) {
                relay_copy_bytes(m_buf, body, body_len);
            }
        } else {
            if (!m_active || seq != m_seq || m_len + body_len > sizeof(m_buf)) {
                reset();
                return false;
            }
            if (body_len > 0) {
                relay_copy_bytes(m_buf + m_len, body, body_len);
                m_len += body_len;
            }
        }

        if (flags & RELAY_CHUNK_FLAG_END) {
            m_active = false;
            m_end_rx_us = rx_us;
            return true;
        }
        return false;
    }

    constexpr const uint8_t* data() const { return m_buf; }
    constexpr size_t size() const { return m_len; }
    constexpr int64_t end_rx_us() const { return m_end_rx_us; }

private:
    bool    m_active = false;
    uint8_t m_seq = 0;
    size_t  m_len = 0;
    int64_t m_end_rx_us = 0;
    uint8_t m_buf[RELAY_MAX_CTRL_MSG_LEN] = {0};
};

// ============================================================================
// BLE OTA Protocol on Characteristic `ota` (0105) — Milestone 5
//
// Windowed stop-and-wait streaming (4 KB sectors):
//   S3 -> Relay (NOTIFY on 0105):   OTA_BEGIN, OTA_DATA*, OTA_COMMIT, OTA_END, OTA_ABORT
//   Relay -> S3 (WRITE on 0105):    OTA_ACK
//
// Flash erase/write runs ONLY during OTA_COMMIT while S3 waits for OTA_ACK,
// eliminating BLE packet loss during flash cache stalls. Each 4 KB window is
// verified by CRC-32 before writing, and the complete image is verified by
// SHA-256 + ESP-IDF esp_ota_end() before switching the boot partition.
// ============================================================================
static constexpr uint8_t  RELAY_OTA_PROTO_VER          = 1;
static constexpr uint16_t RELAY_OTA_WINDOW_SIZE        = 4096U;
static constexpr uint32_t RELAY_OTA_MIN_IMAGE_SIZE     = 65536U;    // 64 KB
static constexpr uint32_t RELAY_OTA_MAX_IMAGE_SIZE     = 1966080U;  // 1920 KB (fits 4MB C3 dual-OTA)
static constexpr size_t   RELAY_OTA_DATA_HDR_LEN       = 6U;        // [op][win_seq][offset:4]
static constexpr size_t   RELAY_OTA_MAX_DATA_CHUNK     = 236U;      // 6 + 236 = 242 B <= 244 B @ MTU 247
static constexpr size_t   RELAY_OTA_BEGIN_LEN          = 43U;
static constexpr size_t   RELAY_OTA_COMMIT_LEN         = 12U;
static constexpr size_t   RELAY_OTA_END_LEN            = 6U;
static constexpr size_t   RELAY_OTA_ABORT_LEN          = 2U;
static constexpr size_t   RELAY_OTA_ACK_LEN            = 10U;
static constexpr uint8_t  RELAY_OTA_END_FLAG_REBOOT    = 0x01U;

static constexpr size_t   RELAY_ESP_IMAGE_HDR_MIN_LEN  = 288U;
static constexpr uint8_t  RELAY_ESP_IMAGE_MAGIC        = 0xE9U;
static constexpr uint32_t RELAY_ESP_APP_DESC_MAGIC     = 0xABCD5432U;

enum class RelayOtaOp : uint8_t {
    BEGIN  = 0x01, // S3 -> Relay
    DATA   = 0x02, // S3 -> Relay
    COMMIT = 0x03, // S3 -> Relay
    END    = 0x04, // S3 -> Relay
    ABORT  = 0x05, // S3 -> Relay
    ACK    = 0x80, // Relay -> S3
};

enum class RelayOtaStatus : uint8_t {
    OK                = 0x00,
    NEED_RESEND       = 0x01,
    REBOOTING         = 0x02,
    ABORTED           = 0x03,
    ERR_BAD_STATE     = 0x10,
    ERR_TOO_LARGE     = 0x11,
    ERR_CHIP_MISMATCH = 0x12,
    ERR_FLASH         = 0x13,
    ERR_SHA256        = 0x14,
    ERR_OOM           = 0x15,
    ERR_LOW_VBAT      = 0x16,
    ERR_UNSUPPORTED   = 0x17,
};

inline const char* relay_ota_status_to_str(RelayOtaStatus st) {
    switch (st) {
        case RelayOtaStatus::OK:                return "ok";
        case RelayOtaStatus::NEED_RESEND:       return "need_resend";
        case RelayOtaStatus::REBOOTING:         return "rebooting";
        case RelayOtaStatus::ABORTED:           return "aborted";
        case RelayOtaStatus::ERR_BAD_STATE:     return "bad_state";
        case RelayOtaStatus::ERR_TOO_LARGE:     return "image_too_large";
        case RelayOtaStatus::ERR_CHIP_MISMATCH: return "chip_or_firmware_mismatch";
        case RelayOtaStatus::ERR_FLASH:         return "flash_write_error";
        case RelayOtaStatus::ERR_SHA256:        return "sha256_mismatch";
        case RelayOtaStatus::ERR_OOM:           return "relay_out_of_memory";
        case RelayOtaStatus::ERR_LOW_VBAT:      return "low_battery_voltage";
        case RelayOtaStatus::ERR_UNSUPPORTED:   return "ota_unsupported";
        default:                                return "unknown_error";
    }
}

struct RelayOtaBeginPayload {
    uint8_t  proto_ver        = RELAY_OTA_PROTO_VER;
    uint32_t total_size       = 0;
    uint16_t window_size      = RELAY_OTA_WINDOW_SIZE;
    uint16_t expected_chip_id = 0;
    uint8_t  flags            = 0;
    uint8_t  sha256[32]       = {0};
};

struct RelayOtaDataView {
    uint8_t        win_seq  = 0;
    uint32_t       offset   = 0;
    const uint8_t* data     = nullptr;
    size_t         data_len = 0;
};

struct RelayOtaCommitPayload {
    uint8_t  win_seq    = 0;
    uint32_t win_offset = 0;
    uint16_t win_len    = 0;
    uint32_t win_crc32  = 0;
};

struct RelayOtaEndPayload {
    uint8_t  flags      = RELAY_OTA_END_FLAG_REBOOT;
    uint32_t total_size = 0;
};

struct RelayOtaAckPayload {
    RelayOtaStatus status      = RelayOtaStatus::OK;
    uint32_t       next_offset = 0;
    uint16_t       max_window  = RELAY_OTA_WINDOW_SIZE;
    uint16_t       detail      = 0;
};

struct RelayEspImageInfo {
    uint16_t chip_id          = 0;
    char     version[32]      = {0};
    char     project_name[32] = {0};
};

inline constexpr bool relay_cstr_eq(const char* a, const char* b) {
    if (!a || !b) return false;
    size_t i = 0;
    while (a[i] != '\0' && b[i] != '\0') {
        if (a[i] != b[i]) return false;
        ++i;
    }
    return a[i] == b[i];
}

// Inspects the first >=288 bytes of an ESP-IDF application binary:
//   - offset 0:   esp_image_header_t.magic (0xE9)
//   - offset 12:  esp_image_header_t.chip_id (u16 LE: 0x0005=C3, 0x0009=S3)
//   - offset 32:  esp_app_desc_t.magic_word (0xABCD5432)
//   - offset 48:  esp_app_desc_t.version[32]
//   - offset 80:  esp_app_desc_t.project_name[32]
inline constexpr bool relay_inspect_esp_image(const uint8_t* data, size_t len, RelayEspImageInfo& out) {
    if (!data || len < RELAY_ESP_IMAGE_HDR_MIN_LEN) return false;
    if (data[0] != RELAY_ESP_IMAGE_MAGIC) return false;
    if (relay_get_u32_le(data + 32) != RELAY_ESP_APP_DESC_MAGIC) return false;

    out.chip_id = relay_get_u16_le(data + 12);
    for (size_t i = 0; i < sizeof(out.version); ++i) {
        out.version[i] = '\0';
        out.project_name[i] = '\0';
    }
    for (size_t i = 0; i < 31; ++i) {
        const uint8_t c = data[48 + i];
        if (c == 0U) break;
        if (c < 0x20U || c > 0x7EU) return false;
        out.version[i] = static_cast<char>(c);
    }
    for (size_t i = 0; i < 31; ++i) {
        const uint8_t c = data[80 + i];
        if (c == 0U) break;
        if (c < 0x20U || c > 0x7EU) return false;
        out.project_name[i] = static_cast<char>(c);
    }
    return out.project_name[0] != '\0';
}

inline constexpr bool relay_is_valid_relay_image(const RelayEspImageInfo& info, uint16_t expected_chip_id) {
    if (!relay_cstr_eq(info.project_name, "can-do-relay")) return false;
    if (expected_chip_id != 0U && info.chip_id != expected_chip_id) return false;
    return info.chip_id == RELAY_ESP_CHIP_ID_C3 || info.chip_id == RELAY_ESP_CHIP_ID_S3;
}

inline constexpr size_t relay_encode_ota_begin(const RelayOtaBeginPayload& b, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_OTA_BEGIN_LEN) return 0;
    out[0] = static_cast<uint8_t>(RelayOtaOp::BEGIN);
    out[1] = b.proto_ver;
    relay_put_u32_le(out + 2, b.total_size);
    relay_put_u16_le(out + 6, b.window_size);
    relay_put_u16_le(out + 8, b.expected_chip_id);
    out[10] = b.flags;
    relay_copy_bytes(out + 11, b.sha256, 32);
    return RELAY_OTA_BEGIN_LEN;
}

inline constexpr bool relay_decode_ota_begin(const uint8_t* in, size_t len, RelayOtaBeginPayload& out) {
    if (!in || len < RELAY_OTA_BEGIN_LEN) return false;
    if (in[0] != static_cast<uint8_t>(RelayOtaOp::BEGIN)) return false;
    if (in[1] != RELAY_OTA_PROTO_VER) return false;
    out.proto_ver        = in[1];
    out.total_size       = relay_get_u32_le(in + 2);
    out.window_size      = relay_get_u16_le(in + 6);
    out.expected_chip_id = relay_get_u16_le(in + 8);
    out.flags            = in[10];
    relay_copy_bytes(out.sha256, in + 11, 32);
    return true;
}

inline constexpr size_t relay_encode_ota_data(uint8_t win_seq,
                                              uint32_t offset,
                                              const uint8_t* chunk,
                                              size_t chunk_len,
                                              uint8_t* out,
                                              size_t cap) {
    if (!out || !chunk || chunk_len == 0 || chunk_len > RELAY_OTA_MAX_DATA_CHUNK) return 0;
    if (cap < RELAY_OTA_DATA_HDR_LEN + chunk_len) return 0;
    out[0] = static_cast<uint8_t>(RelayOtaOp::DATA);
    out[1] = win_seq;
    relay_put_u32_le(out + 2, offset);
    relay_copy_bytes(out + 6, chunk, chunk_len);
    return RELAY_OTA_DATA_HDR_LEN + chunk_len;
}

inline constexpr bool relay_decode_ota_data(const uint8_t* in, size_t len, RelayOtaDataView& out) {
    if (!in || len <= RELAY_OTA_DATA_HDR_LEN) return false;
    if (in[0] != static_cast<uint8_t>(RelayOtaOp::DATA)) return false;
    const size_t dlen = len - RELAY_OTA_DATA_HDR_LEN;
    if (dlen > RELAY_OTA_MAX_DATA_CHUNK) return false;
    out.win_seq  = in[1];
    out.offset   = relay_get_u32_le(in + 2);
    out.data     = in + 6;
    out.data_len = dlen;
    return true;
}

inline constexpr size_t relay_encode_ota_commit(const RelayOtaCommitPayload& c, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_OTA_COMMIT_LEN) return 0;
    out[0] = static_cast<uint8_t>(RelayOtaOp::COMMIT);
    out[1] = c.win_seq;
    relay_put_u32_le(out + 2, c.win_offset);
    relay_put_u16_le(out + 6, c.win_len);
    relay_put_u32_le(out + 8, c.win_crc32);
    return RELAY_OTA_COMMIT_LEN;
}

inline constexpr bool relay_decode_ota_commit(const uint8_t* in, size_t len, RelayOtaCommitPayload& out) {
    if (!in || len < RELAY_OTA_COMMIT_LEN) return false;
    if (in[0] != static_cast<uint8_t>(RelayOtaOp::COMMIT)) return false;
    out.win_seq    = in[1];
    out.win_offset = relay_get_u32_le(in + 2);
    out.win_len    = relay_get_u16_le(in + 6);
    out.win_crc32  = relay_get_u32_le(in + 8);
    return true;
}

inline constexpr size_t relay_encode_ota_end(const RelayOtaEndPayload& e, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_OTA_END_LEN) return 0;
    out[0] = static_cast<uint8_t>(RelayOtaOp::END);
    out[1] = e.flags;
    relay_put_u32_le(out + 2, e.total_size);
    return RELAY_OTA_END_LEN;
}

inline constexpr bool relay_decode_ota_end(const uint8_t* in, size_t len, RelayOtaEndPayload& out) {
    if (!in || len < RELAY_OTA_END_LEN) return false;
    if (in[0] != static_cast<uint8_t>(RelayOtaOp::END)) return false;
    out.flags      = in[1];
    out.total_size = relay_get_u32_le(in + 2);
    return true;
}

inline constexpr size_t relay_encode_ota_abort(uint8_t reason, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_OTA_ABORT_LEN) return 0;
    out[0] = static_cast<uint8_t>(RelayOtaOp::ABORT);
    out[1] = reason;
    return RELAY_OTA_ABORT_LEN;
}

inline constexpr bool relay_decode_ota_abort(const uint8_t* in, size_t len, uint8_t& out_reason) {
    if (!in || len < RELAY_OTA_ABORT_LEN) return false;
    if (in[0] != static_cast<uint8_t>(RelayOtaOp::ABORT)) return false;
    out_reason = in[1];
    return true;
}

inline constexpr size_t relay_encode_ota_ack(const RelayOtaAckPayload& a, uint8_t* out, size_t cap) {
    if (!out || cap < RELAY_OTA_ACK_LEN) return 0;
    out[0] = static_cast<uint8_t>(RelayOtaOp::ACK);
    out[1] = static_cast<uint8_t>(a.status);
    relay_put_u32_le(out + 2, a.next_offset);
    relay_put_u16_le(out + 6, a.max_window);
    relay_put_u16_le(out + 8, a.detail);
    return RELAY_OTA_ACK_LEN;
}

inline constexpr bool relay_decode_ota_ack(const uint8_t* in, size_t len, RelayOtaAckPayload& out) {
    if (!in || len < RELAY_OTA_ACK_LEN) return false;
    if (in[0] != static_cast<uint8_t>(RelayOtaOp::ACK)) return false;
    out.status      = static_cast<RelayOtaStatus>(in[1]);
    out.next_offset = relay_get_u32_le(in + 2);
    out.max_window  = relay_get_u16_le(in + 6);
    out.detail      = relay_get_u16_le(in + 8);
    return true;
}

// ============================================================================
// Phase 2 RX Filtering (`0x20`/`0x21`) & Local ISO-TP UDS (`0x30`/`0x31`)
// ============================================================================
static constexpr uint8_t  RELAY_MAX_RX_FILTERS      = 32U;  // Per port (2 + 32*16 = 514 B <= 1280 B)
static constexpr size_t   RELAY_RX_FILTER_ENTRY_LEN = 16U;  // [can_id:4][flags:1][min_int_ms:2][rsv:1][mask:8]
static constexpr uint8_t  RELAY_MAX_RX_BATCH_FRAMES = 16U;
static constexpr uint8_t  RELAY_UDS_MAX_REQ_LEN     = 7U;   // ISO-TP Single Frame payload (1..7 B)
static constexpr uint16_t RELAY_UDS_MAX_RESP_LEN    = 220U; // Fits in single MTU-247 ATT write (220 + 6 + 6 = 232 B)
static constexpr uint16_t RELAY_UDS_MIN_TIMEOUT_MS  = 100U;
static constexpr uint16_t RELAY_UDS_MAX_TIMEOUT_MS  = 5000U;

// 0x20 RX_FILTER_SET (S3 -> Relay, 2 + count * 16 B)
struct RelayRxFilterEntry {
    uint32_t can_id          = 0;
    uint8_t  flags           = 0; // bit 0 = extd (29-bit ID)
    uint16_t min_interval_ms = 0; // Rate cap (0 = immediate on change)
    uint8_t  change_mask[8]  = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
};

inline constexpr size_t relay_encode_rx_filter_set(uint8_t port,
                                                   const RelayRxFilterEntry* entries,
                                                   uint8_t count,
                                                   uint8_t* out,
                                                   size_t cap) {
    if (!out || count > RELAY_MAX_RX_FILTERS) return 0;
    if (count > 0 && !entries) return 0;
    const size_t total = 2U + static_cast<size_t>(count) * RELAY_RX_FILTER_ENTRY_LEN;
    if (cap < total) return 0;

    out[0] = port;
    out[1] = count;
    size_t pos = 2U;
    for (uint8_t i = 0; i < count; ++i) {
        const RelayRxFilterEntry& e = entries[i];
        relay_put_u32_le(out + pos + 0, e.can_id);
        out[pos + 4] = e.flags;
        relay_put_u16_le(out + pos + 5, e.min_interval_ms);
        out[pos + 7] = 0U;
        relay_copy_bytes(out + pos + 8, e.change_mask, 8U);
        pos += RELAY_RX_FILTER_ENTRY_LEN;
    }
    return total;
}

inline constexpr bool relay_decode_rx_filter_set(const uint8_t* in,
                                                 size_t len,
                                                 uint8_t& out_port,
                                                 RelayRxFilterEntry* out_entries,
                                                 uint8_t max_entries,
                                                 uint8_t& out_count) {
    out_port = 0;
    out_count = 0;
    if (!in || len < 2U) return false;
    const uint8_t count = in[1];
    if (count > RELAY_MAX_RX_FILTERS || count > max_entries) return false;
    const size_t need = 2U + static_cast<size_t>(count) * RELAY_RX_FILTER_ENTRY_LEN;
    if (len != need) return false;
    if (count > 0 && !out_entries) return false;

    out_port = in[0];
    out_count = count;
    size_t pos = 2U;
    for (uint8_t i = 0; i < count; ++i) {
        RelayRxFilterEntry& e = out_entries[i];
        e.can_id          = relay_get_u32_le(in + pos + 0);
        e.flags           = in[pos + 4];
        e.min_interval_ms = relay_get_u16_le(in + pos + 5);
        relay_copy_bytes(e.change_mask, in + pos + 8, 8U);
        pos += RELAY_RX_FILTER_ENTRY_LEN;
    }
    return true;
}

// 0x21 RX_BATCH (Relay -> S3, variable length <= RELAY_MAX_STATUS_MSG_LEN - RELAY_ENVELOPE_OVERHEAD)
struct RelayRxBatchFrame {
    uint8_t  frame_flags = 0;
    uint32_t can_id      = 0;
    uint8_t  len         = 0;
    uint8_t  data[RELAY_FD_MAX_DLC] = {0};
};

inline constexpr size_t relay_encode_rx_batch(uint8_t port,
                                              const RelayRxBatchFrame* frames,
                                              uint8_t count,
                                              uint8_t* out,
                                              size_t cap) {
    if (!out || !frames || count == 0 || count > RELAY_MAX_RX_BATCH_FRAMES) return 0;
    if (cap < 2U) return 0;
    out[0] = port;
    out[1] = count;
    size_t pos = 2U;
    for (uint8_t i = 0; i < count; ++i) {
        const RelayRxBatchFrame& f = frames[i];
        if (!relay_frame_flags_valid(f.frame_flags)) return 0;
        const uint8_t max_len = (f.frame_flags & RELAY_FRAME_FLAG_FDF) ? RELAY_FD_MAX_DLC : RELAY_CLASSIC_MAX_DLC;
        if (f.len > max_len || pos + 6U + f.len > cap) return 0;
        out[pos + 0] = f.frame_flags;
        relay_put_u32_le(out + pos + 1, f.can_id);
        out[pos + 5] = f.len;
        if (f.len > 0) {
            relay_copy_bytes(out + pos + 6, f.data, f.len);
        }
        pos += 6U + f.len;
    }
    return pos;
}

inline constexpr bool relay_decode_rx_batch(const uint8_t* in,
                                            size_t len,
                                            uint8_t& out_port,
                                            RelayRxBatchFrame* out_frames,
                                            uint8_t max_frames,
                                            uint8_t& out_count) {
    out_port = 0;
    out_count = 0;
    if (!in || !out_frames || len < 2U) return false;
    const uint8_t count = in[1];
    if (count == 0 || count > RELAY_MAX_RX_BATCH_FRAMES || count > max_frames) return false;

    size_t pos = 2U;
    for (uint8_t i = 0; i < count; ++i) {
        if (pos + 6U > len) return false;
        const uint8_t flags = in[pos + 0];
        if (!relay_frame_flags_valid(flags)) return false;
        const uint32_t cid = relay_get_u32_le(in + pos + 1);
        const uint8_t dlen = in[pos + 5];
        const uint8_t max_len = (flags & RELAY_FRAME_FLAG_FDF) ? RELAY_FD_MAX_DLC : RELAY_CLASSIC_MAX_DLC;
        if (dlen > max_len || pos + 6U + dlen > len) return false;

        RelayRxBatchFrame& f = out_frames[i];
        f.frame_flags = flags;
        f.can_id      = cid;
        f.len         = dlen;
        relay_zero_bytes(f.data, sizeof(f.data));
        if (dlen > 0) {
            relay_copy_bytes(f.data, in + pos + 6, dlen);
        }
        pos += 6U + dlen;
    }
    if (pos != len) return false;
    out_port = in[0];
    out_count = count;
    return true;
}

// 0x30 UDS_QUERY (S3 -> Relay, 15 + req_len B)
struct RelayUdsQueryPayload {
    uint16_t query_id   = 0;
    uint8_t  port       = 0;
    uint8_t  flags      = 0; // bit 0 = extd (29-bit IDs)
    uint32_t req_id     = 0;
    uint32_t resp_id    = 0;
    uint16_t timeout_ms = 1000U;
    uint8_t  req_len    = 0;
    uint8_t  req_data[RELAY_UDS_MAX_REQ_LEN] = {0};
};

static constexpr size_t RELAY_UDS_QUERY_HDR_LEN = 15U;

inline constexpr size_t relay_encode_uds_query(const RelayUdsQueryPayload& q, uint8_t* out, size_t cap) {
    if (!out || q.req_len == 0 || q.req_len > RELAY_UDS_MAX_REQ_LEN) return 0;
    if (q.timeout_ms < RELAY_UDS_MIN_TIMEOUT_MS || q.timeout_ms > RELAY_UDS_MAX_TIMEOUT_MS) return 0;
    const size_t total = RELAY_UDS_QUERY_HDR_LEN + q.req_len;
    if (cap < total) return 0;

    relay_put_u16_le(out + 0, q.query_id);
    out[2] = q.port;
    out[3] = q.flags;
    relay_put_u32_le(out + 4, q.req_id);
    relay_put_u32_le(out + 8, q.resp_id);
    relay_put_u16_le(out + 12, q.timeout_ms);
    out[14] = q.req_len;
    relay_copy_bytes(out + 15, q.req_data, q.req_len);
    return total;
}

inline constexpr bool relay_decode_uds_query(const uint8_t* in, size_t len, RelayUdsQueryPayload& out) {
    if (!in || len < RELAY_UDS_QUERY_HDR_LEN + 1U) return false;
    const uint8_t rlen = in[14];
    if (rlen == 0 || rlen > RELAY_UDS_MAX_REQ_LEN || len != RELAY_UDS_QUERY_HDR_LEN + rlen) return false;
    const uint16_t tmo = relay_get_u16_le(in + 12);
    if (tmo < RELAY_UDS_MIN_TIMEOUT_MS || tmo > RELAY_UDS_MAX_TIMEOUT_MS) return false;

    out.query_id   = relay_get_u16_le(in + 0);
    out.port       = in[2];
    out.flags      = in[3];
    out.req_id     = relay_get_u32_le(in + 4);
    out.resp_id    = relay_get_u32_le(in + 8);
    out.timeout_ms = tmo;
    out.req_len    = rlen;
    relay_zero_bytes(out.req_data, sizeof(out.req_data));
    relay_copy_bytes(out.req_data, in + 15, rlen);
    return true;
}

// 0x31 UDS_RESP (Relay -> S3, 6 + resp_len B)
enum class RelayUdsStatus : uint8_t {
    OK           = 0,
    TIMEOUT      = 1,
    NRC          = 2,
    PORT_OFFLINE = 3,
    BUS_OFF      = 4,
    TX_FAILED    = 5,
    OVERFLOW     = 6,
    BUSY         = 7,
};

struct RelayUdsRespHeader {
    uint16_t       query_id = 0;
    uint8_t        port     = 0;
    RelayUdsStatus status   = RelayUdsStatus::OK;
    uint16_t       resp_len = 0;
};

static constexpr size_t RELAY_UDS_RESP_HDR_LEN = 6U;

inline constexpr size_t relay_encode_uds_resp(const RelayUdsRespHeader& hdr,
                                              const uint8_t* resp_data,
                                              uint8_t* out,
                                              size_t cap) {
    if (!out || hdr.resp_len > RELAY_UDS_MAX_RESP_LEN) return 0;
    if (hdr.resp_len > 0 && !resp_data) return 0;
    const size_t total = RELAY_UDS_RESP_HDR_LEN + hdr.resp_len;
    if (cap < total) return 0;

    relay_put_u16_le(out + 0, hdr.query_id);
    out[2] = hdr.port;
    out[3] = static_cast<uint8_t>(hdr.status);
    relay_put_u16_le(out + 4, hdr.resp_len);
    if (hdr.resp_len > 0) {
        relay_copy_bytes(out + 6, resp_data, hdr.resp_len);
    }
    return total;
}

inline constexpr bool relay_decode_uds_resp(const uint8_t* in,
                                            size_t len,
                                            RelayUdsRespHeader& out_hdr,
                                            const uint8_t*& out_data) {
    out_data = nullptr;
    if (!in || len < RELAY_UDS_RESP_HDR_LEN) return false;
    const uint16_t rlen = relay_get_u16_le(in + 4);
    if (rlen > RELAY_UDS_MAX_RESP_LEN || len != RELAY_UDS_RESP_HDR_LEN + rlen) return false;

    out_hdr.query_id = relay_get_u16_le(in + 0);
    out_hdr.port     = in[2];
    out_hdr.status   = static_cast<RelayUdsStatus>(in[3]);
    out_hdr.resp_len = rlen;
    out_data = (rlen > 0) ? (in + 6) : nullptr;
    return true;
}
