package com.ludotable.game;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

/**
 * Manages native Android update notifications for LudoX.
 * - Creates the Android 8+ notification channel ("App Updates").
 * - Checks Android 13+ POST_NOTIFICATIONS runtime permission and system notification settings.
 * - Prevents duplicate notifications for the same release tag using SharedPreferences.
 * - Routes notification tap and "Download Update" action cleanly back into MainActivity.
 */
final class UpdateNotificationManager {

    static final String CHANNEL_ID = "ludox_app_updates";
    static final int NOTIFICATION_ID = 2001;
    private static final int REQUEST_CODE_OPEN = 20010;
    private static final int REQUEST_CODE_DOWNLOAD = 20011;

    static final String EXTRA_UPDATE_ACTION = "com.ludotable.game.extra.UPDATE_ACTION";
    static final String EXTRA_UPDATE_TAG = "com.ludotable.game.extra.UPDATE_TAG";
    static final String ACTION_SHOW_UPDATE_DIALOG = "com.ludotable.game.action.SHOW_UPDATE_DIALOG";
    static final String ACTION_DOWNLOAD_UPDATE = "com.ludotable.game.action.DOWNLOAD_UPDATE";

    private static final String PREFS_NAME = "ludo_table_prefs";
    private static final String PREF_NOTIFIED_TAG = "update_notified_tag";
    private static final String PREF_NOTIFIED_AT = "update_notified_at";
    private static final String PREF_PERM_REQUESTED = "update_notif_perm_requested";

    private static final int ACCENT_COLOR = Color.parseColor("#005535");

    private UpdateNotificationManager() {}

    static void ensureChannel(@NonNull Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return;

        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.update_channel_name),
            NotificationManager.IMPORTANCE_DEFAULT
        );
        channel.setDescription(context.getString(R.string.update_channel_desc));
        channel.enableLights(true);
        channel.setLightColor(ACCENT_COLOR);
        channel.setShowBadge(true);
        nm.createNotificationChannel(channel);
    }

    static boolean hasNotificationPermission(@NonNull Context context) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    static boolean shouldRequestPermission(@NonNull Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false;
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return !prefs.getBoolean(PREF_PERM_REQUESTED, false);
    }

    static void markPermissionRequested(@NonNull Context context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(PREF_PERM_REQUESTED, true)
            .apply();
    }

    @NonNull
    static String getNotifiedTag(@NonNull Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(PREF_NOTIFIED_TAG, "");
    }

    static void clearNotifiedTag(@NonNull Context context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(PREF_NOTIFIED_TAG)
            .remove(PREF_NOTIFIED_AT)
            .apply();
    }

    static boolean showUpdateNotification(
        @NonNull Context context,
        @NonNull String tagName,
        @NonNull String skippedTag,
        boolean isManual,
        boolean forceUpdate
    ) {
        boolean allowed = hasNotificationPermission(context);
        String notifiedTag = getNotifiedTag(context);
        if (!UpdateVersionHelper.shouldPostNotification(
            tagName, notifiedTag, skippedTag, isManual, forceUpdate, allowed
        )) {
            return false;
        }

        ensureChannel(context);

        String plainVersion = UpdateVersionHelper.formatPlainVersion(tagName);
        String displayVersion = plainVersion.isEmpty() ? tagName.trim() : plainVersion;
        String title = context.getString(R.string.update_notif_title);
        String body = context.getString(R.string.update_notif_text, displayVersion);

        PendingIntent openIntent = buildActivityPendingIntent(
            context,
            REQUEST_CODE_OPEN,
            ACTION_SHOW_UPDATE_DIALOG,
            tagName
        );
        PendingIntent downloadIntent = buildActivityPendingIntent(
            context,
            REQUEST_CODE_DOWNLOAD,
            ACTION_DOWNLOAD_UPDATE,
            tagName
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_update_notification)
            .setColor(ACCENT_COLOR)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openIntent)
            .addAction(
                R.drawable.ic_update_notification,
                context.getString(R.string.update_notif_action_download),
                downloadIntent
            );

        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, builder.build());
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(PREF_NOTIFIED_TAG, tagName)
                .putLong(PREF_NOTIFIED_AT, System.currentTimeMillis())
                .apply();
            return true;
        } catch (SecurityException ignored) {
            return false;
        }
    }

    static void cancelUpdateNotification(@NonNull Context context) {
        NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID);
    }

    private static PendingIntent buildActivityPendingIntent(
        @NonNull Context context,
        int requestCode,
        @NonNull String action,
        @NonNull String tagName
    ) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction(action);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra(EXTRA_UPDATE_ACTION, action);
        intent.putExtra(EXTRA_UPDATE_TAG, tagName);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, requestCode, intent, flags);
    }
}
