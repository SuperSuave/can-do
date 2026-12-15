package io.cando.companion;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PaakBackground")
public class PaakBackgroundPlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String deviceId = call.getString("deviceId", "");
        String bleDeviceId = call.getString("bleDeviceId", "");
        String deviceName = call.getString("deviceName", deviceId);
        String phoneId = call.getString("phoneId", "");
        String keyHex = call.getString("keyHex", "");

        SharedPreferences prefs = getContext().getSharedPreferences(
            PaakBackgroundService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        prefs.edit()
            .putBoolean(PaakBackgroundService.KEY_ENABLED, enabled)
            .putString(PaakBackgroundService.KEY_DEVICE_ID, deviceId)
            .putString(PaakBackgroundService.KEY_BLE_DEVICE_ID, bleDeviceId)
            .putString(PaakBackgroundService.KEY_DEVICE_NAME, deviceName)
            .putString(PaakBackgroundService.KEY_PHONE_ID, phoneId)
            .putString(PaakBackgroundService.KEY_SECRET_HEX, keyHex)
            .apply();

        JSObject ret = new JSObject();
        ret.put("configured", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void start(PluginCall call) {
        Intent intent = new Intent(getContext(), PaakBackgroundService.class);
        intent.setAction(PaakBackgroundService.ACTION_START);
        ContextCompat.startForegroundService(getContext(), intent);

        JSObject ret = new JSObject();
        ret.put("running", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Intent intent = new Intent(getContext(), PaakBackgroundService.class);
        intent.setAction(PaakBackgroundService.ACTION_STOP);
        getContext().stopService(intent);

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
        ret.put("ignoringBatteryOptimizations", checkIgnoringBatteryOptimizations());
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
