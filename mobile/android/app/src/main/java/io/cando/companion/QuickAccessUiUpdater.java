package io.cando.companion;

import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.service.quicksettings.TileService;

/**
 * Triggers UI refresh for all CAN Do Home Screen widgets and Quick Settings tiles.
 * Coalesces rapid bursts so widget/tile binder IPC runs at most once per 250ms window.
 */
public final class QuickAccessUiUpdater {
    private static final long MIN_REFRESH_INTERVAL_MS = 250L;
    private static final Handler sMainHandler = new Handler(Looper.getMainLooper());
    private static final Object LOCK = new Object();
    private static long sLastRefreshUptimeMs = 0L;
    private static boolean sTrailingScheduled = false;
    private static Context sPendingAppContext = null;

    private QuickAccessUiUpdater() {
    }

    public static void refreshAll(Context context) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();
        long delayMs;
        synchronized (LOCK) {
            long now = SystemClock.uptimeMillis();
            long elapsed = now - sLastRefreshUptimeMs;
            if (elapsed >= MIN_REFRESH_INTERVAL_MS && !sTrailingScheduled) {
                sLastRefreshUptimeMs = now;
                delayMs = 0L;
            } else {
                sPendingAppContext = appCtx;
                if (sTrailingScheduled) {
                    return;
                }
                sTrailingScheduled = true;
                delayMs = Math.max(25L, MIN_REFRESH_INTERVAL_MS - elapsed);
            }
        }
        if (delayMs == 0L) {
            sMainHandler.post(() -> performRefresh(appCtx));
        } else {
            sMainHandler.postDelayed(() -> {
                Context target;
                synchronized (LOCK) {
                    sTrailingScheduled = false;
                    sLastRefreshUptimeMs = SystemClock.uptimeMillis();
                    target = sPendingAppContext;
                    sPendingAppContext = null;
                }
                if (target != null) {
                    performRefresh(target);
                }
            }, delayMs);
        }
    }

    private static void performRefresh(Context appCtx) {
        try {
            CanDoWidgetProvider.updateAllWidgets(appCtx);
        } catch (Exception ignored) {
        }
        requestTileRefresh(appCtx, LockTileService.class);
        requestTileRefresh(appCtx, ClimateTileService.class);
        requestTileRefresh(appCtx, PreconditionTileService.class);
    }

    private static void requestTileRefresh(Context context, Class<? extends TileService> cls) {
        try {
            TileService.requestListeningState(context, new ComponentName(context, cls));
        } catch (Exception ignored) {
        }
    }
}
