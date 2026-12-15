package io.cando.companion;

import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-Java ABRP telemetry formatter + single-thread background HTTPS uploader used by
 * PaakBackgroundService while driving/charging with the phone screen off or in Android Auto.
 */
public final class AbrpNativeUploader {
    private static final String ABRP_ENDPOINT = "https://api.iternio.com/1/tlm/send";
    private static final Pattern NUM_PATTERN = Pattern.compile("-?\\d+(?:\\.\\d+)?");
    private static final ExecutorService sExecutor = Executors.newSingleThreadExecutor();

    private AbrpNativeUploader() {
    }

    public static String buildAbrpStateSyncJson(int reqId) {
        return "{\"op\":\"state_sync\",\"id\":" + reqId
            + ",\"entities\":["
            + "\"bms_display_soc\",\"cond_hv_battery_soc\",\"bms_hv_power_kw\","
            + "\"bms_hv_voltage\",\"bms_hv_current\",\"bms_temp_min_c\",\"bms_temp_max_c\","
            + "\"cluster_vehicle_speed\",\"cond_charging\",\"ev_charge_type_active\","
            + "\"vehicle_gear_state\",\"outdoor_temperature\",\"vehicle_odometer\","
            + "\"door_locks\",\"remote_climate_state\",\"battery_preconditioning_state\""
            + "]}";
    }

    public static Double parseNumber(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return null;
        }
        Matcher m = NUM_PATTERN.matcher(raw);
        if (!m.find()) {
            return null;
        }
        try {
            double v = Double.parseDouble(m.group());
            return Double.isFinite(v) ? v : null;
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    public static boolean isVehicleActiveForAbrp(Map<String, String> states) {
        if (states == null || states.isEmpty()) {
            return false;
        }
        String gear = safeUpper(states.get("vehicle_gear_state"));
        if ("D".equals(gear) || "R".equals(gear) || "N".equals(gear)) {
            return true;
        }
        Double speed = parseNumber(states.get("cluster_vehicle_speed"));
        if (speed != null && speed > 0.5) {
            return true;
        }
        String chargeRaw = safeLower(states.get("cond_charging"));
        String chargeType = safeLower(states.get("ev_charge_type_active"));
        if ((chargeRaw.contains("charging") && !chargeRaw.contains("not charging"))
            || ((chargeType.contains("dc") || chargeType.contains("ac") || chargeType.contains("ccs"))
                && !chargeType.contains("not charging"))) {
            return true;
        }
        Double power = parseNumber(states.get("bms_hv_power_kw"));
        return power != null && Math.abs(power) >= 0.8;
    }

    public static String buildAbrpTlmJson(Map<String, String> states, long utcSec) {
        if (states == null) {
            return null;
        }
        Double soc = parseNumber(states.get("bms_display_soc"));
        if (soc == null) {
            soc = parseNumber(states.get("cond_hv_battery_soc"));
        }
        if (soc == null || soc < 0.0 || soc > 100.0) {
            return null;
        }

        StringBuilder sb = new StringBuilder(220);
        sb.append("{\"utc\":").append(utcSec);
        sb.append(",\"soc\":").append(fmt1(soc));

        Double power = parseNumber(states.get("bms_hv_power_kw"));
        if (power != null) {
            sb.append(",\"power\":").append(fmt2(power));
        }
        Double voltage = parseNumber(states.get("bms_hv_voltage"));
        if (voltage != null && voltage > 50.0) {
            sb.append(",\"voltage\":").append(fmt1(voltage));
        }
        Double current = parseNumber(states.get("bms_hv_current"));
        if (current != null) {
            sb.append(",\"current\":").append(fmt1(current));
        }

        Double tMin = parseNumber(states.get("bms_temp_min_c"));
        Double tMax = parseNumber(states.get("bms_temp_max_c"));
        if (tMin != null && tMax != null) {
            sb.append(",\"batt_temp\":").append(fmt1((tMin + tMax) / 2.0));
        } else if (tMax != null) {
            sb.append(",\"batt_temp\":").append(fmt1(tMax));
        } else if (tMin != null) {
            sb.append(",\"batt_temp\":").append(fmt1(tMin));
        }

        Double speed = parseNumber(states.get("cluster_vehicle_speed"));
        if (speed != null && speed >= 0.0) {
            sb.append(",\"speed\":").append(fmt1(speed));
        }

        String gear = safeUpper(states.get("vehicle_gear_state"));
        boolean isParked = "P".equals(gear);
        if ("P".equals(gear) || "D".equals(gear) || "N".equals(gear) || "R".equals(gear)) {
            sb.append(",\"is_parked\":").append(isParked ? 1 : 0);
        }

        String chargeRaw = safeLower(states.get("cond_charging"));
        String chargeType = safeLower(states.get("ev_charge_type_active"));
        boolean isDcfc = (chargeType.contains("dc") || chargeType.contains("ccs") || chargeType.contains("800v"))
            && !chargeType.contains("not charging");
        boolean isCharging = isDcfc
            || (chargeRaw.contains("charging") && !chargeRaw.contains("not charging"))
            || (isParked && power != null && power < -0.5);
        if (!chargeRaw.isEmpty() || !chargeType.isEmpty() || isCharging) {
            sb.append(",\"is_charging\":").append(isCharging ? 1 : 0);
            sb.append(",\"is_dcfc\":").append(isDcfc ? 1 : 0);
        }

        Double extTemp = parseNumber(states.get("outdoor_temperature"));
        if (extTemp != null) {
            sb.append(",\"ext_temp\":").append(fmt1(extTemp));
        }
        Double odo = parseNumber(states.get("vehicle_odometer"));
        if (odo != null && odo >= 0.0) {
            sb.append(",\"odometer\":").append(fmt1(odo));
        }

        sb.append('}');
        return sb.toString();
    }

    public static void uploadAsync(String userToken, String apiKey, String tlmJson) {
        if (userToken == null || userToken.trim().isEmpty() || tlmJson == null || tlmJson.isEmpty()) {
            return;
        }
        sExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                StringBuilder urlStr = new StringBuilder(ABRP_ENDPOINT);
                urlStr.append("?token=").append(URLEncoder.encode(userToken.trim(), StandardCharsets.UTF_8.name()));
                if (apiKey != null && !apiKey.trim().isEmpty()) {
                    urlStr.append("&api_key=").append(URLEncoder.encode(apiKey.trim(), StandardCharsets.UTF_8.name()));
                }
                urlStr.append("&tlm=").append(URLEncoder.encode(tlmJson, StandardCharsets.UTF_8.name()));

                URL url = new URL(urlStr.toString());
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8_000);
                conn.setReadTimeout(8_000);
                conn.getResponseCode();
            } catch (Exception ignored) {
                // Best-effort cellular telemetry push
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    private static String safeLower(String s) {
        return s != null ? s.trim().toLowerCase(Locale.US) : "";
    }

    private static String safeUpper(String s) {
        return s != null ? s.trim().toUpperCase(Locale.US) : "";
    }

    private static String fmt1(double v) {
        return String.format(Locale.US, "%.1f", v);
    }

    private static String fmt2(double v) {
        return String.format(Locale.US, "%.2f", v);
    }
}
