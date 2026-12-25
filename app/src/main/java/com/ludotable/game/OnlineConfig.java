package com.ludotable.game;

/**
 * Isolated Online Multiplayer & Invitation configuration.
 *
 * Production builds ALWAYS use https://play.ludox.app via BuildConfig.ONLINE_SERVER_URL
 * (never localhost). For local physical-phone testing on the same Wi-Fi, pass:
 *   -PLUDOX_SERVER_URL=http://<YOUR_PC_LAN_IP>:3000
 * to a debug build only (src/debug permits LAN cleartext; release stays HTTPS-only).
 */
public final class OnlineConfig {

    public static final String SERVER_URL = resolveServerUrl();
    public static final String INVITE_BASE_URL = "https://play.ludox.app";
    public static final String APK_DOWNLOAD_URL =
        "https://github.com/arunaksha73/LudoX/releases/latest";

    private OnlineConfig() {}

    private static String resolveServerUrl() {
        String raw = BuildConfig.ONLINE_SERVER_URL;
        if (raw == null || raw.trim().isEmpty()) {
            return "https://play.ludox.app";
        }
        return raw.trim().replaceAll("/+$", "");
    }

    public static String buildInviteUrl(String roomCode) {
        String clean = roomCode == null ? "" : roomCode.trim();
        return INVITE_BASE_URL.replaceAll("/+$", "") + "/join/" + clean;
    }

    public static String buildShareMessage(String roomCode, String inviteUrl) {
        String code = roomCode == null ? "" : roomCode.trim();
        String url = (inviteUrl == null || inviteUrl.trim().isEmpty())
            ? buildInviteUrl(code)
            : inviteUrl.trim();
        return "\uD83C\uDFB2 Join my LudoX game! Let's play Ludo together.\n\n"
            + "Room Code: " + code + "\n\n"
            + "Tap here to join: " + url;
    }
}
