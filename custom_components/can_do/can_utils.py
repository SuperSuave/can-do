"""CAN conversion and helper utilities for CAN Do."""

import re
from typing import Any

from .catalog_loader import check_match, get_d_index, parse_hex_val

_OFF_OPTION_RE = re.compile(r"\b(off|inactive|disabled?|shut|stop|cancel)\b", re.IGNORECASE)
_ON_OPTION_RE = re.compile(r"\b(on|active|enabled?|start)\b", re.IGNORECASE)


def is_off_option_label(label: str) -> bool:
    """Return True if an option label indicates an OFF/inactive/disabled state."""
    return bool(label and _OFF_OPTION_RE.search(label))


def is_on_option_label(label: str) -> bool:
    """Return True if an option label indicates an ON/active/enabled state."""
    if not label or is_off_option_label(label):
        return False
    return bool(_ON_OPTION_RE.search(label))


def find_switch_option(command: dict[str, Any], turn_on: bool) -> dict[str, Any] | None:
    """Select the catalog option corresponding to turning a switch on or off."""
    options = command.get("options", [])
    if not options:
        return None

    matcher = is_on_option_label if turn_on else is_off_option_label
    opposite = is_off_option_label if turn_on else is_on_option_label

    for opt in options:
        if matcher(opt.get("label", "")):
            return opt

    for opt in options:
        if not opposite(opt.get("label", "")):
            return opt

    return None


def _is_valid_mask(mask: Any) -> bool:
    """Return True if a mask specification is populated (non-None, non-empty, non-bool)."""
    if mask is None or isinstance(mask, bool):
        return False
    if isinstance(mask, str):
        return bool(mask.strip())
    if isinstance(mask, dict):
        return bool(mask)
    return isinstance(mask, int)


def resolve_effective_mask(
    command: dict[str, Any] | None = None,
    option: dict[str, Any] | None = None,
) -> Any:
    """Resolve CAN byte bitmask with fallback order:
    option.mask -> root cmd.mask -> network.state_mask -> 0xFF.
    """
    if isinstance(option, dict):
        opt_mask = option.get("mask")
        if _is_valid_mask(opt_mask):
            return opt_mask

    if isinstance(command, dict):
        cmd_mask = command.get("mask")
        if _is_valid_mask(cmd_mask):
            return cmd_mask

        net = command.get("network")
        if isinstance(net, dict):
            state_mask = net.get("state_mask")
            if _is_valid_mask(state_mask):
                return state_mask

    return 0xFF


def option_matches(
    data: list[int],
    option: dict[str, Any],
    command: dict[str, Any] | None = None,
    *,
    fallback_to_payload: bool = False,
) -> bool:
    """Check whether a raw CAN payload matches a catalog option.

    Applies mask fallback order: option.mask -> root cmd.mask -> network.state_mask -> 0xFF.
    """
    if not isinstance(option, dict):
        return False

    match_spec = option.get("match")
    if not match_spec and fallback_to_payload:
        match_spec = option.get("payload")
    if not isinstance(match_spec, dict) or not match_spec:
        return False

    effective_mask = resolve_effective_mask(command, option)
    return check_match(data, match_spec, effective_mask)


def _build_step_dict(
    step_spec: dict[str, Any],
    base_payload: list[int] | None = None,
) -> dict[str, Any]:
    """Convert a catalog step specification dict into an ESP32 action step dict."""
    step_type = step_spec.get("type")
    if step_type == "delay":
        return {
            "type": "delay",
            "delay_ms": step_spec.get("delay_ms", step_spec.get("dwell_ms", 20)),
        }

    step: dict[str, Any] = {
        "payload": build_hex_payload(step_spec.get("payload", {}), base_payload),
        "repeat": step_spec.get("repeat", 1),
        "delay_ms": step_spec.get("delay_ms", step_spec.get("dwell_ms", 20)),
    }
    if step_type:
        step["type"] = step_type
    step_can_id = step_spec.get("can_id") or step_spec.get("action_can_id")
    if step_can_id:
        step["can_id"] = step_can_id
    if "bus" in step_spec and step_spec["bus"] is not None:
        step["bus"] = step_spec["bus"]
    return step


def resolve_base_payload(
    coordinator: Any,
    command: dict[str, Any],
    action_can_id: str | None,
    state_can_id: str | None,
) -> list[int] | None:
    """Resolve an 8-byte base payload from live CAN state (when IDs match) or network defaults."""
    if state_can_id and action_can_id and state_can_id.lower() == action_can_id.lower():
        curr = coordinator.get_can_payload(state_can_id)
        if curr and len(curr) == 8:
            return list(curr)

    net_base = command.get("network", {}).get("base_payload")
    if isinstance(net_base, list) and len(net_base) == 8:
        base: list[int] = []
        for b in net_base:
            val, _ = parse_hex_val(b) if isinstance(b, str) else (int(b), False)
            base.append(val & 0xFF)
        return base
    return None


def build_hex_payload(payload_spec: Any, base_payload: list[int] | None = None) -> str:
    """Build a 16-character hex string representing an 8-byte CAN message."""
    data = list(base_payload) if base_payload and len(base_payload) == 8 else [0] * 8

    if isinstance(payload_spec, str):
        # Raw hex string
        clean = payload_spec.strip().replace(" ", "").replace("0x", "")
        if len(clean) == 16:
            return clean.upper()
        # Short hex string padded to 8 bytes
        return clean.ljust(16, "0").upper()

    if isinstance(payload_spec, dict):
        if "hex" in payload_spec:
            return str(payload_spec["hex"]).strip().replace(" ", "").replace("0x", "").upper()
        if "data" in payload_spec:
            return str(payload_spec["data"]).strip().replace(" ", "").replace("0x", "").upper()
        if "raw" in payload_spec:
            return str(payload_spec["raw"]).strip().replace(" ", "").replace("0x", "").upper()
        for k, v in payload_spec.items():
            idx = get_d_index(k)
            if 0 <= idx < 8:
                val, _ = parse_hex_val(v)
                data[idx] = val & 0xFF

    return "".join(f"{b:02X}" for b in data)


def build_action_steps(
    command: dict[str, Any],
    option: dict[str, Any] | None = None,
    base_payload: list[int] | None = None,
) -> list[dict[str, Any]]:
    """Generate list of action steps suitable for ESP32 raw burst transmission."""
    steps: list[dict[str, Any]] = []

    # 1. Option-level steps
    if option:
        if "steps" in option:
            return [_build_step_dict(s, base_payload) for s in option["steps"]]
        elif "payload" in option:
            steps.append(
                {
                    "payload": build_hex_payload(option["payload"], base_payload),
                    "repeat": option.get("repeat", 1),
                    "delay_ms": option.get("delay_ms", 20),
                }
            )
            return steps

    # 2. Command-level steps
    if "steps" in command:
        return [_build_step_dict(s, base_payload) for s in command["steps"]]

    # 3. Fallback default single frame if payload exists
    if "payload" in command:
        steps.append(
            {
                "payload": build_hex_payload(command["payload"], base_payload),
                "repeat": command.get("repeat", 1),
                "delay_ms": command.get("delay_ms", 20),
            }
        )

    return steps


def decode_outdoor_temperature_c(
    p_31c: list[int] | None = None,
    p_227: list[int] | None = None,
    p_226: list[int] | None = None,
) -> float | None:
    """Decode E-GMP outdoor ambient temperature in °C from 0x31C (primary) or 0x227/0x226 fallbacks."""
    if isinstance(p_31c, list) and len(p_31c) >= 1:
        raw = p_31c[0]
        if 2 <= raw <= 202:
            return round(raw * 0.5 - 41.0, 1)

    if isinstance(p_227, list) and len(p_227) >= 8:
        raw_f = ((p_227[7] & 0x07) << 5) | ((p_227[6] >> 3) & 0x1F)
        if 0 < raw_f <= 180:
            return round(((raw_f - 40) - 32.0) / 1.8, 2)

    if isinstance(p_226, list) and len(p_226) >= 4:
        raw_c = p_226[3]
        if 0 < raw_c <= 100:
            return float(raw_c - 40)

    return None


def decode_charging_power_kw(
    obc_v_payload: list[int] | None,
    obc_a_payload: list[int] | None,
    vcms_payload: list[int] | None = None,
    vcms_byte: str = "D7",
) -> float | int | None:
    """Decode live EV charging power in kW.

    Primary: OBC HV output voltage (0x258 D2-D3 LE * 0.1 V) * current (0x259 D1-D2 LE * 0.01 A) / 1000.
    Fallback: VCMS 0x30E byte (default D7, integer kW) when non-zero (e.g. DCFC).
    """
    obc_valid = False
    if (
        isinstance(obc_v_payload, list)
        and len(obc_v_payload) >= 3
        and isinstance(obc_a_payload, list)
        and len(obc_a_payload) >= 2
    ):
        raw_v = obc_v_payload[1] | (obc_v_payload[2] << 8)
        raw_a = obc_a_payload[0] | (obc_a_payload[1] << 8)
        if 0 <= raw_v <= 10000 and 0 <= raw_a <= 50000:
            obc_valid = True
            obc_kw = round(raw_v * raw_a * 1e-6, 1)
            if 0.0 < obc_kw <= 400.0:
                return int(obc_kw) if obc_kw.is_integer() else obc_kw

    vcms_valid = False
    if isinstance(vcms_payload, list):
        idx = get_d_index(vcms_byte)
        if 0 <= idx < len(vcms_payload):
            vcms_valid = True
            vcms_kw = int(vcms_payload[idx])
            if vcms_kw > 0:
                return vcms_kw

    if obc_valid or vcms_valid:
        return 0
    return None


_EV_EFF_KM_PER_MILE = 1.609375


def convert_ev_efficiency(value: float, from_unit: str, to_unit: str) -> float | None:
    """Convert EV efficiency between km/kWh, kWh/100km, and mi/kWh (matching HKMC_TAppEV3 t.hO)."""
    if value <= 0:
        return None
    fu = from_unit.strip().lower()
    tu = to_unit.strip().lower()
    if fu == tu:
        return round(value, 1)

    if fu == "km/kwh":
        km_per_kwh = value
    elif fu == "kwh/100km":
        km_per_kwh = 100.0 / value
    elif fu == "mi/kwh":
        km_per_kwh = value * _EV_EFF_KM_PER_MILE
    else:
        return None

    if km_per_kwh <= 0:
        return None
    if tu == "km/kwh":
        return round(km_per_kwh, 1)
    if tu == "mi/kwh":
        return round(km_per_kwh / _EV_EFF_KM_PER_MILE, 1)
    if tu == "kwh/100km":
        return round(100.0 / km_per_kwh, 1)
    return None


def decode_ev_efficiency(
    p_2ff: list[int] | None,
    p_226: list[int] | None = None,
    kind: str = "trip",
    target_unit: str = "km/kWh",
) -> tuple[float | None, str | None, float | None]:
    """Decode E-GMP EV average efficiency from M-CAN 0x2FF + 0x226 D8:0x03 (CLU_AVGFCU).

    Returns (converted_value, cluster_unit, raw_cluster_value).
    """
    if not isinstance(p_2ff, list) or len(p_2ff) < 7:
        return None, None, None

    if kind == "accumulated":
        digit = p_2ff[5] & 0x03
        raw = ((p_2ff[5] >> 2) & 0x3F) | ((p_2ff[6] & 0x0F) << 6)
    else:
        digit = (p_2ff[3] >> 2) & 0x03
        raw = ((p_2ff[3] >> 4) & 0x0F) | ((p_2ff[4] & 0x3F) << 4)

    if raw == 0 or raw == 0x3FF:
        return None, None, None
    if raw > 999:
        raw = 999

    raw_val = float(raw) if digit == 1 else round(raw * 0.1, 1)

    cluster_unit: str | None = None
    if isinstance(p_226, list) and len(p_226) >= 8:
        unit_code = p_226[7] & 0x03
        if unit_code == 0:
            cluster_unit = "km/kWh"
        elif unit_code == 1:
            cluster_unit = "kWh/100km"
        else:
            cluster_unit = "mi/kWh"

    if cluster_unit is None:
        return None, None, raw_val

    converted = convert_ev_efficiency(raw_val, cluster_unit, target_unit)
    return converted, cluster_unit, raw_val


_SCHEDULE_DAY_NAMES = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def decode_departure_schedule(
    p_2ab: list[int] | None,
    p_2ac: list[int] | None = None,
    slot: int = 1,
) -> str | None:
    """Decode E-GMP VCU_04_100ms_1/2 (0x2AB / 0x2AC) Scheduled Departure 1 or 2."""
    if not isinstance(p_2ab, list):
        return None
    if slot == 1:
        if len(p_2ab) < 7:
            return None
        hr = p_2ab[3] & 0x1F
        min10 = (p_2ab[3] >> 5) & 0x07
        en = p_2ab[6] & 0x03
        day_flags = (
            p_2ab[5] & 0x03,
            (p_2ab[5] >> 2) & 0x03,
            (p_2ab[5] >> 4) & 0x03,
            (p_2ab[5] >> 6) & 0x03,
            (p_2ab[6] >> 2) & 0x03,
            (p_2ab[6] >> 4) & 0x03,
            (p_2ab[6] >> 6) & 0x03,
        )
    else:
        if len(p_2ab) < 8 or not isinstance(p_2ac, list) or len(p_2ac) < 1:
            return None
        hr = p_2ab[4] & 0x1F
        min10 = (p_2ab[4] >> 5) & 0x07
        en = p_2ac[0] & 0x03
        day_flags = (
            p_2ab[7] & 0x03,
            (p_2ab[7] >> 2) & 0x03,
            (p_2ab[7] >> 4) & 0x03,
            (p_2ab[7] >> 6) & 0x03,
            (p_2ac[0] >> 2) & 0x03,
            (p_2ac[0] >> 4) & 0x03,
            (p_2ac[0] >> 6) & 0x03,
        )

    valid_time = hr <= 23 and min10 <= 5
    time_str = f"{hr:02d}:{min10 * 10:02d}" if valid_time else None
    days = [name for name, flag in zip(_SCHEDULE_DAY_NAMES, day_flags) if flag == 1]

    if en == 1:
        if time_str and days:
            return f"{time_str} ({', '.join(days)})"
        if time_str:
            return f"{time_str} (On)"
        return "On"
    return f"Off ({time_str})" if time_str else "Off"


def decode_off_peak_window(p_2ac: list[int] | None) -> str | None:
    """Decode E-GMP VCU_04_100ms_2 (0x2AC) Off-Peak Charging window & OpModeSta."""
    if not isinstance(p_2ac, list) or len(p_2ac) < 6:
        return None
    st_hr = p_2ac[1] & 0x1F
    st_min10 = (p_2ac[1] >> 5) & 0x07
    end_hr = p_2ac[2] & 0x1F
    end_min10 = (p_2ac[2] >> 5) & 0x07
    op_mode = p_2ac[5] & 0x03
    mode_map = {
        0: "Off",
        1: "Off-Peak Priority",
        2: "Off-Peak Only",
    }
    mode_label = mode_map.get(op_mode, "Unknown")
    if st_hr <= 23 and st_min10 <= 5 and end_hr <= 23 and end_min10 <= 5:
        return f"{st_hr:02d}:{st_min10 * 10:02d}–{end_hr:02d}:{end_min10 * 10:02d} ({mode_label})"
    return mode_label


def decode_scheduled_climate_temp(
    p_2ac: list[int] | None,
    p_2ad: list[int] | None = None,
    target_unit: str | None = None,
) -> float | None:
    """Decode E-GMP VCU_04_100ms_2 (0x2AC D8:0xFC>>2) Scheduled Climate Target Temp.

    Uses 0x2AD D4:0xC0 (VCU_SchedClimateSet_TempUnitTyp: 1=°F, 0=°C) when present.
    """
    if not isinstance(p_2ac, list) or len(p_2ac) < 8:
        return None
    raw = (p_2ac[7] >> 2) & 0x3F
    if raw == 0 or raw == 0x3F:
        return None

    is_vehicle_f = (
        isinstance(p_2ad, list)
        and len(p_2ad) >= 4
        and ((p_2ad[3] >> 6) & 0x03) == 1
    )
    if is_vehicle_f:
        val_f = float(56 + raw)
        val_c = round((val_f - 32.0) * 5.0 / 9.0, 1)
    else:
        val_c = round(14.0 + raw * 0.5, 1)
        val_f = round(val_c * 9.0 / 5.0 + 32.0, 1)

    if target_unit == "°F":
        return val_f
    return val_c


