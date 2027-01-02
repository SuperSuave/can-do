package io.cando.companion;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-Java helpers used by PaakBackgroundService while the app is not active:
 * - Charging snapshot parsing and notification text (mirrors chargingStatus.ts)
 * - Park transition tracking and phone location BLE payload (mirrors parkedLocation.ts)
 * - State sync JSON for one combined background poll
 */
public final class BackgroundMonitor {
    private static final Pattern NEGATIVE_STATE_RE = Pattern.compile(
        "\\b(inactive|not\\s+charging|disconnected|unplugged|off|false|no|none|unknown|disabled|stopped|idle)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern OFF_NEGATIVE_RE = Pattern.compile(
        "\\b(not\\s+charging|disconnected|unplugged|inactive|off)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern POSITIVE_FLAG_RE = Pattern.compile(
        "\\b(charging|active|plugged|in\\s+progress|on|true)\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern DC_TYPE_RE = Pattern.compile("\\b(dc|fast|ccs)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern AC_TYPE_RE = Pattern.compile("\\b(ac|level|standard|slow)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern NUMBER_RE = Pattern.compile("(\\d+(?:\\.\\d+)?)");
    private static final Pattern HOURS_RE = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?|h)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern MINUTES_RE = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?|m)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern SPEED_KPH_RE = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*(?:km\\/h|kph)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern SPEED_MPH_RE = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*mph\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern PLAIN_NUMBER_RE = Pattern.compile("^(\\d+(?:\\.\\d+)?)$");

    private BackgroundMonitor() {
    }

    public static final class ChargingSnapshot {
        public final boolean charging;
        public final Double socPercent;
        public final Double powerKw;
        public final Integer minutesRemaining;
        public final String chargeType;

        public ChargingSnapshot(
            boolean charging,
            Double socPercent,
            Double powerKw,
            Integer minutesRemaining,
            String chargeType
        ) {
            this.charging = charging;
            this.socPercent = socPercent;
            this.powerKw = powerKw;
            this.minutesRemaining = minutesRemaining;
            this.chargeType = chargeType;
        }
    }

    public static final class ParkTrackerResult {
        public final String lastGear;
        public final boolean pending;
        public final boolean shouldPush;

        public ParkTrackerResult(String lastGear, boolean pending, boolean shouldPush) {
            this.lastGear = lastGear;
            this.pending = pending;
            this.shouldPush = shouldPush;
        }
    }

    // Keep each BLE state_sync write <= 210 bytes (fits in one ATT write at MTU 247
    // and stays well under firmware GATT_RX_MAX_PAYLOAD = 512).
    public static final int STATE_SYNC_MAX_WRITE_BYTES = 210;
    public static final List<String> MONITOR_SYNC_ENTITIES = Collections.unmodifiableList(Arrays.asList(
        "bms_display_soc",
        "cond_hv_battery_soc",
        "bms_hv_power_kw",
        "bms_hv_voltage",
        "bms_hv_current",
        "bms_temp_min_c",
        "bms_temp_max_c",
        "cluster_vehicle_speed",
        "vehicle_speed",
        "cond_charging",
        "ev_charge_type_active",
        "ev_charging_power",
        "remaining_charge_time_ac",
        "remaining_charge_time_dc",
        "remaining_charge_time_120v",
        "vehicle_gear_state",
        "gear_shifter_dial",
        "selected_gear",
        "outdoor_temperature",
        "vehicle_odometer",
        "door_locks",
        "remote_climate_state",
        "battery_preconditioning_state"
    ));

    /**
     * Full unbatched state_sync JSON for all monitor entities.
     * Note: exceeds the firmware GATT_RX_MAX_PAYLOAD (512 B) limit; BLE callers must use
     * {@link #buildStateSyncBatches()} and {@link #buildStateSyncJson(int, List)}.
     */
    public static String buildStateSyncJson(int reqId) {
        return buildStateSyncJson(reqId, MONITOR_SYNC_ENTITIES);
    }

    public static String buildStateSyncJson(int reqId, List<String> entities) {
        StringBuilder sb = new StringBuilder(STATE_SYNC_MAX_WRITE_BYTES);
        sb.append("{\"op\":\"state_sync\",\"id\":").append(reqId).append(",\"entities\":[");
        if (entities != null) {
            boolean first = true;
            for (String rawId : entities) {
                if (rawId == null) continue;
                String entityId = rawId.trim();
                if (entityId.isEmpty()) continue;
                if (!first) sb.append(',');
                first = false;
                sb.append('"');
                for (int i = 0; i < entityId.length(); i++) {
                    char c = entityId.charAt(i);
                    if (c == '\\' || c == '"') sb.append('\\');
                    sb.append(c);
                }
                sb.append('"');
            }
        }
        sb.append("]}");
        return sb.toString();
    }

    public static List<List<String>> buildStateSyncBatches() {
        return buildStateSyncBatches(MONITOR_SYNC_ENTITIES, STATE_SYNC_MAX_WRITE_BYTES);
    }

    public static List<List<String>> buildStateSyncBatches(List<String> entities, int maxWriteBytes) {
        if (entities == null || entities.isEmpty()) {
            return Collections.emptyList();
        }
        int limit = Math.max(1, maxWriteBytes);
        int baseOverhead = 46; // {"op":"state_sync","id":65000,"entities":[]}
        List<List<String>> batches = new ArrayList<>();
        List<String> current = new ArrayList<>();
        int bytes = baseOverhead;

        for (String rawId : entities) {
            if (rawId == null) continue;
            String entityId = rawId.trim();
            if (entityId.isEmpty()) continue;
            int entryCost = entityId.getBytes(StandardCharsets.UTF_8).length + 3; // "id",
            if (!current.isEmpty() && bytes + entryCost > limit) {
                batches.add(current);
                current = new ArrayList<>();
                current.add(entityId);
                bytes = baseOverhead + entryCost;
            } else {
                current.add(entityId);
                bytes += entryCost;
            }
        }
        if (!current.isEmpty()) {
            batches.add(current);
        }
        return batches;
    }

    public static boolean isActiveForPolling(Map<String, String> states) {
        if (states == null || states.isEmpty()) {
            return false;
        }
        if (buildChargingSnapshot(states).charging) {
            return true;
        }
        String gear = parseGear(firstNonEmpty(
            states.get("vehicle_gear_state"),
            states.get("gear_shifter_dial"),
            states.get("selected_gear")
        ));
        if ("D".equals(gear) || "R".equals(gear) || "N".equals(gear)) {
            return true;
        }
        Double speed = parseSpeedKph(firstNonEmpty(
            states.get("cluster_vehicle_speed"),
            states.get("vehicle_speed")
        ));
        return speed != null && speed > 0.5;
    }

    public static ChargingSnapshot buildChargingSnapshot(Map<String, String> states) {
        Map<String, String> safeStates = states != null ? states : java.util.Collections.emptyMap();
        String condRaw = safeStates.get("cond_charging");
        String typeRaw = safeStates.get("ev_charge_type_active");
        Double powerKw = parsePowerKw(safeStates.get("ev_charging_power"));

        Boolean condFlag = parseChargingFlag(condRaw);
        Boolean typeFlag = parseChargingFlag(typeRaw);
        boolean hasTypeInfo = hasMeaningfulValue(typeRaw);
        String typeParsed = parseChargeType(typeRaw);

        boolean charging;
        if (condFlag != null) {
            charging = condFlag || Boolean.TRUE.equals(typeFlag);
        } else if (hasTypeInfo) {
            charging = Boolean.TRUE.equals(typeFlag);
        } else {
            charging = powerKw != null && powerKw > 0.1;
        }

        Double socPercent = parsePercent(safeStates.get("bms_display_soc"));
        if (socPercent == null) {
            socPercent = parsePercent(safeStates.get("cond_hv_battery_soc"));
        }

        String chargeType = null;
        if (charging) {
            chargeType = typeParsed != null ? typeParsed : "unknown";
        }

        Integer minutesRemaining = null;
        if (charging) {
            minutesRemaining = pickRemainingMinutes(safeStates, chargeType, powerKw);
        }

        return new ChargingSnapshot(
            charging,
            socPercent,
            charging ? powerKw : null,
            minutesRemaining,
            chargeType
        );
    }

    /** True when a state set contains enough charging data to judge charging status. */
    public static boolean hasChargingState(Map<String, String> states) {
        if (states == null) return false;
        return hasMeaningfulValue(states.get("cond_charging"))
            || hasMeaningfulValue(states.get("ev_charge_type_active"))
            || parsePowerKw(states.get("ev_charging_power")) != null;
    }

    public static String buildChargingTitle(ChargingSnapshot snapshot) {
        if (snapshot == null || !snapshot.charging) {
            return "Charging";
        }
        if (snapshot.socPercent != null) {
            return "Charging \u00b7 " + Math.round(snapshot.socPercent) + "%";
        }
        return "Charging";
    }

    public static String buildChargingBody(ChargingSnapshot snapshot, String vehicleTitle) {
        List<String> parts = new ArrayList<>();
        if (snapshot.powerKw != null && snapshot.powerKw > 0) {
            parts.add("+" + formatPower(snapshot.powerKw));
        } else if ("dc".equals(snapshot.chargeType)) {
            parts.add("DC fast charger");
        } else if ("ac".equals(snapshot.chargeType)) {
            parts.add("AC charger");
        }
        if (snapshot.minutesRemaining != null && snapshot.minutesRemaining > 0) {
            parts.add(formatChargingDuration(snapshot.minutesRemaining) + " left");
        }
        if (parts.isEmpty()) {
            parts.add("Estimating time to finish");
        }
        String body = join(parts, " \u00b7 ");
        String trimmedTitle = trimToEmpty(vehicleTitle);
        return trimmedTitle.isEmpty() ? body : trimmedTitle + " \u00b7 " + body;
    }

    public static String buildChargingCompleteBody(Map<String, String> states, String vehicleTitle) {
        ChargingSnapshot snapshot = buildChargingSnapshot(states);
        String trimmedTitle = trimToEmpty(vehicleTitle);
        String name = trimmedTitle.isEmpty() ? "Your car" : trimmedTitle;
        if (snapshot.socPercent != null) {
            return name + " is at " + Math.round(snapshot.socPercent) + "%";
        }
        return name + " finished charging";
    }

    private static Boolean parseChargingFlag(String raw) {
        if (raw == null) return null;
        String norm = raw.trim().toLowerCase(Locale.US);
        if (norm.isEmpty() || "--".equals(norm) || "unknown".equals(norm)) return null;
        if ("0".equals(norm) || NEGATIVE_STATE_RE.matcher(norm).find()) return false;
        if ("1".equals(norm)) return true;
        if (POSITIVE_FLAG_RE.matcher(norm).find()) return true;
        return false;
    }

    private static String parseChargeType(String raw) {
        if (raw == null) return null;
        String norm = raw.trim().toLowerCase(Locale.US);
        if (norm.isEmpty() || "--".equals(norm) || "unknown".equals(norm)) return null;
        if (OFF_NEGATIVE_RE.matcher(norm).find()) return null;
        if (DC_TYPE_RE.matcher(norm).find()) return "dc";
        if (AC_TYPE_RE.matcher(norm).find()) return "ac";
        return null;
    }

    private static Double parsePercent(String raw) {
        if (raw == null) return null;
        Matcher matcher = NUMBER_RE.matcher(raw);
        if (!matcher.find()) return null;
        try {
            double value = Double.parseDouble(matcher.group(1));
            if (!Double.isFinite(value)) return null;
            return Math.max(0.0, Math.min(100.0, value));
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static Double parsePowerKw(String raw) {
        if (raw == null) return null;
        String norm = raw.trim().toLowerCase(Locale.US);
        if (norm.isEmpty() || "--".equals(norm) || NEGATIVE_STATE_RE.matcher(norm).find()) return null;
        Matcher matcher = NUMBER_RE.matcher(norm);
        if (!matcher.find()) return null;
        try {
            double value = Double.parseDouble(matcher.group(1));
            if (!Double.isFinite(value) || value < 0 || value > 400) return null;
            return value;
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    public static Integer parseRemainingMinutes(String raw) {
        if (raw == null) return null;
        String norm = raw.trim().toLowerCase(Locale.US);
        if (norm.isEmpty() || "--".equals(norm) || NEGATIVE_STATE_RE.matcher(norm).find()) return null;

        Matcher hours = HOURS_RE.matcher(norm);
        if (hours.find()) {
            try {
                double value = Double.parseDouble(hours.group(1));
                if (Double.isFinite(value) && value > 0) return (int) Math.round(value * 60.0);
            } catch (NumberFormatException ignored) {
                // Fall through to minutes.
            }
        }
        Matcher minutes = MINUTES_RE.matcher(norm);
        if (minutes.find()) {
            try {
                double value = Double.parseDouble(minutes.group(1));
                if (Double.isFinite(value) && value > 0) return (int) Math.round(value);
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        Matcher plain = PLAIN_NUMBER_RE.matcher(norm);
        if (plain.matches()) {
            try {
                double value = Double.parseDouble(plain.group(1));
                if (Double.isFinite(value) && value > 0 && value < 65535) return (int) Math.round(value);
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return null;
    }

    private static Integer pickRemainingMinutes(
        Map<String, String> states,
        String chargeType,
        Double powerKw
    ) {
        Integer ac = parseRemainingMinutes(states.get("remaining_charge_time_ac"));
        Integer dc = parseRemainingMinutes(states.get("remaining_charge_time_dc"));
        Integer slow = parseRemainingMinutes(states.get("remaining_charge_time_120v"));

        if ("dc".equals(chargeType)) return firstNonNull(dc, ac, slow);
        if ("ac".equals(chargeType)) {
            if (ac != null) return ac;
            if (powerKw != null && powerKw > 0 && powerKw <= 2.0 && slow != null) return slow;
            return firstNonNull(dc, slow);
        }
        return firstNonNull(ac, dc, slow);
    }

    public static String formatChargingDuration(int minutes) {
        if (minutes <= 0) return "";
        int rounded = Math.round(minutes);
        int hours = rounded / 60;
        int mins = rounded % 60;
        if (hours <= 0) return mins + " min";
        if (mins == 0) return hours + " hr";
        return hours + " hr " + mins + " min";
    }

    private static String formatPower(double powerKw) {
        double rounded = Math.round(powerKw * 10.0) / 10.0;
        if (rounded == Math.rint(rounded)) {
            return ((long) rounded) + " kW";
        }
        return String.format(Locale.US, "%.1f kW", rounded);
    }

    public static String parseGear(String raw) {
        if (raw == null) return null;
        String norm = raw.trim().toLowerCase(Locale.US);
        if (norm.isEmpty() || "unknown".equals(norm) || "--".equals(norm)) return null;
        if ("p".equals(norm) || norm.matches(".*\\bpark(?:ed)?\\b.*") || norm.contains("(p)")) return "P";
        if ("r".equals(norm) || norm.matches(".*\\breverse\\b.*") || norm.contains("(r)")) return "R";
        if ("n".equals(norm) || norm.matches(".*\\bneutral\\b.*") || norm.contains("(n)")) return "N";
        if ("d".equals(norm) || norm.matches(".*\\bdrive\\b.*") || norm.contains("(d)")) return "D";
        return null;
    }

    public static Double parseSpeedKph(String raw) {
        if (raw == null) return null;
        String norm = raw.trim().toLowerCase(Locale.US);
        if (norm.isEmpty() || "unknown".equals(norm) || "--".equals(norm)) return null;
        if (norm.contains("stopped")) return 0.0;
        if (norm.contains("in motion")) return 1.0;
        Matcher kph = SPEED_KPH_RE.matcher(norm);
        if (kph.find()) {
            try {
                return Double.parseDouble(kph.group(1));
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        Matcher mph = SPEED_MPH_RE.matcher(norm);
        if (mph.find()) {
            try {
                return Double.parseDouble(mph.group(1)) * 1.609344;
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        Matcher plain = PLAIN_NUMBER_RE.matcher(norm);
        if (plain.matches()) {
            try {
                return Double.parseDouble(plain.group(1));
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return null;
    }

    public static boolean isParked(String gear, Double speedKph) {
        if (!"P".equals(gear)) return false;
        return speedKph == null || speedKph <= 1.0;
    }

    public static boolean isMoving(String gear, Double speedKph) {
        if ("R".equals(gear) || "D".equals(gear)) return true;
        return speedKph != null && speedKph >= 5.0;
    }

    public static ParkTrackerResult updateParkTracker(
        String lastGear,
        boolean pending,
        String gear,
        boolean parked
    ) {
        String nextLastGear = lastGear;
        boolean nextPending = pending;
        if (gear != null) {
            if ("P".equals(gear) && lastGear != null && !"P".equals(lastGear)) {
                nextPending = true;
            }
            nextLastGear = gear;
        }
        boolean shouldPush = parked && nextPending;
        if (shouldPush) {
            nextPending = false;
        }
        return new ParkTrackerResult(nextLastGear, nextPending, shouldPush);
    }

    public static String buildLocationJson(
        int reqId,
        double lat,
        double lon,
        double accuracyM,
        boolean hasAccuracy,
        long timestampMs
    ) {
        String body = buildLocationRestJson(lat, lon, accuracyM, hasAccuracy, timestampMs);
        if (body == null) return null;
        return "{\"op\":\"location\",\"id\":" + reqId + "," + body.substring(1);
    }

    /** HTTP / MQTT payload for /api/location and set/phone_location. */
    public static String buildLocationRestJson(
        double lat,
        double lon,
        double accuracyM,
        boolean hasAccuracy,
        long timestampMs
    ) {
        if (!Double.isFinite(lat) || !Double.isFinite(lon)) return null;
        if (lat < -90.0 || lat > 90.0 || lon < -180.0 || lon > 180.0) return null;
        long ts = timestampMs > 0 ? timestampMs : System.currentTimeMillis();
        StringBuilder sb = new StringBuilder(128);
        sb.append(String.format(Locale.US, "{\"lat\":%.6f,\"lon\":%.6f", lat, lon));
        sb.append(",\"timestamp\":").append(ts);
        if (hasAccuracy && Double.isFinite(accuracyM) && accuracyM >= 0.0) {
            sb.append(",\"accuracy\":").append(Math.round(accuracyM));
        }
        sb.append('}');
        return sb.toString();
    }

    /** Normalizes a Local Wi-Fi (LAN) base URL to http(s)://host[:port][/path]. */
    public static String normalizeLanBaseUrl(String raw) {
        if (raw == null) return "";
        String candidate = raw.trim();
        if (candidate.isEmpty()) return "";
        if (!candidate.matches("(?i)^[a-z]+://.*")) {
            candidate = "http://" + candidate;
        }
        try {
            java.net.URI uri = new java.net.URI(candidate);
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.US) : "";
            if (!"http".equals(scheme) && !"https".equals(scheme)) return "";
            String authority = uri.getRawAuthority();
            if (authority == null || authority.isEmpty()) return "";
            String path = uri.getRawPath() != null ? uri.getRawPath() : "";
            while (path.endsWith("/")) {
                path = path.substring(0, path.length() - 1);
            }
            return scheme + "://" + authority + path;
        } catch (Exception ignored) {
            return "";
        }
    }

    /** Trims slashes from an MQTT topic prefix; defaults to "cando". */
    public static String normalizeTopicPrefix(String raw) {
        String prefix = raw != null ? raw.trim() : "";
        while (prefix.startsWith("/")) prefix = prefix.substring(1);
        while (prefix.endsWith("/")) prefix = prefix.substring(0, prefix.length() - 1);
        return prefix.isEmpty() ? "cando" : prefix;
    }

    private static boolean hasMeaningfulValue(String raw) {
        if (raw == null) return false;
        String norm = raw.trim().toLowerCase(Locale.US);
        return !norm.isEmpty() && !"--".equals(norm) && !"unknown".equals(norm);
    }

    private static String firstNonEmpty(String... values) {
        if (values == null) return null;
        for (String value : values) {
            if (value != null && !value.trim().isEmpty()) {
                return value;
            }
        }
        return null;
    }

    private static String trimToEmpty(String raw) {
        return raw != null ? raw.trim() : "";
    }

    private static String join(List<String> parts, String sep) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.size(); i++) {
            if (i > 0) sb.append(sep);
            sb.append(parts.get(i));
        }
        return sb.toString();
    }

    @SafeVarargs
    private static <T> T firstNonNull(T... values) {
        if (values == null) return null;
        for (T value : values) {
            if (value != null) return value;
        }
        return null;
    }
}
