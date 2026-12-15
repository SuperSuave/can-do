package io.cando.companion.auto;

import android.content.SharedPreferences;

import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.CarToast;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.Row;
import androidx.car.app.model.Template;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleEventObserver;
import androidx.lifecycle.LifecycleOwner;

import java.util.Locale;

import io.cando.companion.QuickAccessStore;
import io.cando.companion.QuickActionDispatcher;
import io.cando.companion.QuickActionResolver;

/**
 * Distraction-optimized Android Auto ListTemplate screen (<= 5 rows) for quick in-dash
 * battery telemetry, preconditioning, remote climate, and seat/wheel warmers.
 */
public class CanDoMainCarScreen extends Screen implements LifecycleEventObserver {
    private final SharedPreferences.OnSharedPreferenceChangeListener prefsListener =
        (prefs, key) -> invalidate();

    public CanDoMainCarScreen(@NonNull CarContext carContext) {
        super(carContext);
        getLifecycle().addObserver(this);
    }

    @Override
    public void onStateChanged(@NonNull LifecycleOwner source, @NonNull Lifecycle.Event event) {
        if (event == Lifecycle.Event.ON_START) {
            QuickAccessStore.getPrefs(getCarContext()).registerOnSharedPreferenceChangeListener(prefsListener);
        } else if (event == Lifecycle.Event.ON_STOP) {
            QuickAccessStore.getPrefs(getCarContext()).unregisterOnSharedPreferenceChangeListener(prefsListener);
        }
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        CarContext ctx = getCarContext();
        QuickAccessStore.Snapshot snap = QuickAccessStore.loadSnapshot(ctx);
        boolean paired = QuickAccessStore.hasCredentials(ctx);

        ItemList.Builder listBuilder = new ItemList.Builder();

        // Row 1: Live HV Battery & 12V Stats
        String vbatStr = snap.vbatVolts > 0f
            ? String.format(Locale.US, "%.1fV 12V", snap.vbatVolts)
            : "12V --";
        listBuilder.addItem(
            new Row.Builder()
                .setTitle("HV Battery · " + snap.socText + " · " + snap.hvPowerText)
                .addText("Pack " + snap.battTempText + " · " + vbatStr)
                .build()
        );

        // Row 2: Battery Preconditioning Toggle
        listBuilder.addItem(
            new Row.Builder()
                .setTitle("Battery Preconditioning")
                .addText(snap.preconActive ? "Active — Tap to Stop" : "Off — Tap to Start Persistent")
                .setOnClickListener(() -> triggerAction(
                    paired,
                    QuickActionResolver.ACTION_TOGGLE_PRECON,
                    snap.preconActive ? "Stopping Preconditioning…" : "Starting Preconditioning…"
                ))
                .build()
        );

        // Row 3: Remote Climate Toggle
        String tempLabel = QuickActionResolver.formatTempLabel(snap.climateTempC, snap.unitSystem);
        listBuilder.addItem(
            new Row.Builder()
                .setTitle("Cabin Climate (" + tempLabel + ")")
                .addText(snap.climateActive ? "Active — Tap to Stop" : "Off — Tap to Start Preset")
                .setOnClickListener(() -> triggerAction(
                    paired,
                    QuickActionResolver.ACTION_TOGGLE_CLIMATE,
                    snap.climateActive ? "Stopping Climate…" : "Starting Climate…"
                ))
                .build()
        );

        // Row 4: Comfort Warmers Preset (Driver Seat Level 2 + Heated Wheel)
        listBuilder.addItem(
            new Row.Builder()
                .setTitle("Driver Seat & Heated Wheel")
                .addText(snap.comfortActive ? "Warmers On — Tap to Turn Off" : "Off — Tap for Seat Lv2 + Wheel")
                .setOnClickListener(() -> triggerAction(
                    paired,
                    QuickActionResolver.ACTION_COMFORT_WARMERS,
                    snap.comfortActive ? "Turning Warmers Off…" : "Activating Seat & Wheel…"
                ))
                .build()
        );

        // Row 5: Refresh Live Telemetry over BLE
        String statusNote = (snap.statusMsg != null && !snap.statusMsg.isEmpty())
            ? snap.statusMsg
            : (paired ? "Tap to sync live CAN telemetry" : "Pair phone in CAN Do app first");
        listBuilder.addItem(
            new Row.Builder()
                .setTitle("Refresh Telemetry")
                .addText(statusNote)
                .setOnClickListener(() -> triggerAction(
                    paired,
                    QuickActionResolver.ACTION_SYNC_STATE,
                    "Syncing live CAN telemetry…"
                ))
                .build()
        );

        return new ListTemplate.Builder()
            .setSingleList(listBuilder.build())
            .setTitle(snap.vehicleTitle != null && !snap.vehicleTitle.isEmpty() ? snap.vehicleTitle : "CAN Do")
            .setHeaderAction(Action.APP_ICON)
            .build();
    }

    private void triggerAction(boolean paired, String actionId, String toastText) {
        if (!paired) {
            CarToast.makeText(getCarContext(), "Open CAN Do on phone to pair first", CarToast.LENGTH_SHORT).show();
            return;
        }
        CarToast.makeText(getCarContext(), toastText, CarToast.LENGTH_SHORT).show();
        QuickActionDispatcher.dispatch(getCarContext(), actionId);
        invalidate();
    }
}
