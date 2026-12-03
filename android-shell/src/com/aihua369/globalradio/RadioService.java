package com.aihua369.globalradio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import java.io.IOException;
import java.io.InputStream;

/**
 * Foreground service that keeps the WebView's audio alive in the background
 * and exposes a lock-screen / notification media card with transport controls.
 *
 * The audio itself is still produced by the HTML <audio> element. The service
 * holds a wake lock and audio focus so Android does not suspend the process,
 * and forwards notification / headset button actions back into JavaScript via
 * MainActivity.runJs().
 */
public class RadioService extends Service {

    private static final String TAG = "AihuaRadioService";
    public static final String CHANNEL_ID = "aihua_radio_playback";
    private static final int NOTIFICATION_ID = 1001;

    public static final String ACTION_PLAY = "com.aihua369.globalradio.PLAY";
    public static final String ACTION_PAUSE = "com.aihua369.globalradio.PAUSE";
    public static final String ACTION_NEXT = "com.aihua369.globalradio.NEXT";
    public static final String ACTION_PREV = "com.aihua369.globalradio.PREV";
    public static final String ACTION_STOP = "com.aihua369.globalradio.STOP";

    private static RadioService instance;

    private MediaSession session;
    private MediaController controller;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private AudioManager audioManager;

    private String title = "爱华电台";
    private String subtitle = "网络电台";
    private boolean playing = false;
    private boolean started = false;

    /** Called by MainActivity whenever the web player state changes. */
    public static void update(Context context, String t, String sub, boolean isPlaying) {
        if (instance != null) {
            instance.applyState(t, sub, isPlaying);
            return;
        }
        Intent i = new Intent(context, RadioService.class);
        i.putExtra("title", t);
        i.putExtra("subtitle", sub);
        i.putExtra("playing", isPlaying);
        context.startService(i);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createChannel();

        session = new MediaSession(this, "AihuaRadio");
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS |
                MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { sendJs("GlobalRadioControl.play()"); }
            @Override public void onPause() { sendJs("GlobalRadioControl.pause()"); }
            @Override public void onSkipToNext() { sendJs("GlobalRadioControl.next()"); }
            @Override public void onSkipToPrevious() { sendJs("GlobalRadioControl.prev()"); }
            @Override public void onStop() { sendJs("GlobalRadioControl.stop()"); }
        });
        controller = session.getController();

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aihua:radio");
        wakeLock.setReferenceCounted(false);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "aihua:radio");
            wifiLock.setReferenceCounted(false);
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "电台播放", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("后台播放控制");
            ch.setShowBadge(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String action = intent.getAction();
            if (ACTION_PLAY.equals(action)) sendJs("GlobalRadioControl.play()");
            else if (ACTION_PAUSE.equals(action)) sendJs("GlobalRadioControl.pause()");
            else if (ACTION_NEXT.equals(action)) sendJs("GlobalRadioControl.next()");
            else if (ACTION_PREV.equals(action)) sendJs("GlobalRadioControl.prev()");
            else if (ACTION_STOP.equals(action)) sendJs("GlobalRadioControl.stop()");
            else {
                String t = intent.getStringExtra("title");
                String sub = intent.getStringExtra("subtitle");
                boolean p = intent.getBooleanExtra("playing", false);
                applyState(t, sub, p);
            }
        }
        return START_STICKY;
    }

    private void applyState(String t, String sub, boolean p) {
        if (t != null) title = t;
        if (sub != null) subtitle = sub;
        playing = p;
        if (!started) {
            started = true;
            startForeground(NOTIFICATION_ID, buildNotification());
        } else {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFICATION_ID, buildNotification());
        }
        updateSession();
        if (playing) {
            acquireLocks();
            requestAudioFocus();
        } else {
            releaseLocks();
        }
    }

    private void updateSession() {
        if (session == null) return;
        session.setActive(playing);
        try {
            session.setMetadata(new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle)
                    .putString(MediaMetadata.METADATA_KEY_ALBUM, "爱华电台")
                    .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, loadIcon())
                    .build());
            int state = playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE |
                    PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS |
                    PlaybackState.ACTION_STOP;
            session.setPlaybackState(new PlaybackState.Builder()
                    .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1.0f)
                    .setActions(actions)
                    .build());
        } catch (Throwable e) {
            Log.w(TAG, "setMetadata: " + e.getMessage());
        }
    }

    private Bitmap loadIcon() {
        try {
            InputStream in = getAssets().open("icons/icon-512.png");
            Bitmap b = BitmapFactory.decodeStream(in);
            in.close();
            return b;
        } catch (IOException e) {
            return BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher);
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) b = new Notification.Builder(this, CHANNEL_ID);
        else b = new Notification.Builder(this);

        b.setSmallIcon(R.drawable.ic_stat_radio)
                .setContentTitle(title)
                .setContentText(subtitle)
                .setContentIntent(pi)
                .setOngoing(playing)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOnlyAlertOnce(true);

        b.addAction(android.R.drawable.ic_media_previous, "上一台", actionIntent(ACTION_PREV));
        b.addAction(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放", actionIntent(playing ? ACTION_PAUSE : ACTION_PLAY));
        b.addAction(android.R.drawable.ic_media_next, "下一台", actionIntent(ACTION_NEXT));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
            Notification.MediaStyle style = new Notification.MediaStyle();
            if (session != null) style.setMediaSession(session.getSessionToken());
            style.setShowActionsInCompactView(0, 1, 2);
            b.setStyle(style);
        }
        return b.build();
    }

    private PendingIntent actionIntent(String action) {
        Intent i = new Intent(this, RadioService.class).setAction(action);
        return PendingIntent.getService(this, action.hashCode(), i,
                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        try {
            audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN);
        } catch (Throwable e) { /* ignore */ }
    }

    private void acquireLocks() {
        if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(12 * 60 * 60 * 1000L);
        if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
    }

    private void releaseLocks() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
    }

    private static void sendJs(String script) {
        MainActivity.runJs(script);
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        if (session != null) { session.setActive(false); session.release(); session = null; }
        if (instance == this) instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
