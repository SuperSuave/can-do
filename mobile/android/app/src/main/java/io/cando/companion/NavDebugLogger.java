package io.cando.companion;

import android.app.Notification;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import android.widget.RemoteViews;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.lang.reflect.Array;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * Diagnostic logger for capturing real Google Maps / Waze / ABRP notification metadata,
 * extras, and LargeIcon bitmap hashes/silhouettes (both during standalone phone nav and
 * Android Auto projection).
 *
 * Output goes to Logcat tag "MapsNavDebug" (`adb logcat -s MapsNavDebug:D`) and a rolling
 * cache file written asynchronously on a background thread, readable from the in-app
 * "Copy Nav Debug Log" button (no laptop needed).
 */
public final class NavDebugLogger {
    public static final String TAG = "MapsNavDebug";
    private static final String LOG_FILE_NAME = "nav_debug_log.txt";
    private static final String LOG_TMP_FILE_NAME = "nav_debug_log.txt.tmp";
    private static final String ENTRY_DELIM = "\n---NAV_DEBUG_ENTRY---\n";
    private static final int MAX_ENTRIES = 60;
    private static final int MAX_FILE_BYTES = 96 * 1024;
    private static final long MAX_LOAD_FILE_BYTES = 256L * 1024L;
    private static final long PERSIST_DEBOUNCE_MS = 2_000L;

    private static final Object LOCK = new Object();
    private static final ArrayDeque<String> sEntries = new ArrayDeque<>();
    private static boolean sLoadedFromDisk = false;
    private static boolean sPersistDirty = false;
    private static String sLastDedupBody = "";
    private static ScheduledFuture<?> sPendingPersist = null;

    private static final ScheduledExecutorService sPersistExecutor =
        Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "CanDoNavDebugPersist");
            t.setDaemon(true);
            return t;
        });

    private NavDebugLogger() {
    }

    public static void logNotification(
        Context context,
        String event,
        StatusBarNotification sbn,
        NavNotificationParser.ParsedNav parsed
    ) {
        if (context == null || sbn == null || sbn.getNotification() == null) return;
        try {
            String body = buildNotificationDumpBody(context, sbn, parsed);
            String dedupKey = event + "|" + sbn.getPackageName() + "|" + body;
            synchronized (LOCK) {
                if ("POSTED".equals(event) && dedupKey.equals(sLastDedupBody)) {
                    return;
                }
                sLastDedupBody = dedupKey;
            }

            String timestamp = formatNow();
            String entry = "================ " + event + " @ " + timestamp + " ================\n"
                + body
                + "========================================================\n";
            Log.d(TAG, entry);
            appendEntry(context, entry);
        } catch (Throwable t) {
            Log.w(TAG, "Failed to dump nav notification", t);
        }
    }

    public static void logRemoved(Context context, StatusBarNotification sbn) {
        if (context == null || sbn == null) return;
        String entry = "=== REMOVED @ " + formatNow() + " === pkg=" + sbn.getPackageName()
            + " | id=" + sbn.getId()
            + " | tag=" + sbn.getTag()
            + " | key=" + sbn.getKey() + "\n";
        synchronized (LOCK) {
            sLastDedupBody = "";
        }
        Log.i(TAG, entry);
        appendEntry(context, entry);
    }

    public static void logEvent(Context context, String message) {
        if (context == null || message == null || message.trim().isEmpty()) return;
        String entry = ">>> @ " + formatNow() + " | " + message.trim() + "\n";
        Log.i(TAG, entry.trim());
        appendEntry(context, entry);
    }

    public static String getLogText(Context context) {
        synchronized (LOCK) {
            ensureLoadedLocked(context);
            if (sEntries.isEmpty()) return "";
            StringBuilder sb = new StringBuilder();
            for (String e : sEntries) {
                sb.append(e);
            }
            return sb.toString();
        }
    }

    public static int getEntryCount(Context context) {
        synchronized (LOCK) {
            ensureLoadedLocked(context);
            return sEntries.size();
        }
    }

    public static void clear(Context context) {
        final Context appCtx = context != null ? context.getApplicationContext() : null;
        synchronized (LOCK) {
            sEntries.clear();
            sLastDedupBody = "";
            sLoadedFromDisk = true;
            sPersistDirty = false;
            if (sPendingPersist != null) {
                sPendingPersist.cancel(false);
                sPendingPersist = null;
            }
        }
        if (appCtx != null) {
            try {
                File cacheDir = appCtx.getCacheDir();
                deleteQuietly(new File(cacheDir, LOG_FILE_NAME));
                deleteQuietly(new File(cacheDir, LOG_TMP_FILE_NAME));
            } catch (Throwable ignored) {
            }
        }
    }

    private static void appendEntry(Context context, String entry) {
        synchronized (LOCK) {
            ensureLoadedLocked(context);
            sEntries.addLast(entry);
            while (sEntries.size() > MAX_ENTRIES) {
                sEntries.pollFirst();
            }
            schedulePersistLocked(context);
        }
    }

    private static void ensureLoadedLocked(Context context) {
        if (sLoadedFromDisk || context == null) return;
        sLoadedFromDisk = true;
        File f = new File(context.getCacheDir(), LOG_FILE_NAME);
        if (!f.exists()) return;
        long fileLen = f.length();
        if (fileLen <= 0) return;
        if (fileLen > MAX_LOAD_FILE_BYTES) {
            Log.w(TAG, "Cached nav debug log exceeded safe size (" + fileLen + " bytes); resetting");
            deleteQuietly(f);
            return;
        }
        try (FileInputStream fis = new FileInputStream(f)) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream((int) Math.min(fileLen, MAX_FILE_BYTES));
            byte[] buf = new byte[4096];
            int n;
            int total = 0;
            while ((n = fis.read(buf)) != -1) {
                total += n;
                if (total > MAX_LOAD_FILE_BYTES) {
                    Log.w(TAG, "Cached nav debug log grew beyond safe limit while reading; resetting");
                    deleteQuietly(f);
                    return;
                }
                baos.write(buf, 0, n);
            }
            String content = new String(baos.toByteArray(), StandardCharsets.UTF_8);
            String[] parts = content.split(ENTRY_DELIM);
            for (String p : parts) {
                if (p != null && !p.trim().isEmpty()) {
                    sEntries.addLast(p);
                }
            }
            while (sEntries.size() > MAX_ENTRIES) {
                sEntries.pollFirst();
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to load cached nav debug log; deleting corrupt file", t);
            sEntries.clear();
            deleteQuietly(f);
        }
    }

    private static void schedulePersistLocked(Context context) {
        if (context == null) return;
        final Context appCtx = context.getApplicationContext();
        sPersistDirty = true;
        if (sPendingPersist != null && !sPendingPersist.isDone()) {
            return;
        }
        try {
            sPendingPersist = sPersistExecutor.schedule(
                () -> flushPendingPersist(appCtx),
                PERSIST_DEBOUNCE_MS,
                TimeUnit.MILLISECONDS
            );
        } catch (Throwable t) {
            Log.w(TAG, "Failed to schedule async nav debug log flush", t);
        }
    }

    private static void flushPendingPersist(Context appCtx) {
        if (appCtx == null) return;
        byte[] data;
        synchronized (LOCK) {
            sPendingPersist = null;
            if (!sPersistDirty) return;
            sPersistDirty = false;
            if (sEntries.isEmpty()) {
                data = new byte[0];
            } else {
                StringBuilder sb = new StringBuilder();
                boolean first = true;
                for (String e : sEntries) {
                    if (!first) sb.append(ENTRY_DELIM);
                    sb.append(e);
                    first = false;
                }
                data = sb.toString().getBytes(StandardCharsets.UTF_8);
            }
        }

        try {
            File cacheDir = appCtx.getCacheDir();
            File target = new File(cacheDir, LOG_FILE_NAME);
            File tmp = new File(cacheDir, LOG_TMP_FILE_NAME);
            if (data.length == 0) {
                deleteQuietly(target);
                deleteQuietly(tmp);
                return;
            }
            if (data.length > MAX_FILE_BYTES) {
                int start = data.length - MAX_FILE_BYTES;
                byte[] trimmed = new byte[MAX_FILE_BYTES];
                System.arraycopy(data, start, trimmed, 0, MAX_FILE_BYTES);
                data = trimmed;
            }
            try (FileOutputStream fos = new FileOutputStream(tmp, false)) {
                fos.write(data);
                fos.flush();
            }
            if (!tmp.renameTo(target)) {
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(data);
                    fos.flush();
                }
                deleteQuietly(tmp);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to persist nav debug log asynchronously", t);
        }
    }

    private static void deleteQuietly(File file) {
        if (file == null) return;
        try {
            if (file.exists()) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        } catch (Throwable ignored) {
        }
    }

    private static String buildNotificationDumpBody(
        Context context,
        StatusBarNotification sbn,
        NavNotificationParser.ParsedNav parsed
    ) {
        Notification n = sbn.getNotification();
        StringBuilder sb = new StringBuilder(1024);

        sb.append("Pkg: ").append(sbn.getPackageName())
            .append(" | ID: ").append(sbn.getId())
            .append(" | Tag: ").append(sbn.getTag())
            .append(" | Key: ").append(sbn.getKey()).append('\n');

        boolean ongoing = (n.flags & Notification.FLAG_ONGOING_EVENT) != 0;
        boolean groupSummary = (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0;
        boolean fgService = (n.flags & Notification.FLAG_FOREGROUND_SERVICE) != 0;
        sb.append("Flags: 0x").append(Integer.toHexString(n.flags))
            .append(" (Ongoing=").append(ongoing)
            .append(", FGService=").append(fgService)
            .append(", GroupSummary=").append(groupSummary).append(")\n");

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            sb.append("Channel ID: ").append(n.getChannelId()).append('\n');
        }
        sb.append("Category: ").append(n.category)
            .append(" | Ticker: ").append(n.tickerText).append('\n');

        Icon smallIcon = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? n.getSmallIcon() : null;
        Icon largeIcon = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? n.getLargeIcon() : null;
        sb.append("SmallIcon: ").append(describeIcon(context, smallIcon, false))
            .append(" | LargeIcon: ").append(describeIcon(context, largeIcon, true)).append('\n');

        if (parsed != null) {
            sb.append("CurrentParser: icon=0x").append(Integer.toHexString(parsed.icon))
                .append(" dir=").append(parsed.directionDeg)
                .append(" dist=").append(parsed.distanceMeters).append("m")
                .append(" bars=").append(parsed.barGraph)
                .append(" cam=").append(parsed.cameraAlert)
                .append(" street=\"").append(parsed.street).append("\"\n");
        } else {
            sb.append("CurrentParser: null\n");
        }

        // 1. Dump all Notification.extras keys and values
        sb.append("--- EXTRAS ---\n");
        Bundle extras = n.extras;
        if (extras != null) {
            List<String> keys = new ArrayList<>(extras.keySet());
            Collections.sort(keys);
            for (String key : keys) {
                @SuppressWarnings("deprecation")
                Object val = extras.get(key);
                String typeName = val != null ? val.getClass().getSimpleName() : "null";
                sb.append("  ").append(key).append(" [").append(typeName).append("] = ")
                    .append(formatExtraValue(context, val)).append('\n');
            }
        } else {
            sb.append("  (null)\n");
        }

        // 2. Record RemoteViews metadata safely without cross-package inflation on Binder threads
        @SuppressWarnings("deprecation")
        RemoteViews contentView = n.contentView;
        @SuppressWarnings("deprecation")
        RemoteViews bigContentView = n.bigContentView;
        @SuppressWarnings("deprecation")
        RemoteViews headsUpView = n.headsUpContentView;

        inspectRemoteViews(sb, "contentView", contentView);
        inspectRemoteViews(sb, "bigContentView", bigContentView);
        if (headsUpView != null) {
            inspectRemoteViews(sb, "headsUpContentView", headsUpView);
        }

        return sb.toString();
    }

    private static String formatExtraValue(Context context, Object val) {
        return formatExtraValue(context, val, 0);
    }

    private static String formatExtraValue(Context context, Object val, int depth) {
        if (val == null) return "null";
        if (val instanceof Bitmap) {
            return describeBitmap((Bitmap) val, true);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && val instanceof Icon) {
            return describeIcon(context, (Icon) val, true);
        }
        if (val instanceof Bundle) {
            if (depth >= 3) return "Bundle(...)";
            Bundle b = (Bundle) val;
            try {
                List<String> keys = new ArrayList<>(b.keySet());
                Collections.sort(keys);
                if (keys.isEmpty()) return "Bundle{}";
                StringBuilder pad = new StringBuilder();
                for (int i = 0; i <= depth + 1; i++) pad.append("  ");
                StringBuilder sb = new StringBuilder("Bundle{\n");
                for (String k : keys) {
                    @SuppressWarnings("deprecation")
                    Object v = b.get(k);
                    String t = v != null ? v.getClass().getSimpleName() : "null";
                    sb.append(pad).append(k).append(" [").append(t).append("] = ")
                        .append(formatExtraValue(context, v, depth + 1)).append('\n');
                }
                sb.append(pad.substring(0, Math.max(0, pad.length() - 2))).append('}');
                return sb.toString();
            } catch (Throwable t) {
                return "Bundle[unreadable: " + t.getMessage() + "]";
            }
        }
        if (val instanceof List<?>) {
            List<?> list = (List<?>) val;
            StringBuilder sb = new StringBuilder("[");
            int limit = Math.min(list.size(), 10);
            for (int i = 0; i < limit; i++) {
                if (i > 0) sb.append(", ");
                sb.append(formatExtraValue(context, list.get(i), depth + 1));
            }
            if (list.size() > limit) sb.append(", ...(").append(list.size()).append(")");
            sb.append("]");
            return sb.toString();
        }
        if (val.getClass().isArray()) {
            int len = Array.getLength(val);
            StringBuilder sb = new StringBuilder("[");
            int limit = Math.min(len, 10);
            for (int i = 0; i < limit; i++) {
                if (i > 0) sb.append(", ");
                sb.append(formatExtraValue(context, Array.get(val, i), depth + 1));
            }
            if (len > limit) sb.append(", ...(").append(len).append(")");
            sb.append("]");
            return sb.toString();
        }
        String s = String.valueOf(val);
        if (s.length() > 300) {
            return s.substring(0, 300) + "...(len=" + s.length() + ")";
        }
        return s;
    }

    private static String describeIcon(Context context, Icon icon, boolean includeSilhouette) {
        if (icon == null) return "null";
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return "icon";
        StringBuilder sb = new StringBuilder();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                int type = icon.getType();
                sb.append("type=").append(type);
                if (type == Icon.TYPE_RESOURCE) {
                    sb.append(" resPkg=").append(icon.getResPackage())
                        .append(" resId=0x").append(Integer.toHexString(icon.getResId()));
                }
            } else {
                sb.append("present");
            }
            Drawable d = icon.loadDrawable(context);
            if (d != null) {
                Bitmap existingBmp = (d instanceof BitmapDrawable) ? ((BitmapDrawable) d).getBitmap() : null;
                boolean ownsBitmap = existingBmp == null;
                Bitmap bmp = existingBmp != null ? existingBmp : drawableToBitmap(d, 64);
                try {
                    if (bmp != null) {
                        sb.append(" ").append(describeBitmap(bmp, includeSilhouette));
                    } else {
                        sb.append(" drawable=").append(d.getClass().getSimpleName())
                            .append("(").append(d.getIntrinsicWidth()).append("x").append(d.getIntrinsicHeight()).append(")");
                    }
                } finally {
                    if (ownsBitmap && bmp != null && !bmp.isRecycled()) {
                        bmp.recycle();
                    }
                }
            }
        } catch (Throwable t) {
            sb.append(" [loadErr: ").append(t.getMessage()).append("]");
        }
        return sb.toString();
    }

    private static Bitmap drawableToBitmap(Drawable d, int maxDim) {
        if (d == null) return null;
        int w = d.getIntrinsicWidth();
        int h = d.getIntrinsicHeight();
        if (w <= 0) w = maxDim;
        if (h <= 0) h = maxDim;
        if (w > maxDim || h > maxDim) {
            float scale = Math.min((float) maxDim / w, (float) maxDim / h);
            w = Math.max(1, Math.round(w * scale));
            h = Math.max(1, Math.round(h * scale));
        }
        try {
            Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bmp);
            d.setBounds(0, 0, w, h);
            d.draw(canvas);
            return bmp;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /**
     * Computes a DPI/theme-resilient 16x16 monochrome mask FNV-1a hash and compact 16x8 ASCII
     * silhouette so turn-arrow bitmaps can be identified directly from captured logs.
     */
    private static String describeBitmap(Bitmap bmp, boolean includeSilhouette) {
        if (bmp == null) return "Bitmap(null)";
        int origW = bmp.getWidth();
        int origH = bmp.getHeight();
        if (origW <= 0 || origH <= 0) return "Bitmap(0x0)";

        try {
            Bitmap scaled = Bitmap.createScaledBitmap(bmp, 16, 16, true);
            try {
                // Sample corner pixels to estimate background vs foreground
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
                    bgLumSum += luminance(c);
                }
                boolean transparentBg = (bgAlphaSum / 4) < 64;
                int bgLum = bgLumSum / 4;

                long hash = 0xcbf29ce484222325L;
                int fgCount = 0;
                boolean[][] mask = new boolean[16][16];
                for (int y = 0; y < 16; y++) {
                    for (int x = 0; x < 16; x++) {
                        int px = scaled.getPixel(x, y);
                        boolean fg;
                        if (transparentBg) {
                            fg = Color.alpha(px) >= 80;
                        } else {
                            fg = Color.alpha(px) >= 80 && Math.abs(luminance(px) - bgLum) >= 40;
                        }
                        mask[y][x] = fg;
                        if (fg) fgCount++;
                        hash ^= (fg ? 1L : 0L);
                        hash *= 0x100000001b3L;
                    }
                }

                StringBuilder sb = new StringBuilder();
                sb.append("Bitmap(").append(origW).append("x").append(origH)
                    .append(", fg=").append(fgCount).append("/256")
                    .append(", maskHash=").append(String.format(Locale.US, "%016x", hash)).append(")");
                if (includeSilhouette && fgCount > 0 && fgCount < 256) {
                    sb.append('\n');
                    // Downsample 16x16 to 16x8 lines (2 vertical rows per char) for compact readability
                    for (int y = 0; y < 16; y += 2) {
                        sb.append("    |");
                        for (int x = 0; x < 16; x++) {
                            boolean top = mask[y][x];
                            boolean bot = mask[y + 1][x];
                            char ch = (top && bot) ? '#' : (top ? '^' : (bot ? '_' : '.'));
                            sb.append(ch);
                        }
                        sb.append("|\n");
                    }
                    // Trim final newline since caller appends one
                    sb.setLength(sb.length() - 1);
                }
                return sb.toString();
            } finally {
                if (scaled != bmp && !scaled.isRecycled()) {
                    scaled.recycle();
                }
            }
        } catch (Throwable t) {
            return "Bitmap(" + origW + "x" + origH + ", err=" + t.getMessage() + ")";
        }
    }

    private static int luminance(int color) {
        return (Color.red(color) * 299 + Color.green(color) * 587 + Color.blue(color) * 114) / 1000;
    }

    private static void inspectRemoteViews(
        StringBuilder sb,
        String label,
        RemoteViews remoteViews
    ) {
        if (remoteViews == null) {
            sb.append("--- ").append(label).append(": null ---\n");
            return;
        }
        String rvPkg = remoteViews.getPackage();
        int layoutId = remoteViews.getLayoutId();
        sb.append("--- ").append(label).append(" (package=").append(rvPkg)
            .append(", layoutId=0x").append(Integer.toHexString(layoutId)).append(") ---\n");
    }

    private static String formatNow() {
        return new SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(new Date());
    }
}
