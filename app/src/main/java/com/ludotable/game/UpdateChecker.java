package com.ludotable.game;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Lightweight, zero-dependency GitHub Releases update checker.
 * Uses only HttpURLConnection, org.json.JSONObject, and a background thread.
 */
public final class UpdateChecker {

    public static final String GITHUB_USER = "arunaksha73";
    public static final String GITHUB_REPO = "YOUR_REPO_NAME";

    private static final int TIMEOUT_MS = 5000;
    private static final String USER_AGENT = "LudoX-Android-Updater";

    private UpdateChecker() {}

    public static void checkForUpdate(@NonNull AppCompatActivity activity) {
        if (isPlaceholder(GITHUB_USER) || isPlaceholder(GITHUB_REPO)) {
            return;
        }
        final String currentVersion = getInstalledVersionName(activity);
        if (currentVersion == null || currentVersion.trim().isEmpty()) {
            return;
        }

        final WeakReference<AppCompatActivity> activityRef = new WeakReference<>(activity);
        final String endpoint = "https://api.github.com/repos/"
            + GITHUB_USER.trim() + "/" + GITHUB_REPO.trim() + "/releases/latest";

        Thread thread = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(endpoint);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(TIMEOUT_MS);
                conn.setReadTimeout(TIMEOUT_MS);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("User-Agent", USER_AGENT);

                if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
                    return;
                }

                StringBuilder sb = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                )) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                }

                JSONObject json = new JSONObject(sb.toString());
                final String tagName = json.optString("tag_name", "").trim();
                if (tagName.isEmpty() || !isNewerVersion(tagName, currentVersion)) {
                    return;
                }

                final String downloadUrl = resolveDownloadUrl(json);
                if (downloadUrl == null) {
                    return;
                }

                final String body = json.optString("body", "").trim();
                final String message = body.isEmpty()
                    ? "A new version is available on GitHub."
                    : body;

                final AppCompatActivity host = activityRef.get();
                if (host == null || host.isFinishing() || host.isDestroyed()) {
                    return;
                }

                host.runOnUiThread(() -> {
                    if (host.isFinishing() || host.isDestroyed()) {
                        return;
                    }
                    try {
                        new AlertDialog.Builder(host)
                            .setTitle("Update Available (" + tagName + ")")
                            .setMessage(message)
                            .setPositiveButton("Update Now", (dialog, which) -> openDownloadUrl(host, downloadUrl))
                            .setNegativeButton("Later", null)
                            .show();
                    } catch (Throwable ignored) {
                        // Fail silently if Activity window is no longer valid
                    }
                });
            } catch (Throwable ignored) {
                // Fail silently when offline, timed out, rate-limited, or JSON is unexpected
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        }, "UpdateCheckerThread");
        thread.setDaemon(true);
        thread.start();
    }

    @Nullable
    private static String resolveDownloadUrl(@NonNull JSONObject releaseJson) {
        JSONArray assets = releaseJson.optJSONArray("assets");
        if (assets != null) {
            for (int i = 0; i < assets.length(); i++) {
                JSONObject asset = assets.optJSONObject(i);
                if (asset == null) continue;
                String name = asset.optString("name", "").toLowerCase(Locale.ROOT);
                String url = asset.optString("browser_download_url", "").trim();
                if ((name.endsWith(".apk") || url.toLowerCase(Locale.ROOT).endsWith(".apk"))
                    && url.startsWith("https://")) {
                    return url;
                }
            }
        }
        String htmlUrl = releaseJson.optString("html_url", "").trim();
        return htmlUrl.startsWith("https://") ? htmlUrl : null;
    }

    private static void openDownloadUrl(@NonNull AppCompatActivity activity, @NonNull String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            activity.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // Ignore gracefully if no browser is installed
        }
    }

    @Nullable
    private static String getInstalledVersionName(@NonNull AppCompatActivity activity) {
        try {
            PackageManager pm = activity.getPackageManager();
            PackageInfo info;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                info = pm.getPackageInfo(activity.getPackageName(), PackageManager.PackageInfoFlags.of(0));
            } else {
                //noinspection deprecation
                info = pm.getPackageInfo(activity.getPackageName(), 0);
            }
            return info.versionName;
        } catch (Throwable ignored) {
            return null;
        }
    }

    static boolean isNewerVersion(@NonNull String remoteTag, @NonNull String installedVersion) {
        int[] remote = parseVersionParts(remoteTag);
        int[] local = parseVersionParts(installedVersion);
        int maxLen = Math.max(remote.length, local.length);
        for (int i = 0; i < maxLen; i++) {
            int r = i < remote.length ? remote[i] : 0;
            int l = i < local.length ? local[i] : 0;
            if (r != l) {
                return r > l;
            }
        }
        return false;
    }

    private static int[] parseVersionParts(@NonNull String raw) {
        String s = raw.trim();
        if (s.startsWith("v") || s.startsWith("V")) {
            s = s.substring(1);
        }
        int dashIdx = s.indexOf('-');
        if (dashIdx >= 0) s = s.substring(0, dashIdx);
        int plusIdx = s.indexOf('+');
        if (plusIdx >= 0) s = s.substring(0, plusIdx);

        String[] tokens = s.split("\\.");
        int[] parts = new int[tokens.length];
        for (int i = 0; i < tokens.length; i++) {
            String digits = tokens[i].replaceAll("[^0-9]", "");
            try {
                parts[i] = digits.isEmpty() ? 0 : Integer.parseInt(digits);
            } catch (NumberFormatException ignored) {
                parts[i] = 0;
            }
        }
        return parts;
    }

    private static boolean isPlaceholder(@Nullable String value) {
        return value == null || value.trim().isEmpty() || value.contains("YOUR_");
    }
}
