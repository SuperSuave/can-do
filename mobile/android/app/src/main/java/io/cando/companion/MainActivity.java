package io.cando.companion;

import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "MainActivity";
    private static final long RECOVERY_COOLDOWN_MS = 5_000L;

    private boolean activityResumed = false;
    private boolean pendingWebViewRecovery = false;
    private long lastRecoveryAtMs = 0L;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PaakBackgroundPlugin.class);
        registerPlugin(QuickAccessPlugin.class);
        registerPlugin(DrivingExtrasPlugin.class);
        registerPlugin(ChargingStatusPlugin.class);
        super.onCreate(savedInstanceState);

        if (bridge != null) {
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    boolean didCrash = detail != null
                        && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        && detail.didCrash();
                    Log.w(TAG, "WebView render process gone (didCrash=" + didCrash + ", resumed=" + activityResumed + ")");

                    if (webView != null) {
                        try {
                            webView.clearCache(true);
                        } catch (Throwable ignored) {
                        }
                    }

                    if (!activityResumed) {
                        // Do not thrash Activity recreation while screen is off/locked;
                        // returning true keeps PaakBackgroundService alive in-process.
                        pendingWebViewRecovery = true;
                        return true;
                    }

                    scheduleWebViewRecovery();
                    return true;
                }
            });
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        activityResumed = true;
        if (pendingWebViewRecovery) {
            pendingWebViewRecovery = false;
            scheduleWebViewRecovery();
        }
    }

    @Override
    public void onPause() {
        activityResumed = false;
        super.onPause();
    }

    private void scheduleWebViewRecovery() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastRecoveryAtMs < RECOVERY_COOLDOWN_MS) {
            Log.w(TAG, "Skipping rapid WebView recovery recreate()");
            return;
        }
        lastRecoveryAtMs = now;
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed()) {
                recreate();
            }
        });
    }
}
