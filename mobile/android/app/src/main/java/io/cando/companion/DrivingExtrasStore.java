package io.cando.companion;

import android.content.Context;
import android.content.SharedPreferences;

public final class DrivingExtrasStore {
    private static final String PREFS_NAME = "can_do_driving_extras_prefs";
    private static final String KEY_NAV_ENABLED = "nav_enabled";
    private static final String KEY_MEDIA_ENABLED = "media_enabled";
    private static final String KEY_ALERT_ENABLED = "alert_enabled";
    private static final String KEY_NAV_COUNT = "nav_count";
    private static final String KEY_MEDIA_COUNT = "media_count";
    private static final String KEY_ABRP_ENABLED = "abrp_enabled";
    private static final String KEY_ABRP_INTERVAL_SEC = "abrp_interval_sec";
    private static final String KEY_ABRP_TOKEN = "abrp_token";
    private static final String KEY_ABRP_API_KEY = "abrp_api_key";

    private DrivingExtrasStore() {
    }

    public static void saveConfig(
        Context context,
        boolean navEnabled,
        boolean mediaEnabled,
        boolean alertEnabled,
        boolean abrpEnabled,
        int abrpIntervalSec,
        String abrpToken,
        String abrpApiKey
    ) {
        int clampedInterval = Math.max(5, Math.min(60, abrpIntervalSec));
        SharedPreferences.Editor ed = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_NAV_ENABLED, navEnabled)
            .putBoolean(KEY_MEDIA_ENABLED, mediaEnabled)
            .putBoolean(KEY_ALERT_ENABLED, alertEnabled)
            .putBoolean(KEY_ABRP_ENABLED, abrpEnabled)
            .putInt(KEY_ABRP_INTERVAL_SEC, clampedInterval);
        if (abrpToken != null) {
            ed.putString(KEY_ABRP_TOKEN, abrpToken.trim());
        }
        if (abrpApiKey != null) {
            ed.putString(KEY_ABRP_API_KEY, abrpApiKey.trim());
        }
        ed.apply();
    }

    public static boolean isNavEnabled(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_NAV_ENABLED, false);
    }

    public static boolean isMediaEnabled(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_MEDIA_ENABLED, false);
    }

    public static boolean isAlertEnabled(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_ALERT_ENABLED, false);
    }

    public static void incrementNavCount(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putInt(KEY_NAV_COUNT, prefs.getInt(KEY_NAV_COUNT, 0) + 1).apply();
    }

    public static void incrementMediaCount(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putInt(KEY_MEDIA_COUNT, prefs.getInt(KEY_MEDIA_COUNT, 0) + 1).apply();
    }

    public static int getNavCount(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getInt(KEY_NAV_COUNT, 0);
    }

    public static int getMediaCount(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getInt(KEY_MEDIA_COUNT, 0);
    }

    public static boolean isAbrpReady(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ABRP_ENABLED, false)) {
            return false;
        }
        String tok = prefs.getString(KEY_ABRP_TOKEN, "");
        return tok != null && !tok.trim().isEmpty();
    }

    public static long getAbrpIntervalMs(Context context) {
        int sec = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getInt(KEY_ABRP_INTERVAL_SEC, 5);
        return Math.max(5, Math.min(60, sec)) * 1000L;
    }

    public static String getAbrpToken(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_ABRP_TOKEN, "");
    }

    public static String getAbrpApiKey(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_ABRP_API_KEY, "");
    }
}
