package com.aihua369.globalradio;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Native shell for the 爱华电台 PWA.
 *
 * The web app is served from a virtual https origin instead of file://, so
 * fetch(), CORS, Media Session and audio playback behave exactly like the web
 * version. Requests to that origin are answered straight from APK assets.
 *
 * A foreground service keeps audio alive when the app is backgrounded, and a
 * JavaScript bridge relays notification / headset controls back to the player.
 */
public class MainActivity extends Activity {

    private static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/index.html";

    private WebView web;
    private static MainActivity foreground;

    /** Bridge exposed to app.js: presence means we are inside the native app. */
    public class NativeBridge {
        @JavascriptInterface
        public void onState(String title, String subtitle, boolean playing) {
            RadioService.update(MainActivity.this, title, subtitle, playing);
        }

        @JavascriptInterface
        public void notify(String message) {
            // Reserved for future native UI hooks.
        }
    }

    /** Called by RadioService / MediaButtonReceiver to control the web player. */
    public static void runJs(final String script) {
        MainActivity a = foreground;
        if (a == null || a.web == null) return;
        a.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    a.web.evaluateJavascript(script, null);
                } catch (Throwable e) {
                    // WebView may be tearing down.
                }
            }
        });
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        foreground = this;

        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        // The built-in list contains many http:// streams; allow them from the
        // virtual https origin so they still play inside the app.
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        web.addJavascriptInterface(new NativeBridge(), "GlobalRadioNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serve(request.getUrl());
            }
        });

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(START_URL);
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = this;
    }

    @Override
    protected void onPause() {
        super.onPause();
        // Keep `foreground` while audio plays so notification actions still work.
    }

    @Override
    protected void onDestroy() {
        foreground = null;
        stopService(new Intent(this, RadioService.class));
        super.onDestroy();
    }

    /** Native proxy for the cooltv feed: cooltv sends no CORS headers, so the
     *  WebView cannot fetch it directly. Serving it from the app's own origin
     *  keeps the JS side a plain same-origin fetch() with a 6s timeout. */
    private static final String COOLTV_URL = "https://cooltv.top/radio_public.json";

    private WebResourceResponse proxyCooltv() {
        HttpURLConnection conn = null;
        try {
            String url = COOLTV_URL + "?_net=" + System.currentTimeMillis();
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0");
            conn.setRequestProperty("Referer", "https://cooltv.top/");
            int code = conn.getResponseCode();
            if (code != 200) return jsonResponse("{\"ok\":false,\"error\":\"http " + code + "\"}", 502);
            InputStream in = conn.getInputStream();
            byte[] bytes = readAll(in);
            in.close();
            return new WebResourceResponse("application/json", "UTF-8", 200, "OK",
                    corsHeaders(), new ByteArrayInputStream(bytes));
        } catch (Exception e) {
            return jsonResponse("{\"ok\":false,\"error\":\"network\"}", 502);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static Map<String, String> corsHeaders() {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Cache-Control", "no-cache, no-store");
        return h;
    }

    private static WebResourceResponse jsonResponse(String body, int status) {
        return new WebResourceResponse("application/json", "UTF-8", status, "error",
                corsHeaders(), new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private WebResourceResponse serve(Uri uri) {
        if (uri == null || !HOST.equals(uri.getHost())) return null;
        String path = uri.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "index.html";
        else if (path.startsWith("/")) path = path.substring(1);
        if (path.equals("api/radio.json")) return proxyCooltv();
        try {
            InputStream in = getAssets().open(path);
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-cache");
            return new WebResourceResponse(mime(path), "UTF-8", 200, "OK", headers, in);
        } catch (IOException e) {
            return null;
        }
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "application/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }
}
