package io.cando.companion;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/**
 * Persistent SharedPreferences store for Android Quick Settings tiles & Home Screen widgets.
 * Credentials are read from PaakBackgroundService's shared preference file so pairing once
 * powers both Background PaaK and Quick Access.
 */
public final class QuickAccessStore {
    private static final String PREFS_NAME = "can_do_quick_access_prefs";

    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_BLE_DEVICE_ID = "ble_device_id";
    private static final String KEY_VEHICLE_TITLE = "vehicle_title";
    private static final String KEY_SOC_TEXT = "soc_text";
    private static final String KEY_VBAT_VOLTS = "vbat_volts";
    private static final String KEY_DOOR_LOCK_STATE = "door_lock_state";
    private static final String KEY_CLIMATE_ACTIVE = "climate_active";
    private static final String KEY_PRECON_ACTIVE = "precon_active";
    private static final String KEY_UNIT_SYSTEM = "unit_system";
    private static final String KEY_CLIMATE_TEMP_C = "climate_temp_c";
    private static final String KEY_CLIMATE_FRONT_DEFROST = "climate_front_defrost";
    private static final String KEY_CLIMATE_REAR_DEFROST = "climate_rear_defrost";
    private static final String KEY_CLIMATE_STEERING_HEAT = "climate_steering_heat";
    private static final String KEY_CLIMATE_DURATION_MIN = "climate_duration_min";
    private static final String KEY_UPDATED_AT_MS = "updated_at_ms";
    private static final String KEY_STATUS_MSG = "status_msg";
    private static final String KEY_STATUS_MSG_AT_MS = "status_msg_at_ms";
    private static final String KEY_BUSY = "busy";
    private static final String KEY_HV_POWER_TEXT = "hv_power_text";
    private static final String KEY_BATT_TEMP_TEXT = "batt_temp_text";
    private static final String KEY_COMFORT_ACTIVE = "comfort_active";

    private QuickAccessStore() {
    }

    public static final class Credentials {
        public final String deviceId;
        public final String bleDeviceId;
        public final String deviceName;
        public final String phoneId;
        public final String keyHex;

        public Credentials(String deviceId, String bleDeviceId, String deviceName, String phoneId, String keyHex) {
            this.deviceId = deviceId;
            this.bleDeviceId = bleDeviceId;
            this.deviceName = deviceName;
            this.phoneId = phoneId;
            this.keyHex = keyHex;
        }

        public boolean isValid() {
            return bleDeviceId != null && !bleDeviceId.isEmpty()
                && phoneId != null && !phoneId.isEmpty()
                && keyHex != null && keyHex.length() == 64;
        }
    }

    public static final class Snapshot {
        public final String deviceId;
        public final String bleDeviceId;
        public final String vehicleTitle;
        public final String socText;
        public final float vbatVolts;
        public final String doorLockState;
        public final boolean climateActive;
        public final boolean preconActive;
        public final String unitSystem;
        public final double climateTempC;
        public final boolean climateFrontDefrost;
        public final boolean climateRearDefrost;
        public final boolean climateSteeringHeat;
        public final int climateDurationMin;
        public final long updatedAtMs;
        public final String statusMsg;
        public final long statusMsgAtMs;
        public final boolean busy;
        public final String hvPowerText;
        public final String battTempText;
        public final boolean comfortActive;

        public Snapshot(
            String deviceId,
            String bleDeviceId,
            String vehicleTitle,
            String socText,
            float vbatVolts,
            String doorLockState,
            boolean climateActive,
            boolean preconActive,
            String unitSystem,
            double climateTempC,
            boolean climateFrontDefrost,
            boolean climateRearDefrost,
            boolean climateSteeringHeat,
            int climateDurationMin,
            long updatedAtMs,
            String statusMsg,
            long statusMsgAtMs,
            boolean busy,
            String hvPowerText,
            String battTempText,
            boolean comfortActive
        ) {
            this.deviceId = deviceId;
            this.bleDeviceId = bleDeviceId;
            this.vehicleTitle = vehicleTitle;
            this.socText = socText;
            this.vbatVolts = vbatVolts;
            this.doorLockState = doorLockState;
            this.climateActive = climateActive;
            this.preconActive = preconActive;
            this.unitSystem = unitSystem;
            this.climateTempC = climateTempC;
            this.climateFrontDefrost = climateFrontDefrost;
            this.climateRearDefrost = climateRearDefrost;
            this.climateSteeringHeat = climateSteeringHeat;
            this.climateDurationMin = climateDurationMin;
            this.updatedAtMs = updatedAtMs;
            this.statusMsg = statusMsg;
            this.statusMsgAtMs = statusMsgAtMs;
            this.busy = busy;
            this.hvPowerText = hvPowerText;
            this.battTempText = battTempText;
            this.comfortActive = comfortActive;
        }
    }

    public static Credentials loadCredentials(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(
            PaakBackgroundService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        String deviceId = prefs.getString(PaakBackgroundService.KEY_DEVICE_ID, "");
        String bleDeviceId = prefs.getString(PaakBackgroundService.KEY_BLE_DEVICE_ID, "");
        String deviceName = prefs.getString(PaakBackgroundService.KEY_DEVICE_NAME, "CAN Do");
        String phoneId = prefs.getString(PaakBackgroundService.KEY_PHONE_ID, "");
        String keyHex = prefs.getString(PaakBackgroundService.KEY_SECRET_HEX, "");
        return new Credentials(
            deviceId != null ? deviceId : "",
            bleDeviceId != null ? bleDeviceId : "",
            (deviceName != null && !deviceName.trim().isEmpty()) ? deviceName : "CAN Do",
            phoneId != null ? phoneId : "",
            keyHex != null ? keyHex : ""
        );
    }

    public static boolean hasCredentials(Context context) {
        return loadCredentials(context).isValid();
    }

    public static void saveSnapshot(
        Context context,
        String deviceId,
        String bleDeviceId,
        String vehicleTitle,
        String socText,
        float vbatVolts,
        String doorLockState,
        boolean climateActive,
        boolean preconActive,
        String unitSystem,
        double climateTempC,
        boolean climateFrontDefrost,
        boolean climateRearDefrost,
        boolean climateSteeringHeat,
        int climateDurationMin,
        long updatedAtMs
    ) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(KEY_DEVICE_ID, deviceId != null ? deviceId : "")
            .putString(KEY_BLE_DEVICE_ID, bleDeviceId != null ? bleDeviceId : "")
            .putString(KEY_VEHICLE_TITLE, (vehicleTitle != null && !vehicleTitle.trim().isEmpty()) ? vehicleTitle : "CAN Do")
            .putString(KEY_SOC_TEXT, (socText != null && !socText.trim().isEmpty()) ? socText : "--%")
            .putFloat(KEY_VBAT_VOLTS, vbatVolts)
            .putString(KEY_DOOR_LOCK_STATE, doorLockState != null ? doorLockState : QuickActionResolver.DOOR_UNKNOWN)
            .putBoolean(KEY_CLIMATE_ACTIVE, climateActive)
            .putBoolean(KEY_PRECON_ACTIVE, preconActive)
            .putString(KEY_UNIT_SYSTEM, "metric".equalsIgnoreCase(unitSystem) ? "metric" : "imperial")
            .putFloat(KEY_CLIMATE_TEMP_C, (float) QuickActionResolver.clampTempC(climateTempC))
            .putBoolean(KEY_CLIMATE_FRONT_DEFROST, climateFrontDefrost)
            .putBoolean(KEY_CLIMATE_REAR_DEFROST, climateRearDefrost)
            .putBoolean(KEY_CLIMATE_STEERING_HEAT, climateSteeringHeat)
            .putInt(KEY_CLIMATE_DURATION_MIN, QuickActionResolver.sanitizeDurationMin(climateDurationMin))
            .putLong(KEY_UPDATED_AT_MS, updatedAtMs > 0 ? updatedAtMs : System.currentTimeMillis())
            .apply();
    }

    public static Snapshot loadSnapshot(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return new Snapshot(
            prefs.getString(KEY_DEVICE_ID, ""),
            prefs.getString(KEY_BLE_DEVICE_ID, ""),
            prefs.getString(KEY_VEHICLE_TITLE, "CAN Do"),
            prefs.getString(KEY_SOC_TEXT, "--%"),
            prefs.getFloat(KEY_VBAT_VOLTS, 0f),
            prefs.getString(KEY_DOOR_LOCK_STATE, QuickActionResolver.DOOR_UNKNOWN),
            prefs.getBoolean(KEY_CLIMATE_ACTIVE, false),
            prefs.getBoolean(KEY_PRECON_ACTIVE, false),
            prefs.getString(KEY_UNIT_SYSTEM, "imperial"),
            prefs.getFloat(KEY_CLIMATE_TEMP_C, 22.0f),
            prefs.getBoolean(KEY_CLIMATE_FRONT_DEFROST, false),
            prefs.getBoolean(KEY_CLIMATE_REAR_DEFROST, false),
            prefs.getBoolean(KEY_CLIMATE_STEERING_HEAT, false),
            prefs.getInt(KEY_CLIMATE_DURATION_MIN, 15),
            prefs.getLong(KEY_UPDATED_AT_MS, 0L),
            prefs.getString(KEY_STATUS_MSG, ""),
            prefs.getLong(KEY_STATUS_MSG_AT_MS, 0L),
            prefs.getBoolean(KEY_BUSY, false),
            prefs.getString(KEY_HV_POWER_TEXT, "-- kW"),
            prefs.getString(KEY_BATT_TEMP_TEXT, "--°C"),
            prefs.getBoolean(KEY_COMFORT_ACTIVE, false)
        );
    }

    public static SharedPreferences getPrefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveBmsTelemetry(Context context, String hvPowerText, String battTempText) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = prefs.edit();
        if (hvPowerText != null && !hvPowerText.trim().isEmpty()) {
            ed.putString(KEY_HV_POWER_TEXT, hvPowerText.trim());
        }
        if (battTempText != null && !battTempText.trim().isEmpty()) {
            ed.putString(KEY_BATT_TEMP_TEXT, battTempText.trim());
        }
        ed.putLong(KEY_UPDATED_AT_MS, System.currentTimeMillis()).apply();
    }

    public static void setTransientStatus(Context context, String message, boolean busy) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(KEY_STATUS_MSG, message != null ? message : "")
            .putLong(KEY_STATUS_MSG_AT_MS, System.currentTimeMillis())
            .putBoolean(KEY_BUSY, busy)
            .apply();
    }

    public static void applyOptimisticAction(Context context, String resolvedAction) {
        if (resolvedAction == null) {
            return;
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = prefs.edit();
        switch (resolvedAction) {
            case QuickActionResolver.ACTION_LOCK:
                ed.putString(KEY_DOOR_LOCK_STATE, QuickActionResolver.DOOR_LOCKED);
                break;
            case QuickActionResolver.ACTION_UNLOCK:
                ed.putString(KEY_DOOR_LOCK_STATE, QuickActionResolver.DOOR_UNLOCKED);
                break;
            case QuickActionResolver.ACTION_CLIMATE_START:
                ed.putBoolean(KEY_CLIMATE_ACTIVE, true);
                break;
            case QuickActionResolver.ACTION_CLIMATE_STOP:
                ed.putBoolean(KEY_CLIMATE_ACTIVE, false);
                break;
            case QuickActionResolver.ACTION_PRECON_START:
                ed.putBoolean(KEY_PRECON_ACTIVE, true);
                break;
            case QuickActionResolver.ACTION_PRECON_STOP:
                ed.putBoolean(KEY_PRECON_ACTIVE, false);
                break;
            case "comfort_on":
                ed.putBoolean(KEY_COMFORT_ACTIVE, true);
                break;
            case "comfort_off":
                ed.putBoolean(KEY_COMFORT_ACTIVE, false);
                break;
            default:
                break;
        }
        ed.putLong(KEY_UPDATED_AT_MS, System.currentTimeMillis()).apply();
    }

    public static void applyEntityStates(Context context, JSONObject states) {
        if (states == null) {
            return;
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = prefs.edit();

        String lockRaw = states.optString(QuickActionResolver.ENTITY_DOOR_LOCKS, "");
        String lockState = QuickActionResolver.parseDoorLockState(lockRaw);
        if (lockState != null) {
            ed.putString(KEY_DOOR_LOCK_STATE, lockState);
        }

        if (states.has(QuickActionResolver.ENTITY_REMOTE_CLIMATE_STATE)) {
            ed.putBoolean(
                KEY_CLIMATE_ACTIVE,
                QuickActionResolver.parseClimateActive(
                    states.optString(QuickActionResolver.ENTITY_REMOTE_CLIMATE_STATE, "")
                )
            );
        }

        if (states.has(QuickActionResolver.ENTITY_PRECON_STATE) || states.has(QuickActionResolver.ENTITY_PRECON_CMD)) {
            ed.putBoolean(
                KEY_PRECON_ACTIVE,
                QuickActionResolver.parsePreconActive(
                    states.optString(QuickActionResolver.ENTITY_PRECON_STATE, ""),
                    states.optString(QuickActionResolver.ENTITY_PRECON_CMD, "")
                )
            );
        }

        String socText = QuickActionResolver.parseSocPercentText(
            states.optString(QuickActionResolver.ENTITY_SOC_PRIMARY, "")
        );
        if (socText == null) {
            socText = QuickActionResolver.parseSocPercentText(
                states.optString(QuickActionResolver.ENTITY_SOC_FALLBACK, "")
            );
        }
        if (socText != null) {
            ed.putString(KEY_SOC_TEXT, socText);
        }

        String pwr = states.optString(QuickActionResolver.ENTITY_BMS_POWER_KW, "").trim();
        if (!pwr.isEmpty()) {
            ed.putString(KEY_HV_POWER_TEXT, pwr);
        }

        String tMin = states.optString(QuickActionResolver.ENTITY_BMS_TEMP_MIN, "").trim();
        String tMax = states.optString(QuickActionResolver.ENTITY_BMS_TEMP_MAX, "").trim();
        if (!tMin.isEmpty() && !tMax.isEmpty()) {
            ed.putString(KEY_BATT_TEMP_TEXT, tMin + "–" + tMax + "°C");
        } else if (!tMax.isEmpty()) {
            ed.putString(KEY_BATT_TEMP_TEXT, tMax + "°C");
        }

        ed.putLong(KEY_UPDATED_AT_MS, System.currentTimeMillis()).apply();
    }
}
