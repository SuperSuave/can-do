package io.cando.companion;

import android.content.ComponentName;
import android.content.Context;
import android.service.quicksettings.TileService;

/**
 * Triggers UI refresh for all CAN Do Home Screen widgets and Quick Settings tiles.
 */
public final class QuickAccessUiUpdater {
    private QuickAccessUiUpdater() {
    }

    public static void refreshAll(Context context) {
        Context appCtx = context.getApplicationContext();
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
