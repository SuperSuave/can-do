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
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.RemoteViews;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.lang.reflect.Array;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Diagnostic logger for capturing real Google Maps / Waze / ABRP notification metadata,
 * extras, LargeIcon bitmap hashes/silhouettes, and RemoteViews hierarchies (both during
 * standalone phone nav and Android Auto projection).
 *
 * Output goes to Logcat tag "MapsNavDebug" (`adb logcat -s MapsNavDebug:D`) and a rolling
 * cache file readable from the in-app "Copy Nav Debug Log" button (no laptop needed).
 */
public final class NavDebugLogger {
    public static final String TAG = "MapsNavDebug";
    private static final String LOG_FILE_NAME = "nav_debug_log.txt";
    private static final String ENTRY_DELIM = "\n---NAV_DEBUG_ENTRY---\n";
    private static final int MAX_ENTRIES = 60;
    private static final int MAX_FILE_BYTES = 96 * 1024;

    private static final Object LOCK = new Object();
    private static final ArrayDeque<String> sEntries = new ArrayDeque<>();
    private static boolean sLoadedFromDisk = false;
    private static String sLastDedupBody = "";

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
            String body = buildNotificationDumpBody(context, event, sbn, parsed);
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
        synchronized (LOCK) {
            sEntries.clear();
            sLastDedupBody = "";
            sLoadedFromDisk = true;
            if (context != null) {
                File f = new File(context.getCacheDir(), LOG_FILE_NAME);
                if (f.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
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
            persistLocked(context);
        }
    }

    private static void ensureLoadedLocked(Context context) {
        if (sLoadedFromDisk || context == null) return;
        sLoadedFromDisk = true;
        File f = new File(context.getCacheDir(), LOG_FILE_NAME);
        if (!f.exists() || f.length() <= 0) return;
        try (FileInputStream fis = new FileInputStream(f)) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = fis.read(buf)) != -1) {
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
        } catch (Exception e) {
            Log.w(TAG, "Failed to load cached nav debug log", e);
        }
    }

    private static void persistLocked(Context context) {
        if (context == null) return;
        File f = new File(context.getCacheDir(), LOG_FILE_NAME);
        try {
            StringBuilder sb = new StringBuilder();
            boolean first = true;
            for (String e : sEntries) {
                if (!first) sb.append(ENTRY_DELIM);
                sb.append(e);
                first = false;
            }
            byte[] data = sb.toString().getBytes(StandardCharsets.UTF_8);
            if (data.length > MAX_FILE_BYTES) {
                int start = data.length - MAX_FILE_BYTES;
                byte[] trimmed = new byte[MAX_FILE_BYTES];
                System.arraycopy(data, start, trimmed, 0, MAX_FILE_BYTES);
                data = trimmed;
            }
            try (FileOutputStream fos = new FileOutputStream(f, false)) {
                fos.write(data);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to persist nav debug log", e);
        }
    }

    private static String buildNotificationDumpBody(
        Context context,
        String event,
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

        // 2. Inflate and inspect RemoteViews
        @SuppressWarnings("deprecation")
        RemoteViews contentView = n.contentView;
        @SuppressWarnings("deprecation")
        RemoteViews bigContentView = n.bigContentView;
        @SuppressWarnings("deprecation")
        RemoteViews headsUpView = n.headsUpContentView;

        inspectRemoteViews(context, sb, "contentView", contentView);
        inspectRemoteViews(context, sb, "bigContentView", bigContentView);
        if (headsUpView != null) {
            inspectRemoteViews(context, sb, "headsUpContentView", headsUpView);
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
                Bitmap bmp = drawableToBitmap(d, 64);
                if (bmp != null) {
                    sb.append(" ").append(describeBitmap(bmp, includeSilhouette));
                } else {
                    sb.append(" drawable=").append(d.getClass().getSimpleName())
                        .append("(").append(d.getIntrinsicWidth()).append("x").append(d.getIntrinsicHeight()).append(")");
                }
            }
        } catch (Throwable t) {
            sb.append(" [loadErr: ").append(t.getMessage()).append("]");
        }
        return sb.toString();
    }

    private static Bitmap drawableToBitmap(Drawable d, int maxDim) {
        if (d == null) return null;
        if (d instanceof BitmapDrawable) {
            Bitmap b = ((BitmapDrawable) d).getBitmap();
            if (b != null) return b;
        }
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
            if (scaled != bmp) {
                scaled.recycle();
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
        } catch (Throwable t) {
            return "Bitmap(" + origW + "x" + origH + ", err=" + t.getMessage() + ")";
        }
    }

    private static int luminance(int color) {
        return (Color.red(color) * 299 + Color.green(color) * 587 + Color.blue(color) * 114) / 1000;
    }

    private static void inspectRemoteViews(
        Context context,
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
        try {
            Context pkgCtx = context.createPackageContext(rvPkg, 0);
            LayoutInflater inflater = LayoutInflater.from(pkgCtx);
            View rootView = inflater.inflate(layoutId, null);
            if (rootView instanceof ViewGroup) {
                remoteViews.reapply(pkgCtx, rootView);
                traverseViewTree(sb, rootView, 1);
            } else {
                sb.append("  [Inflated non-ViewGroup: ").append(rootView != null ? rootView.getClass().getSimpleName() : "null").append("]\n");
            }
        } catch (Throwable e) {
            sb.append("  [Failed to inflate ").append(label).append(": ")
                .append(e.getClass().getSimpleName()).append(": ").append(e.getMessage()).append("]\n");
            inspectRemoteViewsActionsReflection(sb, remoteViews);
        }
    }

    private static void traverseViewTree(StringBuilder sb, View view, int depth) {
        StringBuilder indentSb = new StringBuilder();
        for (int i = 0; i < depth; i++) indentSb.append("  ");
        String indent = indentSb.toString();

        String idName = "NO_ID";
        if (view.getId() != View.NO_ID) {
            try {
                idName = view.getResources().getResourceEntryName(view.getId());
            } catch (Exception ignored) {
                idName = "0x" + Integer.toHexString(view.getId());
            }
        }

        if (view instanceof TextView) {
            TextView tv = (TextView) view;
            sb.append(indent).append("[TextView] id=").append(idName)
                .append(" | text=\"").append(tv.getText()).append("\"")
                .append(" | vis=").append(tv.getVisibility()).append('\n');
        } else if (view instanceof ImageView) {
            ImageView iv = (ImageView) view;
            Drawable d = iv.getDrawable();
            String dims = d != null ? (d.getIntrinsicWidth() + "x" + d.getIntrinsicHeight()) : "null";
            sb.append(indent).append("[ImageView] id=").append(idName)
                .append(" | drawable=").append(d != null ? d.getClass().getSimpleName() : "null")
                .append(" (").append(dims).append(")")
                .append(" | desc=\"").append(iv.getContentDescription()).append("\"")
                .append(" | vis=").append(iv.getVisibility());
            if (d != null && iv.getVisibility() == View.VISIBLE) {
                Bitmap bmp = drawableToBitmap(d, 64);
                if (bmp != null) {
                    sb.append(" | ").append(describeBitmap(bmp, true));
                }
            }
            sb.append('\n');
        } else if (view instanceof ViewGroup) {
            ViewGroup vg = (ViewGroup) view;
            sb.append(indent).append("[").append(vg.getClass().getSimpleName()).append("] id=").append(idName)
                .append(" | childCount=").append(vg.getChildCount()).append('\n');
            for (int i = 0; i < vg.getChildCount(); i++) {
                traverseViewTree(sb, vg.getChildAt(i), depth + 1);
            }
        } else {
            sb.append(indent).append("[").append(view.getClass().getSimpleName()).append("] id=").append(idName).append('\n');
        }
    }

    private static void inspectRemoteViewsActionsReflection(StringBuilder sb, RemoteViews remoteViews) {
        try {
            Field actionsField = RemoteViews.class.getDeclaredField("mActions");
            actionsField.setAccessible(true);
            Object raw = actionsField.get(remoteViews);
            if (!(raw instanceof List<?>)) {
                sb.append("  [Reflection mActions is null or not a List]\n");
                return;
            }
            List<?> actions = (List<?>) raw;
            sb.append("  [Reflection mActions count=").append(actions.size()).append("]\n");
            for (Object action : actions) {
                if (action == null) continue;
                sb.append("    ").append(action.getClass().getSimpleName()).append(": {");
                Field[] fields = action.getClass().getDeclaredFields();
                boolean first = true;
                for (Field f : fields) {
                    try {
                        f.setAccessible(true);
                        Object v = f.get(action);
                        if (!first) sb.append(", ");
                        sb.append(f.getName()).append("=").append(v);
                        first = false;
                    } catch (Throwable ignored) {
                    }
                }
                sb.append("}\n");
            }
        } catch (Throwable e) {
            sb.append("  [Reflection fallback blocked: ").append(e.getClass().getSimpleName())
                .append(": ").append(e.getMessage()).append("]\n");
        }
    }

    private static String formatNow() {
        return new SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(new Date());
    }
}
