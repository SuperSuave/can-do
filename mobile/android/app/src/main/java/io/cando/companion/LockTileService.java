package io.cando.companion;

public class LockTileService extends BaseQuickTileService {
    @Override
    protected String getActionId() {
        return QuickActionResolver.ACTION_TOGGLE_LOCK;
    }

    @Override
    protected String getTileLabel(QuickAccessStore.Snapshot snap) {
        return "CAN Do Lock";
    }

    @Override
    protected String getTileSubtitle(QuickAccessStore.Snapshot snap) {
        if (QuickActionResolver.DOOR_LOCKED.equals(snap.doorLockState)) {
            return "Locked";
        }
        if (QuickActionResolver.DOOR_UNLOCKED.equals(snap.doorLockState)) {
            return "Unlocked";
        }
        return "Tap to Lock";
    }

    @Override
    protected int getTileIconRes(QuickAccessStore.Snapshot snap) {
        return QuickActionResolver.DOOR_UNLOCKED.equals(snap.doorLockState)
            ? R.drawable.ic_qs_unlock
            : R.drawable.ic_qs_lock;
    }

    @Override
    protected boolean isTileActive(QuickAccessStore.Snapshot snap) {
        return QuickActionResolver.DOOR_LOCKED.equals(snap.doorLockState);
    }

    @Override
    protected boolean requiresPhoneUnlock(QuickAccessStore.Snapshot snap) {
        // Security: never unlock the vehicle from a locked phone's Quick Settings shade
        return QuickActionResolver.isUnlockAction(getActionId(), snap.doorLockState);
    }
}
