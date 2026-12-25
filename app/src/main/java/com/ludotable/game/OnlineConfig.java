package com.ludotable.game;

/**
 * Isolated Online Multiplayer & Invitation configuration.
 *
 * Production builds ALWAYS use https://ludox-server-5ey5.onrender.com via
 * BuildConfig.ONLINE_SERVER_URL (never localhost).
 */
public final class OnlineConfig {

    public static final String DEFAULT_PRODUCTION_URL = "https://ludox-server-5ey5.onrender.com";
    public static final String SERVER_URL = resolveServerUrl();
    public static final String INVITE_BASE_URL = "https://ludox-server-5ey5.onrender.com";
    public static final String APK_DOWNLOAD_URL =
        "https://github.com/arunaksha73/LudoX/releases/latest";

    private OnlineConfig() {}

    private static String resolveServerUrl() {
        String raw = BuildConfig.ONLINE_SERVER_URL;
        if (raw == null || raw.trim().isEmpty()) {
            return DEFAULT_PRODUCTION_URL;
        }
        return raw.trim().replaceAll("/+$", "");
    }

    public static String buildInviteUrl(String roomCode) {
        String clean = roomCode == null ? "" : roomCode.trim();
        return INVITE_BASE_URL.replaceAll("/+$", "") + "/join/" + clean;
    }

    public static String buildShareMessage(String roomCode, String inviteUrl) {
        String code = roomCode == null ? "" : roomCode.trim();
        String trimmed = inviteUrl == null ? "" : inviteUrl.trim();
        // Always rewrite unverified legacy placeholder host to the live Render host
        String url = (trimmed.isEmpty() || trimmed.toLowerCase(java.util.Locale.ROOT).contains("://play.ludox.app/"))
            ? buildInviteUrl(code)
            : trimmed;
        return "\uD83C\uDFB2 Join my LudoX game! Let's play Ludo together.\n\n"
            + "Room Code: " + code + "\n\n"
            + "Tap here to join: " + url;
    }
}
