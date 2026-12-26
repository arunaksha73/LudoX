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
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.atomic.AtomicBoolean;

public class LudoAndroidBridge {

    private static final String PREFS_NAME = "ludo_table_prefs";
    private static final String SHARE_DIR_NAME = "share";
    private static final String PROMO_ASSET_PATH = "share/ludox-promo.png";
    private static final String PROMO_FILE_NAME = "ludox-promo.png";
    private static final String SHARED_APK_NAME = "LudoX.apk";
    private static final String SHARE_LINK_TEXT =
            "Play LudoX with me! Download:\nhttps://github.com/arunaksha73/LudoX/releases/latest/download/LudoX.apk";

    private final MainActivity activity;
    private final SharedPreferences prefs;
    private final SocketMultiplayerManager multiplayer;
    private final LiveKitVoiceManager voiceManager;
    private final AtomicBoolean shareBusy = new AtomicBoolean(false);

    public LudoAndroidBridge(
        MainActivity activity,
        SocketMultiplayerManager multiplayer,
        LiveKitVoiceManager voiceManager
    ) {
        this.activity = activity;
        this.prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        this.multiplayer = multiplayer;
        this.voiceManager = voiceManager;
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
    public String getAppVersion() {
        return BuildConfig.VERSION_NAME;
    }

    @JavascriptInterface
    public void checkForUpdates() {
        activity.runOnUiThread(() -> UpdateChecker.checkForUpdateManual(activity));
    }

    @JavascriptInterface
    public void shareAppLink() {
        if (!shareBusy.compareAndSet(false, true)) return;
        Thread worker = new Thread(() -> {
            try {
                File shareDir = new File(activity.getCacheDir(), SHARE_DIR_NAME);
                if (!shareDir.exists() && !shareDir.mkdirs()) {
                    throw new IllegalStateException("Could not create share cache folder.");
                }
                File promoFile = new File(shareDir, PROMO_FILE_NAME);
                File tmpFile = new File(shareDir, PROMO_FILE_NAME + ".tmp");
                try (InputStream in = activity.getAssets().open(PROMO_ASSET_PATH);
                     OutputStream out = new FileOutputStream(tmpFile)) {
                    byte[] buf = new byte[16 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                    }
                    out.flush();
                }
                replaceFileAtomically(tmpFile, promoFile);
                final Uri uri = FileProvider.getUriForFile(
                        activity,
                        activity.getPackageName() + ".fileprovider",
                        promoFile
                );
                activity.runOnUiThread(() -> {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("image/png");
                        send.putExtra(Intent.EXTRA_SUBJECT, "Play LudoX with me!");
                        send.putExtra(Intent.EXTRA_TEXT, SHARE_LINK_TEXT);
                        send.putExtra(Intent.EXTRA_STREAM, uri);
                        send.setClipData(ClipData.newRawUri("LudoX", uri));
                        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        Intent chooser = Intent.createChooser(send, "Share LudoX");
                        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        activity.startActivity(chooser);
                    } catch (Throwable t) {
                        Toast.makeText(activity, "Unable to open share sheet.", Toast.LENGTH_SHORT).show();
                    } finally {
                        shareBusy.set(false);
                    }
                });
            } catch (Throwable t) {
                activity.runOnUiThread(() -> {
                    shareBusy.set(false);
                    Toast.makeText(activity, "Unable to share LudoX link.", Toast.LENGTH_SHORT).show();
                });
            }
        }, "ludox-share-link");
        worker.setDaemon(true);
        worker.start();
    }

    @JavascriptInterface
    public void shareAppApk() {
        if (!shareBusy.compareAndSet(false, true)) return;
        activity.runOnUiThread(() ->
                Toast.makeText(activity, "Preparing LudoX.apk…", Toast.LENGTH_SHORT).show()
        );
        Thread worker = new Thread(() -> {
            try {
                String sourcePath = activity.getApplicationInfo().sourceDir;
                if (sourcePath == null || sourcePath.isEmpty()) {
                    throw new IllegalStateException("Installed APK path unavailable.");
                }
                File sourceApk = new File(sourcePath);
                if (!sourceApk.exists() || !sourceApk.canRead() || sourceApk.length() <= 0) {
                    throw new IllegalStateException("Installed APK cannot be read.");
                }
                File shareDir = new File(activity.getCacheDir(), SHARE_DIR_NAME);
                if (!shareDir.exists() && !shareDir.mkdirs()) {
                    throw new IllegalStateException("Could not create share cache folder.");
                }
                File outApk = new File(shareDir, SHARED_APK_NAME);
                File tmpApk = new File(shareDir, SHARED_APK_NAME + ".tmp");
                copyFile(sourceApk, tmpApk);
                replaceFileAtomically(tmpApk, outApk);
                if (!outApk.exists() || outApk.length() <= 0) {
                    throw new IllegalStateException("Copied APK is empty.");
                }
                final Uri uri = FileProvider.getUriForFile(
                        activity,
                        activity.getPackageName() + ".fileprovider",
                        outApk
                );
                activity.runOnUiThread(() -> {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("application/vnd.android.package-archive");
                        send.putExtra(Intent.EXTRA_SUBJECT, "LudoX APK");
                        send.putExtra(Intent.EXTRA_STREAM, uri);
                        send.setClipData(ClipData.newRawUri(SHARED_APK_NAME, uri));
                        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        Intent chooser = Intent.createChooser(send, "Send LudoX APK");
                        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        activity.startActivity(chooser);
                    } catch (Throwable t) {
                        Toast.makeText(activity, "Unable to open share sheet.", Toast.LENGTH_SHORT).show();
                    } finally {
                        shareBusy.set(false);
                    }
                });
            } catch (Throwable t) {
                activity.runOnUiThread(() -> {
                    shareBusy.set(false);
                    Toast.makeText(activity, "Unable to share LudoX APK.", Toast.LENGTH_SHORT).show();
                });
            }
        }, "ludox-share-apk");
        worker.setDaemon(true);
        worker.start();
    }

    private static void replaceFileAtomically(File tmp, File target) throws Exception {
        if (target.exists() && !target.delete()) {
            // Fall through to copy overwrite if filesystem disallows pre-delete
            copyFile(tmp, target);
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(target)) {
            copyFile(tmp, target);
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }

    private static void copyFile(File src, File dst) throws Exception {
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
        }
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
    public void mpSendReaction(String reactionId) {
        if (multiplayer != null) multiplayer.sendReaction(reactionId);
    }

    @JavascriptInterface
    public void mpSendChatMessage(String text) {
        if (multiplayer != null) multiplayer.sendChatMessage(text);
    }

    @JavascriptInterface
    public void mpRequestChatHistory() {
        if (multiplayer != null) multiplayer.requestChatHistory();
    }

    @JavascriptInterface
    public void voicePrepareRoom(String roomCode) {
        if (voiceManager != null) voiceManager.prepareRoom(roomCode);
    }

    @JavascriptInterface
    public void voiceToggleMic(String roomCode) {
        if (voiceManager != null) voiceManager.toggleMic(roomCode);
    }

    @JavascriptInterface
    public void voiceSetMuted(boolean muted) {
        if (voiceManager != null) voiceManager.setMuted(muted);
    }

    @JavascriptInterface
    public void voiceLeaveRoom() {
        if (voiceManager != null) voiceManager.leaveRoom();
    }

    @JavascriptInterface
    public void voiceOpenAppSettings() {
        activity.runOnUiThread(activity::openAppSettings);
    }

    @JavascriptInterface
    public String voiceGetStateJson() {
        return voiceManager != null ? voiceManager.getStateJson() : "{\"state\":\"off\",\"micEnabled\":false,\"muted\":true,\"participants\":{}}";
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
