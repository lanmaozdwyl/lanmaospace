package space.lanmao.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

public class LanmaoForegroundService extends Service {
    public static final String CHANNEL_ONGOING = "lanmao_ongoing_session";
    public static final int ONGOING_ID = 2001;
    public static final String ACTION_UPDATE = "space.lanmao.app.SERVICE_UPDATE";
    public static final String ACTION_STOP = "space.lanmao.app.SERVICE_STOP";
    public static final String ACTION_PAUSE_FROM_NOTIFICATION = "space.lanmao.app.PAUSE_FROM_NOTIFICATION";
    public static final String ACTION_INTERNAL_PAUSE_BROADCAST = "space.lanmao.app.INTERNAL_PAUSE";

    public static final String EXTRA_AMBIENT_PLAYING = "ambient_playing";
    public static final String EXTRA_AMBIENT_LABEL = "ambient_label";
    public static final String EXTRA_FOCUS_RUNNING = "focus_running";
    public static final String EXTRA_FOCUS_MODE = "focus_mode";
    public static final String EXTRA_FOCUS_END_TIME = "focus_end_time";
    public static final String EXTRA_FOCUS_SOUND = "focus_sound";
    public static final String EXTRA_FOCUS_LABEL = "focus_label";

    private static final long WAKELOCK_TIMEOUT_MS = 4L * 60L * 60L * 1000L;

    private static volatile boolean running = false;
    private static volatile boolean foregroundPromoted = false;

    public static boolean isRunning() {
        return running;
    }

    public static boolean isForegroundPromoted() {
        return foregroundPromoted;
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable completionRunnable;
    private PowerManager.WakeLock wakeLock;

    private boolean ambientPlaying;
    private String ambientLabel = "";
    private boolean focusRunning;
    private String focusMode = "focus";
    private long focusEndTime;
    private boolean focusSound = true;
    private String focusLabel = "";

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ONGOING,
                "专注计时与伴读播放",
                NotificationManager.IMPORTANCE_LOW
        );
        ch.setDescription("保持专注倒计时与自然声后台播放");
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "space.lanmao.app:SessionWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(WAKELOCK_TIMEOUT_MS);
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    private void cancelScheduledCompletion() {
        if (completionRunnable != null) {
            handler.removeCallbacks(completionRunnable);
            completionRunnable = null;
        }
    }

    private boolean startForegroundCompat(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ONGOING_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(ONGOING_ID, notification);
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                @SuppressWarnings("deprecation")
                boolean remove = true;
                stopForeground(remove);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        try {
            ensureChannel();
            foregroundPromoted = startForegroundCompat(buildOngoingNotification());
        } catch (Throwable ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            running = true;
            ensureChannel();
            if (!foregroundPromoted) {
                foregroundPromoted = startForegroundCompat(buildOngoingNotification());
            }
            String action = intent != null ? intent.getAction() : null;

            if (ACTION_STOP.equals(action) || ACTION_PAUSE_FROM_NOTIFICATION.equals(action)) {
                if (ACTION_PAUSE_FROM_NOTIFICATION.equals(action)) {
                    long expected = intent.getLongExtra(EXTRA_FOCUS_END_TIME, -1L);
                    if (expected != (focusRunning ? focusEndTime : 0L)
                            || (expected > 0 && expected <= System.currentTimeMillis())) {
                        // 旧通知不能取消下一轮的闹钟或结束前台服务。
                        if (!focusRunning && !ambientPlaying) stopSelf(startId);
                        return START_NOT_STICKY;
                    }
                    Intent pause = new Intent(ACTION_INTERNAL_PAUSE_BROADCAST);
                    pause.setPackage(getPackageName());
                    pause.putExtra(EXTRA_FOCUS_END_TIME, expected);
                    sendBroadcast(pause);
                    if (expected > 0) FocusAlarmReceiver.cancel(this);
                }
                ambientPlaying = false;
                focusRunning = false;
                focusEndTime = 0L;
                cancelScheduledCompletion();
                releaseWakeLock();
                stopForegroundCompat();
                stopSelf();
                return START_NOT_STICKY;
            }

            if (intent != null && ACTION_UPDATE.equals(action)) {
                ambientPlaying = intent.getBooleanExtra(EXTRA_AMBIENT_PLAYING, false);
                String aLabel = intent.getStringExtra(EXTRA_AMBIENT_LABEL);
                ambientLabel = aLabel != null ? aLabel : "";
                focusRunning = intent.getBooleanExtra(EXTRA_FOCUS_RUNNING, false);
                String fMode = intent.getStringExtra(EXTRA_FOCUS_MODE);
                focusMode = fMode != null ? fMode : "focus";
                focusEndTime = intent.getLongExtra(EXTRA_FOCUS_END_TIME, 0L);
                focusSound = intent.getBooleanExtra(EXTRA_FOCUS_SOUND, true);
                String fLabel = intent.getStringExtra(EXTRA_FOCUS_LABEL);
                focusLabel = fLabel != null ? fLabel : "";
            }

            if (!ambientPlaying && !focusRunning) {
                cancelScheduledCompletion();
                releaseWakeLock();
                stopForegroundCompat();
                stopSelf();
                return START_NOT_STICKY;
            }

            if (ambientPlaying) {
                acquireWakeLock();
            } else {
                releaseWakeLock();
            }
            Notification notification = buildOngoingNotification();
            if (foregroundPromoted) {
                NotificationManager nm = Build.VERSION.SDK_INT >= 23
                        ? getSystemService(NotificationManager.class)
                        : (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(ONGOING_ID, notification);
                }
            } else {
                foregroundPromoted = startForegroundCompat(notification);
            }
            if (!foregroundPromoted) {
                releaseWakeLock();
                stopSelf();
                return START_NOT_STICKY;
            }
            scheduleCompletionIfNeeded();
            return START_NOT_STICKY;
        } catch (Throwable ignored) {
            releaseWakeLock();
            try { stopSelf(); } catch (Throwable ignored2) {}
            return START_NOT_STICKY;
        }
    }

    private void scheduleCompletionIfNeeded() {
        cancelScheduledCompletion();
        long now = System.currentTimeMillis();
        if (!focusRunning || focusEndTime <= now) return;

        final long delay = focusEndTime - now;
        final long endTimeSnapshot = focusEndTime;
        final String modeSnapshot = focusMode;
        final boolean soundSnapshot = focusSound;
        final String labelSnapshot = focusLabel;

        completionRunnable = () -> {
            FocusAlarmReceiver.fireOnce(
                    LanmaoForegroundService.this,
                    endTimeSnapshot,
                    modeSnapshot,
                    soundSnapshot,
                    labelSnapshot,
                    MainActivity.isForeground()
            );
            focusRunning = false;
            focusEndTime = 0L;
            if (!ambientPlaying) {
                releaseWakeLock();
                stopForegroundCompat();
                stopSelf();
            } else {
                startForegroundCompat(buildOngoingNotification());
            }
        };
        handler.postDelayed(completionRunnable, delay);
    }

    private Notification buildOngoingNotification() {
        String title;
        if (focusRunning && ambientPlaying) {
            title = "专注计时 · 伴读声音播放中";
        } else if (focusRunning) {
            boolean isBreak = "short-break".equals(focusMode) || "long-break".equals(focusMode);
            title = isBreak ? "蓝昴空间 · 休息倒计时" : "蓝昴空间 · 专注倒计时";
        } else if (ambientPlaying) {
            title = "蓝昴伴读声音播放中";
        } else {
            title = "蓝昴空间";
        }

        StringBuilder body = new StringBuilder();
        if (focusRunning && !focusLabel.isEmpty()) body.append(focusLabel);
        if (ambientPlaying && !ambientLabel.isEmpty()) {
            if (body.length() > 0) body.append(" · ");
            body.append(ambientLabel);
        }
        if (body.length() == 0) {
            body.append(focusRunning ? "计时进行中，锁屏可看剩余时间" : "自然伴读声音正在陪伴你");
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ONGOING)
                : new Notification.Builder(this);

        builder.setSmallIcon(R.drawable.ic_stat_lanmao)
                .setContentTitle(title)
                .setContentText(body.toString())
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PUBLIC);

        if (Build.VERSION.SDK_INT < 26) {
            @SuppressWarnings("deprecation")
            int lowPriority = Notification.PRIORITY_LOW;
            builder.setPriority(lowPriority);
        }

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        builder.setContentIntent(PendingIntent.getActivity(this, 0, openIntent, piFlags));

        Intent pauseIntent = new Intent(this, FocusAlarmReceiver.class);
        pauseIntent.setAction(ACTION_PAUSE_FROM_NOTIFICATION);
        long expected = focusRunning ? focusEndTime : 0L;
        // PendingIntent 的匹配不包括 extras。区分各轮，避免旧按钮指向刚更新的截止时间。
        pauseIntent.setData(Uri.parse("lanmao://pause/" + expected));
        pauseIntent.putExtra(EXTRA_FOCUS_END_TIME, expected);
        PendingIntent pausePi = PendingIntent.getBroadcast(this, 1, pauseIntent, piFlags);
        Notification.Action pauseAction = new Notification.Action.Builder(0, "暂停", pausePi).build();
        builder.addAction(pauseAction);

        if (focusRunning && focusEndTime > System.currentTimeMillis() && Build.VERSION.SDK_INT >= 24) {
            builder.setUsesChronometer(true)
                    .setChronometerCountDown(true)
                    .setWhen(focusEndTime)
                    .setShowWhen(true);
        }

        return builder.build();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        foregroundPromoted = false;
        cancelScheduledCompletion();
        releaseWakeLock();
        super.onDestroy();
    }
}
