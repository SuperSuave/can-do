package io.cando.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Short-lived connectedDevice foreground service used only when a Quick Settings tile or
 * Home Screen widget is tapped while PaakBackgroundService is not already connected.
 * Automatically stops itself as soon as the BLE command completes or times out.
 */
public class QuickActionService extends Service {
    private static final String TAG = "CanDoQuickSvc";
    private static final String CHANNEL_ID = "can_do_quick_action_fg";
    private static final int NOTIFICATION_ID = 4402;

    static final String EXTRA_CMD_JSON = "cmd_json";
    static final String EXTRA_REQ_ID = "req_id";
    static final String EXTRA_EXPECT_SYNC = "expect_sync";
    static final String EXTRA_RESOLVED_ACTION = "resolved_action";
    static final String EXTRA_PENDING_LABEL = "pending_label";
    static final String EXTRA_SUCCESS_LABEL = "success_label";

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Android 14+ (targetSdk 36) requires BLUETOOTH_CONNECT before startForeground(CONNECTED_DEVICE)
        if (!CanDoBleCommandRunner.hasBleConnectPermission(this)) {
            QuickAccessStore.setTransientStatus(this, "Bluetooth permission required", false);
            QuickAccessUiUpdater.refreshAll(this);
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        String cmdJson = intent != null ? intent.getStringExtra(EXTRA_CMD_JSON) : null;
        int reqId = intent != null ? intent.getIntExtra(EXTRA_REQ_ID, 1) : 1;
        boolean expectSync = intent != null && intent.getBooleanExtra(EXTRA_EXPECT_SYNC, false);
        String resolvedAction = intent != null ? intent.getStringExtra(EXTRA_RESOLVED_ACTION) : "";
        String pendingLabel = intent != null ? intent.getStringExtra(EXTRA_PENDING_LABEL) : "Sending command…";
        String successLabel = intent != null ? intent.getStringExtra(EXTRA_SUCCESS_LABEL) : "Done";

        Notification notif = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("CAN Do Quick Access")
            .setContentText(pendingLabel != null ? pendingLabel : "Sending command…")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            } else {
                startForeground(NOTIFICATION_ID, notif);
            }
        } catch (RuntimeException se) {
            Log.e(TAG, "Unable to promote QuickActionService to foreground", se);
            QuickAccessStore.setTransientStatus(this, "Open CAN Do to run command", false);
            QuickAccessUiUpdater.refreshAll(this);
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        if (cmdJson == null || cmdJson.isEmpty()) {
            finishAndStop(startId);
            return START_NOT_STICKY;
        }

        QuickAccessStore.Credentials creds = QuickAccessStore.loadCredentials(this);
        QuickActionResolver.ResolvedCommand resolved = new QuickActionResolver.ResolvedCommand(
            "",
            "",
            resolvedAction != null ? resolvedAction : "",
            pendingLabel != null ? pendingLabel : "",
            successLabel != null ? successLabel : "Done",
            expectSync
        );

        CanDoBleCommandRunner.run(this, creds, cmdJson, reqId, expectSync, (ok, message, syncedStates) -> {
            QuickActionDispatcher.applyCompletion(getApplicationContext(), resolved, ok, message, syncedStates);
            finishAndStop(startId);
        });

        return START_NOT_STICKY;
    }

    private void finishAndStop(int startId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf(startId);
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "CAN Do Quick Actions",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Transient indicator while sending one-tap BLE commands");
            ch.setShowBadge(false);
            NotificationManager mgr = getSystemService(NotificationManager.class);
            if (mgr != null) {
                mgr.createNotificationChannel(ch);
            }
        }
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
