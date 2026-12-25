package com.ludotable.game;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

public class LudoAndroidBridge {

    private static final String PREFS_NAME = "ludo_table_prefs";
    private final MainActivity activity;
    private final SharedPreferences prefs;
    private final SocketMultiplayerManager multiplayer;

    public LudoAndroidBridge(MainActivity activity, SocketMultiplayerManager multiplayer) {
        this.activity = activity;
        this.prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        this.multiplayer = multiplayer;
    }

    @JavascriptInterface
    public String loadData(String key) {
        if (key == null || key.isEmpty()) return "";
        return prefs.getString(key, "");
    }

    @JavascriptInterface
    public void saveData(String key, String value) {
        if (key == null || key.isEmpty()) return;
        prefs.edit().putString(key, value == null ? "" : value).apply();
    }

    @JavascriptInterface
    public void removeData(String key) {
        if (key == null || key.isEmpty()) return;
        prefs.edit().remove(key).apply();
    }

    @JavascriptInterface
    public void vibrate(String type) {
        try {
            Vibrator vibrator = getVibrator();
            if (vibrator == null || !vibrator.hasVibrator()) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect;
                switch (type == null ? "tap" : type) {
                    case "roll":
                        effect = VibrationEffect.createWaveform(
                            new long[]{0, 18, 28, 18, 28, 24},
                            new int[]{0, 80, 0, 100, 0, 120},
                            -1
                        );
                        break;
                    case "step":
                        effect = VibrationEffect.createOneShot(14, 70);
                        break;
                    case "capture":
                        effect = VibrationEffect.createWaveform(
                            new long[]{0, 45, 40, 85},
                            new int[]{0, 180, 0, 230},
                            -1
                        );
                        break;
                    case "home":
                        effect = VibrationEffect.createWaveform(
                            new long[]{0, 30, 35, 50},
                            new int[]{0, 130, 0, 190},
                            -1
                        );
                        break;
                    case "win":
                        effect = VibrationEffect.createWaveform(
                            new long[]{0, 45, 40, 45, 40, 110},
                            new int[]{0, 150, 0, 190, 0, 240},
                            -1
                        );
                        break;
                    case "penalty":
                        effect = VibrationEffect.createWaveform(
                            new long[]{0, 70, 45, 70},
                            new int[]{0, 170, 0, 170},
                            -1
                        );
                        break;
                    default:
                        effect = VibrationEffect.createOneShot(18, 90);
                        break;
                }
                vibrator.vibrate(effect);
            } else {
                long ms = "capture".equals(type) ? 75 : ("win".equals(type) ? 140 : 20);
                //noinspection deprecation
                vibrator.vibrate(ms);
            }
        } catch (Throwable ignored) {
            // Gracefully skip on devices without vibration support
        }
    }

    @JavascriptInterface
    public void setTheme(boolean isDark) {
        activity.runOnUiThread(() -> activity.applySystemTheme(isDark));
    }

    @JavascriptInterface
    public void showToast(String message) {
        if (message == null || message.isEmpty()) return;
        activity.runOnUiThread(() ->
            Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
        );
    }

    @JavascriptInterface
    public void exitApp() {
        activity.runOnUiThread(activity::finish);
    }

    @JavascriptInterface
    public void setKeepScreenOn(boolean enabled) {
        activity.runOnUiThread(() -> {
            Window window = activity.getWindow();
            if (window == null) return;
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }

    @JavascriptInterface
    public void openExternalUrl(String url) {
        if (url == null) return;
        final String trimmed = url.trim();
        if (!trimmed.regionMatches(true, 0, "https://", 0, 8)) return;
        activity.runOnUiThread(() -> {
            try {
                Uri uri = Uri.parse(trimmed);
                if (!"https".equalsIgnoreCase(uri.getScheme())) return;
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                activity.startActivity(intent);
            } catch (ActivityNotFoundException e) {
                Toast.makeText(activity, "No browser app found to open this link.", Toast.LENGTH_SHORT).show();
            } catch (Throwable t) {
                Toast.makeText(activity, "Unable to open link.", Toast.LENGTH_SHORT).show();
            }
        });
    }

    @JavascriptInterface
    public void copyToClipboard(String text) {
        if (text == null) return;
        activity.runOnUiThread(() -> {
            ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("LudoX", text));
            }
        });
    }

    @JavascriptInterface
    public void checkForUpdates() {
        activity.runOnUiThread(() -> UpdateChecker.checkForUpdateManual(activity));
    }

    @JavascriptInterface
    public void mpShareInvite(String roomCode, String inviteUrl) {
        if (roomCode == null || roomCode.trim().isEmpty()) return;
        final String message = OnlineConfig.buildShareMessage(roomCode, inviteUrl);
        activity.runOnUiThread(() -> {
            try {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, "Join my LudoX game!");
                send.putExtra(Intent.EXTRA_TEXT, message);
                Intent chooser = Intent.createChooser(send, "Invite friends via");
                activity.startActivity(chooser);
            } catch (Throwable t) {
                Toast.makeText(activity, "Unable to open share sheet.", Toast.LENGTH_SHORT).show();
            }
        });
    }

    @JavascriptInterface
    public String mpGetInviteBaseUrl() {
        return OnlineConfig.INVITE_BASE_URL;
    }

    @JavascriptInterface
    public String mpGetServerUrl() {
        return OnlineConfig.SERVER_URL;
    }

    @JavascriptInterface
    public String mpGetPlayerId() {
        return multiplayer != null ? multiplayer.getPlayerId() : "";
    }

    @JavascriptInterface
    public String mpGetActiveRoomCode() {
        return multiplayer != null ? multiplayer.getActiveRoomCode() : "";
    }

    @JavascriptInterface
    public boolean mpIsConnected() {
        return multiplayer != null && multiplayer.isConnected();
    }

    @JavascriptInterface
    public boolean mpIsNetworkAvailable() {
        return multiplayer == null || multiplayer.isNetworkAvailable();
    }

    @JavascriptInterface
    public String mpConsumePendingInvite() {
        String code = multiplayer != null ? multiplayer.consumePendingInviteCode() : null;
        return code != null ? code : "";
    }

    @JavascriptInterface
    public String mpGetConnectionState() {
        return multiplayer != null ? multiplayer.getConnectionState() : "idle";
    }

    @JavascriptInterface
    public String mpGetConnectionError() {
        return multiplayer != null ? multiplayer.getConnectionError() : "";
    }

    @JavascriptInterface
    public void mpConnect(String playerName, String avatar) {
        if (multiplayer != null) multiplayer.connect(playerName, avatar, false);
    }

    @JavascriptInterface
    public void mpRetryConnect(String playerName, String avatar) {
        if (multiplayer != null) multiplayer.connect(playerName, avatar, true);
    }

    @JavascriptInterface
    public void mpCreateRoom(String playerName, String avatar, int maxPlayers, String rulesJson) {
        if (multiplayer != null) multiplayer.createRoom(playerName, avatar, maxPlayers, rulesJson);
    }

    @JavascriptInterface
    public void mpJoinRoom(String roomCode, String playerName, String avatar) {
        if (multiplayer != null) multiplayer.joinRoom(roomCode, playerName, avatar);
    }

    @JavascriptInterface
    public void mpReconnectRoom(String roomCode) {
        if (multiplayer != null) multiplayer.reconnectRoom(roomCode);
    }

    @JavascriptInterface
    public void mpSetReady(boolean ready) {
        if (multiplayer != null) multiplayer.setReady(ready);
    }

    @JavascriptInterface
    public void mpLeaveRoom() {
        if (multiplayer != null) multiplayer.leaveRoom();
    }

    @JavascriptInterface
    public void mpStartGame() {
        if (multiplayer != null) multiplayer.startGame();
    }

    @JavascriptInterface
    public void mpRollDice(String actionId) {
        if (multiplayer != null) multiplayer.rollDice(actionId);
    }

    @JavascriptInterface
    public void mpMovePawn(int pawnIdx, String actionId) {
        if (multiplayer != null) multiplayer.movePawn(pawnIdx, actionId);
    }

    @JavascriptInterface
    public void mpJoinMatchmaking(String playerName, String avatar, int targetPlayers, String rulesJson) {
        if (multiplayer != null) multiplayer.joinMatchmaking(playerName, avatar, targetPlayers, rulesJson);
    }

    @JavascriptInterface
    public void mpCancelMatchmaking() {
        if (multiplayer != null) multiplayer.cancelMatchmaking();
    }

    private Vibrator getVibrator() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) activity.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        //noinspection deprecation
        return (Vibrator) activity.getSystemService(Context.VIBRATOR_SERVICE);
    }
}
