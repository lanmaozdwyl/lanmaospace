package space.lanmao.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

public class FocusAlarmReceiver extends BroadcastReceiver {
    public static final String CHANNEL_ALERT = "lanmao_focus_alert";
    public static final String CHANNEL_ALERT_SILENT = "lanmao_focus_alert_silent";
    public static final int ALERT_NOTIFICATION_ID = 2002;

    private static final String ACTION_ALARM = "space.lanmao.app.FOCUS_ALARM";
    private static final String PREFS = "lanmao_native_focus";
    private static final String KEY_LAST_FIRED = "last_fired_end_time";
    private static final String EXTRA_END_TIME = "end_time";
    private static final String EXTRA_MODE = "mode";
    private static final String EXTRA_SOUND = "sound";
    private static final String EXTRA_LABEL = "label";

    public static void ensureChannels(Context context) {
        try {
            if (Build.VERSION.SDK_INT < 26) return;
            NotificationManager nm = context.getSystemService(NotificationManager.class);
            if (nm == null) return;

            NotificationChannel alert = new NotificationChannel(
                    CHANNEL_ALERT,
                    "专注计时提醒",
                    NotificationManager.IMPORTANCE_HIGH
            );
            alert.setDescription("专注与休息倒计时结束提醒");
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            alert.setSound(soundUri, attrs);
            alert.enableVibration(true);
            nm.createNotificationChannel(alert);

            NotificationChannel silent = new NotificationChannel(
                    CHANNEL_ALERT_SILENT,
                    "专注计时提醒（静音）",
                    NotificationManager.IMPORTANCE_HIGH
            );
            silent.setDescription("静音模式下的专注结束视觉提醒");
            silent.setSound(null, null);
            silent.enableVibration(true);
            nm.createNotificationChannel(silent);
        } catch (Throwable ignored) {
        }
    }

    private static PendingIntent alarmIntent(Context context, long endTime, String mode, boolean sound, String label, int extraFlags) {
        Intent i = new Intent(context, FocusAlarmReceiver.class);
        i.setAction(ACTION_ALARM);
        i.putExtra(EXTRA_END_TIME, endTime);
        i.putExtra(EXTRA_MODE, mode != null ? mode : "focus");
        i.putExtra(EXTRA_SOUND, sound);
        i.putExtra(EXTRA_LABEL, label != null ? label : "");
        int flags = extraFlags | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getBroadcast(context, ALERT_NOTIFICATION_ID, i, flags);
    }

    public static void schedule(Context context, long endTime, String mode, boolean sound, String label) {
        try {
            if (endTime <= System.currentTimeMillis()) {
                cancel(context);
                return;
            }
            ensureChannels(context);
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent pi = alarmIntent(context, endTime, mode, sound, label, PendingIntent.FLAG_UPDATE_CURRENT);
            try {
                if (Build.VERSION.SDK_INT >= 31) {
                    if (am.canScheduleExactAlarms()) {
                        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTime, pi);
                    } else {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTime, pi);
                    }
                } else if (Build.VERSION.SDK_INT >= 23) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTime, pi);
                } else {
                    am.setExact(AlarmManager.RTC_WAKEUP, endTime, pi);
                }
            } catch (SecurityException ignored) {
                if (Build.VERSION.SDK_INT >= 23) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endTime, pi);
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, endTime, pi);
                }
            }
        } catch (Throwable ignored) {
        }
    }

    public static void cancel(Context context) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            PendingIntent pi = alarmIntent(context, 0L, "focus", true, "", PendingIntent.FLAG_NO_CREATE);
            if (am != null && pi != null) {
                am.cancel(pi);
                pi.cancel();
            }
        } catch (Throwable ignored) {
        }
    }

    public static synchronized void fireOnce(Context context, long endTime, String mode, boolean sound, String label, boolean appInForeground) {
        try {
            if (endTime <= 0) return;
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            if (prefs.getLong(KEY_LAST_FIRED, 0L) == endTime) return;
            prefs.edit().putLong(KEY_LAST_FIRED, endTime).apply();

            if (appInForeground) return;

            ensureChannels(context);
            boolean isBreak = "short-break".equals(mode) || "long-break".equals(mode);
            String title = isBreak ? "☕ 休息时间到！" : "🎯 深度专注达成！";
            String body;
            if (isBreak) {
                body = "精力已蓄满，准备好开启下一轮专注了吗？";
            } else if (label != null && !label.isEmpty()) {
                body = label + " 已达成，开始一段轻松小憩吧 ↗";
            } else {
                body = "本次专注目标已达成！开始一段轻松小憩吧 ↗";
            }

            String channelId = sound ? CHANNEL_ALERT : CHANNEL_ALERT_SILENT;
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(context, channelId)
                    : new Notification.Builder(context);

            builder.setSmallIcon(R.drawable.ic_stat_lanmao)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setAutoCancel(true)
                    .setWhen(System.currentTimeMillis())
                    .setCategory(Notification.CATEGORY_ALARM)
                    .setVisibility(Notification.VISIBILITY_PUBLIC);

            if (Build.VERSION.SDK_INT < 26) {
                @SuppressWarnings("deprecation")
                int defaults = sound
                        ? (Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
                        : Notification.DEFAULT_VIBRATE;
                builder.setDefaults(defaults);
                @SuppressWarnings("deprecation")
                int highPriority = Notification.PRIORITY_HIGH;
                builder.setPriority(highPriority);
            }

            Intent open = new Intent(context, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int openFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            builder.setContentIntent(PendingIntent.getActivity(context, 1, open, openFlags));

            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                try {
                    nm.notify(ALERT_NOTIFICATION_ID, builder.build());
                } catch (SecurityException ignored) {
                }
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        if (LanmaoForegroundService.ACTION_PAUSE_FROM_NOTIFICATION.equals(intent.getAction())) {
            try {
                Intent pause = new Intent(LanmaoForegroundService.ACTION_INTERNAL_PAUSE_BROADCAST);
                pause.setPackage(context.getPackageName());
                context.sendBroadcast(pause);
                cancel(context);
                if (LanmaoForegroundService.isRunning()) {
                    Intent stop = new Intent(context, LanmaoForegroundService.class);
                    stop.setAction(LanmaoForegroundService.ACTION_STOP);
                    context.startService(stop);
                }
            } catch (Throwable ignored) {
            }
            return;
        }
        long endTime = intent.getLongExtra(EXTRA_END_TIME, 0L);
        String mode = intent.getStringExtra(EXTRA_MODE);
        boolean sound = intent.getBooleanExtra(EXTRA_SOUND, true);
        String label = intent.getStringExtra(EXTRA_LABEL);
        fireOnce(context, endTime, mode, sound, label, MainActivity.isForeground());
    }
}
