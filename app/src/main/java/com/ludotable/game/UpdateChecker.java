package com.ludotable.game;

import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.lifecycle.Lifecycle;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Zero-dependency GitHub Releases automatic update checker with a custom
 * LudoX neo-boardgame dialog matching both Light and Dark app themes.
 */
public final class UpdateChecker {

    public static final String GITHUB_USER = "arunaksha73";
    public static final String GITHUB_REPO = "LudoX";

    private static final String API_URL =
        "https://api.github.com/repos/" + GITHUB_USER + "/" + GITHUB_REPO + "/releases/latest";
    private static final String RELEASES_FALLBACK_URL =
        "https://github.com/" + GITHUB_USER + "/" + GITHUB_REPO + "/releases/latest";

    private static final int TIMEOUT_MS = 6000;
    private static final int MAX_RESPONSE_CHARS = 262144;
    private static final String USER_AGENT = "LudoX-Android-Updater/" + BuildConfig.VERSION_NAME;

    private static final AtomicBoolean checkInFlight = new AtomicBoolean(false);
    private static volatile boolean sessionPromptCompleted = false;
    private static volatile String dismissedTagThisSession = null;
    private static WeakReference<Dialog> activeDialogRef = new WeakReference<>(null);

    static final class ReleaseInfo {
        final String tagName;
        final String displayNotes;
        final String downloadUrl;
        final boolean hasDirectApk;

        ReleaseInfo(String tagName, String displayNotes, String downloadUrl, boolean hasDirectApk) {
            this.tagName = tagName;
            this.displayNotes = displayNotes;
            this.downloadUrl = downloadUrl;
            this.hasDirectApk = hasDirectApk;
        }
    }

    private UpdateChecker() {}

    /**
     * Checks GitHub Releases asynchronously for a newer stable release.
     * Safe to call from Activity.onCreate(); never blocks the UI thread and
     * never prompts more than once per app session.
     */
    public static void checkForUpdate(@NonNull AppCompatActivity activity) {
        if (sessionPromptCompleted) {
            return;
        }
        final String currentVersion = BuildConfig.VERSION_NAME;
        final int currentVersionCode = BuildConfig.VERSION_CODE;
        if (currentVersion == null || currentVersion.trim().isEmpty()) {
            return;
        }
        if (!checkInFlight.compareAndSet(false, true)) {
            return;
        }

        final WeakReference<AppCompatActivity> activityRef = new WeakReference<>(activity);

        Thread thread = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(API_URL);
                if (!"https".equalsIgnoreCase(url.getProtocol())) {
                    return;
                }
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(TIMEOUT_MS);
                conn.setReadTimeout(TIMEOUT_MS);
                conn.setInstanceFollowRedirects(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
                conn.setRequestProperty("User-Agent", USER_AGENT);

                int code = conn.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) {
                    // Gracefully ignore 403/429 rate limits, 404 (no releases yet), 5xx, etc.
                    return;
                }

                String rawJson = readBoundedBody(conn);
                if (rawJson == null || rawJson.isEmpty()) {
                    return;
                }

                final ReleaseInfo release = parseReleaseJson(rawJson, currentVersion);
                if (release == null) {
                    return;
                }
                if (release.tagName.equalsIgnoreCase(dismissedTagThisSession)) {
                    return;
                }

                final AppCompatActivity host = activityRef.get();
                if (!isHostUsable(host)) {
                    return;
                }

                host.runOnUiThread(() -> showUpdateDialogIfSafe(host, release, currentVersion, currentVersionCode));
            } catch (Throwable ignored) {
                // Fail silently on offline, timeout, rate limit, or unexpected API response
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
                checkInFlight.set(false);
            }
        }, "LudoXUpdateChecker");
        thread.setDaemon(true);
        thread.start();
    }

    /**
     * Dismisses any currently showing update dialog to prevent window leaks.
     */
    public static void dismissActiveDialog() {
        Dialog existing = activeDialogRef.get();
        activeDialogRef = new WeakReference<>(null);
        if (existing != null) {
            try {
                if (existing.isShowing()) {
                    existing.dismiss();
                }
            } catch (Throwable ignored) {
                // Ignore if window already detached
            }
        }
    }

    @Nullable
    private static String readBoundedBody(@NonNull HttpURLConnection conn) {
        try (BufferedReader reader = new BufferedReader(
            new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
        )) {
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[2048];
            int read;
            while ((read = reader.read(buf)) != -1) {
                if (sb.length() + read > MAX_RESPONSE_CHARS) {
                    return null;
                }
                sb.append(buf, 0, read);
            }
            return sb.toString();
        } catch (Throwable ignored) {
            return null;
        }
    }

    @Nullable
    static ReleaseInfo parseReleaseJson(@NonNull String rawJson, @NonNull String installedVersion) {
        try {
            JSONObject json = new JSONObject(rawJson);
            boolean isDraft = json.optBoolean("draft", false);
            boolean isPrerelease = json.optBoolean("prerelease", false);
            String tagName = json.optString("tag_name", "").trim();

            if (!UpdateVersionHelper.isNewerStableRelease(tagName, installedVersion, isDraft, isPrerelease)) {
                return null;
            }

            List<UpdateVersionHelper.AssetCandidate> candidates = new ArrayList<>();
            JSONArray assets = json.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset == null) continue;
                    candidates.add(new UpdateVersionHelper.AssetCandidate(
                        asset.optString("name", ""),
                        asset.optString("content_type", ""),
                        asset.optString("browser_download_url", "")
                    ));
                }
            }

            String apkUrl = UpdateVersionHelper.selectBestApkUrl(candidates);
            boolean hasDirectApk = apkUrl != null;
            String downloadUrl = apkUrl;
            if (downloadUrl == null) {
                String htmlUrl = json.optString("html_url", "").trim();
                downloadUrl = UpdateVersionHelper.isTrustedHttpsGitHubUrl(htmlUrl)
                    ? htmlUrl
                    : RELEASES_FALLBACK_URL;
            }

            String notes = UpdateVersionHelper.formatReleaseNotes(json.optString("body", ""));
            return new ReleaseInfo(tagName, notes, downloadUrl, hasDirectApk);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static boolean isHostUsable(@Nullable AppCompatActivity host) {
        if (host == null || host.isFinishing() || host.isDestroyed()) {
            return false;
        }
        return host.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED);
    }

    private static void showUpdateDialogIfSafe(
        @NonNull AppCompatActivity host,
        @NonNull ReleaseInfo release,
        @NonNull String currentVersion,
        int currentVersionCode
    ) {
        if (sessionPromptCompleted || !isHostUsable(host)) {
            return;
        }
        Dialog currentDialog = activeDialogRef.get();
        if (currentDialog != null && currentDialog.isShowing()) {
            return;
        }

        try {
            boolean isDark = (host instanceof MainActivity) && ((MainActivity) host).isDarkTheme();
            Dialog dialog = buildStyledDialog(host, release, currentVersion, currentVersionCode, isDark);
            activeDialogRef = new WeakReference<>(dialog);
            sessionPromptCompleted = true;
            dialog.show();

            Window window = dialog.getWindow();
            if (window != null) {
                window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
                DisplayMetrics dm = host.getResources().getDisplayMetrics();
                int marginPx = dp(host, 36);
                int maxWidthPx = dp(host, 380);
                int targetWidth = Math.min(dm.widthPixels - marginPx, maxWidthPx);
                window.setLayout(targetWidth, ViewGroup.LayoutParams.WRAP_CONTENT);
                window.setGravity(Gravity.CENTER);
                window.setDimAmount(isDark ? 0.72f : 0.50f);
            }
        } catch (Throwable ignored) {
            sessionPromptCompleted = false;
        }
    }

    @NonNull
    private static Dialog buildStyledDialog(
        @NonNull AppCompatActivity host,
        @NonNull ReleaseInfo release,
        @NonNull String currentVersion,
        int currentVersionCode,
        boolean isDark
    ) {
        Dialog dialog = new Dialog(host);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        View root = LayoutInflater.from(host).inflate(R.layout.dialog_update_available, null, false);
        dialog.setContentView(root);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(true);

        // LudoX design tokens (mirrored from styles.css)
        int cardBg = Color.parseColor(isDark ? "#1D1C17" : "#FDF9F1");
        int surfaceLow = Color.parseColor(isDark ? "#26251F" : "#F7F3EB");
        int inkBorder = Color.parseColor(isDark ? "#525148" : "#1C1C17");
        int lipColor = Color.parseColor(isDark ? "#0C0B08" : "#1C1C17");
        int primary = Color.parseColor(isDark ? "#8AD7AB" : "#005535");
        int onPrimary = Color.parseColor(isDark ? "#003822" : "#FFFFFF");
        int primaryLip = Color.parseColor(isDark ? "#4D9F72" : "#00321E");
        int textMain = Color.parseColor(isDark ? "#E6E2DA" : "#1C1C17");
        int textMuted = Color.parseColor(isDark ? "#BFC9C0" : "#3F4942");
        int eyebrowBg = Color.parseColor(isDark ? "#3B2E12" : "#FDF4DC");
        int eyebrowText = Color.parseColor(isDark ? "#FFD479" : "#1C1C17");
        int eyebrowBorder = Color.parseColor(isDark ? "#8C6D23" : "#1C1C17");
        int latestPillBg = Color.parseColor(isDark ? "#163325" : "#E7F4EC");
        int secondaryBg = Color.parseColor(isDark ? "#2B2A25" : "#ECE8E0");

        // Card container: crisp 2dp border + 5dp neo-boardgame bottom lip
        root.setBackground(makeTactileBox(host, cardBg, inkBorder, lipColor, 20, 2, 5));

        View iconFrame = root.findViewById(R.id.update_icon_frame);
        iconFrame.setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 14, 2));

        TextView eyebrow = root.findViewById(R.id.update_eyebrow);
        eyebrow.setBackground(makeRoundedBox(host, eyebrowBg, eyebrowBorder, 99, 1));
        eyebrow.setTextColor(eyebrowText);

        TextView title = root.findViewById(R.id.update_title);
        title.setTextColor(textMain);

        TextView subtitle = root.findViewById(R.id.update_subtitle);
        subtitle.setTextColor(textMuted);

        View versionRow = root.findViewById(R.id.update_version_row);
        versionRow.setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 12, 2));

        TextView currentLabel = root.findViewById(R.id.update_current_label);
        currentLabel.setTextColor(textMuted);
        TextView currentVerView = root.findViewById(R.id.update_current_version);
        currentVerView.setTextColor(textMain);
        String installedBadge = UpdateVersionHelper.formatVersionBadge(currentVersion)
            + " (" + currentVersionCode + ")";
        currentVerView.setText(installedBadge);

        TextView arrow = root.findViewById(R.id.update_arrow);
        arrow.setTextColor(primary);

        TextView latestLabel = root.findViewById(R.id.update_latest_label);
        latestLabel.setTextColor(textMuted);
        TextView latestVerView = root.findViewById(R.id.update_latest_version);
        latestVerView.setBackground(makeRoundedBox(host, latestPillBg, primary, 8, 1));
        latestVerView.setTextColor(primary);
        latestVerView.setText(UpdateVersionHelper.formatVersionBadge(release.tagName));

        TextView notesHeading = root.findViewById(R.id.update_notes_heading);
        notesHeading.setTextColor(textMuted);

        ScrollView notesScroll = root.findViewById(R.id.update_notes_scroll);
        notesScroll.setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 12, 1));
        TextView notesBody = root.findViewById(R.id.update_notes_body);
        notesBody.setTextColor(textMain);
        notesBody.setText(release.displayNotes);

        // Cap release notes height so buttons always remain visible on compact screens
        notesScroll.post(() -> {
            int maxHeight = dp(host, 180);
            if (notesScroll.getHeight() > maxHeight) {
                ViewGroup.LayoutParams lp = notesScroll.getLayoutParams();
                lp.height = maxHeight;
                notesScroll.setLayoutParams(lp);
            }
        });

        TextView securityNote = root.findViewById(R.id.update_security_note);
        securityNote.setTextColor(textMuted);
        securityNote.setText(
            release.hasDirectApk
                ? "Verified HTTPS APK from github.com/" + GITHUB_USER + "/" + GITHUB_REPO
                : "Opens GitHub Releases page for " + GITHUB_USER + "/" + GITHUB_REPO
        );

        TextView downloadBtn = root.findViewById(R.id.update_btn_download);
        downloadBtn.setTextColor(onPrimary);
        downloadBtn.setBackground(makeTactileButton(host, primary, inkBorder, primaryLip, 12));
        downloadBtn.setOnClickListener(v -> {
            dismissedTagThisSession = release.tagName;
            openDownloadUrl(host, release.downloadUrl);
            try {
                dialog.dismiss();
            } catch (Throwable ignored) {
                // Ignore if already dismissed
            }
        });

        TextView laterBtn = root.findViewById(R.id.update_btn_later);
        laterBtn.setTextColor(textMain);
        laterBtn.setBackground(makeTactileButton(host, secondaryBg, inkBorder, lipColor, 12));
        laterBtn.setOnClickListener(v -> {
            dismissedTagThisSession = release.tagName;
            try {
                dialog.dismiss();
            } catch (Throwable ignored) {
                // Ignore if already dismissed
            }
        });

        dialog.setOnCancelListener(d -> dismissedTagThisSession = release.tagName);
        dialog.setOnDismissListener(d -> {
            if (activeDialogRef.get() == d) {
                activeDialogRef = new WeakReference<>(null);
            }
        });

        return dialog;
    }

    private static Drawable makeRoundedBox(
        @NonNull AppCompatActivity host,
        int fillColor,
        int strokeColor,
        int radiusDp,
        int strokeDp
    ) {
        GradientDrawable gd = new GradientDrawable();
        gd.setShape(GradientDrawable.RECTANGLE);
        gd.setColor(fillColor);
        gd.setCornerRadius(dp(host, radiusDp));
        gd.setStroke(dp(host, strokeDp), strokeColor);
        return gd;
    }

    private static Drawable makeTactileBox(
        @NonNull AppCompatActivity host,
        int fillColor,
        int strokeColor,
        int lipColor,
        int radiusDp,
        int strokeDp,
        int lipDp
    ) {
        GradientDrawable back = new GradientDrawable();
        back.setShape(GradientDrawable.RECTANGLE);
        back.setColor(lipColor);
        back.setCornerRadius(dp(host, radiusDp));

        GradientDrawable front = new GradientDrawable();
        front.setShape(GradientDrawable.RECTANGLE);
        front.setColor(fillColor);
        front.setCornerRadius(dp(host, radiusDp));
        front.setStroke(dp(host, strokeDp), strokeColor);

        LayerDrawable layer = new LayerDrawable(new Drawable[]{back, front});
        layer.setLayerInset(1, 0, 0, 0, dp(host, lipDp));
        return layer;
    }

    private static Drawable makeTactileButton(
        @NonNull AppCompatActivity host,
        int fillColor,
        int strokeColor,
        int lipColor,
        int radiusDp
    ) {
        Drawable normal = makeTactileBox(host, fillColor, strokeColor, lipColor, radiusDp, 2, 4);

        GradientDrawable pressedBack = new GradientDrawable();
        pressedBack.setShape(GradientDrawable.RECTANGLE);
        pressedBack.setColor(lipColor);
        pressedBack.setCornerRadius(dp(host, radiusDp));

        GradientDrawable pressedFront = new GradientDrawable();
        pressedFront.setShape(GradientDrawable.RECTANGLE);
        pressedFront.setColor(fillColor);
        pressedFront.setCornerRadius(dp(host, radiusDp));
        pressedFront.setStroke(dp(host, 2), strokeColor);

        LayerDrawable pressed = new LayerDrawable(new Drawable[]{pressedBack, pressedFront});
        pressed.setLayerInset(1, 0, dp(host, 2), 0, dp(host, 2));

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_pressed}, pressed);
        states.addState(new int[]{}, normal);
        return states;
    }

    private static int dp(@NonNull AppCompatActivity host, int value) {
        float density = host.getResources().getDisplayMetrics().density;
        return Math.round(value * density);
    }

    private static void openDownloadUrl(@NonNull AppCompatActivity activity, @NonNull String url) {
        if (!UpdateVersionHelper.isTrustedHttpsGitHubUrl(url)) {
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            activity.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException ignored) {
            Toast.makeText(activity, R.string.update_open_error, Toast.LENGTH_SHORT).show();
        }
    }
}
