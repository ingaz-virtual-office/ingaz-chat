package com.ingaz.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * إنجاز شات — background notifications for the Android build without Firebase.
 *
 * The APK keeps one long-lived connection to a private ntfy.sh topic. The server
 * (edge function `push`) publishes a short line there whenever a message arrives
 * while the app is not open, and this service turns it into a system notification.
 *
 * No Firebase project, no Google account, no card. Works on the free ntfy.sh server.
 */
public class IngazPushService extends Service {

    private static final String TAG = "IngazPushService";
    public static final String CH_SERVICE = "ingaz_bg";
    public static final String CH_MESSAGES = "ingaz_msg";
    private static final int FG_ID = 7101;
    private static final String PREFS = "ingaz";

    /** true while the app is on screen (set by the plugin); keeps us from double-notifying. */
    public static volatile boolean appVisible = false;
    /** last status line, surfaced to the app through the plugin. */
    public static volatile String lastState = "stopped";

    private volatile boolean running = false;
    private Thread worker;
    private String topic;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String fromIntent = intent != null ? intent.getStringExtra("topic") : null;
        if (fromIntent != null && !fromIntent.isEmpty()) topic = fromIntent;
        if (topic == null) {
            SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
            topic = p.getString("ntfy_topic", null);
        }
        if (topic == null || topic.length() < 20) {
            lastState = "no_topic";
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(FG_ID, foregroundNotification());
        if (!running) {
            running = true;
            startLoop();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        lastState = "stopped";
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /* ---------------- connection ---------------- */

    private void startLoop() {
        worker = new Thread(new Runnable() {
            @Override
            public void run() {
                int backoff = 2000;
                while (running) {
                    HttpURLConnection conn = null;
                    try {
                        lastState = "connecting";
                        URL url = new URL("https://ntfy.sh/" + topic + "/sse");
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setRequestProperty("Accept", "text/event-stream");
                        conn.setRequestProperty("User-Agent", "IngazChat-Android");
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(0);
                        conn.connect();
                        int code = conn.getResponseCode();
                        if (code != 200) throw new java.io.IOException("http " + code);
                        lastState = "connected";
                        backoff = 2000;
                        BufferedReader reader = new BufferedReader(
                                new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
                        String line;
                        while (running && (line = reader.readLine()) != null) {
                            if (!line.startsWith("data:")) continue;
                            String payload = line.substring(5).trim();
                            if (payload.isEmpty()) continue;
                            try {
                                JSONObject o = new JSONObject(payload);
                                if ("message".equals(o.optString("event"))) showMessage(o);
                            } catch (Exception ignored) { }
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "stream error: " + e);
                        lastState = "reconnecting";
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                    if (!running) break;
                    try {
                        Thread.sleep(backoff);
                    } catch (InterruptedException e) {
                        break;
                    }
                    backoff = Math.min(backoff * 2, 60000);
                }
            }
        }, "ingaz-ntfy");
        worker.setDaemon(true);
        worker.start();
    }

    private void showMessage(JSONObject o) {
        if (appVisible) return; // the app is on screen and already shows the message itself
        String title = o.optString("title", "إنجاز شات");
        String text = o.optString("message", "رسالة جديدة");
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int reqCode = (int) (System.currentTimeMillis() % 100000);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, reqCode, open, flags);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CH_MESSAGES)
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pi);
        try {
            NotificationManagerCompat.from(this).notify(reqCode, b.build());
        } catch (SecurityException e) {
            Log.w(TAG, "notification permission missing: " + e);
        }
    }

    /* ---------------- notifications ---------------- */

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel bg = new NotificationChannel(CH_SERVICE, "تشغيل في الخلفية", NotificationManager.IMPORTANCE_MIN);
        bg.setDescription("بيخلي إشعارات الرسائل توصلك والتطبيق مقفول");
        bg.setShowBadge(false);
        nm.createNotificationChannel(bg);

        NotificationChannel msg = new NotificationChannel(CH_MESSAGES, "الرسائل", NotificationManager.IMPORTANCE_HIGH);
        msg.setDescription("إشعار عند وصول رسالة جديدة");
        msg.enableVibration(true);
        nm.createNotificationChannel(msg);
    }

    private Notification foregroundNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 7101, open, flags);
        return new NotificationCompat.Builder(this, CH_SERVICE)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle("إنجاز شات")
                .setContentText("الإشعارات شغالة في الخلفية")
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(pi)
                .build();
    }
}
