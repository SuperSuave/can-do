package io.cando.companion;

import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * Central router for Android Quick Settings tile taps and Home Screen widget button taps.
 *
 * Routing priority:
 *   1. Active foreground Capacitor session (QuickAccessPlugin) -> zero BLE contention.
 *   2. Live authenticated PaakBackgroundService GATT -> instant (<200ms), returns to STANDBY_FAR.
 *   3. Short-lived QuickActionService (connectedDevice FGS) -> one-shot CanDoBleCommandRunner.
 */
public final class QuickActionDispatcher {
    private static final String TAG = "CanDoQuickDispatch";
    private static final AtomicInteger sReqCounter = new AtomicInteger(100);
    private static final Handler sMainHandler = new Handler(Looper.getMainLooper());

    private QuickActionDispatcher() {
    }

    public static void dispatch(Context context, String actionId) {
        Context appCtx = context.getApplicationContext();
        QuickAccessStore.Snapshot snap = QuickAccessStore.loadSnapshot(appCtx);
        QuickActionResolver.ResolvedCommand resolved = QuickActionResolver.resolve(
            actionId,
            snap.doorLockState,
            snap.climateActive,
            snap.preconActive,
            snap.comfortActive,
            snap.climateTempC,
            snap.climateFrontDefrost,
            snap.climateRearDefrost,
            snap.climateSteeringHeat,
            snap.climateDurationMin
        );
        if (resolved == null) {
            return;
        }

        if (!QuickAccessStore.hasCredentials(appCtx)) {
            QuickAccessStore.setTransientStatus(appCtx, "Open CAN Do to pair first", false);
            QuickAccessUiUpdater.refreshAll(appCtx);
            return;
        }

        QuickAccessStore.setTransientStatus(appCtx, resolved.pendingLabel, true);
        QuickAccessUiUpdater.refreshAll(appCtx);

        int reqId = sReqCounter.incrementAndGet();
        String cmdJson = resolved.isStateSync
            ? QuickActionResolver.buildStateSyncJson(reqId)
            : QuickActionResolver.buildCmdJson(reqId, resolved.entity, resolved.command);

        // 1. Foreground Capacitor app is currently connected & authenticated
        boolean routedFg = QuickAccessPlugin.dispatchForegroundAction(
            actionId,
            resolved.entity,
            resolved.command,
            (ok, message) -> {
                if (ok && !resolved.isStateSync) {
                    QuickAccessStore.applyOptimisticAction(appCtx, resolved.resolvedAction);
                }
                QuickAccessStore.setTransientStatus(appCtx, ok ? resolved.successLabel : message, false);
                QuickAccessUiUpdater.refreshAll(appCtx);
            }
        );
        if (routedFg) {
            Log.i(TAG, "Routed quick action '" + actionId + "' to foreground session");
            return;
        }

        // 2. Active PaakBackgroundService GATT link
        boolean routedPaak = PaakBackgroundService.executeOnActiveGatt(
            cmdJson,
            reqId,
            resolved.isStateSync,
            (ok, message, syncedStates) -> applyCompletion(appCtx, resolved, ok, message, syncedStates)
        );
        if (routedPaak) {
            Log.i(TAG, "Routed quick action '" + actionId + "' to active PaaK GATT");
            return;
        }

        // 3. One-shot QuickActionService (connectedDevice FGS)
        if (!CanDoBleCommandRunner.hasBleConnectPermission(appCtx)) {
            QuickAccessStore.setTransientStatus(appCtx, "Bluetooth permission required", false);
            QuickAccessUiUpdater.refreshAll(appCtx);
            return;
        }

        try {
            Intent svc = new Intent(appCtx, QuickActionService.class);
            svc.putExtra(QuickActionService.EXTRA_CMD_JSON, cmdJson);
            svc.putExtra(QuickActionService.EXTRA_REQ_ID, reqId);
            svc.putExtra(QuickActionService.EXTRA_EXPECT_SYNC, resolved.isStateSync);
            svc.putExtra(QuickActionService.EXTRA_RESOLVED_ACTION, resolved.resolvedAction);
            svc.putExtra(QuickActionService.EXTRA_PENDING_LABEL, resolved.pendingLabel);
            svc.putExtra(QuickActionService.EXTRA_SUCCESS_LABEL, resolved.successLabel);
            ContextCompat.startForegroundService(appCtx, svc);
        } catch (Exception e) {
            Log.e(TAG, "Failed to start QuickActionService", e);
            QuickAccessStore.setTransientStatus(appCtx, "Could not start BLE command", false);
            QuickAccessUiUpdater.refreshAll(appCtx);
        }
    }

    static void applyCompletion(
        Context appCtx,
        QuickActionResolver.ResolvedCommand resolved,
        boolean ok,
        String message,
        JSONObject syncedStates
    ) {
        sMainHandler.post(() -> {
            if (syncedStates != null) {
                QuickAccessStore.applyEntityStates(appCtx, syncedStates);
            }
            if (ok && !resolved.isStateSync) {
                QuickAccessStore.applyOptimisticAction(appCtx, resolved.resolvedAction);
            }
            String finalMsg = ok ? resolved.successLabel : (message != null && !message.isEmpty() ? message : "Command failed");
            QuickAccessStore.setTransientStatus(appCtx, finalMsg, false);
            QuickAccessUiUpdater.refreshAll(appCtx);
        });
    }
}
