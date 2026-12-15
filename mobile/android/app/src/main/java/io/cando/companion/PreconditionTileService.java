package io.cando.companion;

public class PreconditionTileService extends BaseQuickTileService {
    @Override
    protected String getActionId() {
        return QuickActionResolver.ACTION_TOGGLE_PRECON;
    }

    @Override
    protected String getTileLabel(QuickAccessStore.Snapshot snap) {
        return "Preconditioning";
    }

    @Override
    protected String getTileSubtitle(QuickAccessStore.Snapshot snap) {
        return snap.preconActive ? "Active" : "Off";
    }

    @Override
    protected int getTileIconRes(QuickAccessStore.Snapshot snap) {
        return R.drawable.ic_qs_precon;
    }

    @Override
    protected boolean isTileActive(QuickAccessStore.Snapshot snap) {
        return snap.preconActive;
    }
}
