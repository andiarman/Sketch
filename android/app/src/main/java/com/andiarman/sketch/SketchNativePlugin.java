package com.andiarman.sketch;

import android.content.Context;
import android.graphics.Rect;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Base64;
import android.view.Display;
import android.view.View;
import android.view.WindowManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "SketchNative")
public class SketchNativePlugin extends Plugin {
    static {
        System.loadLibrary("sketch_core");
    }

    private static native int nativeEngineVersion();
    private static native void nativeOneEuroSetStabilization(float level01);
    private static native void nativeOneEuroReset();
    private static native long nativeOneEuroFilter(float x, float y, double tsMs);

    private File getVaultDir() {
        File dir = new File(getContext().getFilesDir(), "sketch_vault");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private String sanitizeFileName(String raw) {
        if (raw == null) return "backup.skpk";
        String clean = raw.replaceAll("[^a-zA-Z0-9._-]", "_");
        return clean.isEmpty() ? "backup.skpk" : clean;
    }

    @PluginMethod
    public void getDeviceCapabilities(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("nativeRustVersion", nativeEngineVersion());
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("model", Build.MODEL);
        ret.put("vaultDir", getVaultDir().getAbsolutePath());

        float refreshHz = 60f;
        try {
            WindowManager wm = (WindowManager) getContext().getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                Display d = wm.getDefaultDisplay();
                if (d != null) refreshHz = d.getRefreshRate();
            }
        } catch (Exception ignored) {}
        ret.put("refreshRateHz", refreshHz);
        call.resolve(ret);
    }

    @PluginMethod
    public void setGestureExclusionRects(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.resolve();
            return;
        }
        JSArray rectsJson = call.getArray("rects");
        View webView = getBridge().getWebView();
        if (webView == null) {
            call.resolve();
            return;
        }
        float density = getContext().getResources().getDisplayMetrics().density;
        List<Rect> rects = new ArrayList<>();
        if (rectsJson != null) {
            for (int i = 0; i < rectsJson.length(); i++) {
                JSONObject o = rectsJson.optJSONObject(i);
                if (o == null) continue;
                int x = Math.round((float) o.optDouble("x", 0) * density);
                int y = Math.round((float) o.optDouble("y", 0) * density);
                int w = Math.round((float) o.optDouble("w", 0) * density);
                int h = Math.round((float) o.optDouble("h", 0) * density);
                if (w > 0 && h > 0) {
                    rects.add(new Rect(x, y, x + w, y + h));
                }
            }
        }
        webView.post(() -> webView.setSystemGestureExclusionRects(rects));
        call.resolve();
    }

    @PluginMethod
    public void hapticTick(PluginCall call) {
        int durationMs = Math.max(4, Math.min(80, call.getInt("durationMs", 10)));
        int amplitude = Math.max(1, Math.min(255, call.getInt("amplitude", 60)));
        try {
            Vibrator vib = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vib = vm.getDefaultVibrator();
            } else {
                vib = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vib != null && vib.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createOneShot(durationMs, amplitude));
                } else {
                    vib.vibrate(durationMs);
                }
            }
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void saveNativeProjectFile(PluginCall call) {
        String name = sanitizeFileName(call.getString("fileName"));
        String b64 = call.getString("base64");
        if (b64 == null) {
            call.reject("Missing base64 payload");
            return;
        }
        try {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            File target = new File(getVaultDir(), name);
            try (FileOutputStream fos = new FileOutputStream(target)) {
                fos.write(bytes);
            }
            JSObject ret = new JSObject();
            ret.put("path", target.getAbsolutePath());
            ret.put("bytes", bytes.length);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to save file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void loadNativeProjectFile(PluginCall call) {
        String name = sanitizeFileName(call.getString("fileName"));
        File target = new File(getVaultDir(), name);
        if (!target.exists()) {
            call.reject("File not found");
            return;
        }
        try (FileInputStream fis = new FileInputStream(target)) {
            byte[] bytes = new byte[(int) target.length()];
            int read = 0;
            while (read < bytes.length) {
                int r = fis.read(bytes, read, bytes.length - read);
                if (r < 0) break;
                read += r;
            }
            JSObject ret = new JSObject();
            ret.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to read file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void nativeOneEuroFilter(PluginCall call) {
        float x = call.getFloat("x", 0f);
        float y = call.getFloat("y", 0f);
        double ts = call.getDouble("tsMs", 0.0);
        long packed = nativeOneEuroFilter(x, y, ts);
        float fx = Float.intBitsToFloat((int) (packed & 0xFFFFFFFFL));
        float fy = Float.intBitsToFloat((int) ((packed >>> 32) & 0xFFFFFFFFL));
        JSObject ret = new JSObject();
        ret.put("x", fx);
        ret.put("y", fy);
        call.resolve(ret);
    }
}
