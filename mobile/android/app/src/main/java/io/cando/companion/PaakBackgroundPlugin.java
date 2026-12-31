package io.cando.companion;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PaakBackground")
public class PaakBackgroundPlugin extends Plugin {
    private static final String TAG = "CanDoPaakPlugin";

    @PluginMethod
    public void configure(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String deviceId = call.getString("deviceId", "");
        String bleDeviceId = call.getString("bleDeviceId", "");
        String deviceName = call.getString("deviceName", deviceId);
        String phoneId = call.getString("phoneId", "");
        String keyHex = call.getString("keyHex", "");
        boolean findMyCarEnabled = Boolean.TRUE.equals(call.getBoolean("findMyCarEnabled", false));
        boolean chargingStatusEnabled = Boolean.TRUE.equals(call.getBoolean("chargingStatusEnabled", false));
        boolean chargingNotifyComplete = Boolean.TRUE.equals(call.getBoolean("chargingNotifyComplete", false));
        boolean chargingActive = Boolean.TRUE.equals(call.getBoolean("chargingActive", false));
        String vehicleTitle = call.getString("vehicleTitle", "");
        String unitSystem = call.getString("unitSystem", "imperial");
        String transportMode = call.getString("transportMode", "ble");
        String remoteLanBaseUrl = call.getString("remoteLanBaseUrl", "");
        String remoteMqttUrl = call.getString("remoteMqttUrl", "");
        String remoteMqttUsername = call.getString("remoteMqttUsername", "");
        String remoteMqttPassword = call.getString("remoteMqttPassword", "");
        String remoteMqttTopicPrefix = call.getString("remoteMqttTopicPrefix", "cando");
        String remoteDeviceId = call.getString("remoteDeviceId", "");

        SharedPreferences prefs = getContext().getSharedPreferences(
            PaakBackgroundService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        SharedPreferences.Editor editor = prefs.edit()
            .putBoolean(PaakBackgroundService.KEY_ENABLED, enabled);
        if (deviceId != null && !deviceId.isEmpty()) {
            editor.putString(PaakBackgroundService.KEY_DEVICE_ID, deviceId);
        }
        if (deviceName != null && !deviceName.isEmpty()) {
            editor.putString(PaakBackgroundService.KEY_DEVICE_NAME, deviceName);
        }
        // Preserve existing paired BLE credentials if a remote-mode configure() passes empty strings
        if (bleDeviceId != null && !bleDeviceId.isEmpty()) {
            editor.putString(PaakBackgroundService.KEY_BLE_DEVICE_ID, bleDeviceId);
        }
        if (phoneId != null && !phoneId.isEmpty()) {
            editor.putString(PaakBackgroundService.KEY_PHONE_ID, phoneId);
        }
        if (keyHex != null && keyHex.length() == 64) {
            editor.putString(PaakBackgroundService.KEY_SECRET_HEX, keyHex);
        }
        editor.apply();
        BackgroundMonitorStore.saveConfig(
            getContext(),
            findMyCarEnabled,
            chargingStatusEnabled,
            chargingNotifyComplete,
            chargingActive,
            vehicleTitle,
            unitSystem
        );
        BackgroundRemoteStore.saveConfig(
            getContext(),
            transportMode,
            remoteLanBaseUrl,
            remoteMqttUrl,
            remoteMqttUsername,
            remoteMqttPassword,
            remoteMqttTopicPrefix,
            remoteDeviceId
        );
        PaakBackgroundService.notifyBackgroundConfigChanged();

        JSObject ret = new JSObject();
        ret.put("configured", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void start(PluginCall call) {
        Intent intent = new Intent(getContext(), PaakBackgroundService.class);
        intent.setAction(PaakBackgroundService.ACTION_START);
        JSObject ret = new JSObject();
        try {
            ContextCompat.startForegroundService(getContext(), intent);
            ret.put("running", true);
        } catch (RuntimeException e) {
            Log.w(TAG, "Unable to start PaakBackgroundService", e);
            ret.put("running", false);
            ret.put("error", e.getClass().getSimpleName() + ": " + e.getMessage());
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Intent intent = new Intent(getContext(), PaakBackgroundService.class);
        intent.setAction(PaakBackgroundService.ACTION_STOP);
        try {
            getContext().stopService(intent);
        } catch (RuntimeException e) {
            Log.w(TAG, "Unable to stop PaakBackgroundService", e);
        }

        JSObject ret = new JSObject();
        ret.put("running", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("supported", true);
        ret.put("running", PaakBackgroundService.isRunning());
        ret.put("connected", PaakBackgroundService.isConnected());
        ret.put("authenticated", PaakBackgroundService.isAuthenticated());
        ret.put("bleActive", PaakBackgroundService.isBleActive());
        ret.put("remoteActive", PaakBackgroundService.isRemoteActive());
        ret.put("ignoringBatteryOptimizations", checkIgnoringBatteryOptimizations());
        ret.put("transportMode", BackgroundRemoteStore.getTransportMode(getContext()));
        ret.put("platform", "android");
        call.resolve(ret);
    }

    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("ignoring", checkIgnoringBatteryOptimizations());
        call.resolve(ret);
    }

    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        boolean requested = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !checkIgnoringBatteryOptimizations()) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                requested = true;
            } catch (Exception ignored) {
                requested = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("requested", requested);
        call.resolve(ret);
    }

    private boolean checkIgnoringBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm == null || pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }
}
