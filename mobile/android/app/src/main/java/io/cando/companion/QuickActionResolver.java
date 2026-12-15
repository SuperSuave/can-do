package io.cando.companion;

import java.util.Locale;

/**
 * Pure-Java quick action resolver & payload builder for Android Quick Settings tiles
 * and Home Screen widgets (no Android framework dependencies so it is directly JVM-testable).
 */
public final class QuickActionResolver {
    public static final String ACTION_LOCK = "lock";
    public static final String ACTION_UNLOCK = "unlock";
    public static final String ACTION_TOGGLE_LOCK = "toggle_lock";
    public static final String ACTION_CLIMATE_START = "climate_start";
    public static final String ACTION_CLIMATE_STOP = "climate_stop";
    public static final String ACTION_TOGGLE_CLIMATE = "toggle_climate";
    public static final String ACTION_PRECON_START = "precon_start";
    public static final String ACTION_PRECON_STOP = "precon_stop";
    public static final String ACTION_TOGGLE_PRECON = "toggle_precon";
    public static final String ACTION_COMFORT_WARMERS = "comfort_warmers";
    public static final String ACTION_SYNC_STATE = "sync_state";

    public static final String DOOR_LOCKED = "locked";
    public static final String DOOR_UNLOCKED = "unlocked";
    public static final String DOOR_UNKNOWN = "unknown";

    public static final String ENTITY_DOOR_LOCKS = "door_locks";
    public static final String ENTITY_REMOTE_CLIMATE_CMD = "remote_climate_tmu";
    public static final String ENTITY_REMOTE_CLIMATE_STATE = "remote_climate_state";
    public static final String ENTITY_PRECON_CMD = "battery_preconditioning";
    public static final String ENTITY_PRECON_STATE = "battery_preconditioning_state";
    public static final String ENTITY_SOC_PRIMARY = "bms_display_soc";
    public static final String ENTITY_SOC_FALLBACK = "cond_hv_battery_soc";
    public static final String ENTITY_VBAT_STATE = "cond_aux_12v_battery";
    public static final String ENTITY_BMS_POWER_KW = "bms_hv_power_kw";
    public static final String ENTITY_BMS_TEMP_MIN = "bms_temp_min_c";
    public static final String ENTITY_BMS_TEMP_MAX = "bms_temp_max_c";
    public static final String ENTITY_COMFORT_PROFILE = "comfort_profile_seats_wheel";

    private QuickActionResolver() {
    }

    public static final class ResolvedCommand {
        public final String entity;
        public final String command;
        public final String resolvedAction;
        public final String pendingLabel;
        public final String successLabel;
        public final boolean isStateSync;

        public ResolvedCommand(
            String entity,
            String command,
            String resolvedAction,
            String pendingLabel,
            String successLabel,
            boolean isStateSync
        ) {
            this.entity = entity;
            this.command = command;
            this.resolvedAction = resolvedAction;
            this.pendingLabel = pendingLabel;
            this.successLabel = successLabel;
            this.isStateSync = isStateSync;
        }
    }

    public static boolean isUnlockAction(String actionId, String doorLockState) {
        if (ACTION_UNLOCK.equals(actionId)) {
            return true;
        }
        return ACTION_TOGGLE_LOCK.equals(actionId) && DOOR_LOCKED.equals(doorLockState);
    }

    public static double clampTempC(double tempC) {
        if (Double.isNaN(tempC) || Double.isInfinite(tempC)) {
            return 22.0;
        }
        double rounded = Math.round(tempC * 2.0) / 2.0;
        return Math.max(14.0, Math.min(32.0, rounded));
    }

    public static int sanitizeDurationMin(int durationMin) {
        if (durationMin == 10 || durationMin == 15 || durationMin == 20 || durationMin == 30) {
            return durationMin;
        }
        return 15;
    }

    public static String buildClimateStartPayload(
        double tempC,
        boolean frontDefrost,
        boolean rearDefrost,
        boolean steeringHeat,
        int durationMin
    ) {
        double cleanTemp = clampTempC(tempC);
        int durationSec = sanitizeDurationMin(durationMin) * 60;
        String tempStr = (cleanTemp == Math.floor(cleanTemp))
            ? String.format(Locale.US, "%.0f", cleanTemp)
            : String.format(Locale.US, "%.1f", cleanTemp);
        return "{\"action\":\"start\",\"temp\":" + tempStr
            + ",\"defrost\":" + frontDefrost
            + ",\"rear_defrost\":" + rearDefrost
            + ",\"steering_heat\":" + steeringHeat
            + ",\"duration\":" + durationSec + "}";
    }

    public static ResolvedCommand resolve(
        String actionId,
        String doorLockState,
        boolean climateActive,
        boolean preconActive,
        double tempC,
        boolean frontDefrost,
        boolean rearDefrost,
        boolean steeringHeat,
        int durationMin
    ) {
        return resolve(
            actionId,
            doorLockState,
            climateActive,
            preconActive,
            false,
            tempC,
            frontDefrost,
            rearDefrost,
            steeringHeat,
            durationMin
        );
    }

    public static ResolvedCommand resolve(
        String actionId,
        String doorLockState,
        boolean climateActive,
        boolean preconActive,
        boolean comfortActive,
        double tempC,
        boolean frontDefrost,
        boolean rearDefrost,
        boolean steeringHeat,
        int durationMin
    ) {
        if (actionId == null) {
            return null;
        }
        switch (actionId) {
            case ACTION_SYNC_STATE:
                return new ResolvedCommand("", "", ACTION_SYNC_STATE, "Refreshing…", "Status updated", true);
            case ACTION_LOCK:
                return new ResolvedCommand(ENTITY_DOOR_LOCKS, "lock", ACTION_LOCK, "Locking…", "Doors Locked", false);
            case ACTION_UNLOCK:
                return new ResolvedCommand(ENTITY_DOOR_LOCKS, "unlock", ACTION_UNLOCK, "Unlocking…", "Doors Unlocked", false);
            case ACTION_TOGGLE_LOCK:
                if (DOOR_LOCKED.equals(doorLockState)) {
                    return new ResolvedCommand(ENTITY_DOOR_LOCKS, "unlock", ACTION_UNLOCK, "Unlocking…", "Doors Unlocked", false);
                }
                return new ResolvedCommand(ENTITY_DOOR_LOCKS, "lock", ACTION_LOCK, "Locking…", "Doors Locked", false);
            case ACTION_CLIMATE_START:
                return new ResolvedCommand(
                    ENTITY_REMOTE_CLIMATE_CMD,
                    buildClimateStartPayload(tempC, frontDefrost, rearDefrost, steeringHeat, durationMin),
                    ACTION_CLIMATE_START,
                    "Starting Climate…",
                    "Climate Started",
                    false
                );
            case ACTION_CLIMATE_STOP:
                return new ResolvedCommand(
                    ENTITY_REMOTE_CLIMATE_CMD,
                    "{\"action\":\"stop\"}",
                    ACTION_CLIMATE_STOP,
                    "Stopping Climate…",
                    "Climate Off",
                    false
                );
            case ACTION_TOGGLE_CLIMATE:
                if (climateActive) {
                    return new ResolvedCommand(
                        ENTITY_REMOTE_CLIMATE_CMD,
                        "{\"action\":\"stop\"}",
                        ACTION_CLIMATE_STOP,
                        "Stopping Climate…",
                        "Climate Off",
                        false
                    );
                }
                return new ResolvedCommand(
                    ENTITY_REMOTE_CLIMATE_CMD,
                    buildClimateStartPayload(tempC, frontDefrost, rearDefrost, steeringHeat, durationMin),
                    ACTION_CLIMATE_START,
                    "Starting Climate…",
                    "Climate Started",
                    false
                );
            case ACTION_PRECON_START:
                return new ResolvedCommand(
                    ENTITY_PRECON_CMD,
                    "{\"mode\":\"persistent\",\"action\":\"start\"}",
                    ACTION_PRECON_START,
                    "Starting Precon…",
                    "Preconditioning On",
                    false
                );
            case ACTION_PRECON_STOP:
                return new ResolvedCommand(
                    ENTITY_PRECON_CMD,
                    "{\"mode\":\"cancel\",\"action\":\"stop\"}",
                    ACTION_PRECON_STOP,
                    "Stopping Precon…",
                    "Preconditioning Off",
                    false
                );
            case ACTION_TOGGLE_PRECON:
                if (preconActive) {
                    return new ResolvedCommand(
                        ENTITY_PRECON_CMD,
                        "{\"mode\":\"cancel\",\"action\":\"stop\"}",
                        ACTION_PRECON_STOP,
                        "Stopping Precon…",
                        "Preconditioning Off",
                        false
                    );
                }
                return new ResolvedCommand(
                    ENTITY_PRECON_CMD,
                    "{\"mode\":\"persistent\",\"action\":\"start\"}",
                    ACTION_PRECON_START,
                    "Starting Precon…",
                    "Preconditioning On",
                    false
                );
            case ACTION_COMFORT_WARMERS:
                if (comfortActive) {
                    return new ResolvedCommand(
                        ENTITY_COMFORT_PROFILE,
                        "All Warmers Off",
                        "comfort_off",
                        "Turning Warmers Off…",
                        "Warmers Off",
                        false
                    );
                }
                return new ResolvedCommand(
                    ENTITY_COMFORT_PROFILE,
                    "Driver Seat Level 2 + Heated Wheel On",
                    "comfort_on",
                    "Activating Seat & Wheel…",
                    "Driver Warmers On",
                    false
                );
            default:
                return null;
        }
    }

    public static String buildCmdJson(int reqId, String entity, String command) {
        return "{\"op\":\"cmd\",\"id\":" + reqId
            + ",\"entity\":\"" + escapeJson(entity)
            + "\",\"command\":\"" + escapeJson(command) + "\"}";
    }

    public static String buildStateSyncJson(int reqId) {
        return "{\"op\":\"state_sync\",\"id\":" + reqId
            + ",\"entities\":[\""
            + ENTITY_DOOR_LOCKS + "\",\""
            + ENTITY_REMOTE_CLIMATE_STATE + "\",\""
            + ENTITY_PRECON_STATE + "\",\""
            + ENTITY_PRECON_CMD + "\",\""
            + ENTITY_SOC_PRIMARY + "\",\""
            + ENTITY_SOC_FALLBACK + "\",\""
            + ENTITY_VBAT_STATE + "\",\""
            + ENTITY_BMS_POWER_KW + "\",\""
            + ENTITY_BMS_TEMP_MIN + "\",\""
            + ENTITY_BMS_TEMP_MAX + "\"]}";
    }

    public static String parseDoorLockState(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return null;
        }
        String lower = raw.toLowerCase(Locale.US);
        if (lower.contains("unlock")) {
            return DOOR_UNLOCKED;
        }
        if (lower.contains("lock")) {
            return DOOR_LOCKED;
        }
        return null;
    }

    public static boolean parseClimateActive(String raw) {
        if (raw == null) {
            return false;
        }
        String lower = raw.trim().toLowerCase(Locale.US);
        if (lower.isEmpty() || lower.contains("off") || lower.contains("inactive")
            || "false".equals(lower) || "0".equals(lower)) {
            return false;
        }
        return lower.contains("active") || lower.contains("on") || lower.contains("running")
            || "true".equals(lower) || "1".equals(lower);
    }

    public static boolean parsePreconActive(String stateRaw, String modeRaw) {
        if (stateRaw != null && !stateRaw.trim().isEmpty()) {
            String lower = stateRaw.trim().toLowerCase(Locale.US);
            if (lower.contains("active") || lower.contains("heating")
                || lower.contains("starting") || lower.contains("handshake")) {
                return true;
            }
            if (lower.contains("off") || lower.contains("idle") || lower.contains("cancel")) {
                return false;
            }
        }
        if (modeRaw != null && !modeRaw.trim().isEmpty()) {
            String lower = modeRaw.trim().toLowerCase(Locale.US);
            if (lower.contains("cancel") || lower.contains("off")) {
                return false;
            }
            return lower.contains("persistent") || lower.contains("continuous")
                || lower.contains("single") || lower.contains("once");
        }
        return false;
    }

    public static String parseSocPercentText(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return null;
        }
        StringBuilder num = new StringBuilder();
        boolean seenDot = false;
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c >= '0' && c <= '9') {
                num.append(c);
            } else if (c == '.' && !seenDot && num.length() > 0) {
                num.append(c);
                seenDot = true;
            } else if (num.length() > 0) {
                break;
            }
        }
        if (num.length() == 0) {
            return null;
        }
        try {
            double val = Double.parseDouble(num.toString());
            int pct = (int) Math.max(0, Math.min(100, Math.round(val)));
            return pct + "%";
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    public static String formatTempLabel(double tempC, String unitSystem) {
        double cleanC = clampTempC(tempC);
        if ("metric".equalsIgnoreCase(unitSystem)) {
            if (cleanC == Math.floor(cleanC)) {
                return String.format(Locale.US, "%.0f°C", cleanC);
            }
            return String.format(Locale.US, "%.1f°C", cleanC);
        }
        long tempF = Math.round((cleanC * 9.0) / 5.0 + 32.0);
        return tempF + "°F";
    }

    private static String escapeJson(String input) {
        if (input == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder(input.length() + 16);
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                default:
                    sb.append(c);
            }
        }
        return sb.toString();
    }
}
