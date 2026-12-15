package io.cando.companion;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.widget.RemoteViews;

/**
 * Android Home Screen AppWidget (4x2) for one-tap offline BLE Lock, Unlock,
 * Remote Climate, Battery Preconditioning, and live SoC/status refresh.
 */
public class CanDoWidgetProvider extends AppWidgetProvider {
    public static final String ACTION_WIDGET_CMD = "io.cando.companion.WIDGET_ACTION";
    public static final String EXTRA_ACTION_ID = "action_id";

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int widgetId : appWidgetIds) {
            updateWidget(context, appWidgetManager, widgetId);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (intent != null && ACTION_WIDGET_CMD.equals(intent.getAction())) {
            String actionId = intent.getStringExtra(EXTRA_ACTION_ID);
            if (actionId != null && !actionId.isEmpty()) {
                QuickActionDispatcher.dispatch(context, actionId);
            }
        }
    }

    public static void updateAllWidgets(Context context) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, CanDoWidgetProvider.class);
        int[] ids = mgr.getAppWidgetIds(cn);
        if (ids != null && ids.length > 0) {
            for (int id : ids) {
                updateWidget(context, mgr, id);
            }
        }
    }

    private static void updateWidget(Context context, AppWidgetManager mgr, int widgetId) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.can_do_widget);
        boolean paired = QuickAccessStore.hasCredentials(context);
        QuickAccessStore.Snapshot snap = QuickAccessStore.loadSnapshot(context);

        views.setTextViewText(R.id.widget_title, snap.vehicleTitle);
        views.setTextViewText(R.id.widget_soc, snap.socText);
        views.setTextViewText(R.id.widget_status, buildStatusLine(paired, snap));

        // Highlight active Climate / Preconditioning buttons
        views.setInt(
            R.id.widget_btn_climate,
            "setBackgroundResource",
            snap.climateActive ? R.drawable.widget_btn_active_bg : R.drawable.widget_btn_bg
        );
        views.setInt(
            R.id.widget_btn_precon,
            "setBackgroundResource",
            snap.preconActive ? R.drawable.widget_btn_active_bg : R.drawable.widget_btn_bg
        );
        views.setTextViewText(
            R.id.widget_btn_climate_label,
            snap.climateActive ? "Climate On" : "Climate"
        );
        views.setTextViewText(
            R.id.widget_btn_precon_label,
            snap.preconActive ? "Precon On" : "Precon"
        );

        // Header tap launches MainActivity
        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        views.setOnClickPendingIntent(
            R.id.widget_header_tap,
            PendingIntent.getActivity(context, 10, launchIntent, pendingIntentFlags())
        );

        // One-tap BLE action buttons
        views.setOnClickPendingIntent(
            R.id.widget_btn_refresh,
            buildActionPendingIntent(context, 11, QuickActionResolver.ACTION_SYNC_STATE)
        );
        views.setOnClickPendingIntent(
            R.id.widget_btn_lock,
            buildActionPendingIntent(context, 12, QuickActionResolver.ACTION_LOCK)
        );
        views.setOnClickPendingIntent(
            R.id.widget_btn_unlock,
            buildActionPendingIntent(context, 13, QuickActionResolver.ACTION_UNLOCK)
        );
        views.setOnClickPendingIntent(
            R.id.widget_btn_climate,
            buildActionPendingIntent(context, 14, QuickActionResolver.ACTION_TOGGLE_CLIMATE)
        );
        views.setOnClickPendingIntent(
            R.id.widget_btn_precon,
            buildActionPendingIntent(context, 15, QuickActionResolver.ACTION_TOGGLE_PRECON)
        );

        mgr.updateAppWidget(widgetId, views);
    }

    private static PendingIntent buildActionPendingIntent(Context context, int requestCode, String actionId) {
        Intent intent = new Intent(context, CanDoWidgetProvider.class);
        intent.setAction(ACTION_WIDGET_CMD);
        intent.putExtra(EXTRA_ACTION_ID, actionId);
        return PendingIntent.getBroadcast(context, requestCode, intent, pendingIntentFlags());
    }

    private static int pendingIntentFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return flags;
    }

    private static String buildStatusLine(boolean paired, QuickAccessStore.Snapshot snap) {
        if (!paired) {
            return "Tap header to pair your CAN Do module";
        }
        long ageMs = System.currentTimeMillis() - snap.statusMsgAtMs;
        if (snap.statusMsg != null && !snap.statusMsg.isEmpty() && (snap.busy || ageMs < 15_000L)) {
            return snap.statusMsg;
        }
        String lockPart = QuickActionResolver.DOOR_LOCKED.equals(snap.doorLockState)
            ? "Locked"
            : QuickActionResolver.DOOR_UNLOCKED.equals(snap.doorLockState)
                ? "Unlocked"
                : "Ready";
        String climatePart = snap.climateActive
            ? "Climate " + QuickActionResolver.formatTempLabel(snap.climateTempC, snap.unitSystem)
            : "Climate Off";
        if (snap.preconActive) {
            return lockPart + " · " + climatePart + " · Precon On";
        }
        return lockPart + " · " + climatePart;
    }
}
