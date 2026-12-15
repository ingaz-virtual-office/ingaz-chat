package com.ingaz.chat;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

/** Restarts the background notification connection after the phone reboots. */
public class IngazBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)) return;
        SharedPreferences p = context.getSharedPreferences("ingaz", Context.MODE_PRIVATE);
        String topic = p.getString("ntfy_topic", null);
        if (topic == null || topic.length() < 20) return;
        Intent svc = new Intent(context, IngazPushService.class);
        svc.putExtra("topic", topic);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(svc);
        else context.startService(svc);
    }
}
