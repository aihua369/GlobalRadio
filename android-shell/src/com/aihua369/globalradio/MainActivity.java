package com.aihua369.globalradio;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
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

    /** Published update manifest: which build is current and where to get it. */
    private static final String UPDATE_URL = "https://aihua369.github.io/GlobalRadio/version.json";

    /** Guards against a second download while one is already running. */
    private volatile boolean downloading = false;
    /** APK waiting to be handed to the package installer. */
    private File pendingInstall = null;
    /** True once we retried after the user came back from the permission page. */
    private boolean reinstallTried = false;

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

        /** Reliable native clipboard write (WebView clipboard API is flaky). */
        @JavascriptInterface
        public void copyText(String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("爱华电台留言", text));
                    } catch (Exception ignored) { }
                }
            });
        }

        /** Open a web page (e.g. the GitHub message page) in the browser. */
        @JavascriptInterface
        public void openUrl(String url) {
            try {
                Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (view.resolveActivity(getPackageManager()) != null) {
                    MainActivity.this.startActivity(view);
                }
            } catch (Exception ignored) { }
        }

        /* ── In-app update ───────────────────────────────── */

        /** Installed version as "versionName|versionCode", e.g. "3.0.0|22". */
        @JavascriptInterface
        public String getVersion() {
            return versionName() + "|" + versionCode();
        }

        /** Fire-and-forget: the result arrives via window.GlobalRadioUpdate(). */
        @JavascriptInterface
        public void checkUpdate() {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    doCheckUpdate();
                }
            }, "gr-update-check").start();
        }

        @JavascriptInterface
        public void downloadUpdate(final String url, final String versionName) {
            if (downloading) return;
            downloading = true;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    doDownload(url, versionName);
                }
            }, "gr-update-download").start();
        }

        /** Open the system installer for the already downloaded package. */
        @JavascriptInterface
        public void installUpdate() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    doInstall();
                }
            });
        }

        /** Drop a half-downloaded / unwanted package. */
        @JavascriptInterface
        public void cancelUpdate() {
            downloading = false;
        }
    }

    /* ── Update engine ───────────────────────────────────── */

    private String versionName() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return pi.versionName == null ? "0" : pi.versionName;
        } catch (Exception e) {
            return "0";
        }
    }

    private int versionCode() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return pi.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    /** Push one event object into the page as window.GlobalRadioUpdate({...}). */
    private void emitUpdate(JSONObject payload) {
        final String js = "window.GlobalRadioUpdate&&window.GlobalRadioUpdate(" + payload.toString() + ")";
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (web != null) web.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                    // WebView may be tearing down.
                }
            }
        });
    }

    private static JSONObject event(String name) {
        JSONObject o = new JSONObject();
        try { o.put("event", name); } catch (Exception ignored) { }
        return o;
    }

    private void doCheckUpdate() {
        JSONObject out = event("check");
        try {
            JSONObject info = fetchJson(UPDATE_URL + "?t=" + System.currentTimeMillis());
            int remoteCode = info.optInt("versionCode", 0);
            out.put("ok", true);
            out.put("hasUpdate", remoteCode > versionCode());
            out.put("versionCode", remoteCode);
            out.put("versionName", info.optString("versionName", ""));
            out.put("notes", info.optString("notes", ""));
            out.put("size", info.optLong("size", 0));
            out.put("apkUrl", info.optString("apkUrl", ""));
            out.put("forced", info.optBoolean("forced", false));
            out.put("localVersionName", versionName());
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", e.getClass().getSimpleName());
            } catch (Exception ignored) { }
        }
        emitUpdate(out);
    }

    private static JSONObject fetchJson(String url) throws IOException {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(10000);
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "GlobalRadio-Android");
            conn.setRequestProperty("Cache-Control", "no-cache");
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("http " + code);
            InputStream in = conn.getInputStream();
            byte[] bytes = readAll(in);
            in.close();
            return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("parse");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Download the update APK into the private apk dir, reporting progress. */
    private void doDownload(String apkUrl, String remoteVersion) {
        FileOutputStream fos = null;
        HttpURLConnection conn = null;
        File tmp = null;
        long total = 0;
        long done = 0;
        try {
            if (apkUrl == null || apkUrl.isEmpty()) throw new IOException("no url");
            String safe = remoteVersion == null ? "" : remoteVersion.replaceAll("[^0-9A-Za-z._-]", "");
            File dir = ApkProvider.apkDir(this);
            File out = new File(dir, "aihua-radio-" + safe + ".apk");
            tmp = new File(dir, out.getName() + ".part");
            if (tmp.exists()) tmp.delete();

            conn = (HttpURLConnection) new URL(apkUrl).openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(20000);
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "GlobalRadio-Android");
            conn.setRequestProperty("Cache-Control", "no-cache");
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("http " + code);
            total = conn.getContentLength();

            InputStream in = new BufferedInputStream(conn.getInputStream(), 16384);
            fos = new FileOutputStream(tmp);
            byte[] buf = new byte[16384];
            int n;
            int lastPct = -1;
            long lastTick = 0;
            while ((n = in.read(buf)) > 0) {
                if (!downloading) throw new IOException("cancelled");
                fos.write(buf, 0, n);
                done += n;
                long now = System.currentTimeMillis();
                int pct = total > 0 ? (int) (done * 100 / total) : -1;
                if (pct != lastPct || now - lastTick > 500) {
                    lastPct = pct;
                    lastTick = now;
                    JSONObject p = event("progress");
                    p.put("percent", pct);
                    p.put("received", done);
                    p.put("total", total);
                    emitUpdate(p);
                }
            }
            fos.flush();
            fos.close();
            fos = null;
            in.close();

            // Refuse anything that is not a newer build signed with our own key:
            // the manifest is fetched over https, but a tampered CDN or a hostile
            // network could still substitute a file.
            String why = verifyPackage(tmp);
            if (why != null) {
                tmp.delete();
                JSONObject bad = event("done");
                bad.put("ok", false);
                bad.put("error", why);
                emitUpdate(bad);
                return;
            }
            if (out.exists()) out.delete();
            if (!tmp.renameTo(out)) throw new IOException("rename");
            pendingInstall = out;
            reinstallTried = false;

            JSONObject ok = event("done");
            ok.put("ok", true);
            ok.put("size", done);
            ok.put("versionName", safe);
            emitUpdate(ok);
        } catch (Exception e) {
            if (tmp != null && tmp.exists()) tmp.delete();
            JSONObject bad = event("done");
            try {
                bad.put("ok", false);
                bad.put("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            } catch (Exception ignored) { }
            emitUpdate(bad);
        } finally {
            downloading = false;
            try { if (fos != null) fos.close(); } catch (Exception ignored) { }
            if (conn != null) conn.disconnect();
        }
    }

    /** null when the archive is our package, newer than the installed build and
     *  signed with the same certificate; otherwise a human readable reason. */
    private String verifyPackage(File apk) {
        try {
            PackageManager pm = getPackageManager();
            PackageInfo archived = pm.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNATURES);
            if (archived == null) return "安装包已损坏";
            if (!getPackageName().equals(archived.packageName)) return "安装包来源不正确";
            if (archived.versionCode <= versionCode()) return "版本号异常";
            PackageInfo self = pm.getPackageInfo(getPackageName(), PackageManager.GET_SIGNATURES);
            String theirs = archived.signatures == null || archived.signatures.length == 0
                    ? "" : archived.signatures[0].toCharsString();
            String ours = self.signatures == null || self.signatures.length == 0
                    ? "" : self.signatures[0].toCharsString();
            if (theirs.isEmpty() || !theirs.equals(ours)) return "签名校验未通过";
            return null;
        } catch (Exception e) {
            return "无法读取安装包";
        }
    }

    /** Open a link in the browser; silently ignored when nothing can handle it. */
    private void openExternal(String url) {
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (view.resolveActivity(getPackageManager()) != null) startActivity(view);
        } catch (Exception ignored) { }
    }

    private void doInstall() {        File apk = pendingInstall != null && pendingInstall.isFile() ? pendingInstall : newestApk();
        if (apk == null || !apk.isFile()) {
            JSONObject o = event("error");
            try { o.put("error", "没有找到安装包，请重新下载"); } catch (Exception ignored) { }
            emitUpdate(o);
            return;
        }
        pendingInstall = apk;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getPackageManager().canRequestPackageInstalls()) {
            JSONObject o = event("needPermission");
            emitUpdate(o);
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception e) {
                openExternal("https://aihua369.github.io/GlobalRadio/download.html");
            }
            return;
        }
        try {
            Intent it = new Intent(Intent.ACTION_VIEW);
            it.setDataAndType(ApkProvider.uriFor(this, apk), "application/vnd.android.package-archive");
            it.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(it);
            emitUpdate(event("installing"));
        } catch (Exception e) {
            JSONObject o = event("error");
            try { o.put("error", "无法调起安装程序"); } catch (Exception ignored) { }
            emitUpdate(o);
        }
    }

    private File newestApk() {
        File dir = ApkProvider.apkDir(this);
        File[] all = dir.listFiles();
        if (all == null) return null;
        File best = null;
        for (File f : all) {
            if (!f.isFile() || !f.getName().endsWith(".apk")) continue;
            if (best == null || f.lastModified() > best.lastModified()) best = f;
        }
        return best;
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
                WebResourceResponse local = serve(request.getUrl());
                if (local != null) return local;
                // Proxy media streams so hls.js / audio can bypass strict CORS
                // (e.g. ngcdn00*.cnr.cn only allows app.cctv.com as origin).
                return proxyMedia(request);
            }
        });

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(START_URL);
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = this;
        // Coming back from the "install unknown apps" page: finish the install
        // the user already asked for.
        if (pendingInstall != null && !reinstallTried && pendingInstall.isFile()
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && getPackageManager().canRequestPackageInstalls()) {
            reinstallTried = true;
            doInstall();
        }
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
    private static final String CLEAN_URL = "https://aihua369.github.io/GlobalRadio/radio_clean.json";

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

    /** Serves the daily cleaned list from the same virtual origin. */
    private WebResourceResponse proxyCleanList() {
        HttpURLConnection conn = null;
        try {
            String url = CLEAN_URL + "?_net=" + System.currentTimeMillis();
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android)");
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

    private static boolean isHttpUrl(String u) {
        return u != null && (u.startsWith("http://") || u.startsWith("https://")) && u.length() < 2048;
    }

    /** Native headers for both proxy and probe: some stream hosts reject the
     *  WebView origin or a bare UA, so send a realistic pair. */
    private static void setFetchHeaders(HttpURLConnection conn, String target) {
        conn.setRequestProperty("User-Agent",
                "Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36");
        try {
            Uri u = Uri.parse(target);
            String host = u.getHost();
            if (host != null && !host.contains("cnr.cn")) {
                conn.setRequestProperty("Referer", u.getScheme() + "://" + host + "/");
            } else if (host != null) {
                conn.setRequestProperty("Referer", "http://app.cctv.com/");
            }
        } catch (Exception ignored) { }
    }

    private static byte[] readLimited(InputStream in, int limit) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n, total = 0;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > limit) throw new IOException("too large");
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    /** Text proxy for user subscriptions (radio.json / m3u / txt). Natively
     *  fetched so a third-party host with no CORS headers still works. */
    private WebResourceResponse proxyText(String target) {
        if (!isHttpUrl(target)) return jsonResponse("{\"ok\":false,\"error\":\"bad url\"}", 400);
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(target).openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            setFetchHeaders(conn, target);
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 400) {
                return jsonResponse("{\"ok\":false,\"error\":\"http " + code + "\"}", 502);
            }
            String type = conn.getContentType();
            if (type == null || type.isEmpty()) type = "text/plain";
            InputStream in = conn.getInputStream();
            // A subscription list is small; refuse anything that looks like a
            // runaway download rather than exhausting the heap.
            byte[] bytes = readLimited(in, 4 * 1024 * 1024);
            in.close();
            Map<String, String> headers = corsHeaders();
            headers.put("Access-Control-Expose-Headers", "Content-Length");
            return new WebResourceResponse(type, "UTF-8", 200, "OK", headers,
                    new ByteArrayInputStream(bytes));
        } catch (Exception e) {
            return jsonResponse("{\"ok\":false,\"error\":\"network\"}", 502);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Probe one playback URL: HEAD first (cheap), fall back to a short ranged
     *  GET when the host rejects HEAD. HTML responses count as dead. */
    private WebResourceResponse probeUrl(String target) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        try {
            out.put("ok", false);
            if (!isHttpUrl(target)) {
                out.put("error", "bad url");
                return jsonResponse(out.toString(), 200);
            }
            conn = (HttpURLConnection) new URL(target).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestMethod("HEAD");
            conn.setInstanceFollowRedirects(true);
            setFetchHeaders(conn, target);
            int code = conn.getResponseCode();
            String type = conn.getContentType();
            String method = "head";
            // 4xx/5xx and "method not allowed" style answers: retry with GET.
            if (code < 200 || code >= 400) {
                conn.disconnect();
                conn = null;
                conn = (HttpURLConnection) new URL(target).openConnection();
                conn.setConnectTimeout(4000);
                conn.setReadTimeout(4000);
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(true);
                setFetchHeaders(conn, target);
                conn.setRequestProperty("Range", "bytes=0-2047");
                code = conn.getResponseCode();
                type = conn.getContentType();
                method = "get";
                if (code >= 200 && code < 400) {
                    InputStream in = conn.getInputStream();
                    in.read(new byte[256]);
                    in.close();
                }
            }
            boolean ok = code >= 200 && code < 400 && !isHtmlType(type);
            out.put("ok", ok);
            out.put("status", code);
            out.put("method", method);
            if (type != null) out.put("type", type);
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", e.getClass().getSimpleName());
            } catch (Exception ignored) { }
        } finally {
            if (conn != null) conn.disconnect();
        }
        return jsonResponse(out.toString(), 200);
    }

    private static boolean isHtmlType(String type) {
        if (type == null) return false;
        String t = type.toLowerCase(Locale.US);
        return t.startsWith("text/html") || t.startsWith("application/xhtml");
    }

    private static byte[] readAll(InputStream in) throws IOException {        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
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

    /** Transparent proxy for HLS/DASH requests initiated by hls.js / dash.js.
     *  Only manifest and segment URLs go through here: plain MP3/AAC streams
     *  are left to the WebView's native <audio> loader, which handles infinite
     *  live streams far more reliably than a intercepted response stream. */
    private WebResourceResponse proxyMedia(WebResourceRequest request) {
        Uri uri = request == null ? null : request.getUrl();
        if (uri == null) return null;
        String scheme = uri.getScheme();
        if (scheme == null || (!scheme.equalsIgnoreCase("http") && !scheme.equalsIgnoreCase("https"))) return null;
        String url = uri.toString();
        // Every media request goes through the native proxy: it strips the
        // WebView's virtual-origin Referer (which many CDNs drop), fixes the
        // Referer for known hosts and adds wildcard CORS. Direct audio streams
        // are streamed through untouched, so infinite live MP3/AAC still works.
        if (!isMediaUrl(url)) return null;
        HttpURLConnection conn = null;
        try {
            boolean directAudio = isDirectAudio(url);
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(8000);
            // A live radio stream can stay silent for a long time. Never cut
            // a direct audio stream off with a read timeout; HLS segments are
            // short so keep a timeout there to detect dead manifests quickly.
            conn.setReadTimeout(directAudio ? 0 : 15000);
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) AppleWebKit/537.36");
            // A Referer that some hosts reject can break a perfectly good
            // stream. Only send the ones known to be required.
            // Self-origin Referer works for most direct audio streams (tested
            // with qtfm / 蜻蜓 / user TXT sources); only the two special hosts
            // below need a fixed one. Never send the appassets origin.
            String lower = url.toLowerCase(Locale.US);
            if (lower.contains("cnr.cn")) {
                conn.setRequestProperty("Referer", "http://app.cctv.com/");
            } else if (lower.contains("cooltv.top")) {
                conn.setRequestProperty("Referer", "https://cooltv.top/");
            } else {
                conn.setRequestProperty("Referer", uri.getScheme() + "://" + uri.getHost() + "/");
            }
            // Forward Range so hls.js byte-range seeks keep working.
            String range = request.getRequestHeaders().get("Range");
            if (range != null && !range.isEmpty()) conn.setRequestProperty("Range", range);
            else if (directAudio) conn.setRequestProperty("Range", "bytes=0-");
            int code = conn.getResponseCode();
            String type = conn.getContentType();
            if (type == null || type.isEmpty()) type = mediaMime(url);
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Access-Control-Expose-Headers", "Content-Range, Content-Length");
            headers.put("Cache-Control", "no-cache");
            String contentRange = conn.getHeaderField("Content-Range");
            if (contentRange != null) headers.put("Content-Range", contentRange);
            String acceptRanges = conn.getHeaderField("Accept-Ranges");
            if (acceptRanges != null) headers.put("Accept-Ranges", acceptRanges);
            InputStream in = conn.getInputStream();
            return new WebResourceResponse(type, "UTF-8", code, "OK", headers, in);
        } catch (Exception e) {
            if (conn != null) conn.disconnect();
            return null; // let WebView try the original request
        }
    }

    /** All media (HLS/DASH manifests + segments and direct audio streams) is
     *  funnelled through the native proxy. WebView origin Referer is rejected
     *  by many stream CDNs, so proxying with a self Referer is what makes them
     *  playable inside the APK. */
    private static boolean isMediaUrl(String url) {
        String u = url.toLowerCase(Locale.US);
        int q = u.indexOf('?');
        if (q > 0) u = u.substring(0, q);
        return u.endsWith(".m3u8") || u.endsWith(".ts") || u.endsWith(".m4s")
                || u.endsWith(".mpd") || u.endsWith("._segment")
                || u.endsWith(".mp3") || u.endsWith(".aac") || u.endsWith(".m4a")
                || u.endsWith(".ogg") || u.endsWith(".flac") || u.endsWith(".wav")
                || u.endsWith(".m3u") || u.endsWith(".pls") || u.endsWith(".asx")
                || u.contains(".m3u8?") || u.contains("/live/");
    }

    /** Direct (non-segmented) audio streams. These are infinite live feeds
     *  that must be streamed through without a read timeout. */
    private static boolean isDirectAudio(String url) {
        String u = url.toLowerCase(Locale.US);
        int q = u.indexOf('?');
        if (q > 0) u = u.substring(0, q);
        return u.endsWith(".mp3") || u.endsWith(".aac") || u.endsWith(".m4a")
                || u.endsWith(".ogg") || u.endsWith(".flac") || u.endsWith(".wav");
    }

    private static String mediaMime(String url) {
        String u = url.toLowerCase(Locale.US);
        int q = u.indexOf('?');
        if (q > 0) u = u.substring(0, q);
        if (u.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
        if (u.endsWith(".mpd")) return "application/dash+xml";
        if (u.endsWith(".ts")) return "video/mp2t";
        if (u.endsWith(".mp3")) return "audio/mpeg";
        if (u.endsWith(".aac")) return "audio/aac";
        if (u.endsWith(".m4a")) return "audio/mp4";
        if (u.endsWith(".ogg")) return "audio/ogg";
        if (u.endsWith(".flac")) return "audio/flac";
        return "application/octet-stream";
    }

    private WebResourceResponse serve(Uri uri) {
        if (uri == null || !HOST.equals(uri.getHost())) return null;
        String path = uri.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "index.html";
        else if (path.startsWith("/")) path = path.substring(1);
        if (path.equals("api/radio.json")) return proxyCooltv();
        if (path.equals("api/radio_clean.json")) return proxyCleanList();
        // User subscriptions: any radio.json / m3u / txt URL fetched through
        // native code, so CORS and the WebView Referer stop mattering.
        if (path.equals("api/proxy")) return proxyText(uri.getQueryParameter("url"));
        // Playback-source probe: HEAD first, short GET as fallback.
        if (path.equals("api/probe")) return probeUrl(uri.getQueryParameter("url"));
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
