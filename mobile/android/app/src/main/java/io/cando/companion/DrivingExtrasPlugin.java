package io.cando.companion;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import android.util.Log;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.lang.ref.WeakReference;

@CapacitorPlugin(name = "DrivingExtras")
public class DrivingExtrasPlugin extends Plugin {
    private static final String TAG = "DrivingExtrasPlugin";
    private static volatile WeakReference<DrivingExtrasPlugin> sActivePlugin = new WeakReference<>(null);

    @Override
    public void load() {
        super.load();
        sActivePlugin = new WeakReference<>(this);
    }

    @Override
    protected void handleOnDestroy() {
        sActivePlugin.clear();
        super.handleOnDestroy();
    }

    /**
     * Routes a raw BLE CMD JSON payload (op="nav" or op="notify") over whichever BLE link
     * is currently connected: foreground Capacitor JS client first, else PaakBackgroundService.
     */
    public static boolean forwardToActiveBle(String rawJson, int reqId) {
        DrivingExtrasPlugin plugin = sActivePlugin.get();
        if (plugin != null && QuickAccessPlugin.isForegroundBleConnected()) {
            Bridge bridge = plugin.getBridge();
            if (bridge == null) {
                return PaakBackgroundService.executeOnActiveGatt(rawJson, reqId, false, null);
            }
            JSObject payload = new JSObject();
            payload.put("rawJson", rawJson);
            payload.put("reqId", reqId);
            bridge.execute(() -> {
                if (QuickAccessPlugin.isForegroundBleConnected()) {
                    try {
                        plugin.notifyListeners("bleForwardRaw", payload);
                    } catch (RuntimeException e) {
                        Log.w(TAG, "Failed to forward BLE payload to foreground listeners", e);
                    }
                }
            });
            return true;
        }
        return PaakBackgroundService.executeOnActiveGatt(rawJson, reqId, false, null);
    }

    @PluginMethod
    public void configure(PluginCall call) {
        boolean navEnabled = Boolean.TRUE.equals(call.getBoolean("navForwardingEnabled", false));
        boolean mediaEnabled = Boolean.TRUE.equals(call.getBoolean("mediaPopupEnabled", false));
        boolean alertEnabled = Boolean.TRUE.equals(call.getBoolean("alertPopupEnabled", false));
        boolean abrpEnabled = Boolean.TRUE.equals(call.getBoolean("abrpEnabled", false));
        Integer abrpIntervalSec = call.getInt("abrpIntervalSec", 5);
        boolean abrpIncludeGps = Boolean.TRUE.equals(call.getBoolean("abrpIncludeGps", true));
        String abrpToken = call.getString("abrpUserToken", null);
        String abrpApiKey = call.getString("abrpApiKey", null);
        DrivingExtrasStore.saveConfig(
            getContext(),
            navEnabled,
            mediaEnabled,
            alertEnabled,
            abrpEnabled,
            abrpIntervalSec != null ? abrpIntervalSec : 5,
            abrpIncludeGps,
            abrpToken,
            abrpApiKey
        );
        PaakBackgroundService.notifyDrivingConfigChanged();

        JSObject ret = new JSObject();
        ret.put("configured", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("supported", true);
        ret.put("platform", "android");
        ret.put("notificationAccessGranted", isNotificationListenerEnabled(ctx));
        ret.put("androidAutoSupported", true);
        ret.put("navForwardedCount", DrivingExtrasStore.getNavCount(ctx));
        ret.put("mediaForwardedCount", DrivingExtrasStore.getMediaCount(ctx));
        ret.put("navDebugLogCount", NavDebugLogger.getEntryCount(ctx));
        ret.put("abrpBgSentCount", DrivingExtrasStore.getAbrpSentCount(ctx));
        ret.put("abrpBgLastSentAtMs", DrivingExtrasStore.getAbrpLastSentMs(ctx));
        ret.put("abrpBgLastError", DrivingExtrasStore.getAbrpLastError(ctx));
        ret.put("abrpHasBundledApiKey", DrivingExtrasStore.hasBundledAbrpApiKey());
        call.resolve(ret);
    }

    @PluginMethod
    public void getNavDebugLog(PluginCall call) {
        Context ctx = getContext();
        String log = NavDebugLogger.getLogText(ctx);
        JSObject ret = new JSObject();
        ret.put("log", log);
        ret.put("count", NavDebugLogger.getEntryCount(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void copyNavDebugLog(PluginCall call) {
        Context ctx = getContext();
        String log = NavDebugLogger.getLogText(ctx);
        int count = NavDebugLogger.getEntryCount(ctx);
        boolean copied = false;
        if (log != null && !log.isEmpty()) {
            try {
                ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("CAN Do Nav Debug Log", log));
                    copied = true;
                }
            } catch (Exception ignored) {
                copied = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("copied", copied);
        ret.put("count", count);
        ret.put("chars", log != null ? log.length() : 0);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearNavDebugLog(PluginCall call) {
        NavDebugLogger.clear(getContext());
        JSObject ret = new JSObject();
        ret.put("cleared", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationListenerSettings(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) {
            opened = false;
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncBmsTelemetry(PluginCall call) {
        String hvPowerText = call.getString("hvPowerText", "");
        String battTempText = call.getString("battTempText", "");
        QuickAccessStore.saveBmsTelemetry(getContext(), hvPowerText, battTempText);

        JSObject ret = new JSObject();
        ret.put("synced", true);
        call.resolve(ret);
    }

    private static boolean isNotificationListenerEnabled(Context context) {
        try {
            String flat = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
            if (flat == null || flat.isEmpty()) return false;
            String expected = new ComponentName(context, CanDoNotificationListener.class).flattenToString();
            String pkgPrefix = context.getPackageName() + "/";
            for (String part : flat.split(":")) {
                if (expected.equals(part) || (part.startsWith(pkgPrefix) && part.contains("CanDoNotificationListener"))) {
                    return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }
}
