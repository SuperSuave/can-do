package io.cando.companion;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * SharedPreferences config for background monitoring features (park-time phone location
 * and charging notifications). Written from JS through PaakBackgroundPlugin.configure()
 * before the app goes to the background.
 */
public final class BackgroundMonitorStore {
    private static final String PREFS_NAME = "can_do_bg_monitor_prefs";
    private static final String KEY_FIND_MY_CAR = "find_my_car_enabled";
    private static final String KEY_CHARGING_STATUS = "charging_status_enabled";
    private static final String KEY_CHARGING_NOTIFY = "charging_notify_complete";
    private static final String KEY_VEHICLE_TITLE = "vehicle_title";
    private static final String KEY_UNIT_SYSTEM = "unit_system";
    private static final String KEY_CHARGING_ACTIVE = "charging_active";

    private BackgroundMonitorStore() {
    }

    public static void saveConfig(
        Context context,
        boolean findMyCarEnabled,
        boolean chargingStatusEnabled,
        boolean chargingNotifyComplete,
        boolean chargingActive,
        String vehicleTitle,
        String unitSystem
    ) {
        String title = vehicleTitle != null ? vehicleTitle.trim() : "";
        String units = "metric".equalsIgnoreCase(unitSystem) ? "metric" : "imperial";
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_FIND_MY_CAR, findMyCarEnabled)
            .putBoolean(KEY_CHARGING_STATUS, chargingStatusEnabled)
            .putBoolean(KEY_CHARGING_NOTIFY, chargingNotifyComplete)
            .putBoolean(KEY_CHARGING_ACTIVE, chargingActive)
            .putString(KEY_VEHICLE_TITLE, title)
            .putString(KEY_UNIT_SYSTEM, units)
            .apply();
    }

    public static void setChargingActive(Context context, boolean active) {
        prefs(context).edit().putBoolean(KEY_CHARGING_ACTIVE, active).apply();
    }

    public static boolean wasChargingActive(Context context) {
        return prefs(context).getBoolean(KEY_CHARGING_ACTIVE, false);
    }

    public static boolean isFindMyCarEnabled(Context context) {
        return prefs(context).getBoolean(KEY_FIND_MY_CAR, false);
    }

    public static boolean isChargingStatusEnabled(Context context) {
        return prefs(context).getBoolean(KEY_CHARGING_STATUS, false);
    }

    public static boolean isChargingNotifyComplete(Context context) {
        return prefs(context).getBoolean(KEY_CHARGING_NOTIFY, false);
    }

    public static boolean needsMonitoring(Context context) {
        return isFindMyCarEnabled(context)
            || isChargingStatusEnabled(context)
            || isChargingNotifyComplete(context);
    }

    public static String getVehicleTitle(Context context) {
        String title = prefs(context).getString(KEY_VEHICLE_TITLE, "");
        return title != null ? title : "";
    }

    public static String getUnitSystem(Context context) {
        return prefs(context).getString(KEY_UNIT_SYSTEM, "imperial");
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }
}
