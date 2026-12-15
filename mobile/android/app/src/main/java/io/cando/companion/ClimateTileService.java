package io.cando.companion;

public class ClimateTileService extends BaseQuickTileService {
    @Override
    protected String getActionId() {
        return QuickActionResolver.ACTION_TOGGLE_CLIMATE;
    }

    @Override
    protected String getTileLabel(QuickAccessStore.Snapshot snap) {
        return "CAN Do Climate";
    }

    @Override
    protected String getTileSubtitle(QuickAccessStore.Snapshot snap) {
        String temp = QuickActionResolver.formatTempLabel(snap.climateTempC, snap.unitSystem);
        return (snap.climateActive ? "On · " : "Off · ") + temp;
    }

    @Override
    protected int getTileIconRes(QuickAccessStore.Snapshot snap) {
        return R.drawable.ic_qs_climate;
    }

    @Override
    protected boolean isTileActive(QuickAccessStore.Snapshot snap) {
        return snap.climateActive;
    }
}
