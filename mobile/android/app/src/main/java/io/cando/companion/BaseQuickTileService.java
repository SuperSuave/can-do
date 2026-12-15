package io.cando.companion;

import android.graphics.drawable.Icon;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/**
 * Shared base class for CAN Do Android Quick Settings tiles (API 24+).
 */
public abstract class BaseQuickTileService extends TileService {

    protected abstract String getActionId();

    protected abstract String getTileLabel(QuickAccessStore.Snapshot snap);

    protected abstract String getTileSubtitle(QuickAccessStore.Snapshot snap);

    protected abstract int getTileIconRes(QuickAccessStore.Snapshot snap);

    protected abstract boolean isTileActive(QuickAccessStore.Snapshot snap);

    protected boolean requiresPhoneUnlock(QuickAccessStore.Snapshot snap) {
        return false;
    }

    @Override
    public void onStartListening() {
        super.onStartListening();
        refreshTile();
    }

    @Override
    public void onTileAdded() {
        super.onTileAdded();
        refreshTile();
    }

    @Override
    public void onClick() {
        super.onClick();
        if (!QuickAccessStore.hasCredentials(this)) {
            refreshTile();
            return;
        }
        QuickAccessStore.Snapshot snap = QuickAccessStore.loadSnapshot(this);
        Runnable run = () -> {
            QuickActionDispatcher.dispatch(getApplicationContext(), getActionId());
            refreshTile();
        };
        if (isLocked() && requiresPhoneUnlock(snap)) {
            unlockAndRun(run);
        } else {
            run.run();
        }
    }

    protected void refreshTile() {
        Tile tile = getQsTile();
        if (tile == null) {
            return;
        }
        boolean paired = QuickAccessStore.hasCredentials(this);
        QuickAccessStore.Snapshot snap = QuickAccessStore.loadSnapshot(this);

        tile.setLabel(getTileLabel(snap));
        tile.setIcon(Icon.createWithResource(this, getTileIconRes(snap)));

        if (!paired) {
            tile.setState(Tile.STATE_UNAVAILABLE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                tile.setSubtitle("Pair in app");
            }
        } else {
            tile.setState(isTileActive(snap) ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (snap.busy && snap.statusMsg != null && !snap.statusMsg.isEmpty()) {
                    tile.setSubtitle(snap.statusMsg);
                } else {
                    tile.setSubtitle(getTileSubtitle(snap));
                }
            }
        }
        tile.updateTile();
    }
}
