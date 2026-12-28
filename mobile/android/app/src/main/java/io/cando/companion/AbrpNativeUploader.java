package io.cando.companion;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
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
    private static final Pattern ERRORTEXT_PATTERN = Pattern.compile("\"errortext\"\\s*:\\s*\"([^\"]+)\"");
    private static final ExecutorService sExecutor = Executors.newSingleThreadExecutor();

    public static final class GpsFix {
        public final double lat;
        public final double lon;
        public final Double elevation;
        public final Double heading;
        public final Double speedKph;

        public GpsFix(double lat, double lon, Double elevation, Double heading, Double speedKph) {
            this.lat = lat;
            this.lon = lon;
            this.elevation = elevation;
            this.heading = heading;
            this.speedKph = speedKph;
        }
    }

    public interface UploadCallback {
        void onResult(boolean ok, int httpCode, String errorMessage);
    }

    private AbrpNativeUploader() {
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
            || ((chargeType.contains("dc") || chargeType.contains("ac") || chargeType.contains("ccs")
                || chargeType.contains("800v"))
                && !chargeType.contains("not charging"))) {
            return true;
        }
        Double power = parseNumber(states.get("bms_hv_power_kw"));
        return power != null && Math.abs(power) >= 0.8;
    }

    public static String buildAbrpTlmJson(Map<String, String> states, long utcSec) {
        return buildAbrpTlmJson(states, utcSec, null);
    }

    public static String buildAbrpTlmJson(Map<String, String> states, long utcSec, GpsFix gps) {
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

        StringBuilder sb = new StringBuilder(280);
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
        } else if (gps != null && gps.speedKph != null && Double.isFinite(gps.speedKph) && gps.speedKph >= 0.0) {
            sb.append(",\"speed\":").append(fmt1(gps.speedKph));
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

        if (gps != null && Double.isFinite(gps.lat) && Double.isFinite(gps.lon)) {
            sb.append(",\"lat\":").append(fmt6(gps.lat));
            sb.append(",\"lon\":").append(fmt6(gps.lon));
            if (gps.elevation != null && Double.isFinite(gps.elevation)) {
                sb.append(",\"elevation\":").append(Math.round(gps.elevation));
            }
            if (gps.heading != null && Double.isFinite(gps.heading)) {
                sb.append(",\"heading\":").append(Math.round(gps.heading));
            }
        }

        sb.append('}');
        return sb.toString();
    }

    public static void uploadAsync(String userToken, String apiKey, String tlmJson) {
        uploadAsync(userToken, apiKey, tlmJson, null);
    }

    public static void uploadAsync(
        String userToken,
        String apiKey,
        String tlmJson,
        UploadCallback callback
    ) {
        String cleanToken = userToken != null ? userToken.trim() : "";
        String cleanKey = apiKey != null ? apiKey.trim() : "";
        if (cleanToken.isEmpty() || tlmJson == null || tlmJson.isEmpty()) {
            if (callback != null) {
                callback.onResult(false, 0, "Missing ABRP user token or telemetry");
            }
            return;
        }
        if (cleanKey.isEmpty()) {
            if (callback != null) {
                callback.onResult(false, 0, "ABRP API key required (no default key bundled)");
            }
            return;
        }
        sExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                StringBuilder urlStr = new StringBuilder(ABRP_ENDPOINT);
                urlStr.append("?token=").append(URLEncoder.encode(cleanToken, StandardCharsets.UTF_8.name()));
                urlStr.append("&api_key=").append(URLEncoder.encode(cleanKey, StandardCharsets.UTF_8.name()));
                urlStr.append("&tlm=").append(URLEncoder.encode(tlmJson, StandardCharsets.UTF_8.name()));

                URL url = new URL(urlStr.toString());
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8_000);
                conn.setReadTimeout(8_000);
                int code = conn.getResponseCode();
                if (code >= 200 && code < 300) {
                    if (callback != null) {
                        callback.onResult(true, code, null);
                    }
                } else {
                    String errBody = readSmallStream(conn.getErrorStream());
                    String detail = extractErrorText(errBody);
                    String msg = detail != null
                        ? ("ABRP HTTP " + code + ": " + detail)
                        : ("ABRP HTTP " + code);
                    if (callback != null) {
                        callback.onResult(false, code, msg);
                    }
                }
            } catch (Exception e) {
                if (callback != null) {
                    String msg = e.getMessage();
                    callback.onResult(false, 0, msg != null && !msg.isEmpty() ? msg : "ABRP upload failed");
                }
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    static String extractErrorText(String body) {
        if (body == null || body.isEmpty()) {
            return null;
        }
        Matcher m = ERRORTEXT_PATTERN.matcher(body);
        return m.find() ? m.group(1).trim() : null;
    }

    private static String readSmallStream(InputStream in) {
        if (in == null) return "";
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[256];
            int total = 0;
            int n;
            while ((n = stream.read(buf)) != -1 && total < 1024) {
                int take = Math.min(n, 1024 - total);
                out.write(buf, 0, take);
                total += take;
            }
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (Exception ignored) {
            return "";
        }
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

    private static String fmt6(double v) {
        return String.format(Locale.US, "%.6f", v);
    }
}
