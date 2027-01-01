package io.cando.companion;

import android.app.StatusBarManager;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.lang.ref.WeakReference;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "QuickAccess")
public class QuickAccessPlugin extends Plugin {
    private static final String TAG = "QuickAccessPlugin";

    public interface ForegroundResultCallback {
        void onResult(boolean ok, String message);
    }

    private static volatile WeakReference<QuickAccessPlugin> sActivePlugin = new WeakReference<>(null);
    private static volatile boolean sForegroundConnected = false;
    private static volatile boolean sForegroundBleConnected = false;
    private static volatile boolean sActivityResumed = false;
    private static final Map<String, ForegroundResultCallback> sPendingCallbacks = new ConcurrentHashMap<>();
    private static final Handler sMainHandler = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        super.load();
        sActivePlugin = new WeakReference<>(this);
        sActivityResumed = true;
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        sActivePlugin = new WeakReference<>(this);
        sActivityResumed = true;
    }

    @Override
    protected void handleOnPause() {
        sActivityResumed = false;
        super.handleOnPause();
    }

    @Override
    protected void handleOnStop() {
        sActivityResumed = false;
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        sActivityResumed = false;
        sForegroundConnected = false;
        sForegroundBleConnected = false;
        sActivePlugin.clear();
        sPendingCallbacks.clear();
        super.handleOnDestroy();
    }

    public static boolean isForegroundUiResumed() {
        return sActivityResumed && sActivePlugin.get() != null;
    }

    public static boolean isForegroundConnected() {
        return sForegroundConnected && sActivityResumed && sActivePlugin.get() != null;
    }

    public static boolean isForegroundBleConnected() {
        return sForegroundBleConnected && sActivityResumed && sActivePlugin.get() != null;
    }

    public static boolean dispatchForegroundAction(
        String actionId,
        String entity,
        String command,
        ForegroundResultCallback callback
    ) {
        QuickAccessPlugin plugin = sActivePlugin.get();
        Bridge bridge = plugin != null ? plugin.getBridge() : null;
        if (plugin == null || bridge == null || bridge.getWebView() == null || !isForegroundConnected()) {
            return false;
        }
        String reqId = UUID.randomUUID().toString();
        sPendingCallbacks.put(reqId, callback);

        JSObject payload = new JSObject();
        payload.put("requestId", reqId);
        payload.put("action", actionId);
        payload.put("entity", entity);
        payload.put("command", command);
        bridge.execute(() -> {
            if (!isForegroundConnected() || bridge.getWebView() == null) {
                ForegroundResultCallback pending = sPendingCallbacks.remove(reqId);
                if (pending != null) {
                    pending.onResult(false, "App disconnected");
                }
                return;
            }
            try {
                plugin.notifyListeners("foregroundQuickAction", payload);
            } catch (RuntimeException e) {
                Log.w(TAG, "Failed to dispatch foreground quick action", e);
                ForegroundResultCallback pending = sPendingCallbacks.remove(reqId);
                if (pending != null) {
                    pending.onResult(false, "Failed to dispatch action");
                }
            }
        });

        // Guard against stalled WebView
        sMainHandler.postDelayed(() -> {
            ForegroundResultCallback pending = sPendingCallbacks.remove(reqId);
            if (pending != null) {
                pending.onResult(false, "Timed out waiting for app");
            }
        }, 6_000L);
        return true;
    }

    @PluginMethod
    public void syncSnapshot(PluginCall call) {
        Context ctx = getContext();
        String deviceId = call.getString("deviceId", "");
        String bleDeviceId = call.getString("bleDeviceId", "");
        String vehicleTitle = call.getString("vehicleTitle", "CAN Do");
        String socText = call.getString("socText", "--%");
        Double vbatVal = call.getDouble("vbatVolts", 0.0);
        String doorLockState = call.getString("doorLockState", QuickActionResolver.DOOR_UNKNOWN);
        boolean climateActive = Boolean.TRUE.equals(call.getBoolean("climateActive", false));
        boolean preconActive = Boolean.TRUE.equals(call.getBoolean("preconActive", false));
        String unitSystem = call.getString("unitSystem", "imperial");
        Double tempC = call.getDouble("climateTempC", 22.0);
        boolean frontDefrost = Boolean.TRUE.equals(call.getBoolean("climateFrontDefrost", false));
        boolean rearDefrost = Boolean.TRUE.equals(call.getBoolean("climateRearDefrost", false));
        boolean steeringHeat = Boolean.TRUE.equals(call.getBoolean("climateSteeringHeat", false));
        Integer durationMin = call.getInt("climateDurationMin", 15);
        Long updatedAtMs = call.getLong("updatedAtMs", System.currentTimeMillis());

        QuickAccessStore.saveSnapshot(
            ctx,
            deviceId,
            bleDeviceId,
            vehicleTitle,
            socText,
            vbatVal != null ? vbatVal.floatValue() : 0f,
            doorLockState,
            climateActive,
            preconActive,
            unitSystem,
            tempC != null ? tempC : 22.0,
            frontDefrost,
            rearDefrost,
            steeringHeat,
            durationMin != null ? durationMin : 15,
            updatedAtMs != null ? updatedAtMs : System.currentTimeMillis()
        );
        QuickAccessUiUpdater.refreshAll(ctx);

        JSObject ret = new JSObject();
        ret.put("synced", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setForegroundConnected(PluginCall call) {
        boolean connected = Boolean.TRUE.equals(call.getBoolean("connected", false));
        Boolean bleOpt = call.getBoolean("ble");
        boolean bleConnected = connected && (bleOpt == null || Boolean.TRUE.equals(bleOpt));
        sForegroundConnected = connected;
        sForegroundBleConnected = bleConnected;
        sActivePlugin = new WeakReference<>(this);
        JSObject ret = new JSObject();
        ret.put("connected", connected);
        ret.put("ble", bleConnected);
        call.resolve(ret);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        boolean supportsPinWidget = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(getContext());
            supportsPinWidget = mgr != null && mgr.isRequestPinAppWidgetSupported();
        }
        JSObject ret = new JSObject();
        ret.put("platform", "android");
        ret.put("supportsQuickTiles", true);
        ret.put("supportsPinTile", Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU);
        ret.put("supportsHomeWidget", true);
        ret.put("supportsPinWidget", supportsPinWidget);
        ret.put("supportsSiriShortcuts", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPinWidget(PluginCall call) {
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(getContext());
            if (mgr != null && mgr.isRequestPinAppWidgetSupported()) {
                ComponentName provider = new ComponentName(getContext(), CanDoWidgetProvider.class);
                boolean requested = mgr.requestPinAppWidget(provider, null, null);
                ret.put("supported", true);
                ret.put("requested", requested);
                call.resolve(ret);
                return;
            }
        }
        ret.put("supported", false);
        ret.put("requested", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAddQuickTile(PluginCall call) {
        String tile = call.getString("tile", "");
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            ret.put("supported", false);
            ret.put("requested", false);
            call.resolve(ret);
            return;
        }

        Class<?> serviceClass;
        String label;
        int iconRes;
        switch (tile) {
            case "lock":
                serviceClass = LockTileService.class;
                label = "CAN Do Lock";
                iconRes = R.drawable.ic_qs_lock;
                break;
            case "climate":
                serviceClass = ClimateTileService.class;
                label = "CAN Do Climate";
                iconRes = R.drawable.ic_qs_climate;
                break;
            case "precondition":
                serviceClass = PreconditionTileService.class;
                label = "Preconditioning";
                iconRes = R.drawable.ic_qs_precon;
                break;
            default:
                ret.put("supported", true);
                ret.put("requested", false);
                call.resolve(ret);
                return;
        }

        StatusBarManager sbm = getContext().getSystemService(StatusBarManager.class);
        if (sbm == null) {
            ret.put("supported", false);
            ret.put("requested", false);
            call.resolve(ret);
            return;
        }

        ComponentName cn = new ComponentName(getContext(), serviceClass);
        Icon icon = Icon.createWithResource(getContext(), iconRes);
        sbm.requestAddTileService(
            cn,
            label,
            icon,
            getContext().getMainExecutor(),
            resultCode -> {
                JSObject res = new JSObject();
                res.put("supported", true);
                boolean ok = resultCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED
                    || resultCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED;
                res.put("requested", ok);
                res.put(
                    "status",
                    resultCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED
                        ? "already_added"
                        : ok ? "added" : "dismissed"
                );
                call.resolve(res);
            }
        );
    }

    @PluginMethod
    public void completeForegroundAction(PluginCall call) {
        String reqId = call.getString("requestId", "");
        boolean ok = Boolean.TRUE.equals(call.getBoolean("ok", false));
        String message = call.getString("message", ok ? "Done" : "Failed");

        ForegroundResultCallback cb = reqId != null ? sPendingCallbacks.remove(reqId) : null;
        if (cb != null) {
            cb.onResult(ok, message);
        }
        JSObject ret = new JSObject();
        ret.put("completed", cb != null);
        call.resolve(ret);
    }
}
