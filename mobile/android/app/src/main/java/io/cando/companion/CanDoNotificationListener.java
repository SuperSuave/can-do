package io.cando.companion;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * Listens for live turn-by-turn navigation (Google Maps, Waze, ABRP) and media/alert
 * notifications on Android and forwards them over the active BLE GATT link to CAN Do's
 * hud_nav.c (op="nav") and track_popup.c (op="notify").
 *
 * Intentionally only transmits over an ALREADY-CONNECTED BLE link (foreground app or
 * PaakBackgroundService) so parked/away phones never trigger unwanted BLE wakeups.
 */
public class CanDoNotificationListener extends NotificationListenerService {
    private static final String TAG = "CanDoNotifListener";
    private static final long NAV_MIN_INTERVAL_MS = 1_000L;
    private static final long MEDIA_MIN_INTERVAL_MS = 2_500L;

    private static final AtomicInteger sReqId = new AtomicInteger(5000);

    private String lastNavSignature = "";
    private String lastNavKey = "";
    private long lastNavSentAtMs = 0L;
    private String lastNavPackage = "";

    private String lastMediaText = "";
    private long lastMediaSentAtMs = 0L;

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        Notification notif = sbn.getNotification();
        if (pkg == null || notif == null || notif.extras == null) return;

        // Ignore our own notifications
        if (getPackageName().equals(pkg)) return;

        Bundle extras = notif.extras;
        String title = charSeqToString(extras.getCharSequence(Notification.EXTRA_TITLE));
        String text = charSeqToString(extras.getCharSequence(Notification.EXTRA_TEXT));
        String subText = charSeqToString(extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
        String bigText = charSeqToString(extras.getCharSequence(Notification.EXTRA_BIG_TEXT));
        String effectiveText = !bigText.isEmpty() ? bigText : text;

        // 1. Turn-by-turn navigation forwarding (Google Maps / Waze / ABRP)
        if (NavNotificationParser.isNavigationPackage(pkg) && DrivingExtrasStore.isNavEnabled(this)) {
            NavNotificationParser.ParsedNav parsed =
                NavNotificationParser.parseNavigation(title, effectiveText, subText);
            if (parsed != null) {
                String sig = parsed.signature();
                String maneuverKey = parsed.icon + "|" + parsed.directionDeg + "|" + parsed.street;
                long now = System.currentTimeMillis();
                boolean changedManeuver = !maneuverKey.equals(lastNavKey);
                if (!sig.equals(lastNavSignature) && (changedManeuver || now - lastNavSentAtMs >= NAV_MIN_INTERVAL_MS)) {
                    int reqId = sReqId.incrementAndGet();
                    String json = NavNotificationParser.buildNavJson(reqId, parsed);
                    if (DrivingExtrasPlugin.forwardToActiveBle(json, reqId)) {
                        lastNavSignature = sig;
                        lastNavKey = maneuverKey;
                        lastNavSentAtMs = now;
                        lastNavPackage = pkg;
                        DrivingExtrasStore.incrementNavCount(this);
                        Log.d(TAG, "Forwarded HUD nav from " + pkg + ": icon=" + parsed.icon + " dist=" + parsed.distanceMeters);
                    }
                }
                if (parsed.cameraAlert && DrivingExtrasStore.isAlertEnabled(this)) {
                    int alertReq = sReqId.incrementAndGet();
                    String alertMsg = !effectiveText.isEmpty() ? effectiveText : title;
                    String alertJson = NavNotificationParser.buildNotifyJson(alertReq, alertMsg, "warning", 5000);
                    DrivingExtrasPlugin.forwardToActiveBle(alertJson, alertReq);
                }
            }
            return;
        }

        // 2. Media track popup forwarding (Spotify, YT Music, Apple Music, etc.)
        boolean isMedia = extras.containsKey(Notification.EXTRA_MEDIA_SESSION)
            || Notification.CATEGORY_TRANSPORT.equals(notif.category);
        if (isMedia && DrivingExtrasStore.isMediaEnabled(this)) {
            String popup = NavNotificationParser.formatMediaPopupText(title, text);
            long now = System.currentTimeMillis();
            if (popup != null && !popup.equals(lastMediaText) && (now - lastMediaSentAtMs >= MEDIA_MIN_INTERVAL_MS)) {
                int reqId = sReqId.incrementAndGet();
                String json = NavNotificationParser.buildNotifyJson(reqId, popup, "raw", 4000);
                if (DrivingExtrasPlugin.forwardToActiveBle(json, reqId)) {
                    lastMediaText = popup;
                    lastMediaSentAtMs = now;
                    DrivingExtrasStore.incrementMediaCount(this);
                    Log.d(TAG, "Forwarded media popup: " + popup);
                }
            }
        }
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        if (pkg != null && pkg.equals(lastNavPackage) && DrivingExtrasStore.isNavEnabled(this)) {
            lastNavSignature = "";
            lastNavKey = "";
            lastNavPackage = "";
            int reqId = sReqId.incrementAndGet();
            String clearJson = NavNotificationParser.buildNavClearJson(reqId);
            DrivingExtrasPlugin.forwardToActiveBle(clearJson, reqId);
            Log.d(TAG, "Cleared HUD nav after " + pkg + " notification dismissed");
        }
    }

    private static String charSeqToString(CharSequence cs) {
        return cs != null ? cs.toString().trim() : "";
    }
}
