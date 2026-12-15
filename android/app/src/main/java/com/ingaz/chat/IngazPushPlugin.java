package com.ingaz.chat;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Bridge between the web app and IngazPushService (ntfy.sh based background notifications).
 */
@CapacitorPlugin(
        name = "IngazPush",
        permissions = {
                @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
        }
)
public class IngazPushPlugin extends Plugin {

    private static final String PREFS = "ingaz";

    @Override
    protected void handleOnResume() {
        IngazPushService.appVisible = true;
    }

    @Override
    protected void handleOnPause() {
        IngazPushService.appVisible = false;
    }

    @PluginMethod
    public void start(PluginCall call) {
        String topic = call.getString("topic");
        if (topic == null || topic.length() < 20) {
            call.reject("topic required");
            return;
        }
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        p.edit().putString("ntfy_topic", topic).apply();

        if (needsNotificationPermission()) {
            requestPermissionForAlias("notifications", call, "afterPermission");
            return;
        }
        startService(topic);
        call.resolve(status());
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        String topic = call.getString("topic");
        if (topic != null && topic.length() >= 20) startService(topic);
        call.resolve(status());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            getContext().stopService(new Intent(getContext(), IngazPushService.class));
        } catch (Exception ignored) { }
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        p.edit().remove("ntfy_topic").apply();
        JSObject r = new JSObject();
        r.put("running", false);
        call.resolve(r);
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(status());
    }

    private boolean needsNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return false;
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED;
    }

    private void startService(String topic) {
        Intent i = new Intent(getContext(), IngazPushService.class);
        i.putExtra("topic", topic);
        if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i);
        else getContext().startService(i);
    }

    private JSObject status() {
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSObject r = new JSObject();
        r.put("topic", p.getString("ntfy_topic", ""));
        r.put("running", !"stopped".equals(IngazPushService.lastState)
                && !"no_topic".equals(IngazPushService.lastState));
        r.put("state", IngazPushService.lastState);
        r.put("permission", needsNotificationPermission() ? "denied" : "granted");
        boolean ignoring = false;
        if (Build.VERSION.SDK_INT >= 23) {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            if (pm != null) ignoring = pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        }
        r.put("batteryOptimized", Build.VERSION.SDK_INT >= 23 && !ignoring);
        return r;
    }
}
