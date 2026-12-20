package io.github.rippelz.rustudio;

import android.app.ActivityOptions;
import android.app.Dialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.animation.AccelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * In-Activity overlay hosting RBX Blender inside RustudioActivity.
 * Supports Fullscreen editing mode and a compact draggable Mini AI Progress
 * floating window so the open map stays live and interactive underneath.
 */
public class RbxBlenderOverlay {
    public interface Callback {
        void onModelExported(String absPath);
        void onClosed();
    }

    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String ASSET_PREFIX = "rbx-blender/";
    private static final int PORT = 8787;
    private static final int BG_COLOR = Color.parseColor("#0B1020");

    private final RustudioActivity activity;
    private Callback callback;
    private Dialog dialog;
    private FrameLayout root;
    private LinearLayout miniBar;
    private TextView miniStatusTv;
    private WebView w;
    private FrameLayout floatWin;
    private WebView floatWeb;
    private TextView floatTitle;
    private TextView floatBubble;
    private ServerSocket ss;
    private volatile boolean running = false;
    private volatile boolean miniMode = false;
    private volatile boolean closing = false;
    private volatile boolean cleaned = false;
    private volatile boolean pageReady = false;
    private final CountDownLatch readyLatch = new CountDownLatch(1);
    private final AtomicInteger seq = new AtomicInteger();
    private final ConcurrentHashMap<Integer, LinkedBlockingQueue<String>> waiting = new ConcurrentHashMap<>();
    private final AtomicInteger bridgeSeq = new AtomicInteger();
    private final ConcurrentHashMap<Integer, LinkedBlockingQueue<String>> bridgeWaiting = new ConcurrentHashMap<>();

    public RbxBlenderOverlay(RustudioActivity activity) {
        this.activity = activity;
    }

    public boolean isShowing() {
        return dialog != null && dialog.isShowing() && !closing;
    }

    public boolean isMiniMode() {
        return miniMode;
    }

    public boolean awaitReady(long timeoutMs) {
        if (pageReady) return true;
        try {
            return readyLatch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            return false;
        }
    }

    private void toast(String m) {
        activity.runOnUiThread(() -> Toast.makeText(activity, m, Toast.LENGTH_SHORT).show());
    }

    private int dp(int v) {
        return Math.round(v * activity.getResources().getDisplayMetrics().density);
    }

    @SuppressWarnings("deprecation")
    private void applyFullscreen(Window win) {
        if (win == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = win.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                win.setAttributes(lp);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                win.setDecorFitsSystemWindows(false);
                WindowInsetsController c = win.getInsetsController();
                if (c != null) {
                    c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                int flags = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
                win.getDecorView().setSystemUiVisibility(flags);
            }
        } catch (Exception ignored) { }
    }

    private String assetMime(String path) {
        String low = path == null ? "" : path.toLowerCase(Locale.ROOT);
        if (low.endsWith(".html") || low.endsWith(".htm")) return "text/html";
        if (low.endsWith(".js") || low.endsWith(".mjs")) return "text/javascript";
        if (low.endsWith(".css")) return "text/css";
        if (low.endsWith(".json")) return "application/json";
        if (low.endsWith(".ttf")) return "font/ttf";
        if (low.endsWith(".woff2")) return "font/woff2";
        if (low.endsWith(".svg")) return "image/svg+xml";
        if (low.endsWith(".png")) return "image/png";
        if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
        if (low.endsWith(".webmanifest")) return "application/manifest+json";
        return "application/octet-stream";
    }

    private WebResourceResponse serveBundledAsset(Uri uri) {
        if (uri == null || !ASSET_HOST.equalsIgnoreCase(uri.getHost())) {
            return null;
        }
        String rawPath = uri.getPath();
        String rel = rawPath == null ? "" : rawPath;
        while (rel.startsWith("/")) {
            rel = rel.substring(1);
        }
        if (rel.isEmpty()) {
            rel = "index.html";
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        if (rel.contains("..") || rel.contains("\\")) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
        try {
            InputStream in = activity.getAssets().open(ASSET_PREFIX + rel);
            String mime = assetMime(rel);
            String enc = (mime.startsWith("text/") || mime.equals("application/json") || mime.equals("image/svg+xml") || mime.equals("application/manifest+json"))
                    ? "UTF-8" : null;
            return new WebResourceResponse(mime, enc, 200, "OK", headers, in);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
    }

    public void show(Callback cb) {
        show(cb, false);
    }

    public void show(Callback cb, boolean startMini) {
        this.callback = cb;
        this.miniMode = startMini;
        this.closing = false;
        this.cleaned = false;

        dialog = new Dialog(activity, android.R.style.Theme_NoTitleBar_Fullscreen) {
            @Override
            public void onBackPressed() {
                if (miniMode) {
                    closeAnimated(null);
                    return;
                }
                if (floatWin != null && floatWin.getVisibility() == View.VISIBLE) {
                    if (floatWeb != null && floatWeb.canGoBack()) {
                        floatWeb.goBack();
                    } else {
                        minimizeFloatingWeb();
                    }
                    return;
                }
                closeAnimated(null);
            }

            @Override
            public void onWindowFocusChanged(boolean hasFocus) {
                super.onWindowFocusChanged(hasFocus);
                if (hasFocus && !miniMode) {
                    applyFullscreen(getWindow());
                }
            }
        };
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(false);
        dialog.setCanceledOnTouchOutside(false);

        Window win = dialog.getWindow();
        if (win != null) {
            win.setWindowAnimations(0);
            win.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        }

        root = new FrameLayout(activity);
        LinearLayout contentCol = new LinearLayout(activity);
        contentCol.setOrientation(LinearLayout.VERTICAL);
        root.addView(contentCol, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Compact draggable header for Mini AI Progress mode
        miniBar = new LinearLayout(activity);
        miniBar.setOrientation(LinearLayout.HORIZONTAL);
        miniBar.setGravity(Gravity.CENTER_VERTICAL);
        miniBar.setPadding(dp(8), dp(4), dp(6), dp(4));
        miniBar.setBackgroundColor(Color.parseColor("#141B2D"));

        View dot = new View(activity);
        GradientDrawable dotBg = new GradientDrawable();
        dotBg.setShape(GradientDrawable.OVAL);
        dotBg.setColor(Color.parseColor("#34D399"));
        dot.setBackground(dotBg);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(dp(8), dp(8));
        dlp.rightMargin = dp(6);
        miniBar.addView(dot, dlp);

        miniStatusTv = new TextView(activity);
        miniStatusTv.setText("AI Modeling…");
        miniStatusTv.setTextColor(Color.parseColor("#ECFDF5"));
        miniStatusTv.setTextSize(11);
        miniStatusTv.setTypeface(Typeface.DEFAULT_BOLD);
        miniStatusTv.setSingleLine(true);
        miniStatusTv.setEllipsize(TextUtils.TruncateAt.END);
        miniBar.addView(miniStatusTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        miniBar.addView(makeWinBtn("⤢", Color.argb(110, 56, 189, 248), v -> setMiniMode(false)));
        miniBar.addView(makeWinBtn("✕", Color.argb(155, 239, 68, 68), v -> closeAnimated(null)));

        miniBar.setOnTouchListener(new View.OnTouchListener() {
            float sx, sy;
            int ox, oy;
            @Override
            public boolean onTouch(View v, MotionEvent e) {
                if (!miniMode || dialog == null || dialog.getWindow() == null) return false;
                Window wnd = dialog.getWindow();
                WindowManager.LayoutParams lp = wnd.getAttributes();
                DisplayMetrics dm = activity.getResources().getDisplayMetrics();
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        sx = e.getRawX();
                        sy = e.getRawY();
                        ox = lp.x;
                        oy = lp.y;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int nx = ox + Math.round(e.getRawX() - sx);
                        int ny = oy + Math.round(e.getRawY() - sy);
                        int maxX = Math.max(0, dm.widthPixels - lp.width);
                        int maxY = Math.max(0, dm.heightPixels - lp.height);
                        lp.x = Math.max(0, Math.min(maxX, nx));
                        lp.y = Math.max(0, Math.min(maxY, ny));
                        wnd.setAttributes(lp);
                        return true;
                }
                return false;
            }
        });
        contentCol.addView(miniBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(30)));

        w = new WebView(activity);
        w.setBackgroundColor(BG_COLOR);
        w.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        contentCol.addView(w, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        w.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return serveBundledAsset(r.getUrl());
            }
        });
        w.setWebChromeClient(new WebChromeClient());
        w.addJavascriptInterface(new Bridge(), "Android");

        dialog.setContentView(root, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        dialog.setOnDismissListener(d -> cleanupResources(false));

        applyWindowMode(startMini);

        root.setAlpha(0f);
        root.setTranslationY(dp(startMini ? -12 : 20));
        dialog.show();
        applyWindowMode(startMini);
        String url = "https://" + ASSET_HOST + "/index.html" + (startMini ? "?mini=1" : "");
        w.loadUrl(url);
        root.animate()
                .alpha(1f)
                .translationY(0f)
                .setDuration(200)
                .setInterpolator(new DecelerateInterpolator())
                .start();
    }

    private void applyWindowMode(boolean mini) {
        if (dialog == null || dialog.getWindow() == null || root == null) return;
        Window win = dialog.getWindow();
        DisplayMetrics dm = activity.getResources().getDisplayMetrics();
        WindowManager.LayoutParams lp = win.getAttributes();
        if (mini) {
            if (miniBar != null) miniBar.setVisibility(View.VISIBLE);
            GradientDrawable shellBg = new GradientDrawable();
            shellBg.setColor(Color.parseColor("#141B2D"));
            shellBg.setCornerRadius(dp(14));
            shellBg.setStroke(Math.max(1, dp(1)), Color.argb(190, 52, 211, 153));
            root.setBackground(shellBg);
            root.setClipToOutline(true);
            root.setElevation(dp(12));

            int miniW = Math.min(dp(270), Math.max(dp(200), (int) (dm.widthPixels * 0.44f)));
            int miniH = Math.min(dp(200), Math.max(dp(150), (int) (dm.heightPixels * 0.38f)));
            lp.width = miniW;
            lp.height = miniH;
            lp.gravity = Gravity.TOP | Gravity.START;
            lp.x = Math.max(dp(8), dm.widthPixels - miniW - dp(10));
            lp.y = dp(48);
            lp.dimAmount = 0f;
            lp.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                    | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
            win.setAttributes(lp);
            win.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        } else {
            if (miniBar != null) miniBar.setVisibility(View.GONE);
            root.setBackgroundColor(BG_COLOR);
            root.setClipToOutline(false);
            root.setElevation(0f);

            lp.width = ViewGroup.LayoutParams.MATCH_PARENT;
            lp.height = ViewGroup.LayoutParams.MATCH_PARENT;
            lp.gravity = Gravity.FILL;
            lp.x = 0;
            lp.y = 0;
            lp.dimAmount = 0f;
            lp.flags = WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
            win.setAttributes(lp);
            win.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            applyFullscreen(win);
        }
    }

    public void setMiniMode(boolean mini) {
        activity.runOnUiThread(() -> {
            if (dialog == null || !dialog.isShowing() || closing) return;
            miniMode = mini;
            applyWindowMode(mini);
            if (w != null) {
                w.evaluateJavascript("if(window.setRustudioMiniMode)window.setRustudioMiniMode(" + mini + ");", null);
            }
        });
    }

    public void setMiniStatus(String text) {
        activity.runOnUiThread(() -> {
            if (miniStatusTv != null) {
                miniStatusTv.setText(text == null || text.isEmpty() ? "AI Modeling…" : text);
            }
        });
    }

    public String execBridgeJson(String reqJson, long timeoutSec) {
        if (closing || cleaned || w == null) {
            return "{\"ok\":false,\"error\":\"RBX Blender overlay tidak aktif\"}";
        }
        final int id = bridgeSeq.incrementAndGet();
        LinkedBlockingQueue<String> q = new LinkedBlockingQueue<>();
        bridgeWaiting.put(id, q);
        final String js = "if(window.rustudioMcpBridge){window.rustudioMcpBridge(" + id + "," + JSONObject.quote(reqJson) + ");}"
                + "else if(window.Android&&Android.replyBridge){Android.replyBridge(" + id + ",'{\"ok\":false,\"error\":\"bridge JS belum siap\"}');}";
        activity.runOnUiThread(() -> {
            if (w != null && !closing && !cleaned) {
                w.evaluateJavascript(js, null);
            } else {
                q.offer("{\"ok\":false,\"error\":\"RBX Blender overlay ditutup\"}");
            }
        });
        try {
            String r = q.poll(timeoutSec, TimeUnit.SECONDS);
            return r == null ? "{\"ok\":false,\"error\":\"Timeout menunggu RBX Blender\"}" : r;
        } catch (InterruptedException e) {
            return "{\"ok\":false,\"error\":\"Bridge interrupted\"}";
        } finally {
            bridgeWaiting.remove(id);
        }
    }

    public void closeAnimated(Runnable afterClose) {
        activity.runOnUiThread(() -> {
            if (closing) return;
            closing = true;
            stopMcp0();
            if (root != null) {
                root.animate().cancel();
                root.animate()
                        .alpha(0f)
                        .translationY(dp(miniMode ? -10 : 16))
                        .setDuration(160)
                        .setInterpolator(new AccelerateInterpolator())
                        .withEndAction(() -> {
                            cleanupResources(true);
                            if (afterClose != null) afterClose.run();
                        })
                        .start();
            } else {
                cleanupResources(true);
                if (afterClose != null) afterClose.run();
            }
        });
    }

    public void dismissImmediate() {
        closing = true;
        cleanupResources(true);
    }

    private void cleanupResources(boolean dismissDialog) {
        if (cleaned) return;
        cleaned = true;
        readyLatch.countDown();
        for (LinkedBlockingQueue<String> q : bridgeWaiting.values()) {
            q.offer("{\"ok\":false,\"error\":\"RBX Blender overlay ditutup\"}");
        }
        bridgeWaiting.clear();
        stopMcp0();
        if (floatWeb != null) {
            try { floatWeb.destroy(); } catch (Exception ignored) { }
            floatWeb = null;
        }
        if (root != null) {
            try { root.animate().cancel(); } catch (Exception ignored) { }
            try { root.removeAllViews(); } catch (Exception ignored) { }
            root = null;
        }
        if (w != null) {
            try { w.onPause(); } catch (Exception ignored) { }
            try { w.destroy(); } catch (Exception ignored) { }
            w = null;
        }
        if (dismissDialog && dialog != null) {
            try {
                if (dialog.isShowing()) {
                    dialog.dismiss();
                }
            } catch (Exception ignored) { }
        }
        dialog = null;
        Callback cb = callback;
        callback = null;
        if (cb != null) {
            cb.onClosed();
        }
    }

    private String sanitizeExportName(String name) {
        String clean = (name == null ? "model.rbxmx" : name.trim())
                .replace('/', '_')
                .replace('\\', '_')
                .replaceAll("[^A-Za-z0-9._-]", "_");
        if (clean.isEmpty() || clean.equals(".") || clean.equals("..")) {
            clean = "model.rbxmx";
        }
        int dot = clean.lastIndexOf('.');
        String stem = dot > 0 ? clean.substring(0, dot) : clean;
        String ext = dot > 0 ? clean.substring(dot) : ".rbxmx";
        if (stem.length() > 64) {
            stem = stem.substring(0, 64);
        }
        return stem + "_" + System.currentTimeMillis() + ext;
    }

    private String writeTempExportFile(String name, byte[] bytes) throws Exception {
        File dir = new File(activity.getCacheDir(), "rbx_blender_exports");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new Exception("Tidak bisa membuat folder ekspor sementara");
        }
        File outFile = new File(dir, sanitizeExportName(name));
        try (FileOutputStream fos = new FileOutputStream(outFile)) {
            fos.write(bytes);
            fos.flush();
        }
        return outFile.getAbsolutePath();
    }

    private void writeExportAndReturn(String name, byte[] bytes) {
        try {
            final String absPath = writeTempExportFile(name, bytes);
            activity.runOnUiThread(() -> {
                Callback cb = callback;
                if (cb != null) {
                    cb.onModelExported(absPath);
                }
                closeAnimated(null);
            });
        } catch (Exception e) {
            toast("Gagal mengirim ke RuStudio: " + e.getMessage());
        }
    }

    /* ---------- In-App Floating Window (Draggable, Resizable, Minimizable) ---------- */
    private TextView makeWinBtn(String label, int bgColor, View.OnClickListener onClick) {
        TextView tv = new TextView(activity);
        tv.setText(label);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(12);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(6));
        tv.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(26), dp(22));
        lp.leftMargin = dp(4);
        tv.setLayoutParams(lp);
        tv.setOnClickListener(onClick);
        return tv;
    }

    private void ensureFloatingWindow() {
        if (floatWin != null || root == null) return;
        DisplayMetrics dm = activity.getResources().getDisplayMetrics();
        int initW = Math.min(Math.max(dp(320), (int) (dm.widthPixels * 0.48f)), dm.widthPixels - dp(24));
        int initH = Math.min(Math.max(dp(240), (int) (dm.heightPixels * 0.78f)), dm.heightPixels - dp(24));

        floatWin = new FrameLayout(activity);
        GradientDrawable shellBg = new GradientDrawable();
        shellBg.setColor(Color.argb(242, 16, 20, 32));
        shellBg.setCornerRadius(dp(14));
        shellBg.setStroke(dp(1), Color.argb(170, 124, 156, 255));
        floatWin.setBackground(shellBg);
        floatWin.setClipToOutline(true);
        floatWin.setElevation(dp(14));

        LinearLayout col = new LinearLayout(activity);
        col.setOrientation(LinearLayout.VERTICAL);
        floatWin.addView(col, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout bar = new LinearLayout(activity);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(10), dp(5), dp(6), dp(5));
        bar.setBackgroundColor(Color.argb(255, 24, 30, 48));

        floatTitle = new TextView(activity);
        floatTitle.setText("AI Floating");
        floatTitle.setTextColor(Color.WHITE);
        floatTitle.setTextSize(12);
        floatTitle.setTypeface(Typeface.DEFAULT_BOLD);
        floatTitle.setSingleLine(true);
        bar.addView(floatTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        bar.addView(makeWinBtn("<", Color.argb(80, 255, 255, 255), v -> {
            if (floatWeb != null && floatWeb.canGoBack()) floatWeb.goBack();
        }));
        bar.addView(makeWinBtn("R", Color.argb(80, 255, 255, 255), v -> {
            if (floatWeb != null) floatWeb.reload();
        }));
        bar.addView(makeWinBtn("-", Color.argb(120, 124, 156, 255), v -> minimizeFloatingWeb()));
        bar.addView(makeWinBtn("X", Color.argb(170, 239, 68, 68), v -> closeFloatingWeb()));

        bar.setOnTouchListener(new View.OnTouchListener() {
            float sx, sy, ox, oy;
            @Override
            public boolean onTouch(View v, MotionEvent e) {
                if (root == null || floatWin == null) return false;
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        sx = e.getRawX();
                        sy = e.getRawY();
                        ox = floatWin.getX();
                        oy = floatWin.getY();
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        float nx = ox + (e.getRawX() - sx);
                        float ny = oy + (e.getRawY() - sy);
                        float maxX = Math.max(0, root.getWidth() - floatWin.getWidth());
                        float maxY = Math.max(0, root.getHeight() - floatWin.getHeight());
                        floatWin.setX(Math.max(0, Math.min(maxX, nx)));
                        floatWin.setY(Math.max(0, Math.min(maxY, ny)));
                        return true;
                }
                return false;
            }
        });
        col.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(36)));

        floatWeb = new WebView(activity);
        WebSettings ws = floatWeb.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setJavaScriptCanOpenWindowsAutomatically(true);
        ws.setSupportMultipleWindows(false);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setUserAgentString("Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36");
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(floatWeb, true);
        } catch (Exception ignored) { }
        floatWeb.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String u = request.getUrl() != null ? request.getUrl().toString() : "";
                if (u.startsWith("http://") || u.startsWith("https://")) return false;
                try {
                    activity.startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                } catch (Exception ignored) { }
                return true;
            }
        });
        floatWeb.setWebChromeClient(new WebChromeClient());
        col.addView(floatWeb, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        View grip = new View(activity);
        GradientDrawable gripBg = new GradientDrawable();
        gripBg.setColor(Color.argb(170, 124, 156, 255));
        gripBg.setCornerRadius(dp(4));
        grip.setBackground(gripBg);
        FrameLayout.LayoutParams glp = new FrameLayout.LayoutParams(dp(20), dp(20), Gravity.BOTTOM | Gravity.END);
        glp.rightMargin = dp(4);
        glp.bottomMargin = dp(4);
        grip.setOnTouchListener(new View.OnTouchListener() {
            float sx, sy;
            int sw, sh;
            @Override
            public boolean onTouch(View v, MotionEvent e) {
                if (root == null || floatWin == null) return false;
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        sx = e.getRawX();
                        sy = e.getRawY();
                        sw = floatWin.getWidth();
                        sh = floatWin.getHeight();
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int nw = Math.max(dp(240), Math.min(root.getWidth() - dp(12), sw + (int) (e.getRawX() - sx)));
                        int nh = Math.max(dp(180), Math.min(root.getHeight() - dp(12), sh + (int) (e.getRawY() - sy)));
                        ViewGroup.LayoutParams lp = floatWin.getLayoutParams();
                        lp.width = nw;
                        lp.height = nh;
                        floatWin.setLayoutParams(lp);
                        return true;
                }
                return false;
            }
        });
        floatWin.addView(grip, glp);

        FrameLayout.LayoutParams flp = new FrameLayout.LayoutParams(initW, initH);
        floatWin.setLayoutParams(flp);
        floatWin.setX(Math.max(dp(10), dm.widthPixels - initW - dp(14)));
        floatWin.setY(dp(44));
        floatWin.setVisibility(View.GONE);
        root.addView(floatWin);

        floatBubble = new TextView(activity);
        floatBubble.setText("AI");
        floatBubble.setTextColor(Color.WHITE);
        floatBubble.setTextSize(12);
        floatBubble.setTypeface(Typeface.DEFAULT_BOLD);
        floatBubble.setGravity(Gravity.CENTER);
        GradientDrawable bbg = new GradientDrawable();
        bbg.setColor(Color.argb(235, 37, 99, 235));
        bbg.setCornerRadius(dp(24));
        bbg.setStroke(dp(2), Color.argb(210, 191, 219, 254));
        floatBubble.setBackground(bbg);
        floatBubble.setElevation(dp(12));
        FrameLayout.LayoutParams blp = new FrameLayout.LayoutParams(dp(46), dp(46));
        floatBubble.setLayoutParams(blp);
        floatBubble.setX(dm.widthPixels - dp(58));
        floatBubble.setY(dp(64));
        floatBubble.setVisibility(View.GONE);
        floatBubble.setOnTouchListener(new View.OnTouchListener() {
            float sx, sy, ox, oy;
            boolean moved;
            @Override
            public boolean onTouch(View v, MotionEvent e) {
                if (root == null || floatBubble == null || floatWin == null) return false;
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        sx = e.getRawX();
                        sy = e.getRawY();
                        ox = floatBubble.getX();
                        oy = floatBubble.getY();
                        moved = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        float dx = e.getRawX() - sx;
                        float dy = e.getRawY() - sy;
                        if (Math.abs(dx) > dp(5) || Math.abs(dy) > dp(5)) moved = true;
                        float maxX = Math.max(0, root.getWidth() - floatBubble.getWidth());
                        float maxY = Math.max(0, root.getHeight() - floatBubble.getHeight());
                        floatBubble.setX(Math.max(0, Math.min(maxX, ox + dx)));
                        floatBubble.setY(Math.max(0, Math.min(maxY, oy + dy)));
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (!moved) {
                            floatBubble.setVisibility(View.GONE);
                            floatWin.setVisibility(View.VISIBLE);
                            floatWin.bringToFront();
                        }
                        return true;
                }
                return false;
            }
        });
        root.addView(floatBubble);
    }

    private void openFloatingWeb0(String url, String title) {
        activity.runOnUiThread(() -> {
            ensureFloatingWindow();
            if (floatWin == null || floatWeb == null) return;
            if (title != null && !title.trim().isEmpty()) {
                floatTitle.setText(title.trim());
                String shortLbl = title.trim().length() > 3 ? title.trim().substring(0, 2).toUpperCase(Locale.ROOT) : title.trim().toUpperCase(Locale.ROOT);
                floatBubble.setText(shortLbl);
            }
            if (url != null && !url.trim().isEmpty()) {
                String u = url.trim();
                if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
                if (!u.equals(floatWeb.getUrl())) floatWeb.loadUrl(u);
            }
            floatBubble.setVisibility(View.GONE);
            floatWin.setVisibility(View.VISIBLE);
            floatWin.bringToFront();
        });
    }

    private void minimizeFloatingWeb() {
        activity.runOnUiThread(() -> {
            if (floatWin != null) floatWin.setVisibility(View.GONE);
            if (floatBubble != null) {
                floatBubble.setVisibility(View.VISIBLE);
                floatBubble.bringToFront();
            }
        });
    }

    private void closeFloatingWeb() {
        activity.runOnUiThread(() -> {
            if (floatWin != null) floatWin.setVisibility(View.GONE);
            if (floatBubble != null) floatBubble.setVisibility(View.GONE);
        });
    }

    /* ---------- JS bridge ---------- */
    class Bridge {
        private String guessMime(String name) {
            String low = name == null ? "" : name.toLowerCase(Locale.ROOT);
            if (low.endsWith(".rbxmx") || low.endsWith(".xml")) return "application/xml";
            if (low.endsWith(".obj") || low.endsWith(".lua") || low.endsWith(".txt")) return "text/plain";
            if (low.endsWith(".glb")) return "model/gltf-binary";
            if (low.endsWith(".webm")) return "video/webm";
            if (low.endsWith(".mp4")) return "video/mp4";
            return "application/octet-stream";
        }

        private void writeDownload(String name, byte[] bytes, String mime) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    v.put(MediaStore.Downloads.MIME_TYPE, mime != null && !mime.isEmpty() ? mime : guessMime(name));
                    v.put(MediaStore.Downloads.RELATIVE_PATH, "Download");
                    Uri u = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (u == null) throw new Exception("MediaStore insert returned null");
                    try (OutputStream o = activity.getContentResolver().openOutputStream(u)) {
                        if (o == null) throw new Exception("OutputStream null");
                        o.write(bytes);
                    }
                    toast("Tersimpan di Download/" + name);
                } else {
                    File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) dir = new File(activity.getFilesDir(), "Exports");
                    if (!dir.exists()) dir.mkdirs();
                    String safe = name == null ? "export.bin" : name.replace('/', '_').replace('\\', '_');
                    File out = new File(dir, safe);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(bytes);
                    }
                    toast("Tersimpan: " + out.getName());
                }
            } catch (Exception e) {
                toast("Gagal: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void onBlenderReady() {
            pageReady = true;
            readyLatch.countDown();
        }

        @JavascriptInterface
        public void setMiniStatus(String text) {
            RbxBlenderOverlay.this.setMiniStatus(text);
        }

        @JavascriptInterface
        public void replyBridge(int id, String json) {
            LinkedBlockingQueue<String> q = bridgeWaiting.get(id);
            if (q != null) q.offer(json == null ? "" : json);
        }

        @JavascriptInterface
        public String writeTempExportText(String name, String textData) {
            try {
                byte[] bytes = (textData == null ? "" : textData).getBytes(StandardCharsets.UTF_8);
                return writeTempExportFile(name, bytes);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String writeTempExportBase64(String name, String base64Data) {
            try {
                byte[] bytes = Base64.decode(base64Data == null ? "" : base64Data, Base64.DEFAULT);
                return writeTempExportFile(name, bytes);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void sendToRustudio(String name, String textData) {
            byte[] bytes = (textData == null ? "" : textData).getBytes(StandardCharsets.UTF_8);
            writeExportAndReturn(name, bytes);
        }

        @JavascriptInterface
        public void sendToRustudioBase64(String name, String base64Data) {
            try {
                byte[] bytes = Base64.decode(base64Data == null ? "" : base64Data, Base64.DEFAULT);
                writeExportAndReturn(name, bytes);
            } catch (Exception e) {
                toast("Gagal decode file: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void closeToRustudio() {
            closeAnimated(null);
        }

        @JavascriptInterface
        public void save(String name, String data) {
            writeDownload(name, (data == null ? "" : data).getBytes(StandardCharsets.UTF_8), guessMime(name));
        }

        @JavascriptInterface
        public void saveBase64(String name, String base64Data, String mime) {
            try {
                byte[] bytes = Base64.decode(base64Data == null ? "" : base64Data, Base64.DEFAULT);
                writeDownload(name, bytes, mime);
            } catch (Exception e) {
                toast("Gagal decode file: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void copy(String t) {
            activity.runOnUiThread(() -> {
                ClipboardManager c = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                if (c != null) {
                    c.setPrimaryClip(ClipData.newPlainText("rbx", t));
                }
                Toast.makeText(activity, "Disalin", Toast.LENGTH_SHORT).show();
            });
        }

        @JavascriptInterface
        public void openFloatingWeb(String url, String title) {
            openFloatingWeb0(url, title);
        }

        @JavascriptInterface
        public void closeFloatingWebWin() {
            closeFloatingWeb();
        }

        @JavascriptInterface
        public String listInstalledApps() {
            try {
                PackageManager pm = activity.getPackageManager();
                Intent main = new Intent(Intent.ACTION_MAIN, null);
                main.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> list = pm.queryIntentActivities(main, 0);
                Collections.sort(list, new Comparator<ResolveInfo>() {
                    @Override
                    public int compare(ResolveInfo a, ResolveInfo b) {
                        String la = String.valueOf(a.loadLabel(pm));
                        String lb = String.valueOf(b.loadLabel(pm));
                        return la.compareToIgnoreCase(lb);
                    }
                });
                Set<String> seen = new HashSet<>();
                String selfPkg = activity.getPackageName();
                JSONArray arr = new JSONArray();
                for (ResolveInfo ri : list) {
                    if (ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.equals(selfPkg) || seen.contains(pkg)) continue;
                    seen.add(pkg);
                    JSONObject o = new JSONObject();
                    o.put("pkg", pkg);
                    o.put("name", String.valueOf(ri.loadLabel(pm)));
                    arr.put(o);
                }
                return arr.toString();
            } catch (Exception e) {
                return "[]";
            }
        }

        @JavascriptInterface
        public boolean openApp(String packageName) {
            return openAppInternal(packageName, false);
        }

        @JavascriptInterface
        public boolean openAppFloating(String packageName) {
            return openAppInternal(packageName, true);
        }

        private boolean openAppInternal(String packageName, boolean floating) {
            if (packageName == null || packageName.trim().isEmpty()) return false;
            try {
                Intent intent = activity.getPackageManager().getLaunchIntentForPackage(packageName.trim());
                if (intent == null) {
                    toast("Aplikasi tidak ditemukan: " + packageName);
                    return false;
                }
                if (floating && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                            | Intent.FLAG_ACTIVITY_MULTIPLE_TASK
                            | Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT);
                    DisplayMetrics dm = activity.getResources().getDisplayMetrics();
                    int fw = (int) (dm.widthPixels * 0.48f);
                    int fh = (int) (dm.heightPixels * 0.80f);
                    int left = dm.widthPixels - fw - dp(16);
                    int top = dp(24);
                    ActivityOptions opts = ActivityOptions.makeBasic();
                    opts.setLaunchBounds(new Rect(left, top, left + fw, top + fh));
                    try {
                        Method m = ActivityOptions.class.getMethod("setLaunchWindowingMode", int.class);
                        m.invoke(opts, 5);
                    } catch (Exception ignored) { }
                    activity.startActivity(intent, opts.toBundle());
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                    activity.startActivity(intent);
                }
                return true;
            } catch (Exception e) {
                toast("Gagal membuka aplikasi: " + e.getMessage());
                return false;
            }
        }

        @JavascriptInterface
        public String startMcp(boolean lan) { return startMcp0(lan); }

        @JavascriptInterface
        public void stopMcp() { stopMcp0(); }

        @JavascriptInterface
        public void reply(int id, String json) {
            LinkedBlockingQueue<String> q = waiting.get(id);
            if (q != null) q.offer(json == null ? "" : json);
        }
    }

    /* ---------- server MCP (HTTP, JSON-RPC) ---------- */
    private String ip() {
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress a : Collections.list(n.getInetAddresses())) {
                    if (a instanceof Inet4Address && !a.isLoopbackAddress() && a.isSiteLocalAddress())
                        return a.getHostAddress();
                }
            }
        } catch (Exception ignored) { }
        return "127.0.0.1";
    }

    private synchronized String startMcp0(boolean lan) {
        if (running) return "ok|" + (lan ? ip() : "127.0.0.1");
        try {
            ServerSocket s = new ServerSocket();
            s.setReuseAddress(true);
            s.bind(new InetSocketAddress(InetAddress.getByName(lan ? "0.0.0.0" : "127.0.0.1"), PORT));
            ss = s;
            running = true;
            activity.runOnUiThread(() -> {
                if (dialog != null && dialog.getWindow() != null) {
                    dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
            new Thread(() -> {
                while (running) {
                    try {
                        final Socket c = ss.accept();
                        new Thread(() -> handle(c)).start();
                    } catch (Exception e) { break; }
                }
            }).start();
            return "ok|" + (lan ? ip() : "127.0.0.1");
        } catch (Exception e) {
            return "err|" + e.getMessage();
        }
    }

    private synchronized void stopMcp0() {
        if (!running) return;
        running = false;
        try { ss.close(); } catch (Exception ignored) { }
        activity.runOnUiThread(() -> {
            if (dialog != null && dialog.getWindow() != null) {
                dialog.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }

    private String readLine(InputStream in) throws Exception {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') o.write(c);
        }
        if (c == -1 && o.size() == 0) return null;
        return o.toString("UTF-8");
    }

    private void send(OutputStream out, int code, String body, String type) throws Exception {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        String h = "HTTP/1.1 " + code + " X\r\nContent-Type: " + type + "\r\nContent-Length: " + b.length
                + "\r\nConnection: close\r\n\r\n";
        out.write(h.getBytes(StandardCharsets.UTF_8));
        out.write(b);
        out.flush();
    }

    private void handle(Socket c) {
        try {
            c.setSoTimeout(65000);
            InputStream in = new BufferedInputStream(c.getInputStream());
            OutputStream out = c.getOutputStream();
            String line = readLine(in);
            if (line == null) return;
            String[] rl = line.split(" ");
            String method = rl[0];
            String path = rl.length > 1 ? rl[1] : "/";
            int len = 0;
            String h;
            while ((h = readLine(in)) != null && !h.isEmpty()) {
                if (h.toLowerCase(Locale.ROOT).startsWith("content-length:")) len = Integer.parseInt(h.substring(15).trim());
            }
            byte[] body = new byte[len];
            int off = 0;
            while (off < len) {
                int n = in.read(body, off, len - off);
                if (n < 0) break;
                off += n;
            }
            if (method.equals("POST") && path.startsWith("/mcp")) {
                String json = call(new String(body, StandardCharsets.UTF_8));
                if (json == null || json.isEmpty()) send(out, 202, "", "text/plain");
                else send(out, 200, json, "application/json");
            } else if (method.equals("DELETE")) {
                send(out, 200, "", "text/plain");
            } else {
                send(out, 405, "", "text/plain");
            }
        } catch (Exception ignored) {
        } finally {
            try { c.close(); } catch (Exception ignored) { }
        }
    }

    private String call(String body) {
        final int id = seq.incrementAndGet();
        LinkedBlockingQueue<String> q = new LinkedBlockingQueue<>();
        waiting.put(id, q);
        final String js = "mcpHandle(" + id + "," + JSONObject.quote(body) + ")";
        activity.runOnUiThread(() -> {
            if (w != null) w.evaluateJavascript(js, null);
        });
        try {
            String r = q.poll(60, TimeUnit.SECONDS);
            return r == null
                    ? "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32000,\"message\":\"timeout\"}}"
                    : r;
        } catch (Exception e) {
            return "";
        } finally {
            waiting.remove(id);
        }
    }
}
