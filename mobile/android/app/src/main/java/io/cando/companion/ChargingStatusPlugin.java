package io.cando.companion;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Shows an ongoing charging notification with charge level, power/time text,
 * and a progress bar while the vehicle is charging. Updated from JS whenever
 * live state arrives; cleared when charging stops.
 */
@CapacitorPlugin(name = "ChargingStatus")
public class ChargingStatusPlugin extends Plugin {
    private static final String CHANNEL_ID = "can_do_charging";
    private static final int NOTIFICATION_ID = 42002;

    @PluginMethod
    public void update(PluginCall call) {
        Context ctx = getContext();
        String title = call.getString("title", "Charging");
        String body = call.getString("body", "");
        boolean charging = Boolean.TRUE.equals(call.getBoolean("charging", false));
        Double socRaw = call.getDouble("socPercent", -1.0);
        Double socPercent = (socRaw != null && socRaw >= 0.0) ? socRaw : null;

        JSObject ret = new JSObject();
        if (!charging) {
            cancelNotification(ctx);
            ret.put("shown", false);
            call.resolve(ret);
            return;
        }

        try {
            NotificationManager manager =
                (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) {
                ret.put("shown", false);
                call.resolve(ret);
                return;
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (manager.getNotificationChannel(CHANNEL_ID) == null) {
                    NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        "Charging status",
                        NotificationManager.IMPORTANCE_LOW
                    );
                    channel.setDescription(
                        "Ongoing charging status from your CAN Do vehicle module"
                    );
                    channel.setShowBadge(false);
                    channel.enableVibration(false);
                    channel.setSound(null, null);
                    manager.createNotificationChannel(channel);
                }
            }

            Intent launch = new Intent(ctx, MainActivity.class);
            launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent contentIntent = PendingIntent.getActivity(ctx, 0, launch, pendingFlags);

            int iconRes = ctx.getApplicationInfo().icon;
            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(iconRes)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentIntent(contentIntent);

            if (socPercent != null) {
                int progress = (int) Math.max(0, Math.min(100, Math.round(socPercent)));
                builder.setProgress(100, progress, false);
                builder.setSubText(progress + "%");
            }

            NotificationManagerCompat.from(ctx).notify(NOTIFICATION_ID, builder.build());
            ret.put("shown", true);
        } catch (SecurityException err) {
            // POST_NOTIFICATIONS not granted: fail soft; the in-app card still works.
            ret.put("shown", false);
            ret.put("error", "notifications_not_permitted");
        } catch (Exception err) {
            ret.put("shown", false);
            ret.put("error", err.getMessage() != null ? err.getMessage() : "notification_failed");
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        cancelNotification(getContext());
        JSObject ret = new JSObject();
        ret.put("cleared", true);
        call.resolve(ret);
    }

    private void cancelNotification(Context ctx) {
        try {
            NotificationManagerCompat.from(ctx).cancel(NOTIFICATION_ID);
        } catch (Exception ignored) {
            // Ignore if the notification manager is unavailable.
        }
    }
}
