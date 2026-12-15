package io.cando.companion;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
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
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Foreground service (connectedDevice) that maintains a low-power autoConnect=true
 * BLE GATT link to the enrolled CAN Do ESP32-S3 module for background Phone-as-a-Key (PaaK).
 *
 * On silent background reconnect, this service subscribes ONLY to AUTH, reads the
 * 16-byte nonce, and completes HMAC-SHA256 authentication within the firmware's 5s timeout.
 * It intentionally does NOT subscribe to EVENT_STATE so the ESP32 remains in low-power
 * STANDBY_FAR (POWER_TIER_STANDBY) until RSSI crosses the NEAR threshold.
 */
public class PaakBackgroundService extends Service {
    private static final String TAG = "CanDoPaakSvc";

    public static final String ACTION_START = "io.cando.companion.PAAK_START";
    public static final String ACTION_STOP = "io.cando.companion.PAAK_STOP";

    static final String PREFS_NAME = "can_do_paak_bg_prefs";
    static final String KEY_ENABLED = "enabled";
    static final String KEY_DEVICE_ID = "device_id";
    static final String KEY_BLE_DEVICE_ID = "ble_device_id";
    static final String KEY_DEVICE_NAME = "device_name";
    static final String KEY_PHONE_ID = "phone_id";
    static final String KEY_SECRET_HEX = "key_hex";

    private static final String CHANNEL_ID = "can_do_paak_fg_service";
    private static final int NOTIFICATION_ID = 4401;

    private static final UUID SERVICE_UUID = UUID.fromString("ca11d000-0001-4e47-4d50-43414e444f00");
    private static final UUID CHAR_AUTH_UUID = UUID.fromString("ca11d000-0003-4e47-4d50-43414e444f00");
    private static final UUID CHAR_CMD_UUID = UUID.fromString("ca11d000-0004-4e47-4d50-43414e444f00");
    private static final UUID CHAR_STATE_UUID = UUID.fromString("ca11d000-0005-4e47-4d50-43414e444f00");
    private static final UUID CCCD_UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final long QUICK_OP_TIMEOUT_MS = 5_000L;
    private static final int MAX_QUEUED_QUICK_OPS = 6;
    private static final long ABRP_PARKED_BACKOFF_MS = 60_000L;
    private static final AtomicInteger sBgAbrpReqId = new AtomicInteger(8000);

    private static volatile PaakBackgroundService sInstance = null;
    private static volatile boolean sRunning = false;
    private static volatile boolean sConnected = false;
    private static volatile boolean sAuthenticated = false;

    private static final class PendingQuickOp {
        final String cmdJson;
        final int reqId;
        final boolean expectSync;
        final CanDoBleCommandRunner.Callback callback;

        PendingQuickOp(
            String cmdJson,
            int reqId,
            boolean expectSync,
            CanDoBleCommandRunner.Callback callback
        ) {
            this.cmdJson = cmdJson;
            this.reqId = reqId;
            this.expectSync = expectSync;
            this.callback = callback;
        }
    }

    private static final class ActiveQuickOp {
        final String cmdJson;
        final int reqId;
        final boolean expectSync;
        final CanDoBleCommandRunner.Callback callback;
        final Runnable timeoutRunnable;
        boolean awaitingDisable;

        ActiveQuickOp(
            String cmdJson,
            int reqId,
            boolean expectSync,
            CanDoBleCommandRunner.Callback callback,
            Runnable timeoutRunnable
        ) {
            this.cmdJson = cmdJson;
            this.reqId = reqId;
            this.expectSync = expectSync;
            this.callback = callback;
            this.timeoutRunnable = timeoutRunnable;
        }
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final BleFramedReassembler quickStateReassembler = new BleFramedReassembler();
    private final ArrayDeque<PendingQuickOp> quickOpQueue = new ArrayDeque<>();
    private BluetoothGatt bluetoothGatt;
    private volatile ActiveQuickOp activeQuickOp;
    private boolean stateCharSubscribed = false;
    private int abrpParkedIdleCount = 0;
    private final Runnable abrpPollRunnable = this::runAbrpPollTick;
    private String bleDeviceId = "";
    private String deviceName = "CAN Do";
    private String phoneId = "";
    private String keyHex = "";

    public static boolean isRunning() {
        return sRunning;
    }

    public static boolean isConnected() {
        return sConnected;
    }

    public static boolean isAuthenticated() {
        return sAuthenticated;
    }

    /**
     * Executes a quick command or state_sync on the already-authenticated background PaaK GATT link.
     * Temporarily subscribes to EVENT_STATE to receive the framed ack/sync and immediately
     * unsubscribes upon completion or timeout so the ESP32 returns to STANDBY_FAR.
     */
    public static boolean executeOnActiveGatt(
        String cmdJson,
        int reqId,
        boolean expectSync,
        CanDoBleCommandRunner.Callback callback
    ) {
        PaakBackgroundService svc = sInstance;
        if (svc == null || !sRunning || !sConnected || !sAuthenticated || svc.bluetoothGatt == null) {
            return false;
        }
        svc.mainHandler.post(() -> svc.enqueueQuickOpOnMain(cmdJson, reqId, expectSync, callback));
        return true;
    }

    public static void notifyDrivingConfigChanged() {
        PaakBackgroundService svc = sInstance;
        if (svc != null && sRunning && sAuthenticated) {
            svc.mainHandler.post(svc::scheduleNextAbrpPoll);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        ensureNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        loadConfig();
        if (bleDeviceId.isEmpty() || phoneId.isEmpty() || keyHex.length() != 64) {
            Log.w(TAG, "PaaK background config incomplete; stopping service");
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        if (!hasBleConnectPermission()) {
            Log.w(TAG, "Missing BLUETOOTH_CONNECT permission; cannot start connectedDevice FGS");
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        sRunning = true;
        Notification notif = buildNotification("Listening for " + deviceName + "…");
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            } else {
                startForeground(NOTIFICATION_ID, notif);
            }
        } catch (SecurityException se) {
            Log.e(TAG, "Cannot start connectedDevice FGS without Bluetooth permission", se);
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        connectAutoGatt();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        failActiveQuickOp("Service stopped");
        closeGatt();
        sInstance = null;
        sRunning = false;
        sConnected = false;
        sAuthenticated = false;
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void loadConfig() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        bleDeviceId = prefs.getString(KEY_BLE_DEVICE_ID, "");
        deviceName = prefs.getString(KEY_DEVICE_NAME, "CAN Do");
        if (deviceName == null || deviceName.trim().isEmpty()) {
            deviceName = prefs.getString(KEY_DEVICE_ID, "CAN Do");
        }
        phoneId = prefs.getString(KEY_PHONE_ID, "");
        keyHex = prefs.getString(KEY_SECRET_HEX, "");
    }

    private boolean hasBleConnectPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    @SuppressLint("MissingPermission")
    private void connectAutoGatt() {
        if (!hasBleConnectPermission()) {
            Log.w(TAG, "Missing BLUETOOTH_CONNECT permission; cannot auto-connect");
            updateNotification("Bluetooth permission required for Phone-as-a-Key");
            return;
        }

        BluetoothManager mgr = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = mgr != null ? mgr.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) {
            updateNotification("Bluetooth is off — waiting to resume PaaK");
            return;
        }

        closeGatt();
        try {
            BluetoothDevice device = adapter.getRemoteDevice(bleDeviceId);
            Log.i(TAG, "Starting autoConnect=true GATT link to " + bleDeviceId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                bluetoothGatt = device.connectGatt(this, true, gattCallback, BluetoothDevice.TRANSPORT_LE);
            } else {
                bluetoothGatt = device.connectGatt(this, true, gattCallback);
            }
        } catch (IllegalArgumentException e) {
            Log.e(TAG, "Invalid BLE device address: " + bleDeviceId, e);
            cleanupAndStop();
        }
    }

    @SuppressLint("MissingPermission")
    private void closeGatt() {
        mainHandler.removeCallbacksAndMessages(null);
        if (bluetoothGatt != null) {
            try {
                bluetoothGatt.disconnect();
            } catch (Exception ignored) {
            }
            try {
                bluetoothGatt.close();
            } catch (Exception ignored) {
            }
            bluetoothGatt = null;
        }
    }

    private void cleanupAndStop() {
        closeGatt();
        sRunning = false;
        sConnected = false;
        sAuthenticated = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                sConnected = true;
                sAuthenticated = false;
                Log.i(TAG, "Silent background BLE connected; discovering services");
                updateNotification("Connected to " + deviceName + " — authenticating…");
                gatt.discoverServices();
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                sConnected = false;
                sAuthenticated = false;
                stateCharSubscribed = false;
                abrpParkedIdleCount = 0;
                mainHandler.removeCallbacks(abrpPollRunnable);
                failActiveQuickOp("BLE disconnected");
                Log.i(TAG, "Background BLE disconnected (status=" + status + "); waiting for autoConnect");
                updateNotification("Listening for " + deviceName + "…");
                if (status != BluetoothGatt.GATT_SUCCESS && sRunning) {
                    // Recover from Android GATT 133 / link errors with a clean delayed autoConnect
                    mainHandler.postDelayed(() -> {
                        if (sRunning) {
                            connectAutoGatt();
                        }
                    }, 3000);
                }
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onServicesDiscovered(BluetoothGatt gatt, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) {
                Log.w(TAG, "Service discovery failed: " + status);
                return;
            }
            BluetoothGattService svc = gatt.getService(SERVICE_UUID);
            if (svc == null) {
                Log.w(TAG, "CAN Do GATT service not found");
                return;
            }
            BluetoothGattCharacteristic authChar = svc.getCharacteristic(CHAR_AUTH_UUID);
            if (authChar == null) {
                Log.w(TAG, "AUTH characteristic not found");
                return;
            }

            // Subscribe ONLY to AUTH (intentionally omit EVENT_STATE to keep ESP32 in STANDBY_FAR)
            gatt.setCharacteristicNotification(authChar, true);
            BluetoothGattDescriptor cccd = authChar.getDescriptor(CCCD_UUID);
            if (cccd != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    gatt.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                } else {
                    cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                    gatt.writeDescriptor(cccd);
                }
            } else {
                gatt.readCharacteristic(authChar);
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
            if (CCCD_UUID.equals(descriptor.getUuid())
                && CHAR_AUTH_UUID.equals(descriptor.getCharacteristic().getUuid())) {
                // Immediately read AUTH nonce to complete HMAC-SHA256 within ESP32's 5s AUTH_TIMEOUT_MS
                gatt.readCharacteristic(descriptor.getCharacteristic());
                return;
            }
            if (CCCD_UUID.equals(descriptor.getUuid())
                && CHAR_STATE_UUID.equals(descriptor.getCharacteristic().getUuid())) {
                ActiveQuickOp op = activeQuickOp;
                if (op != null && !op.awaitingDisable) {
                    writeQuickCmdNow(gatt, op);
                }
            }
        }

        @Override
        public void onCharacteristicRead(
            @NonNull BluetoothGatt gatt,
            @NonNull BluetoothGattCharacteristic characteristic,
            @NonNull byte[] value,
            int status
        ) {
            if (status == BluetoothGatt.GATT_SUCCESS && CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                handleAuthNonceRead(gatt, characteristic, value);
            }
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicRead(
            BluetoothGatt gatt,
            BluetoothGattCharacteristic characteristic,
            int status
        ) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                && status == BluetoothGatt.GATT_SUCCESS
                && CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                byte[] value = characteristic.getValue();
                if (value != null) {
                    handleAuthNonceRead(gatt, characteristic, value);
                }
            }
        }

        @Override
        public void onCharacteristicChanged(
            @NonNull BluetoothGatt gatt,
            @NonNull BluetoothGattCharacteristic characteristic,
            @NonNull byte[] value
        ) {
            if (CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                handleAuthNotify(value);
            } else if (CHAR_STATE_UUID.equals(characteristic.getUuid())) {
                handleQuickStateNotify(gatt, value);
            }
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                byte[] value = characteristic.getValue();
                if (value == null) return;
                if (CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                    handleAuthNotify(value);
                } else if (CHAR_STATE_UUID.equals(characteristic.getUuid())) {
                    handleQuickStateNotify(gatt, value);
                }
            }
        }
    };

    @SuppressLint("MissingPermission")
    private void handleAuthNonceRead(
        BluetoothGatt gatt,
        BluetoothGattCharacteristic authChar,
        byte[] raw
    ) {
        try {
            String jsonStr = new String(raw, StandardCharsets.UTF_8);
            JSONObject obj = new JSONObject(jsonStr);
            String nonceHex = obj.optString("nonce", "");
            if (nonceHex.length() != 32) {
                Log.w(TAG, "AUTH nonce missing or invalid length");
                return;
            }
            String macHex = computeHmacSha256Hex(keyHex, nonceHex);
            JSONObject authReq = new JSONObject();
            authReq.put("op", "auth");
            authReq.put("phone_id", phoneId);
            authReq.put("mac", macHex);
            byte[] payload = authReq.toString().getBytes(StandardCharsets.UTF_8);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gatt.writeCharacteristic(authChar, payload, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            } else {
                authChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                authChar.setValue(payload);
                gatt.writeCharacteristic(authChar);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to compute/send silent BLE AUTH response", e);
        }
    }

    private void handleAuthNotify(byte[] raw) {
        try {
            JSONObject obj = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            String type = obj.optString("t", "");
            if ("auth_ok".equals(type)) {
                sAuthenticated = true;
                abrpParkedIdleCount = 0;
                Log.i(TAG, "Silent background PaaK AUTH succeeded (STANDBY_FAR active)");
                updateNotification("Phone-as-a-Key active · " + deviceName);
                mainHandler.post(this::scheduleNextAbrpPoll);
            } else if ("auth_err".equals(type)) {
                sAuthenticated = false;
                Log.w(TAG, "Silent background PaaK AUTH rejected: " + obj.optString("reason", "unknown"));
                updateNotification("Key rejected — open CAN Do to re-pair");
            }
        } catch (Exception e) {
            Log.w(TAG, "Malformed AUTH notify", e);
        }
    }

    private void scheduleNextAbrpPoll() {
        mainHandler.removeCallbacks(abrpPollRunnable);
        if (!sRunning || !sConnected || !sAuthenticated || !DrivingExtrasStore.isAbrpReady(this)) {
            return;
        }
        long delayMs = abrpParkedIdleCount >= 2
            ? ABRP_PARKED_BACKOFF_MS
            : DrivingExtrasStore.getAbrpIntervalMs(this);
        mainHandler.postDelayed(abrpPollRunnable, delayMs);
    }

    private void runAbrpPollTick() {
        if (!sRunning || !sConnected || !sAuthenticated || !DrivingExtrasStore.isAbrpReady(this)) {
            return;
        }
        int reqId = sBgAbrpReqId.incrementAndGet();
        String syncJson = AbrpNativeUploader.buildAbrpStateSyncJson(reqId);
        enqueueQuickOpOnMain(syncJson, reqId, true, (ok, message, syncedStates) -> {
            if (ok && syncedStates != null) {
                QuickAccessStore.applyEntityStates(getApplicationContext(), syncedStates);
                Map<String, String> stateMap = jsonToStringMap(syncedStates);
                boolean active = AbrpNativeUploader.isVehicleActiveForAbrp(stateMap);
                if (active) {
                    abrpParkedIdleCount = 0;
                    String tlm = AbrpNativeUploader.buildAbrpTlmJson(stateMap, System.currentTimeMillis() / 1000L);
                    AbrpNativeUploader.uploadAsync(
                        DrivingExtrasStore.getAbrpToken(this),
                        DrivingExtrasStore.getAbrpApiKey(this),
                        tlm
                    );
                } else {
                    abrpParkedIdleCount = Math.min(10, abrpParkedIdleCount + 1);
                }
            }
            scheduleNextAbrpPoll();
        });
    }

    private static Map<String, String> jsonToStringMap(JSONObject obj) {
        Map<String, String> map = new HashMap<>();
        Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            map.put(k, obj.optString(k, ""));
        }
        return map;
    }

    private void enqueueQuickOpOnMain(
        String cmdJson,
        int reqId,
        boolean expectSync,
        CanDoBleCommandRunner.Callback callback
    ) {
        if (!sConnected || !sAuthenticated || bluetoothGatt == null) {
            if (callback != null) {
                callback.onComplete(false, "BLE not connected", null);
            }
            return;
        }
        if (activeQuickOp != null) {
            if (quickOpQueue.size() >= MAX_QUEUED_QUICK_OPS) {
                PendingQuickOp dropped = quickOpQueue.pollFirst();
                if (dropped != null && dropped.callback != null) {
                    dropped.callback.onComplete(false, "Superseded by newer command", null);
                }
            }
            quickOpQueue.addLast(new PendingQuickOp(cmdJson, reqId, expectSync, callback));
            return;
        }
        startQuickOpOnMain(cmdJson, reqId, expectSync, callback);
    }

    @SuppressLint("MissingPermission")
    private void startQuickOpOnMain(
        String cmdJson,
        int reqId,
        boolean expectSync,
        CanDoBleCommandRunner.Callback callback
    ) {
        BluetoothGatt g = bluetoothGatt;
        if (!sConnected || !sAuthenticated || g == null || activeQuickOp != null) {
            if (callback != null) {
                callback.onComplete(false, "PaaK link busy", null);
            }
            return;
        }
        BluetoothGattService svc = g.getService(SERVICE_UUID);
        BluetoothGattCharacteristic stateChar = svc != null ? svc.getCharacteristic(CHAR_STATE_UUID) : null;
        BluetoothGattCharacteristic cmdChar = svc != null ? svc.getCharacteristic(CHAR_CMD_UUID) : null;
        if (stateChar == null || cmdChar == null) {
            if (callback != null) {
                callback.onComplete(false, "GATT service unavailable", null);
            }
            return;
        }

        Runnable timeout = () -> finishQuickOp(g, false, "Timed out waiting for ack", null);
        ActiveQuickOp op = new ActiveQuickOp(cmdJson, reqId, expectSync, callback, timeout);
        activeQuickOp = op;
        quickStateReassembler.reset();
        mainHandler.postDelayed(timeout, QUICK_OP_TIMEOUT_MS);

        if (stateCharSubscribed) {
            writeQuickCmdNow(g, op);
            return;
        }

        g.setCharacteristicNotification(stateChar, true);
        BluetoothGattDescriptor cccd = stateChar.getDescriptor(CCCD_UUID);
        if (cccd != null) {
            stateCharSubscribed = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
            } else {
                cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                g.writeDescriptor(cccd);
            }
        } else {
            stateCharSubscribed = true;
            writeQuickCmdNow(g, op);
        }
    }

    @SuppressLint("MissingPermission")
    private void writeQuickCmdNow(BluetoothGatt g, ActiveQuickOp op) {
        BluetoothGattService svc = g.getService(SERVICE_UUID);
        BluetoothGattCharacteristic cmdChar = svc != null ? svc.getCharacteristic(CHAR_CMD_UUID) : null;
        if (cmdChar == null) {
            finishQuickOp(g, false, "CMD characteristic missing", null);
            return;
        }
        byte[] payload = op.cmdJson.getBytes(StandardCharsets.UTF_8);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            g.writeCharacteristic(cmdChar, payload, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        } else {
            cmdChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            cmdChar.setValue(payload);
            g.writeCharacteristic(cmdChar);
        }
    }

    private void handleQuickStateNotify(BluetoothGatt g, byte[] value) {
        ActiveQuickOp op = activeQuickOp;
        if (op == null || op.awaitingDisable) return;
        String fullJson = quickStateReassembler.feed(value);
        if (fullJson == null) return;
        try {
            JSONObject obj = new JSONObject(fullJson);
            String t = obj.optString("t", "");
            int id = obj.optInt("id", -1);
            if (op.expectSync && "sync".equals(t) && (id == op.reqId || id == -1)) {
                finishQuickOp(g, true, "Status updated", obj.optJSONObject("states"));
            } else if (!op.expectSync && "ack".equals(t) && (id == op.reqId || id == -1)) {
                boolean ok = obj.optBoolean("ok", false);
                finishQuickOp(g, ok, ok ? "Command sent" : "Command rejected", null);
            }
        } catch (Exception e) {
            Log.w(TAG, "Malformed quick EVENT_STATE notify", e);
        }
    }

    @SuppressLint("MissingPermission")
    private void finishQuickOp(BluetoothGatt g, boolean ok, String message, JSONObject syncedStates) {
        mainHandler.post(() -> {
            ActiveQuickOp op = activeQuickOp;
            if (op == null) return;
            op.awaitingDisable = true;
            activeQuickOp = null;
            mainHandler.removeCallbacks(op.timeoutRunnable);
            quickStateReassembler.reset();

            if (op.callback != null) {
                op.callback.onComplete(ok, message, syncedStates);
            }

            // Drain next queued op on the already-subscribed EVENT_STATE channel if still connected
            PendingQuickOp next = (g != null && sConnected && sAuthenticated) ? quickOpQueue.pollFirst() : null;
            if (next != null) {
                startQuickOpOnMain(next.cmdJson, next.reqId, next.expectSync, next.callback);
                return;
            }

            // Fail any remaining queued ops if disconnected
            if (g == null || !sConnected) {
                stateCharSubscribed = false;
                while (!quickOpQueue.isEmpty()) {
                    PendingQuickOp q = quickOpQueue.pollFirst();
                    if (q != null && q.callback != null) {
                        q.callback.onComplete(false, message, null);
                    }
                }
                return;
            }

            // Queue drained: immediately unsubscribe EVENT_STATE so ESP32 returns to low-power STANDBY_FAR
            if (stateCharSubscribed) {
                stateCharSubscribed = false;
                try {
                    BluetoothGattService svc = g.getService(SERVICE_UUID);
                    BluetoothGattCharacteristic stateChar = svc != null ? svc.getCharacteristic(CHAR_STATE_UUID) : null;
                    if (stateChar != null) {
                        g.setCharacteristicNotification(stateChar, false);
                        BluetoothGattDescriptor cccd = stateChar.getDescriptor(CCCD_UUID);
                        if (cccd != null) {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                g.writeDescriptor(cccd, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
                            } else {
                                cccd.setValue(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
                                g.writeDescriptor(cccd);
                            }
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "Failed to unsubscribe EVENT_STATE after quick op", e);
                }
            }
        });
    }

    private void failActiveQuickOp(String reason) {
        finishQuickOp(null, false, reason, null);
    }

    static String computeHmacSha256Hex(String keyHex, String nonceHex) throws Exception {
        byte[] keyBytes = hexToBytes(keyHex);
        byte[] nonceBytes = hexToBytes(nonceHex);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(keyBytes, "HmacSHA256"));
        byte[] digest = mac.doFinal(nonceBytes);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static byte[] hexToBytes(String hex) {
        int len = hex.length();
        byte[] out = new byte[len / 2];
        for (int i = 0; i < len; i += 2) {
            out[i / 2] = (byte) ((Character.digit(hex.charAt(i), 16) << 4)
                + Character.digit(hex.charAt(i + 1), 16));
        }
        return out;
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "CAN Do Phone-as-a-Key",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Maintains low-power background Bluetooth connection for hands-free unlock");
            channel.setShowBadge(false);
            NotificationManager mgr = getSystemService(NotificationManager.class);
            if (mgr != null) {
                mgr.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String text) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, launch, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("CAN Do Phone-as-a-Key")
            .setContentText(text)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pendingIntent)
            .build();
    }

    private void updateNotification(String text) {
        NotificationManager mgr = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (mgr != null && sRunning) {
            mgr.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }
}
