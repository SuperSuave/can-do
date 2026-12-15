package io.cando.companion;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * Short-lived, one-shot direct BLE GATT command executor for Android Quick Settings tiles
 * and Home Screen widgets when PaakBackgroundService is not already connected.
 *
 * Strictly chains one GATT operation at a time and enforces a 12-second watchdog timeout
 * so BluetoothGatt handles are never leaked.
 */
public final class CanDoBleCommandRunner {
    private static final String TAG = "CanDoQuickBle";
    private static final long WATCHDOG_TIMEOUT_MS = 12_000L;

    static final UUID SERVICE_UUID = UUID.fromString("ca11d000-0001-4e47-4d50-43414e444f00");
    static final UUID CHAR_AUTH_UUID = UUID.fromString("ca11d000-0003-4e47-4d50-43414e444f00");
    static final UUID CHAR_CMD_UUID = UUID.fromString("ca11d000-0004-4e47-4d50-43414e444f00");
    static final UUID CHAR_STATE_UUID = UUID.fromString("ca11d000-0005-4e47-4d50-43414e444f00");
    static final UUID CCCD_UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    public interface Callback {
        void onComplete(boolean ok, String message, JSONObject syncedStates);
    }

    private enum Stage {
        CONNECTING,
        REQUESTING_MTU,
        DISCOVERING,
        SUBSCRIBING_AUTH,
        READING_NONCE,
        WRITING_AUTH,
        SUBSCRIBING_STATE,
        WRITING_CMD,
        DONE
    }

    private final Context appContext;
    private final QuickAccessStore.Credentials creds;
    private final String cmdJson;
    private final int reqId;
    private final boolean expectSync;
    private final Callback callback;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final BleFramedReassembler stateReassembler = new BleFramedReassembler();

    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic authChar;
    private BluetoothGattCharacteristic cmdChar;
    private BluetoothGattCharacteristic stateChar;
    private Stage stage = Stage.CONNECTING;
    private boolean finished = false;

    private final Runnable watchdog = () -> finish(false, "Vehicle out of BLE range", null);

    public static void run(
        Context context,
        QuickAccessStore.Credentials creds,
        String cmdJson,
        int reqId,
        boolean expectSync,
        Callback callback
    ) {
        new CanDoBleCommandRunner(context.getApplicationContext(), creds, cmdJson, reqId, expectSync, callback).start();
    }

    private CanDoBleCommandRunner(
        Context appContext,
        QuickAccessStore.Credentials creds,
        String cmdJson,
        int reqId,
        boolean expectSync,
        Callback callback
    ) {
        this.appContext = appContext;
        this.creds = creds;
        this.cmdJson = cmdJson;
        this.reqId = reqId;
        this.expectSync = expectSync;
        this.callback = callback;
    }

    @SuppressLint("MissingPermission")
    private void start() {
        if (!hasBleConnectPermission(appContext)) {
            finish(false, "Bluetooth permission required", null);
            return;
        }
        if (creds == null || !creds.isValid()) {
            finish(false, "Open CAN Do to pair first", null);
            return;
        }

        BluetoothManager mgr = (BluetoothManager) appContext.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = mgr != null ? mgr.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) {
            finish(false, "Bluetooth is off", null);
            return;
        }

        mainHandler.postDelayed(watchdog, WATCHDOG_TIMEOUT_MS);
        try {
            BluetoothDevice device = adapter.getRemoteDevice(creds.bleDeviceId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                gatt = device.connectGatt(appContext, false, gattCallback, BluetoothDevice.TRANSPORT_LE);
            } else {
                gatt = device.connectGatt(appContext, false, gattCallback);
            }
            if (gatt == null) {
                finish(false, "BLE connect failed", null);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to initiate one-shot BLE connect", e);
            finish(false, "BLE connect error", null);
        }
    }

    public static boolean hasBleConnectPermission(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            if (finished) return;
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                stage = Stage.REQUESTING_MTU;
                boolean requested = false;
                try {
                    requested = g.requestMtu(247);
                } catch (Exception ignored) {
                }
                if (!requested) {
                    stage = Stage.DISCOVERING;
                    g.discoverServices();
                }
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                finish(false, "Disconnected before ack", null);
            } else if (status != BluetoothGatt.GATT_SUCCESS) {
                finish(false, "BLE link error (" + status + ")", null);
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            if (finished || stage != Stage.REQUESTING_MTU) return;
            stage = Stage.DISCOVERING;
            g.discoverServices();
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (finished) return;
            if (status != BluetoothGatt.GATT_SUCCESS) {
                finish(false, "Service discovery failed", null);
                return;
            }
            BluetoothGattService svc = g.getService(SERVICE_UUID);
            if (svc == null) {
                finish(false, "CAN Do service not found", null);
                return;
            }
            authChar = svc.getCharacteristic(CHAR_AUTH_UUID);
            cmdChar = svc.getCharacteristic(CHAR_CMD_UUID);
            stateChar = svc.getCharacteristic(CHAR_STATE_UUID);
            if (authChar == null || cmdChar == null || stateChar == null) {
                finish(false, "GATT characteristics missing", null);
                return;
            }
            stage = Stage.SUBSCRIBING_AUTH;
            enableNotifications(g, authChar, () -> {
                stage = Stage.READING_NONCE;
                g.readCharacteristic(authChar);
            });
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor descriptor, int status) {
            if (finished) return;
            UUID charUuid = descriptor.getCharacteristic().getUuid();
            if (stage == Stage.SUBSCRIBING_AUTH && CHAR_AUTH_UUID.equals(charUuid)) {
                stage = Stage.READING_NONCE;
                g.readCharacteristic(authChar);
            } else if (stage == Stage.SUBSCRIBING_STATE && CHAR_STATE_UUID.equals(charUuid)) {
                stage = Stage.WRITING_CMD;
                writeCharacteristicBytes(g, cmdChar, cmdJson.getBytes(StandardCharsets.UTF_8));
            }
        }

        @Override
        public void onCharacteristicRead(
            @NonNull BluetoothGatt g,
            @NonNull BluetoothGattCharacteristic characteristic,
            @NonNull byte[] value,
            int status
        ) {
            if (!finished && status == BluetoothGatt.GATT_SUCCESS && CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                handleNonce(g, value);
            }
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic characteristic, int status) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                && !finished
                && status == BluetoothGatt.GATT_SUCCESS
                && CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                byte[] val = characteristic.getValue();
                if (val != null) {
                    handleNonce(g, val);
                }
            }
        }

        @Override
        public void onCharacteristicChanged(
            @NonNull BluetoothGatt g,
            @NonNull BluetoothGattCharacteristic characteristic,
            @NonNull byte[] value
        ) {
            handleNotify(g, characteristic.getUuid(), value);
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic characteristic) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                byte[] val = characteristic.getValue();
                if (val != null) {
                    handleNotify(g, characteristic.getUuid(), val);
                }
            }
        }
    };

    @SuppressLint("MissingPermission")
    private void handleNonce(BluetoothGatt g, byte[] raw) {
        try {
            JSONObject obj = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            String nonceHex = obj.optString("nonce", "");
            if (nonceHex.length() != 32) {
                finish(false, "Auth challenge invalid", null);
                return;
            }
            String macHex = PaakBackgroundService.computeHmacSha256Hex(creds.keyHex, nonceHex);
            JSONObject authReq = new JSONObject();
            authReq.put("op", "auth");
            authReq.put("phone_id", creds.phoneId);
            authReq.put("mac", macHex);
            stage = Stage.WRITING_AUTH;
            writeCharacteristicBytes(g, authChar, authReq.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.e(TAG, "Auth computation failed", e);
            finish(false, "Auth failed", null);
        }
    }

    @SuppressLint("MissingPermission")
    private void handleNotify(BluetoothGatt g, UUID uuid, byte[] value) {
        if (finished) return;
        if (CHAR_AUTH_UUID.equals(uuid)) {
            try {
                JSONObject obj = new JSONObject(new String(value, StandardCharsets.UTF_8));
                String t = obj.optString("t", "");
                if ("auth_ok".equals(t) && stage == Stage.WRITING_AUTH) {
                    stage = Stage.SUBSCRIBING_STATE;
                    stateReassembler.reset();
                    enableNotifications(g, stateChar, () -> {
                        stage = Stage.WRITING_CMD;
                        writeCharacteristicBytes(g, cmdChar, cmdJson.getBytes(StandardCharsets.UTF_8));
                    });
                } else if ("auth_err".equals(t)) {
                    finish(false, "Key rejected — re-pair in app", null);
                }
            } catch (Exception e) {
                Log.w(TAG, "Malformed AUTH notify", e);
            }
            return;
        }

        if (CHAR_STATE_UUID.equals(uuid)) {
            String fullJson = stateReassembler.feed(value);
            if (fullJson == null) return;
            try {
                JSONObject obj = new JSONObject(fullJson);
                String t = obj.optString("t", "");
                int id = obj.optInt("id", -1);
                if (expectSync && "sync".equals(t) && (id == reqId || id == -1)) {
                    finish(true, "Status updated", obj.optJSONObject("states"));
                } else if (!expectSync && "ack".equals(t) && (id == reqId || id == -1)) {
                    boolean ok = obj.optBoolean("ok", false);
                    finish(ok, ok ? "Command sent" : "Command rejected", null);
                }
            } catch (Exception e) {
                Log.w(TAG, "Malformed EVENT_STATE notify", e);
            }
        }
    }

    @SuppressLint("MissingPermission")
    private void enableNotifications(BluetoothGatt g, BluetoothGattCharacteristic ch, Runnable fallbackIfNoCccd) {
        g.setCharacteristicNotification(ch, true);
        BluetoothGattDescriptor cccd = ch.getDescriptor(CCCD_UUID);
        if (cccd == null) {
            fallbackIfNoCccd.run();
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
        } else {
            cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
            g.writeDescriptor(cccd);
        }
    }

    @SuppressLint("MissingPermission")
    private void writeCharacteristicBytes(BluetoothGatt g, BluetoothGattCharacteristic ch, byte[] payload) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            g.writeCharacteristic(ch, payload, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        } else {
            ch.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            ch.setValue(payload);
            g.writeCharacteristic(ch);
        }
    }

    @SuppressLint("MissingPermission")
    private void finish(boolean ok, String message, JSONObject syncedStates) {
        mainHandler.post(() -> {
            if (finished) return;
            finished = true;
            stage = Stage.DONE;
            mainHandler.removeCallbacks(watchdog);
            if (gatt != null) {
                try {
                    gatt.disconnect();
                } catch (Exception ignored) {
                }
                try {
                    gatt.close();
                } catch (Exception ignored) {
                }
                gatt = null;
            }
            if (callback != null) {
                callback.onComplete(ok, message, syncedStates);
            }
        });
    }
}
