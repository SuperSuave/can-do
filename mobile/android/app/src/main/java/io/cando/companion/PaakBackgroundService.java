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
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import androidx.core.os.CancellationSignal;

import org.eclipse.paho.client.mqttv3.IMqttActionListener;
import org.eclipse.paho.client.mqttv3.IMqttDeliveryToken;
import org.eclipse.paho.client.mqttv3.IMqttToken;
import org.eclipse.paho.client.mqttv3.MqttAsyncClient;
import org.eclipse.paho.client.mqttv3.MqttCallbackExtended;
import org.eclipse.paho.client.mqttv3.MqttConnectOptions;
import org.eclipse.paho.client.mqttv3.MqttMessage;
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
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
    public static final String ACTION_STANDBY = "io.cando.companion.PAAK_STANDBY";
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
    private static final long QUICK_OP_IDLE_UNSUB_MS = 2_500L;
    private static final int MAX_QUEUED_QUICK_OPS = 6;
    private static final long ABRP_PARKED_BACKOFF_MS = 60_000L;
    private static final String CHARGING_ONGOING_CHANNEL_ID = "can_do_charging";
    private static final int CHARGING_ONGOING_NOTIFICATION_ID = 42002;
    private static final String CHARGING_ALERT_CHANNEL_ID = "can_do_charging_alerts";
    private static final int CHARGING_ALERT_NOTIFICATION_ID = 42003;
    private static final long BG_INITIAL_POLL_MS = 1_500L;
    private static final long BG_ACTIVE_POLL_MS = 10_000L;
    private static final long BG_IDLE_POLL_MS = 30_000L;
    private static final long BG_LOCATION_TIMEOUT_MS = 10_000L;
    private static final long BG_LOCATION_MAX_AGE_MS = 60_000L;
    private static final long REMOTE_INITIAL_POLL_MS = 500L;
    private static final long MQTT_EVALUATE_DEBOUNCE_MS = 700L;
    private static final long MQTT_RETRY_MIN_MS = 5_000L;
    private static final long MQTT_RETRY_MAX_MS = 60_000L;
    private static final int HTTP_TIMEOUT_MS = 6_000;
    private static final AtomicInteger sBgAbrpReqId = new AtomicInteger(8000);
    private static final AtomicInteger sBgLocationReqId = new AtomicInteger(9000);

    private static volatile PaakBackgroundService sInstance = null;
    private static volatile boolean sRunning = false;
    private static volatile boolean sStandbyMode = false;
    private static volatile boolean sConnected = false;
    private static volatile boolean sAuthenticated = false;
    private static volatile boolean sBleActive = false;
    private static volatile boolean sRemoteActive = false;

    private static final class PendingQuickOp {
        final String cmdJson;
        final int reqId;
        final boolean expectSync;
        final boolean keepStateOpen;
        final CanDoBleCommandRunner.Callback callback;

        PendingQuickOp(
            String cmdJson,
            int reqId,
            boolean expectSync,
            boolean keepStateOpen,
            CanDoBleCommandRunner.Callback callback
        ) {
            this.cmdJson = cmdJson;
            this.reqId = reqId;
            this.expectSync = expectSync;
            this.keepStateOpen = keepStateOpen;
            this.callback = callback;
        }
    }

    private static final class ActiveQuickOp {
        final String cmdJson;
        final int reqId;
        final boolean expectSync;
        final boolean keepStateOpen;
        final CanDoBleCommandRunner.Callback callback;
        final Runnable timeoutRunnable;
        boolean awaitingDisable;

        ActiveQuickOp(
            String cmdJson,
            int reqId,
            boolean expectSync,
            boolean keepStateOpen,
            CanDoBleCommandRunner.Callback callback,
            Runnable timeoutRunnable
        ) {
            this.cmdJson = cmdJson;
            this.reqId = reqId;
            this.expectSync = expectSync;
            this.keepStateOpen = keepStateOpen;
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
    private boolean stateCharUnsubscribing = false;
    private boolean awaitingMtuBeforeDiscovery = false;
    private volatile int negotiatedMtu = 23;
    private final Runnable mtuFallbackRunnable = this::proceedDiscoveryAfterMtuFallback;
    private final Runnable quickIdleUnsubRunnable = this::unsubscribeQuickStateNow;
    private long streamingKeepOpenUntilMs = 0L;
    private boolean bgPollInFlight = false;
    private int bgPollGeneration = 0;
    private int abrpParkedIdleCount = 0;
    private long abrpNextAllowedAtMs = 0L;
    private long abrpBackoffMs = 0L;
    private volatile boolean abrpUploadInFlight = false;
    private volatile Location abrpLatestLocation = null;
    private boolean abrpLocationUpdatesActive = false;
    private final LocationListener abrpLocationListener = new LocationListener() {
        @Override
        public void onLocationChanged(@NonNull Location location) {
            abrpLatestLocation = location;
        }

        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {
        }

        @Override
        public void onProviderEnabled(@NonNull String provider) {
        }

        @Override
        public void onProviderDisabled(@NonNull String provider) {
        }
    };
    private final Runnable bgPollRunnable = this::runBackgroundPollTick;
    private final Runnable bleReconnectRunnable = this::runBleReconnect;
    private final Runnable directConnectTimeoutRunnable = this::handleDirectConnectTimeout;
    private static final long DIRECT_CONNECT_TIMEOUT_MS = 8_000L;
    private boolean foregroundPromoted = false;
    private boolean directConnectAttemptActive = false;
    private Map<String, String> lastMonitorStates = null;
    private boolean lastChargingActive = false;
    private boolean chargingOngoingShown = false;
    private String parkLastGear = null;
    private boolean parkPushPending = false;
    private boolean parkLocationRequestInFlight = false;
    private boolean parkLocationPending = false;
    private CancellationSignal parkLocationCancel = null;
    private Runnable parkLocationTimeoutRunnable = null;
    private String bleDeviceId = "";
    private String deviceName = "CAN Do";
    private String phoneId = "";
    private String keyHex = "";

    private boolean blePaakEnabled = false;
    private boolean remoteMode = false;
    private boolean remoteMonitorEnabled = false;
    private boolean remoteRunning = false;
    private String transportMode = "ble";
    private String remoteLanBaseUrl = "";
    private String remoteMqttUrl = "";
    private String remoteMqttUsername = "";
    private String remoteMqttPassword = "";
    private String remoteMqttPrefix = "cando";
    private String remoteMqttDeviceId = "";
    private boolean remoteOnline = false;
    private volatile boolean lanPollInFlight = false;
    private int lanPollFailures = 0;
    private final Runnable remoteLanPollRunnable = this::runLanPollTick;
    private final Runnable mqttEvaluateRunnable = this::evaluateMqttStates;
    private final Runnable mqttRetryRunnable = this::retryMqttConnect;
    private MqttAsyncClient mqttClient = null;
    private boolean mqttConnected = false;
    private boolean mqttDeviceOnline = false;
    private boolean mqttConnecting = false;
    private long mqttRetryDelayMs = MQTT_RETRY_MIN_MS;
    private final Map<String, String> mqttStates = new HashMap<>();
    private final ExecutorService remoteExecutor = Executors.newSingleThreadExecutor();

    public static boolean isRunning() {
        return sRunning;
    }

    public static boolean isStandbyMode() {
        return sRunning && sStandbyMode;
    }

    public static boolean isConnected() {
        return sConnected;
    }

    public static boolean isAuthenticated() {
        return sAuthenticated;
    }

    public static boolean isBleActive() {
        return sBleActive;
    }

    public static boolean isRemoteActive() {
        return sRemoteActive;
    }

    /**
     * Checks whether stored configuration has either valid BLE credentials + permission
     * or a complete Remote (LAN/MQTT) config so callers avoid calling startForegroundService()
     * when the service cannot legally run.
     */
    public static boolean canStartWithCurrentConfig(Context context) {
        if (context == null) return false;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String bleId = prefs.getString(KEY_BLE_DEVICE_ID, "");
        String pid = prefs.getString(KEY_PHONE_ID, "");
        String key = prefs.getString(KEY_SECRET_HEX, "");
        boolean bleCredsReady = bleId != null && !bleId.isEmpty()
            && pid != null && !pid.isEmpty()
            && key != null && key.length() == 64;
        boolean blePermReady = Build.VERSION.SDK_INT < Build.VERSION_CODES.S
            || ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
        if (bleCredsReady && blePermReady) {
            return true;
        }
        String mode = BackgroundRemoteStore.getTransportMode(context);
        if ("lan".equals(mode)) {
            return !BackgroundRemoteStore.getLanBaseUrl(context).isEmpty();
        }
        if ("mqtt".equals(mode)) {
            return !BackgroundRemoteStore.getMqttUrl(context).isEmpty()
                && !BackgroundRemoteStore.getMqttDeviceId(context).isEmpty();
        }
        return false;
    }

    /**
     * Transitions an already-running foreground service from STANDBY into active background
     * BLE/Remote operation strictly in-process without needing a background
     * ContextCompat.startForegroundService() call (which Android 12-16 blocks on screen lock).
     */
    public static boolean activateFromStandby(Context context) {
        PaakBackgroundService svc = sInstance;
        if (svc == null || !sRunning) {
            return false;
        }
        svc.mainHandler.post(svc::activateBackgroundTransportOnMain);
        return true;
    }

    /**
     * Transitions an already-running foreground service into quiet STANDBY mode (closing
     * background GATT/Remote transports so the foreground UI has exclusive BLE access, while
     * keeping the foreground service alive for instant lock-screen handoff).
     */
    public static boolean enterStandbyIfRunning() {
        PaakBackgroundService svc = sInstance;
        if (svc == null || !sRunning) {
            return false;
        }
        svc.mainHandler.post(svc::enterStandbyOnMain);
        return true;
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
        return executeOnActiveGattInternal(cmdJson, reqId, expectSync, false, callback);
    }

    /**
     * Same as executeOnActiveGatt, but keeps EVENT_STATE open for QUICK_OP_IDLE_UNSUB_MS after
     * completion so 1 Hz streaming updates (such as HUD navigation) can log ack outcomes without
     * thrashing CCCD enable/disable between turns.
     */
    public static boolean executeStreamingOnActiveGatt(
        String cmdJson,
        int reqId,
        CanDoBleCommandRunner.Callback callback
    ) {
        return executeOnActiveGattInternal(cmdJson, reqId, false, true, callback);
    }

    private static boolean executeOnActiveGattInternal(
        String cmdJson,
        int reqId,
        boolean expectSync,
        boolean keepStateOpen,
        CanDoBleCommandRunner.Callback callback
    ) {
        PaakBackgroundService svc = sInstance;
        if (svc == null || !sRunning || !sConnected || !sAuthenticated || svc.bluetoothGatt == null) {
            return false;
        }
        svc.mainHandler.post(() -> svc.enqueueQuickOpOnMain(cmdJson, reqId, expectSync, keepStateOpen, callback));
        return true;
    }

    public static String getLinkDebugState() {
        PaakBackgroundService svc = sInstance;
        if (svc == null) return "bg=null";
        return "bg(run=" + sRunning
            + ",stby=" + sStandbyMode
            + ",conn=" + sConnected
            + ",auth=" + sAuthenticated
            + ",gatt=" + (svc.bluetoothGatt != null)
            + ",mtu=" + svc.negotiatedMtu
            + ",sub=" + svc.stateCharSubscribed + ")";
    }

    public static void notifyDrivingConfigChanged() {
        notifyBackgroundConfigChanged();
    }

    public static void notifyBackgroundConfigChanged() {
        PaakBackgroundService svc = sInstance;
        if (svc != null && sRunning) {
            svc.mainHandler.post(() -> {
                svc.abrpBackoffMs = 0L;
                svc.abrpNextAllowedAtMs = 0L;
                if (!DrivingExtrasStore.isAbrpReady(svc) || !DrivingExtrasStore.isAbrpIncludeGps(svc)) {
                    svc.stopAbrpLocationUpdates();
                }
                if (sAuthenticated) {
                    svc.scheduleNextBackgroundPoll();
                } else if (svc.remoteRunning && "lan".equals(svc.transportMode)) {
                    svc.scheduleNextLanPoll();
                }
            });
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
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        loadConfig();
        loadRemoteConfig();
        lastChargingActive = BackgroundMonitorStore.wasChargingActive(this);
        chargingOngoingShown = lastChargingActive && BackgroundMonitorStore.isChargingStatusEnabled(this);

        boolean bleCredsReady = !bleDeviceId.isEmpty() && !phoneId.isEmpty() && keyHex.length() == 64;
        boolean blePermReady = hasBleConnectPermission();
        blePaakEnabled = bleCredsReady && blePermReady;

        boolean remoteReady = remoteMode && ("lan".equals(transportMode)
            ? !remoteLanBaseUrl.isEmpty()
            : (!remoteMqttUrl.isEmpty() && !remoteMqttDeviceId.isEmpty()));
        remoteMonitorEnabled = remoteReady;

        if (!blePaakEnabled && !remoteMonitorEnabled) {
            if (bleCredsReady && !blePermReady) {
                Log.w(TAG, "Missing BLUETOOTH_CONNECT permission; cannot start connectedDevice FGS");
            } else {
                Log.w(TAG, "Background config incomplete (no valid BLE PaaK or Remote config); stopping service");
            }
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        boolean requestedStandby = ACTION_STANDBY.equals(action);
        String initialText = requestedStandby
            ? ("Connected in app · " + deviceName)
            : (blePaakEnabled
                ? (sAuthenticated ? ("Phone-as-a-Key active · " + deviceName) : ("Connecting to " + deviceName + "…"))
                : "Monitoring in background");

        if (!ensureForegroundPromoted(initialText)) {
            cleanupAndStop();
            return START_NOT_STICKY;
        }

        sRunning = true;
        if (requestedStandby) {
            enterStandbyOnMain();
        } else {
            activateBackgroundTransportOnMain();
        }
        // START_NOT_STICKY prevents Android 14-16 from restarting a killed FGS from the background
        // with a null Intent on lock screen (which throws ForegroundServiceStartNotAllowedException).
        return START_NOT_STICKY;
    }

    private boolean needsBackgroundLocation() {
        return BackgroundMonitorStore.isFindMyCarEnabled(this)
            || (DrivingExtrasStore.isAbrpReady(this) && DrivingExtrasStore.isAbrpIncludeGps(this));
    }

    private boolean ensureForegroundPromoted(String notificationText) {
        Notification notif = buildNotification(notificationText);
        if (foregroundPromoted) {
            updateNotification(notificationText);
            return true;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int fgType = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
                if (needsBackgroundLocation() && hasLocationPermission()) {
                    fgType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
                }
                try {
                    startForeground(NOTIFICATION_ID, notif, fgType);
                } catch (RuntimeException locationErr) {
                    if ((fgType & ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION) != 0) {
                        Log.w(TAG, "Location foreground type not allowed; continuing with connectedDevice only", locationErr);
                        startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
                    } else {
                        throw locationErr;
                    }
                }
            } else {
                startForeground(NOTIFICATION_ID, notif);
            }
            foregroundPromoted = true;
            return true;
        } catch (RuntimeException se) {
            Log.e(TAG, "Cannot start background foreground service", se);
            return false;
        }
    }

    private void enterStandbyOnMain() {
        if (!sRunning) return;
        sStandbyMode = true;
        sBleActive = false;
        sRemoteActive = false;
        failActiveQuickOp("Switched to foreground app");
        stopRemoteTransport();
        stopAbrpLocationUpdates();
        cancelParkLocationRequest();
        closeGatt();
        sConnected = false;
        sAuthenticated = false;
        stateCharSubscribed = false;
        stateCharUnsubscribing = false;
        streamingKeepOpenUntilMs = 0L;
        bgPollInFlight = false;
        bgPollGeneration++;
        awaitingMtuBeforeDiscovery = false;
        negotiatedMtu = 23;
        updateNotification("Connected in app · " + deviceName);
        Log.i(TAG, "PaakBackgroundService entered standby (foreground owns BLE)");
    }

    private void activateBackgroundTransportOnMain() {
        if (!sRunning) return;
        loadConfig();
        loadRemoteConfig();
        boolean bleCredsReady = !bleDeviceId.isEmpty() && !phoneId.isEmpty() && keyHex.length() == 64;
        blePaakEnabled = bleCredsReady && hasBleConnectPermission();
        remoteMonitorEnabled = remoteMode && ("lan".equals(transportMode)
            ? !remoteLanBaseUrl.isEmpty()
            : (!remoteMqttUrl.isEmpty() && !remoteMqttDeviceId.isEmpty()));

        if (!blePaakEnabled && !remoteMonitorEnabled) {
            cleanupAndStop();
            return;
        }

        sStandbyMode = false;
        sBleActive = blePaakEnabled;
        sRemoteActive = remoteMonitorEnabled;

        if (blePaakEnabled) {
            if (bluetoothGatt == null) {
                updateNotification("Connecting to " + deviceName + "…");
                // Use fast direct connect (autoConnect=false) on initial foreground-to-background
                // handoff so driving nav/media resumes in <1s; fall back to autoConnect=true if
                // the car is out of immediate range.
                connectAutoGatt(true);
            } else if (sAuthenticated) {
                updateNotification("Phone-as-a-Key active · " + deviceName);
            }
        } else {
            closeGatt();
        }

        if (remoteMonitorEnabled) {
            if (sConnected && sAuthenticated) {
                stopRemoteTransport();
            } else if (!remoteRunning) {
                startRemoteTransport();
            }
        } else {
            stopRemoteTransport();
        }
    }

    @Override
    public void onDestroy() {
        sRunning = false;
        sStandbyMode = false;
        foregroundPromoted = false;
        sBleActive = false;
        sRemoteActive = false;
        blePaakEnabled = false;
        remoteMonitorEnabled = false;
        failActiveQuickOp("Service stopped");
        stopRemoteTransport();
        stopAbrpLocationUpdates();
        cancelParkLocationRequest();
        closeGatt();
        mainHandler.removeCallbacksAndMessages(null);
        lastChargingActive = false;
        resetBackgroundMonitorState();
        cancelOngoingChargingNotification();
        try {
            remoteExecutor.shutdownNow();
        } catch (Exception ignored) {
        }
        sInstance = null;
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

    private void loadRemoteConfig() {
        transportMode = BackgroundRemoteStore.getTransportMode(this);
        remoteMode = "lan".equals(transportMode) || "mqtt".equals(transportMode);
        remoteLanBaseUrl = BackgroundRemoteStore.getLanBaseUrl(this);
        remoteMqttUrl = BackgroundRemoteStore.getMqttUrl(this);
        remoteMqttUsername = BackgroundRemoteStore.getMqttUsername(this);
        remoteMqttPassword = BackgroundRemoteStore.getMqttPassword(this);
        remoteMqttPrefix = BackgroundRemoteStore.getMqttTopicPrefix(this);
        remoteMqttDeviceId = BackgroundRemoteStore.getMqttDeviceId(this);
    }

    private boolean hasBleConnectPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void runBleReconnect() {
        if (sRunning && !sStandbyMode && blePaakEnabled) {
            connectAutoGatt(false);
        }
    }

    private void handleDirectConnectTimeout() {
        if (!directConnectAttemptActive) return;
        directConnectAttemptActive = false;
        if (sRunning && !sStandbyMode && blePaakEnabled && !sConnected) {
            Log.i(TAG, "Direct background handoff timed out; switching to passive autoConnect=true");
            updateNotification("Listening for " + deviceName + "…");
            connectAutoGatt(false);
        }
    }

    @SuppressLint("MissingPermission")
    private void connectAutoGatt(boolean directConnect) {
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
            boolean useAutoConnect = !directConnect;
            directConnectAttemptActive = directConnect;
            Log.i(TAG, "Starting BLE GATT link (autoConnect=" + useAutoConnect + ") to " + bleDeviceId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                bluetoothGatt = device.connectGatt(this, useAutoConnect, gattCallback, BluetoothDevice.TRANSPORT_LE);
            } else {
                bluetoothGatt = device.connectGatt(this, useAutoConnect, gattCallback);
            }
            if (directConnect) {
                mainHandler.removeCallbacks(directConnectTimeoutRunnable);
                mainHandler.postDelayed(directConnectTimeoutRunnable, DIRECT_CONNECT_TIMEOUT_MS);
            }
        } catch (IllegalArgumentException e) {
            directConnectAttemptActive = false;
            Log.e(TAG, "Invalid BLE device address: " + bleDeviceId, e);
            blePaakEnabled = false;
            sBleActive = false;
            if (!remoteMonitorEnabled) {
                cleanupAndStop();
            }
        }
    }

    @SuppressLint("MissingPermission")
    private void closeGatt() {
        mainHandler.removeCallbacks(bgPollRunnable);
        mainHandler.removeCallbacks(bleReconnectRunnable);
        mainHandler.removeCallbacks(directConnectTimeoutRunnable);
        mainHandler.removeCallbacks(mtuFallbackRunnable);
        mainHandler.removeCallbacks(quickIdleUnsubRunnable);
        streamingKeepOpenUntilMs = 0L;
        bgPollInFlight = false;
        bgPollGeneration++;
        directConnectAttemptActive = false;
        if (!remoteRunning) {
            cancelParkLocationRequest();
        }
        BluetoothGatt g = bluetoothGatt;
        bluetoothGatt = null;
        if (g != null) {
            try {
                g.disconnect();
            } catch (Exception ignored) {
            }
            try {
                g.close();
            } catch (Exception ignored) {
            }
        }
    }

    private void cleanupAndStop() {
        blePaakEnabled = false;
        remoteMonitorEnabled = false;
        stopRemoteTransport();
        cancelParkLocationRequest();
        closeGatt();
        mainHandler.removeCallbacksAndMessages(null);
        sRunning = false;
        sStandbyMode = false;
        foregroundPromoted = false;
        sConnected = false;
        sAuthenticated = false;
        sBleActive = false;
        sRemoteActive = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (RuntimeException ignored) {
        }
        stopSelf();
    }

    @SuppressLint("MissingPermission")
    private void proceedDiscoveryAfterMtuFallback() {
        if (!awaitingMtuBeforeDiscovery) return;
        awaitingMtuBeforeDiscovery = false;
        BluetoothGatt g = bluetoothGatt;
        if (g != null && sConnected) {
            Log.w(TAG, "MTU callback timed out; proceeding with service discovery (mtu=" + negotiatedMtu + ")");
            try {
                g.discoverServices();
            } catch (Exception e) {
                Log.w(TAG, "discoverServices failed after MTU timeout", e);
            }
        }
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
            if (gatt != bluetoothGatt || sStandbyMode) {
                // Ignore callbacks from a previously closed/replaced GATT handle
                if (gatt != bluetoothGatt) {
                    try {
                        gatt.close();
                    } catch (Exception ignored) {
                    }
                }
                return;
            }
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                directConnectAttemptActive = false;
                mainHandler.removeCallbacks(directConnectTimeoutRunnable);
                sConnected = true;
                sAuthenticated = false;
                negotiatedMtu = 23;
                awaitingMtuBeforeDiscovery = false;
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                Log.i(TAG, "Silent background BLE connected; requesting MTU 247");
                updateNotification("Connected to " + deviceName + " — authenticating…");
                boolean mtuRequested = false;
                try {
                    mtuRequested = gatt.requestMtu(247);
                } catch (Exception e) {
                    Log.w(TAG, "requestMtu(247) failed; proceeding to service discovery", e);
                }
                if (mtuRequested) {
                    awaitingMtuBeforeDiscovery = true;
                    mainHandler.postDelayed(mtuFallbackRunnable, 1_200L);
                } else {
                    gatt.discoverServices();
                }
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                boolean wasDirect = directConnectAttemptActive;
                directConnectAttemptActive = false;
                mainHandler.removeCallbacks(directConnectTimeoutRunnable);
                sConnected = false;
                sAuthenticated = false;
                stateCharSubscribed = false;
                stateCharUnsubscribing = false;
                streamingKeepOpenUntilMs = 0L;
                bgPollInFlight = false;
                bgPollGeneration++;
                awaitingMtuBeforeDiscovery = false;
                negotiatedMtu = 23;
                abrpParkedIdleCount = 0;
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                mainHandler.removeCallbacks(quickIdleUnsubRunnable);
                mainHandler.removeCallbacks(bgPollRunnable);
                failActiveQuickOp("BLE disconnected");
                Log.i(TAG, "Background BLE disconnected (status=" + status + ", wasDirect=" + wasDirect + ")");
                if (remoteMonitorEnabled && sRunning) {
                    // Hand off out-of-range status monitoring to LAN/MQTT while autoConnect keeps listening
                    lastMonitorStates = null;
                    parkLastGear = null;
                    parkPushPending = false;
                    updateNotification("Listening for " + deviceName + "…");
                    mainHandler.post(PaakBackgroundService.this::startRemoteTransport);
                } else {
                    cancelParkLocationRequest();
                    resetBackgroundMonitorState();
                    lastChargingActive = false;
                    BackgroundMonitorStore.setChargingActive(getApplicationContext(), false);
                    cancelOngoingChargingNotification();
                    updateNotification("Listening for " + deviceName + "…");
                }
                if ((wasDirect || status != BluetoothGatt.GATT_SUCCESS) && sRunning && !sStandbyMode && blePaakEnabled) {
                    // Direct connect failed/disconnected or GATT 133 error: transition cleanly to passive autoConnect=true
                    mainHandler.removeCallbacks(bleReconnectRunnable);
                    mainHandler.postDelayed(bleReconnectRunnable, wasDirect ? 800L : 3_000L);
                }
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onMtuChanged(BluetoothGatt gatt, int mtu, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS && mtu >= 23) {
                negotiatedMtu = mtu;
            }
            Log.i(TAG, "Background BLE MTU changed: mtu=" + mtu + " status=" + status);
            if (awaitingMtuBeforeDiscovery) {
                awaitingMtuBeforeDiscovery = false;
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                if (sConnected) {
                    gatt.discoverServices();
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
                boolean started;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    started = gatt.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                        == android.bluetooth.BluetoothStatusCodes.SUCCESS;
                } else {
                    cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                    started = gatt.writeDescriptor(cccd);
                }
                if (!started) {
                    Log.w(TAG, "AUTH CCCD write failed to start; reading AUTH nonce directly");
                    gatt.readCharacteristic(authChar);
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
                mainHandler.post(() -> {
                    if (stateCharUnsubscribing) {
                        stateCharUnsubscribing = false;
                        PendingQuickOp next = (sConnected && sAuthenticated && activeQuickOp == null)
                            ? quickOpQueue.pollFirst()
                            : null;
                        if (next != null) {
                            startQuickOpOnMain(next.cmdJson, next.reqId, next.expectSync, next.keepStateOpen, next.callback);
                        }
                        return;
                    }
                    ActiveQuickOp op = activeQuickOp;
                    if (op != null && !op.awaitingDisable) {
                        if (status != BluetoothGatt.GATT_SUCCESS) {
                            stateCharSubscribed = false;
                            finishQuickOp(gatt, false, "EVENT_STATE subscribe failed (status=" + status + ")", null);
                        } else {
                            writeQuickCmdNow(gatt, op);
                        }
                    }
                });
            }
        }

        @Override
        public void onCharacteristicWrite(
            @NonNull BluetoothGatt gatt,
            @NonNull BluetoothGattCharacteristic characteristic,
            int status
        ) {
            if (CHAR_CMD_UUID.equals(characteristic.getUuid()) && status != BluetoothGatt.GATT_SUCCESS) {
                finishQuickOp(gatt, false, "CMD write error (status=" + status + ")", null);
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
                // Local BLE link is live: pause remote transport to avoid duplicate polling/alerts
                mainHandler.post(this::stopRemoteTransport);
                updateNotification("Phone-as-a-Key active · " + deviceName);
                mainHandler.post(this::scheduleNextBackgroundPoll);
            } else if ("auth_err".equals(type)) {
                sAuthenticated = false;
                Log.w(TAG, "Silent background PaaK AUTH rejected: " + obj.optString("reason", "unknown"));
                updateNotification("Key rejected — open CAN Do to re-pair");
            }
        } catch (Exception e) {
            Log.w(TAG, "Malformed AUTH notify", e);
        }
    }

    private void scheduleNextBackgroundPoll() {
        mainHandler.removeCallbacks(bgPollRunnable);
        if (!sRunning || !sConnected || !sAuthenticated) {
            return;
        }
        boolean abrp = DrivingExtrasStore.isAbrpReady(this);
        boolean monitoring = BackgroundMonitorStore.needsMonitoring(this);
        if (!abrp && !monitoring) {
            return;
        }
        long delayMs = Long.MAX_VALUE;
        if (abrp) {
            long abrpDelay = abrpParkedIdleCount >= 2
                ? ABRP_PARKED_BACKOFF_MS
                : DrivingExtrasStore.getAbrpIntervalMs(this);
            delayMs = Math.min(delayMs, abrpDelay);
        }
        if (monitoring) {
            long monitorDelay;
            if (lastMonitorStates == null) {
                monitorDelay = BG_INITIAL_POLL_MS;
            } else if (BackgroundMonitor.isActiveForPolling(lastMonitorStates)) {
                monitorDelay = BG_ACTIVE_POLL_MS;
            } else {
                monitorDelay = BG_IDLE_POLL_MS;
            }
            delayMs = Math.min(delayMs, monitorDelay);
        }
        mainHandler.postDelayed(bgPollRunnable, Math.max(1_000L, delayMs));
    }

    private void runBackgroundPollTick() {
        if (!sRunning || !sConnected || !sAuthenticated || bgPollInFlight) {
            return;
        }
        boolean abrp = DrivingExtrasStore.isAbrpReady(this);
        boolean monitoring = BackgroundMonitorStore.needsMonitoring(this);
        if (!abrp && !monitoring) {
            return;
        }
        List<List<String>> batches = BackgroundMonitor.buildStateSyncBatches();
        if (batches.isEmpty()) {
            scheduleNextBackgroundPoll();
            return;
        }
        bgPollInFlight = true;
        int pollGen = bgPollGeneration;
        runBackgroundPollBatch(batches, 0, new JSONObject(), false, pollGen);
    }

    private void runBackgroundPollBatch(
        List<List<String>> batches,
        int index,
        JSONObject mergedStates,
        boolean anySuccess,
        int pollGen
    ) {
        if (pollGen != bgPollGeneration || !sRunning || !sConnected || !sAuthenticated) {
            if (pollGen == bgPollGeneration) {
                bgPollInFlight = false;
            }
            return;
        }
        if (index >= batches.size()) {
            bgPollInFlight = false;
            if (anySuccess && mergedStates.length() > 0) {
                QuickAccessStore.applyEntityStates(getApplicationContext(), mergedStates);
                Map<String, String> stateMap = jsonToStringMap(mergedStates);
                lastMonitorStates = stateMap;
                maybeUploadAbrp(stateMap);
                handleBackgroundStates(stateMap);
            }
            scheduleNextBackgroundPoll();
            return;
        }
        int reqId = sBgAbrpReqId.incrementAndGet();
        String syncJson = BackgroundMonitor.buildStateSyncJson(reqId, batches.get(index));
        // Keep keepStateOpen=false so non-streaming polls still unsubscribe immediately after the
        // final batch; intermediate batches chain synchronously inside finishQuickOp() before the
        // unsubscribe check runs, and active streaming ops hold EVENT_STATE via streamingKeepOpenUntilMs.
        enqueueQuickOpOnMain(syncJson, reqId, true, false, (ok, message, syncedStates) -> {
            if (pollGen != bgPollGeneration) {
                return;
            }
            boolean nextAnySuccess = anySuccess;
            if (ok && syncedStates != null) {
                nextAnySuccess = true;
                Iterator<String> keys = syncedStates.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    try {
                        mergedStates.put(k, syncedStates.opt(k));
                    } catch (Exception ignored) {
                    }
                }
            }
            runBackgroundPollBatch(batches, index + 1, mergedStates, nextAnySuccess, pollGen);
        });
    }

    private void maybeUploadAbrp(Map<String, String> stateMap) {
        if (!DrivingExtrasStore.isAbrpReady(this)) {
            stopAbrpLocationUpdates();
            return;
        }
        boolean active = AbrpNativeUploader.isVehicleActiveForAbrp(stateMap);
        if (!active) {
            abrpParkedIdleCount = Math.min(10, abrpParkedIdleCount + 1);
            if (abrpParkedIdleCount >= 2) {
                stopAbrpLocationUpdates();
            }
            return;
        }
        abrpParkedIdleCount = 0;
        if (DrivingExtrasStore.isAbrpIncludeGps(this)) {
            ensureAbrpLocationUpdates();
        } else {
            stopAbrpLocationUpdates();
        }
        if (abrpUploadInFlight) {
            return;
        }
        long nowMs = System.currentTimeMillis();
        if (nowMs < abrpNextAllowedAtMs) {
            return;
        }
        AbrpNativeUploader.GpsFix gps = DrivingExtrasStore.isAbrpIncludeGps(this)
            ? getCurrentAbrpGpsFix()
            : null;
        String tlm = AbrpNativeUploader.buildAbrpTlmJson(stateMap, nowMs / 1000L, gps);
        if (tlm == null) {
            return;
        }
        abrpUploadInFlight = true;
        final long intervalMs = DrivingExtrasStore.getAbrpIntervalMs(this);
        AbrpNativeUploader.uploadAsync(
            DrivingExtrasStore.getAbrpToken(this),
            DrivingExtrasStore.getEffectiveAbrpApiKey(this),
            tlm,
            (uploadOk, httpCode, errorMsg) -> mainHandler.post(() -> {
                abrpUploadInFlight = false;
                long doneMs = System.currentTimeMillis();
                if (uploadOk) {
                    abrpBackoffMs = 0L;
                    abrpNextAllowedAtMs = doneMs + intervalMs;
                    DrivingExtrasStore.recordAbrpSuccess(getApplicationContext(), doneMs);
                } else {
                    abrpBackoffMs = abrpBackoffMs == 0L
                        ? 15_000L
                        : Math.min(60_000L, abrpBackoffMs * 2L);
                    abrpNextAllowedAtMs = doneMs + abrpBackoffMs;
                    DrivingExtrasStore.recordAbrpError(getApplicationContext(), errorMsg);
                    Log.w(TAG, "Background ABRP upload failed: " + errorMsg);
                }
            })
        );
    }

    @SuppressLint("MissingPermission")
    private void ensureAbrpLocationUpdates() {
        if (abrpLocationUpdatesActive || !hasLocationPermission()) {
            return;
        }
        LocationManager locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (locationManager == null) {
            return;
        }
        String provider = pickLocationProvider(locationManager);
        if (provider == null) {
            return;
        }
        try {
            long minTimeMs = Math.max(5_000L, DrivingExtrasStore.getAbrpIntervalMs(this));
            locationManager.requestLocationUpdates(provider, minTimeMs, 10f, abrpLocationListener, Looper.getMainLooper());
            abrpLocationUpdatesActive = true;
        } catch (Exception e) {
            Log.w(TAG, "Unable to start background ABRP GPS updates", e);
        }
    }

    private void stopAbrpLocationUpdates() {
        if (!abrpLocationUpdatesActive) {
            return;
        }
        abrpLocationUpdatesActive = false;
        try {
            LocationManager locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (locationManager != null) {
                locationManager.removeUpdates(abrpLocationListener);
            }
        } catch (Exception ignored) {
        }
    }

    private AbrpNativeUploader.GpsFix getCurrentAbrpGpsFix() {
        if (!hasLocationPermission()) {
            return null;
        }
        long now = System.currentTimeMillis();
        Location loc = abrpLatestLocation;
        if (loc != null) {
            long age = now - loc.getTime();
            if (age < -60_000L || age > BG_LOCATION_MAX_AGE_MS) {
                loc = null;
            }
        }
        if (loc == null) {
            LocationManager locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (locationManager != null) {
                loc = getRecentLastKnownLocation(locationManager);
            }
        }
        if (loc == null) {
            return null;
        }
        return new AbrpNativeUploader.GpsFix(
            loc.getLatitude(),
            loc.getLongitude(),
            loc.hasAltitude() ? loc.getAltitude() : null,
            loc.hasBearing() ? (double) loc.getBearing() : null,
            loc.hasSpeed() && loc.getSpeed() >= 0f ? loc.getSpeed() * 3.6 : null
        );
    }

    private void handleBackgroundStates(Map<String, String> stateMap) {
        Map<String, String> states = stateMap != null ? stateMap : new HashMap<>();
        handleBackgroundCharging(states);
        handleBackgroundParkLocation(states);
    }

    private void handleBackgroundCharging(Map<String, String> states) {
        boolean enabled = BackgroundMonitorStore.isChargingStatusEnabled(this);
        boolean notifyComplete = BackgroundMonitorStore.isChargingNotifyComplete(this);
        if (!enabled && !notifyComplete) {
            if (chargingOngoingShown) {
                cancelOngoingChargingNotification();
            }
            lastChargingActive = false;
            BackgroundMonitorStore.setChargingActive(this, false);
            return;
        }
        if (!BackgroundMonitor.hasChargingState(states)) {
            return;
        }
        BackgroundMonitor.ChargingSnapshot snapshot = BackgroundMonitor.buildChargingSnapshot(states);
        if (enabled && snapshot.charging) {
            showOngoingChargingNotification(snapshot);
            chargingOngoingShown = true;
        } else if (chargingOngoingShown) {
            cancelOngoingChargingNotification();
        }
        boolean wasCharging = lastChargingActive;
        BackgroundMonitorStore.setChargingActive(this, snapshot.charging);
        if (snapshot.charging) {
            lastChargingActive = true;
            return;
        }
        lastChargingActive = false;
        if (wasCharging && notifyComplete) {
            postChargingCompleteNotification(states);
        }
    }

    private void handleBackgroundParkLocation(Map<String, String> states) {
        if (!BackgroundMonitorStore.isFindMyCarEnabled(this)) {
            parkLastGear = null;
            parkPushPending = false;
            return;
        }
        String gearRaw = firstNonEmpty(
            states.get("vehicle_gear_state"),
            states.get("gear_shifter_dial"),
            states.get("selected_gear")
        );
        String speedRaw = firstNonEmpty(
            states.get("cluster_vehicle_speed"),
            states.get("vehicle_speed")
        );
        String gear = BackgroundMonitor.parseGear(gearRaw);
        Double speed = BackgroundMonitor.parseSpeedKph(speedRaw);
        boolean parked = BackgroundMonitor.isParked(gear, speed);
        BackgroundMonitor.ParkTrackerResult tracker = BackgroundMonitor.updateParkTracker(
            parkLastGear,
            parkPushPending,
            gear,
            parked
        );
        parkLastGear = tracker.lastGear;
        parkPushPending = tracker.pending;
        if (tracker.shouldPush) {
            Log.i(TAG, "Car entered Park in background; requesting fresh phone location");
            requestParkLocationPush();
        }
    }

    private void resetBackgroundMonitorState() {
        lastMonitorStates = null;
        parkLastGear = null;
        parkPushPending = false;
        chargingOngoingShown = false;
    }

    @SuppressLint("MissingPermission")
    private void requestParkLocationPush() {
        if (!isLinkReady()) return;
        if (!BackgroundMonitorStore.isFindMyCarEnabled(this)) return;
        if (!hasLocationPermission()) {
            Log.w(TAG, "Location permission missing; background park location skipped");
            return;
        }
        if (parkLocationRequestInFlight) {
            parkLocationPending = true;
            return;
        }
        LocationManager locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (locationManager == null) return;
        String provider = pickLocationProvider(locationManager);
        if (provider == null) {
            Location cached = getRecentLastKnownLocation(locationManager);
            if (cached != null) {
                sendParkLocation(cached);
            }
            return;
        }
        parkLocationRequestInFlight = true;
        final CancellationSignal cancel = new CancellationSignal();
        parkLocationCancel = cancel;
        Runnable timeout = () -> {
            if (parkLocationCancel == cancel) {
                cancel.cancel();
                parkLocationCancel = null;
                finishParkLocationRequest(null);
            }
        };
        parkLocationTimeoutRunnable = timeout;
        mainHandler.postDelayed(timeout, BG_LOCATION_TIMEOUT_MS);
        try {
            LocationManagerCompat.getCurrentLocation(
                locationManager,
                provider,
                cancel,
                ContextCompat.getMainExecutor(this),
                this::finishParkLocationRequest
            );
        } catch (Exception e) {
            Log.w(TAG, "Background location request failed", e);
            finishParkLocationRequest(null);
        }
    }

    private void finishParkLocationRequest(@Nullable Location fresh) {
        if (!parkLocationRequestInFlight) return;
        parkLocationRequestInFlight = false;
        if (parkLocationCancel != null) {
            try {
                parkLocationCancel.cancel();
            } catch (Exception ignored) {
            }
            parkLocationCancel = null;
        }
        if (parkLocationTimeoutRunnable != null) {
            mainHandler.removeCallbacks(parkLocationTimeoutRunnable);
            parkLocationTimeoutRunnable = null;
        }
        if (!isLinkReady() || !BackgroundMonitorStore.isFindMyCarEnabled(this)) {
            parkLocationPending = false;
            return;
        }
        Location chosen = fresh;
        if (chosen == null) {
            LocationManager locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (locationManager != null) {
                chosen = getRecentLastKnownLocation(locationManager);
            }
        }
        if (chosen != null) {
            sendParkLocation(chosen);
        }
        if (parkLocationPending) {
            parkLocationPending = false;
            requestParkLocationPush();
        }
    }

    private void sendParkLocation(Location location) {
        if (location == null || !isLinkReady()) return;
        if (!BackgroundMonitorStore.isFindMyCarEnabled(this)) return;
        if (!(sConnected && sAuthenticated)) {
            if (remoteRunning && remoteOnline) {
                sendRemoteParkLocation(location);
            }
            return;
        }
        int reqId = sBgLocationReqId.incrementAndGet();
        String json = BackgroundMonitor.buildLocationJson(
            reqId,
            location.getLatitude(),
            location.getLongitude(),
            location.hasAccuracy() ? location.getAccuracy() : -1.0,
            location.hasAccuracy(),
            System.currentTimeMillis()
        );
        if (json == null) return;
        enqueueQuickOpOnMain(json, reqId, false, (ok, message, syncedStates) -> {
            Log.i(TAG, "Background park location push " + (ok ? "sent" : "failed: " + message));
        });
    }

    private void cancelParkLocationRequest() {
        if (parkLocationCancel != null) {
            try {
                parkLocationCancel.cancel();
            } catch (Exception ignored) {
            }
            parkLocationCancel = null;
        }
        if (parkLocationTimeoutRunnable != null) {
            mainHandler.removeCallbacks(parkLocationTimeoutRunnable);
            parkLocationTimeoutRunnable = null;
        }
        parkLocationRequestInFlight = false;
        parkLocationPending = false;
    }

    @SuppressLint("MissingPermission")
    private Location getRecentLastKnownLocation(LocationManager locationManager) {
        if (!hasLocationPermission()) return null;
        long now = System.currentTimeMillis();
        Location best = null;
        try {
            for (String provider : locationManager.getProviders(true)) {
                try {
                    Location candidate = locationManager.getLastKnownLocation(provider);
                    if (candidate == null) continue;
                    long age = now - candidate.getTime();
                    if (age < -60_000L || age > BG_LOCATION_MAX_AGE_MS) continue;
                    if (best == null || candidate.getTime() > best.getTime()) {
                        best = candidate;
                    }
                } catch (SecurityException ignored) {
                }
            }
        } catch (Exception ignored) {
        }
        return best;
    }

    private String pickLocationProvider(LocationManager locationManager) {
        boolean fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        try {
            if (fine && locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                return LocationManager.GPS_PROVIDER;
            }
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                return LocationManager.NETWORK_PROVIDER;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private boolean isLinkReady() {
        if (!sRunning) return false;
        if (sConnected && sAuthenticated) return true;
        return remoteRunning && remoteOnline;
    }

    private void startRemoteTransport() {
        if (!sRunning || !remoteMonitorEnabled || (sConnected && sAuthenticated)) return;
        remoteRunning = true;
        resetRemoteMonitorForOffline();
        cancelOngoingChargingNotification();
        if ("lan".equals(transportMode)) {
            lanPollFailures = 0;
            mainHandler.postDelayed(remoteLanPollRunnable, REMOTE_INITIAL_POLL_MS);
        } else if ("mqtt".equals(transportMode)) {
            mqttConnected = false;
            mqttDeviceOnline = false;
            mqttRetryDelayMs = MQTT_RETRY_MIN_MS;
            connectMqtt();
        }
    }

    private void resetRemoteMonitorForOffline() {
        remoteOnline = false;
        parkLastGear = null;
        parkPushPending = false;
        lastMonitorStates = null;
        lastChargingActive = false;
        chargingOngoingShown = false;
        BackgroundMonitorStore.setChargingActive(this, false);
        mainHandler.removeCallbacks(mqttEvaluateRunnable);
    }

    private void handleRemoteLinkLost() {
        resetRemoteMonitorForOffline();
        cancelOngoingChargingNotification();
    }

    private void stopRemoteTransport() {
        remoteRunning = false;
        remoteOnline = false;
        mainHandler.removeCallbacks(remoteLanPollRunnable);
        mainHandler.removeCallbacks(mqttEvaluateRunnable);
        mainHandler.removeCallbacks(mqttRetryRunnable);
        lanPollInFlight = false;
        mqttDeviceOnline = false;
        mqttStates.clear();
        closeMqttClient();
    }

    private void closeMqttClient() {
        MqttAsyncClient client = mqttClient;
        mqttClient = null;
        mqttConnected = false;
        mqttConnecting = false;
        if (client != null) {
            try {
                client.disconnectForcibly(0, 500);
            } catch (Exception ignored) {
            }
            try {
                client.close(true);
            } catch (Exception ignored) {
            }
        }
    }

    private void handleRemoteStates(Map<String, String> states) {
        if (states == null || (sConnected && sAuthenticated)) return;
        lastMonitorStates = states;
        maybeUploadAbrp(states);
        handleBackgroundCharging(states);
        handleBackgroundParkLocation(states);
    }

    private void runLanPollTick() {
        if (!sRunning || !remoteRunning || !"lan".equals(transportMode)) return;
        if (lanPollInFlight || remoteLanBaseUrl.isEmpty()) return;
        lanPollInFlight = true;
        final String url = remoteLanBaseUrl + "/api/states";
        remoteExecutor.execute(() -> {
            Map<String, String> parsed = null;
            try {
                String body = httpGet(url, HTTP_TIMEOUT_MS, HTTP_TIMEOUT_MS);
                parsed = BackgroundRemoteParser.parseLanStatesJson(body);
            } catch (Exception e) {
                Log.w(TAG, "Background LAN poll failed: " + e.getMessage());
            }
            final Map<String, String> result = parsed;
            mainHandler.post(() -> {
                lanPollInFlight = false;
                if (!sRunning || !remoteRunning || !"lan".equals(transportMode)) return;
                if (result != null) {
                    boolean wasOnline = remoteOnline;
                    lanPollFailures = 0;
                    remoteOnline = true;
                    if (!wasOnline) {
                        updateNotification(blePaakEnabled
                            ? ("Listening for " + deviceName + " · Remote active")
                            : "Background monitoring active");
                    }
                    handleRemoteStates(result);
                } else {
                    lanPollFailures++;
                    if (lanPollFailures == 2) {
                        handleRemoteLinkLost();
                        updateNotification(blePaakEnabled
                            ? ("Listening for " + deviceName + "…")
                            : ("Waiting for " + remoteDeviceLabel() + "…"));
                    }
                }
                scheduleNextLanPoll();
            });
        });
    }

    private void scheduleNextLanPoll() {
        mainHandler.removeCallbacks(remoteLanPollRunnable);
        if (!sRunning || !remoteRunning || !"lan".equals(transportMode)) return;
        long delayMs;
        if (lanPollFailures > 0) {
            delayMs = BG_ACTIVE_POLL_MS;
        } else if (lastMonitorStates == null || BackgroundMonitor.isActiveForPolling(lastMonitorStates)) {
            delayMs = BG_ACTIVE_POLL_MS;
            if (DrivingExtrasStore.isAbrpReady(this) && abrpParkedIdleCount < 2) {
                delayMs = Math.min(delayMs, DrivingExtrasStore.getAbrpIntervalMs(this));
            }
        } else {
            delayMs = BG_IDLE_POLL_MS;
        }
        mainHandler.postDelayed(remoteLanPollRunnable, delayMs);
    }

    private void sendRemoteParkLocation(Location location) {
        long timestampMs = System.currentTimeMillis();
        double accuracy = location.hasAccuracy() ? location.getAccuracy() : -1.0;
        String payload = BackgroundMonitor.buildLocationRestJson(
            location.getLatitude(),
            location.getLongitude(),
            accuracy,
            location.hasAccuracy(),
            timestampMs
        );
        if (payload == null) return;
        if ("lan".equals(transportMode)) {
            if (remoteLanBaseUrl.isEmpty()) return;
            final String url = remoteLanBaseUrl + "/api/location";
            remoteExecutor.execute(() -> {
                boolean ok = httpPostJson(url, payload, HTTP_TIMEOUT_MS, HTTP_TIMEOUT_MS);
                Log.i(TAG, "Background LAN park location push " + (ok ? "sent" : "failed"));
            });
            return;
        }
        if ("mqtt".equals(transportMode)) {
            MqttAsyncClient client = mqttClient;
            if (client == null || !client.isConnected()) return;
            String topic = remoteMqttPrefix + "/" + remoteMqttDeviceId + "/set/phone_location";
            try {
                client.publish(
                    topic,
                    payload.getBytes(StandardCharsets.UTF_8),
                    0,
                    false,
                    null,
                    new IMqttActionListener() {
                        @Override
                        public void onSuccess(IMqttToken asyncActionToken) {
                            Log.i(TAG, "Background MQTT park location push sent");
                        }

                        @Override
                        public void onFailure(IMqttToken asyncActionToken, Throwable exception) {
                            Log.w(TAG, "Background MQTT park location push failed", exception);
                        }
                    }
                );
            } catch (Exception e) {
                Log.w(TAG, "Background MQTT park location publish failed", e);
            }
        }
    }

    private void connectMqtt() {
        if (!sRunning || !remoteRunning || !"mqtt".equals(transportMode)) return;
        if (mqttConnecting) return;
        mainHandler.removeCallbacks(mqttRetryRunnable);
        closeMqttClient();
        if (remoteMqttUrl.isEmpty() || remoteMqttDeviceId.isEmpty()) return;
        mqttConnecting = true;
        try {
            String clientId = "cando_mobile_bg_" + Long.toHexString(System.nanoTime());
            MqttAsyncClient client = new MqttAsyncClient(
                remoteMqttUrl,
                clientId,
                new MemoryPersistence()
            );
            mqttClient = client;
            client.setCallback(new MqttCallbackExtended() {
                @Override
                public void connectComplete(boolean reconnect, String serverURI) {
                    mainHandler.post(() -> {
                        mqttConnecting = false;
                        if (!sRunning || mqttClient != client) return;
                        mqttRetryDelayMs = MQTT_RETRY_MIN_MS;
                        subscribeMqtt(client);
                    });
                }

                @Override
                public void connectionLost(Throwable cause) {
                    Log.w(TAG, "Background MQTT connection lost", cause);
                    mainHandler.post(() -> {
                        if (mqttClient != client) return;
                        mqttConnected = false;
                        mqttStates.clear();
                        handleRemoteLinkLost();
                        updateNotification(blePaakEnabled
                            ? ("Listening for " + deviceName + "…")
                            : "Waiting for MQTT connection…");
                        scheduleMqttReconnect();
                    });
                }

                @Override
                public void messageArrived(String topic, MqttMessage message) {
                    if (message == null) return;
                    String payload = new String(message.getPayload(), StandardCharsets.UTF_8);
                    mainHandler.post(() -> {
                        if (mqttClient != client) return;
                        handleMqttMessage(topic, payload);
                    });
                }

                @Override
                public void deliveryComplete(IMqttDeliveryToken token) {
                }
            });
            MqttConnectOptions options = new MqttConnectOptions();
            options.setMqttVersion(MqttConnectOptions.MQTT_VERSION_3_1_1);
            options.setCleanSession(true);
            options.setAutomaticReconnect(false);
            options.setConnectionTimeout(8);
            options.setKeepAliveInterval(30);
            if (!remoteMqttUsername.isEmpty()) options.setUserName(remoteMqttUsername);
            if (!remoteMqttPassword.isEmpty()) options.setPassword(remoteMqttPassword.toCharArray());
            client.connect(options, null, new IMqttActionListener() {
                @Override
                public void onSuccess(IMqttToken asyncActionToken) {
                    // connectComplete callback handles subscribe.
                }

                @Override
                public void onFailure(IMqttToken asyncActionToken, Throwable exception) {
                    Log.w(TAG, "Background MQTT connect failed", exception);
                    mainHandler.post(() -> {
                        mqttConnecting = false;
                        if (mqttClient != client) return;
                        remoteOnline = false;
                        scheduleMqttReconnect();
                    });
                }
            });
        } catch (Exception e) {
            mqttConnecting = false;
            Log.e(TAG, "Could not start background MQTT client", e);
            scheduleMqttReconnect();
        }
    }

    private void subscribeMqtt(final MqttAsyncClient client) {
        String stateFilter = remoteMqttPrefix + "/" + remoteMqttDeviceId + "/state/+";
        String statusTopic = remoteMqttPrefix + "/" + remoteMqttDeviceId + "/status";
        try {
            client.subscribe(
                new String[]{stateFilter, statusTopic},
                new int[]{0, 0},
                null,
                new IMqttActionListener() {
                    @Override
                    public void onSuccess(IMqttToken asyncActionToken) {
                        mainHandler.post(() -> {
                            if (!sRunning || mqttClient != client) return;
                            mqttConnected = true;
                            mqttConnecting = false;
                            refreshMqttRemoteOnline();
                            scheduleMqttEvaluate(MQTT_EVALUATE_DEBOUNCE_MS);
                        });
                    }

                    @Override
                    public void onFailure(IMqttToken asyncActionToken, Throwable exception) {
                        Log.w(TAG, "Background MQTT subscribe failed", exception);
                        mainHandler.post(() -> {
                            if (mqttClient != client) return;
                            mqttConnected = false;
                            remoteOnline = false;
                            scheduleMqttReconnect();
                        });
                    }
                }
            );
        } catch (Exception e) {
            Log.w(TAG, "Background MQTT subscribe error", e);
            mqttConnected = false;
            remoteOnline = false;
            scheduleMqttReconnect();
        }
    }

    private void handleMqttMessage(String topic, String payload) {
        if (topic == null) return;
        String statePrefix = remoteMqttPrefix + "/" + remoteMqttDeviceId + "/state/";
        String statusTopic = remoteMqttPrefix + "/" + remoteMqttDeviceId + "/status";
        if (topic.equals(statusTopic)) {
            boolean online = BackgroundRemoteParser.parseMqttStatusOnline(payload);
            mqttDeviceOnline = online;
            refreshMqttRemoteOnline();
            if (online) {
                updateNotification(blePaakEnabled
                    ? ("Listening for " + deviceName + " · Remote active")
                    : "Background monitoring active");
                scheduleMqttEvaluate(MQTT_EVALUATE_DEBOUNCE_MS);
            } else {
                handleRemoteLinkLost();
                updateNotification(blePaakEnabled
                    ? ("Listening for " + deviceName + "…")
                    : ("Waiting for " + remoteDeviceLabel() + "…"));
            }
            return;
        }
        if (topic.startsWith(statePrefix)) {
            String entity = topic.substring(statePrefix.length());
            if (entity.isEmpty()) return;
            mqttStates.put(entity, payload != null ? payload : "");
            if (BackgroundRemoteParser.shouldEvaluateMqttStates(mqttConnected, mqttDeviceOnline)) {
                scheduleMqttEvaluate(MQTT_EVALUATE_DEBOUNCE_MS);
            }
        }
    }

    private void refreshMqttRemoteOnline() {
        remoteOnline = BackgroundRemoteParser.shouldEvaluateMqttStates(mqttConnected, mqttDeviceOnline);
    }

    private void scheduleMqttEvaluate(long delayMs) {
        mainHandler.removeCallbacks(mqttEvaluateRunnable);
        if (!sRunning || !remoteRunning) return;
        mainHandler.postDelayed(mqttEvaluateRunnable, delayMs);
    }

    private void evaluateMqttStates() {
        if (!sRunning || !remoteRunning || !"mqtt".equals(transportMode)) return;
        if (!BackgroundRemoteParser.shouldEvaluateMqttStates(mqttConnected, mqttDeviceOnline)) return;
        handleRemoteStates(new HashMap<>(mqttStates));
    }

    private void scheduleMqttReconnect() {
        if (!sRunning || !remoteRunning || !"mqtt".equals(transportMode)) return;
        long delay = mqttRetryDelayMs;
        mqttRetryDelayMs = Math.min(MQTT_RETRY_MAX_MS, mqttRetryDelayMs * 2);
        mainHandler.removeCallbacks(mqttRetryRunnable);
        mainHandler.postDelayed(mqttRetryRunnable, delay);
    }

    private void retryMqttConnect() {
        if (!sRunning || !remoteRunning || !"mqtt".equals(transportMode)) return;
        connectMqtt();
    }

    private String remoteDeviceLabel() {
        if ("mqtt".equals(transportMode) && !remoteMqttDeviceId.isEmpty()) {
            return remoteMqttDeviceId;
        }
        return deviceName != null && !deviceName.trim().isEmpty() ? deviceName : "CAN Do";
    }

    private static String httpGet(String urlStr, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }
            try (InputStream in = conn.getInputStream();
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    if (out.size() > 512 * 1024) {
                        throw new Exception("Response too large");
                    }
                }
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static boolean httpPostJson(String urlStr, String body, int connectMs, int readMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bytes);
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void showOngoingChargingNotification(BackgroundMonitor.ChargingSnapshot snapshot) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        try {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            ensureChargingChannels(manager);
            String body = BackgroundMonitor.buildChargingBody(
                snapshot,
                BackgroundMonitorStore.getVehicleTitle(this)
            );
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHARGING_ONGOING_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(BackgroundMonitor.buildChargingTitle(snapshot))
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentIntent(buildMainActivityPendingIntent());
            if (snapshot.socPercent != null) {
                int progress = (int) Math.max(0, Math.min(100, Math.round(snapshot.socPercent)));
                builder.setProgress(100, progress, false);
                builder.setSubText(progress + "%");
            }
            NotificationManagerCompat.from(this).notify(CHARGING_ONGOING_NOTIFICATION_ID, builder.build());
        } catch (Exception e) {
            Log.w(TAG, "Could not post background charging notification", e);
        }
    }

    private void postChargingCompleteNotification(Map<String, String> states) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        try {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            ensureChargingChannels(manager);
            String body = BackgroundMonitor.buildChargingCompleteBody(
                states,
                BackgroundMonitorStore.getVehicleTitle(this)
            );
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHARGING_ALERT_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("Charging complete")
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentIntent(buildMainActivityPendingIntent());
            NotificationManagerCompat.from(this).notify(CHARGING_ALERT_NOTIFICATION_ID, builder.build());
        } catch (Exception e) {
            Log.w(TAG, "Could not post charging complete notification", e);
        }
    }

    private void cancelOngoingChargingNotification() {
        chargingOngoingShown = false;
        try {
            NotificationManagerCompat.from(this).cancel(CHARGING_ONGOING_NOTIFICATION_ID);
        } catch (Exception ignored) {
        }
    }

    private void ensureChargingChannels(NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        if (manager.getNotificationChannel(CHARGING_ONGOING_CHANNEL_ID) == null) {
            NotificationChannel ongoing = new NotificationChannel(
                CHARGING_ONGOING_CHANNEL_ID,
                "Charging status",
                NotificationManager.IMPORTANCE_LOW
            );
            ongoing.setDescription("Ongoing charging status from your CAN Do vehicle module");
            ongoing.setShowBadge(false);
            ongoing.enableVibration(false);
            ongoing.setSound(null, null);
            manager.createNotificationChannel(ongoing);
        }
        if (manager.getNotificationChannel(CHARGING_ALERT_CHANNEL_ID) == null) {
            NotificationChannel alerts = new NotificationChannel(
                CHARGING_ALERT_CHANNEL_ID,
                "Charging alerts",
                NotificationManager.IMPORTANCE_HIGH
            );
            alerts.setDescription("Alerts when charging ends");
            manager.createNotificationChannel(alerts);
        }
    }

    private PendingIntent buildMainActivityPendingIntent() {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(this, 0, launch, piFlags);
    }

    private static String firstNonEmpty(String... values) {
        if (values == null) return null;
        for (String value : values) {
            if (value != null && !value.trim().isEmpty()) return value;
        }
        return null;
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
        enqueueQuickOpOnMain(cmdJson, reqId, expectSync, false, callback);
    }

    private void enqueueQuickOpOnMain(
        String cmdJson,
        int reqId,
        boolean expectSync,
        boolean keepStateOpen,
        CanDoBleCommandRunner.Callback callback
    ) {
        if (!sConnected || !sAuthenticated || bluetoothGatt == null) {
            if (callback != null) {
                callback.onComplete(false, "BLE not connected", null);
            }
            return;
        }
        mainHandler.removeCallbacks(quickIdleUnsubRunnable);
        if (activeQuickOp != null || stateCharUnsubscribing) {
            if (quickOpQueue.size() >= MAX_QUEUED_QUICK_OPS) {
                PendingQuickOp dropped = quickOpQueue.pollFirst();
                if (dropped != null && dropped.callback != null) {
                    dropped.callback.onComplete(false, "Superseded by newer command", null);
                }
            }
            quickOpQueue.addLast(new PendingQuickOp(cmdJson, reqId, expectSync, keepStateOpen, callback));
            return;
        }
        startQuickOpOnMain(cmdJson, reqId, expectSync, keepStateOpen, callback);
    }

    @SuppressLint("MissingPermission")
    private void startQuickOpOnMain(
        String cmdJson,
        int reqId,
        boolean expectSync,
        boolean keepStateOpen,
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
        ActiveQuickOp op = new ActiveQuickOp(cmdJson, reqId, expectSync, keepStateOpen, callback, timeout);
        activeQuickOp = op;
        if (keepStateOpen || (callback == null && !expectSync)) {
            streamingKeepOpenUntilMs = SystemClock.elapsedRealtime() + QUICK_OP_IDLE_UNSUB_MS;
        }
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
            boolean started;
            int statusCode = 0;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                statusCode = g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                started = (statusCode == android.bluetooth.BluetoothStatusCodes.SUCCESS);
            } else {
                cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                started = g.writeDescriptor(cccd);
            }
            if (!started) {
                stateCharSubscribed = false;
                finishQuickOp(g, false, "EVENT_STATE CCCD write failed (rc=" + statusCode + ")", null);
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
        boolean started;
        int statusCode = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            statusCode = g.writeCharacteristic(cmdChar, payload, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            started = (statusCode == android.bluetooth.BluetoothStatusCodes.SUCCESS);
        } else {
            cmdChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            cmdChar.setValue(payload);
            started = g.writeCharacteristic(cmdChar);
        }
        if (!started) {
            finishQuickOp(g, false, "CMD writeCharacteristic failed (rc=" + statusCode + ", bytes=" + payload.length + ", mtu=" + negotiatedMtu + ")", null);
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
            if (activeQuickOp != null) {
                return;
            }

            // Drain next queued op on the already-subscribed EVENT_STATE channel if still connected
            PendingQuickOp next = (g != null && sConnected && sAuthenticated) ? quickOpQueue.pollFirst() : null;
            if (next != null) {
                startQuickOpOnMain(next.cmdJson, next.reqId, next.expectSync, next.keepStateOpen, next.callback);
                return;
            }

            // Fail any remaining queued ops if disconnected
            if (g == null || !sConnected) {
                stateCharSubscribed = false;
                stateCharUnsubscribing = false;
                mainHandler.removeCallbacks(quickIdleUnsubRunnable);
                while (!quickOpQueue.isEmpty()) {
                    PendingQuickOp q = quickOpQueue.pollFirst();
                    if (q != null && q.callback != null) {
                        q.callback.onComplete(false, message, null);
                    }
                }
                return;
            }

            // Queue drained: for streaming updates (e.g. 1 Hz HUD nav) or when a streaming
            // keep-open window is still active (e.g. an ABRP/monitor poll ran between nav turns),
            // hold EVENT_STATE open briefly so rapid updates don't thrash CCCD enable/disable,
            // then unsubscribe so ESP32 returns to low-power STANDBY_FAR.
            if (stateCharSubscribed) {
                long nowElapsed = SystemClock.elapsedRealtime();
                long remainingKeepOpenMs = streamingKeepOpenUntilMs - nowElapsed;
                if (op.keepStateOpen || (op.callback == null && !op.expectSync)) {
                    streamingKeepOpenUntilMs = nowElapsed + QUICK_OP_IDLE_UNSUB_MS;
                    mainHandler.removeCallbacks(quickIdleUnsubRunnable);
                    mainHandler.postDelayed(quickIdleUnsubRunnable, QUICK_OP_IDLE_UNSUB_MS);
                } else if (remainingKeepOpenMs > 0L) {
                    mainHandler.removeCallbacks(quickIdleUnsubRunnable);
                    mainHandler.postDelayed(quickIdleUnsubRunnable, Math.max(50L, remainingKeepOpenMs));
                } else {
                    unsubscribeQuickStateNow();
                }
            }
        });
    }

    @SuppressLint("MissingPermission")
    private void unsubscribeQuickStateNow() {
        mainHandler.removeCallbacks(quickIdleUnsubRunnable);
        streamingKeepOpenUntilMs = 0L;
        if (!stateCharSubscribed || activeQuickOp != null) {
            return;
        }
        BluetoothGatt g = bluetoothGatt;
        stateCharSubscribed = false;
        if (g == null || !sConnected) {
            stateCharUnsubscribing = false;
            return;
        }
        try {
            BluetoothGattService svc = g.getService(SERVICE_UUID);
            BluetoothGattCharacteristic stateChar = svc != null ? svc.getCharacteristic(CHAR_STATE_UUID) : null;
            if (stateChar != null) {
                g.setCharacteristicNotification(stateChar, false);
                BluetoothGattDescriptor cccd = stateChar.getDescriptor(CCCD_UUID);
                if (cccd != null) {
                    stateCharUnsubscribing = true;
                    boolean started;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        started = g.writeDescriptor(cccd, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE)
                            == android.bluetooth.BluetoothStatusCodes.SUCCESS;
                    } else {
                        cccd.setValue(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
                        started = g.writeDescriptor(cccd);
                    }
                    if (!started) {
                        stateCharUnsubscribing = false;
                    }
                }
            }
        } catch (Exception e) {
            stateCharUnsubscribing = false;
            Log.w(TAG, "Failed to unsubscribe EVENT_STATE after quick op", e);
        }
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
                ensureChargingChannels(mgr);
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
            .setContentTitle(blePaakEnabled ? "CAN Do Phone-as-a-Key" : "CAN Do background")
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
            try {
                mgr.notify(NOTIFICATION_ID, buildNotification(text));
            } catch (RuntimeException e) {
                Log.w(TAG, "Unable to update background service notification", e);
            }
        }
    }
}
