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
import java.util.Locale;
import java.util.UUID;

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
    private static final UUID CCCD_UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    private static volatile boolean sRunning = false;
    private static volatile boolean sConnected = false;
    private static volatile boolean sAuthenticated = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private BluetoothGatt bluetoothGatt;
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

    @Override
    public void onCreate() {
        super.onCreate();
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

        sRunning = true;
        Notification notif = buildNotification("Listening for " + deviceName + "…");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } else {
            startForeground(NOTIFICATION_ID, notif);
        }

        connectAutoGatt();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        closeGatt();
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
            }
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                && CHAR_AUTH_UUID.equals(characteristic.getUuid())) {
                byte[] value = characteristic.getValue();
                if (value != null) {
                    handleAuthNotify(value);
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
                Log.i(TAG, "Silent background PaaK AUTH succeeded (STANDBY_FAR active)");
                updateNotification("Phone-as-a-Key active · " + deviceName);
            } else if ("auth_err".equals(type)) {
                sAuthenticated = false;
                Log.w(TAG, "Silent background PaaK AUTH rejected: " + obj.optString("reason", "unknown"));
                updateNotification("Key rejected — open CAN Do to re-pair");
            }
        } catch (Exception e) {
            Log.w(TAG, "Malformed AUTH notify", e);
        }
    }

    private static String computeHmacSha256Hex(String keyHex, String nonceHex) throws Exception {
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
