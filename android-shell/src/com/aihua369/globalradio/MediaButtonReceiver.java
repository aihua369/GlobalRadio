package com.aihua369.globalradio;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.view.KeyEvent;

/**
 * Handles wired-headset / Bluetooth media keys and turns them into the same
 * service actions used by the notification controls.
 */
public class MediaButtonReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_MEDIA_BUTTON.equals(intent.getAction())) return;
        KeyEvent key = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
        if (key == null || key.getAction() != KeyEvent.ACTION_DOWN) return;

        String action = null;
        switch (key.getKeyCode()) {
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                action = RadioService.ACTION_PLAY;
                break;
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                action = RadioService.ACTION_PAUSE;
                break;
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                action = RadioService.ACTION_NEXT;
                break;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                action = RadioService.ACTION_PREV;
                break;
            case KeyEvent.KEYCODE_MEDIA_STOP:
                action = RadioService.ACTION_STOP;
                break;
            default:
                return;
        }
        Intent i = new Intent(context, RadioService.class).setAction(action);
        context.startService(i);
    }
}
