package io.cando.companion;

import android.app.Notification;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * Listens for live Google Maps turn-by-turn navigation (phone and Android Auto via
 * CarNavExtender / ProgressStyle) and media track notifications on Android, forwarding
 * them over the active BLE GATT link to CAN Do's hud_nav.c (op="nav") and
 * track_popup.c (op="notify").
 *
 * Intentionally only transmits over an ALREADY-CONNECTED BLE link (foreground app or
 * PaakBackgroundService) so parked/away phones never trigger unwanted BLE wakeups.
 */
public class CanDoNotificationListener extends NotificationListenerService {
    private static final String TAG = "CanDoNotifListener";
    private static final String EXTRA_CAR_EXTENSIONS = "android.car.EXTENSIONS";
    private static final String EXTRA_CAR_NAV_EXTENDED =
        "com.google.android.gms.car.support.CarNavExtender.EXTENDED";

    private static final long NAV_MIN_INTERVAL_MS = 1_000L;
    private static final long MEDIA_MIN_INTERVAL_MS = 2_500L;

    private static final AtomicInteger sReqId = new AtomicInteger(5000);

    private String lastNavSignature = "";
    private String lastNavKey = "";
    private long lastNavSentAtMs = 0L;
    private String lastNavNotifKey = "";

    private String lastMediaText = "";
    private long lastMediaSentAtMs = 0L;

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        Log.i(NavDebugLogger.TAG, "NotificationListenerService connected. Checking active nav notifications...");
        try {
            StatusBarNotification[] active = getActiveNotifications();
            if (active != null) {
                for (StatusBarNotification sbn : active) {
                    if (sbn != null && NavNotificationParser.isNavigationPackage(sbn.getPackageName())) {
                        NavNotificationParser.ParsedNav parsed = extractParsedNav(sbn, true);
                        NavDebugLogger.logNotification(this, "ACTIVE", sbn, parsed);
                    }
                }
            }
        } catch (Throwable t) {
            Log.w(NavDebugLogger.TAG, "Failed to inspect active notifications", t);
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            handleNotificationPosted(sbn);
        } catch (Throwable t) {
            Log.w(TAG, "Failed to process posted notification", t);
        }
    }

    private void handleNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        Notification notif = sbn.getNotification();
        if (pkg == null || notif == null || notif.extras == null) return;

        // Ignore our own notifications
        if (getPackageName().equals(pkg)) return;

        Bundle extras = notif.extras;
        String title = charSeqToString(extras.getCharSequence(Notification.EXTRA_TITLE));
        String text = charSeqToString(extras.getCharSequence(Notification.EXTRA_TEXT));

        // 1. Turn-by-turn navigation forwarding (primarily Google Maps phone + Android Auto)
        if (NavNotificationParser.isNavigationPackage(pkg)) {
            boolean activeGuidance = isActiveNavGuidance(pkg, notif, extras, title, text);
            NavNotificationParser.ParsedNav parsed = activeGuidance ? extractParsedNav(sbn, false) : null;
            NavDebugLogger.logNotification(this, "POSTED", sbn, parsed);

            if (!DrivingExtrasStore.isNavEnabled(this)) {
                NavDebugLogger.logEvent(this, "SKIP nav forwarding disabled");
                return;
            }

            if (NavNotificationParser.isTransientStatusText(title, text)) {
                // Keep the current HUD maneuver engaged during brief route recalculation or GPS dips
                // rather than flashing HUD guidance off mid-route.
                NavDebugLogger.logEvent(this, "SKIP transient status=\"" + title + "\"");
                return;
            }

            String sbnKey = sbn.getKey() != null ? sbn.getKey() : "";
            if (!activeGuidance) {
                // Google Maps keeps its ID=1 notification alive in idle free-drive mode
                // ("Driving with Google Maps" / current street) with CarNavExtender removed.
                // Clear HUD navigation immediately when the tracked active route goes idle.
                if (!lastNavNotifKey.isEmpty() && lastNavNotifKey.equals(sbnKey)) {
                    clearActiveHudNav("nav notification transitioned to idle");
                }
                return;
            }

            if (parsed != null) {
                String sig = parsed.signature();
                String maneuverKey = parsed.icon + "|" + parsed.directionDeg + "|" + parsed.street;
                long now = System.currentTimeMillis();
                boolean changedManeuver = !maneuverKey.equals(lastNavKey);
                if (!sig.equals(lastNavSignature) && (changedManeuver || now - lastNavSentAtMs >= NAV_MIN_INTERVAL_MS)) {
                    int reqId = sReqId.incrementAndGet();
                    String json = NavNotificationParser.buildNavJson(reqId, parsed);
                    if (DrivingExtrasPlugin.forwardToActiveBle(this, json, reqId)) {
                        lastNavSignature = sig;
                        lastNavKey = maneuverKey;
                        lastNavSentAtMs = now;
                        lastNavNotifKey = sbnKey;
                        DrivingExtrasStore.incrementNavCount(this);
                        Log.d(
                            TAG,
                            "Forwarded HUD nav from " + pkg + ": icon=0x" + Integer.toHexString(parsed.icon)
                                + " dir=" + parsed.directionDeg + " dist=" + parsed.distanceMeters
                                + "m imperial=" + parsed.imperial + " street=\"" + parsed.street + "\""
                        );
                    }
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
                if (DrivingExtrasPlugin.forwardToActiveBle(this, json, reqId)) {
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
        try {
            if (sbn == null) return;
            String pkg = sbn.getPackageName();
            if (NavNotificationParser.isNavigationPackage(pkg)) {
                NavDebugLogger.logRemoved(this, sbn);
            }
            String sbnKey = sbn.getKey() != null ? sbn.getKey() : "";
            if (!lastNavNotifKey.isEmpty() && lastNavNotifKey.equals(sbnKey) && DrivingExtrasStore.isNavEnabled(this)) {
                clearActiveHudNav("nav notification dismissed (" + pkg + ")");
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to process removed notification", t);
        }
    }

    private void clearActiveHudNav(String reason) {
        lastNavSignature = "";
        lastNavKey = "";
        lastNavNotifKey = "";
        int reqId = sReqId.incrementAndGet();
        String clearJson = NavNotificationParser.buildNavClearJson(reqId);
        DrivingExtrasPlugin.forwardToActiveBle(this, clearJson, reqId);
        NavDebugLogger.logEvent(this, "CLEAR req=" + reqId + " reason=\"" + reason + "\"");
        Log.d(TAG, "Cleared HUD nav: " + reason);
    }

    private boolean isActiveNavGuidance(
        String pkg,
        Notification notif,
        Bundle extras,
        String title,
        String text
    ) {
        if ((notif.flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            return false;
        }
        Bundle carExt = extras.getBundle(EXTRA_CAR_EXTENSIONS);
        boolean carNavExtended = carExt != null && carExt.getBoolean(EXTRA_CAR_NAV_EXTENDED, false);
        if (carNavExtended) {
            return true;
        }

        boolean isOngoing = (notif.flags & Notification.FLAG_ONGOING_EVENT) != 0;
        if (!isOngoing) {
            // Reject non-ongoing notifications ("Rate this place", "Offline map updated", etc.)
            return false;
        }

        if (NavNotificationParser.isTransientStatusText(title, text)
            || NavNotificationParser.isIdlePlaceholderText(title, text)) {
            return false;
        }

        Icon largeIcon = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? notif.getLargeIcon() : null;
        if (NavNotificationParser.GOOGLE_MAPS_PACKAGE.equals(pkg)) {
            // Google Maps idle free-drive notification has ongoing=true, category=navigation,
            // title="<current road>", and largeIcon=null (no ProgressStyle & no CarNavExtender).
            String template = extras.getString(Notification.EXTRA_TEMPLATE, "");
            boolean isProgressStyle = template != null && template.endsWith("ProgressStyle");
            return largeIcon != null && (isProgressStyle || Notification.CATEGORY_NAVIGATION.equals(notif.category));
        }

        return Notification.CATEGORY_NAVIGATION.equals(notif.category)
            && (largeIcon != null || NavNotificationParser.parseDistanceWithUnit(title + " " + text) != null);
    }

    private NavNotificationParser.ParsedNav extractParsedNav(StatusBarNotification sbn, boolean allowIdle) {
        Notification notif = sbn.getNotification();
        if (notif == null || notif.extras == null) return null;
        Bundle extras = notif.extras;
        String title = charSeqToString(extras.getCharSequence(Notification.EXTRA_TITLE));
        String text = charSeqToString(extras.getCharSequence(Notification.EXTRA_TEXT));
        String subText = charSeqToString(extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
        String bigText = charSeqToString(extras.getCharSequence(Notification.EXTRA_BIG_TEXT));
        String effectiveText = !bigText.isEmpty() ? bigText : text;

        if (!allowIdle && !isActiveNavGuidance(sbn.getPackageName(), notif, extras, title, effectiveText)) {
            return null;
        }

        Bundle carExt = extras.getBundle(EXTRA_CAR_EXTENSIONS);
        String carTitle = carExt != null ? charSeqToString(carExt.getCharSequence(Notification.EXTRA_TITLE)) : "";
        String carText = carExt != null ? charSeqToString(carExt.getCharSequence(Notification.EXTRA_TEXT)) : "";
        String ongoingPri = charSeqToString(extras.getCharSequence("android.ongoingActivityNoti.primaryInfo"));
        String ongoingSec = charSeqToString(extras.getCharSequence("android.ongoingActivityNoti.secondaryInfo"));

        NavNotificationParser.ArrowHint arrowHint = extractArrowHint(notif, carExt);
        return NavNotificationParser.parseRichNavigation(
            title,
            effectiveText,
            subText,
            carTitle,
            carText,
            ongoingPri,
            ongoingSec,
            arrowHint
        );
    }

    private NavNotificationParser.ArrowHint extractArrowHint(Notification notif, Bundle carExt) {
        Bitmap bmp = null;
        if (carExt != null) {
            @SuppressWarnings("deprecation")
            Object carIcon = carExt.get(Notification.EXTRA_LARGE_ICON);
            if (carIcon instanceof Bitmap) {
                bmp = (Bitmap) carIcon;
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && carIcon instanceof Icon) {
                bmp = iconToBitmap((Icon) carIcon);
            }
        }
        if (bmp == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Icon largeIcon = notif.getLargeIcon();
            if (largeIcon != null) {
                bmp = iconToBitmap(largeIcon);
            }
        }
        if (bmp == null) {
            return NavNotificationParser.ArrowHint.NONE;
        }
        boolean[][] mask = extractNormalizedMask16x16(bmp);
        return mask != null
            ? NavNotificationParser.classifyArrowMask16x16(mask)
            : NavNotificationParser.ArrowHint.NONE;
    }

    private Bitmap iconToBitmap(Icon icon) {
        if (icon == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null;
        try {
            Drawable d = icon.loadDrawable(this);
            if (d == null) return null;
            if (d instanceof BitmapDrawable) {
                Bitmap b = ((BitmapDrawable) d).getBitmap();
                if (b != null) return b;
            }
            int w = d.getIntrinsicWidth() > 0 ? Math.min(d.getIntrinsicWidth(), 64) : 64;
            int h = d.getIntrinsicHeight() > 0 ? Math.min(d.getIntrinsicHeight(), 64) : 64;
            Bitmap out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(out);
            d.setBounds(0, 0, w, h);
            d.draw(c);
            return out;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static boolean[][] extractNormalizedMask16x16(Bitmap bmp) {
        if (bmp == null || bmp.getWidth() <= 0 || bmp.getHeight() <= 0) return null;
        try {
            Bitmap scaled = Bitmap.createScaledBitmap(bmp, 16, 16, true);
            int[] corners = new int[] {
                scaled.getPixel(0, 0),
                scaled.getPixel(15, 0),
                scaled.getPixel(0, 15),
                scaled.getPixel(15, 15)
            };
            int bgAlphaSum = 0;
            int bgLumSum = 0;
            for (int c : corners) {
                bgAlphaSum += Color.alpha(c);
                bgLumSum += (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000;
            }
            boolean transparentBg = (bgAlphaSum / 4) < 64;
            int bgLum = bgLumSum / 4;

            boolean[][] mask = new boolean[16][16];
            for (int y = 0; y < 16; y++) {
                for (int x = 0; x < 16; x++) {
                    int px = scaled.getPixel(x, y);
                    int lum = (Color.red(px) * 299 + Color.green(px) * 587 + Color.blue(px) * 114) / 1000;
                    mask[y][x] = transparentBg
                        ? (Color.alpha(px) >= 80)
                        : (Color.alpha(px) >= 80 && Math.abs(lum - bgLum) >= 40);
                }
            }
            if (scaled != bmp) {
                scaled.recycle();
            }
            return mask;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static String charSeqToString(CharSequence cs) {
        return cs != null ? cs.toString().trim() : "";
    }
}
