package com.ludotable.game;

import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import androidx.lifecycle.Lifecycle;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Complete zero-dependency in-app auto-updater for LudoX Android.
 *
 * - Checks GitHub Releases API (https://api.github.com/repos/arunaksha73/LudoX/releases/latest)
 * - Compares versionCode (when specified) and semantic version (ignoring drafts/prereleases)
 * - Downloads LudoX.apk directly inside app cache with live progress & cancel support
 * - Verifies HTTPS GitHub redirects, ZIP/APK magic bytes, GitHub SHA-256 digest (when present),
 *   packageName, non-downgrade versionCode, and signing certificate match against installed app
 * - Handles Android 8.0+ "Install unknown apps" permission flow cleanly
 * - Launches the Android system package installer via FileProvider (never silently installs)
 * - Respects "Later" (24h suppression for that release tag + session dedup); manual check overrides
 */
public final class UpdateChecker {

    public static final String GITHUB_USER = "arunaksha73";
    public static final String GITHUB_REPO = "LudoX";

    private static final String API_URL =
        "https://api.github.com/repos/" + GITHUB_USER + "/" + GITHUB_REPO + "/releases/latest";
    private static final String RELEASES_FALLBACK_URL =
        "https://github.com/" + GITHUB_USER + "/" + GITHUB_REPO + "/releases/latest";

    private static final String PREFS_NAME = "ludo_table_prefs";
    private static final String PREF_DISMISSED_TAG = "update_dismissed_tag";
    private static final String PREF_DISMISSED_AT = "update_dismissed_at";
    private static final long LATER_COOLDOWN_MS = 24L * 60L * 60L * 1000L;

    private static final String UPDATE_DIR_NAME = "updates";
    private static final String UPDATE_FILE_NAME = "LudoX-update.apk";
    private static final String UPDATE_PART_NAME = "LudoX-update.apk.part";

    private static final int API_TIMEOUT_MS = 8_000;
    private static final int DL_CONNECT_TIMEOUT_MS = 15_000;
    private static final int DL_READ_TIMEOUT_MS = 30_000;
    private static final int MAX_RESPONSE_CHARS = 262_144;
    private static final int MAX_REDIRECTS = 5;
    private static final long MIN_APK_BYTES = 100_000L;
    private static final long MAX_APK_BYTES = 150L * 1024L * 1024L;
    private static final String USER_AGENT = "LudoX-Android-Updater/" + BuildConfig.VERSION_NAME;

    private static final AtomicBoolean checkInFlight = new AtomicBoolean(false);
    private static final AtomicBoolean downloadInFlight = new AtomicBoolean(false);
    private static final AtomicBoolean cancelDownload = new AtomicBoolean(false);
    private static volatile boolean sessionPromptCompleted = false;
    private static volatile boolean awaitingInstallPermission = false;
    private static volatile File pendingInstallFile = null;
    private static WeakReference<Dialog> activeDialogRef = new WeakReference<>(null);
    private static WeakReference<DialogUi> activeDialogUiRef = new WeakReference<>(null);

    static final class ReleaseInfo {
        final String tagName;
        final String displayNotes;
        final String downloadUrl;
        final String assetName;
        final long expectedSizeBytes;
        @Nullable final String expectedSha256Hex;
        final boolean hasDirectApk;
        final boolean forceUpdate;
        @Nullable final Long remoteVersionCode;

        ReleaseInfo(
            String tagName,
            String displayNotes,
            String downloadUrl,
            String assetName,
            long expectedSizeBytes,
            @Nullable String expectedSha256Hex,
            boolean hasDirectApk,
            boolean forceUpdate,
            @Nullable Long remoteVersionCode
        ) {
            this.tagName = tagName;
            this.displayNotes = displayNotes;
            this.downloadUrl = downloadUrl;
            this.assetName = assetName;
            this.expectedSizeBytes = expectedSizeBytes;
            this.expectedSha256Hex = expectedSha256Hex;
            this.hasDirectApk = hasDirectApk;
            this.forceUpdate = forceUpdate;
            this.remoteVersionCode = remoteVersionCode;
        }
    }

    private enum DialogPhase {
        PROMPT,
        DOWNLOADING,
        VERIFYING,
        READY_TO_INSTALL,
        NEEDS_PERMISSION,
        ERROR
    }

    private static final class DialogUi {
        final AppCompatActivity host;
        final Dialog dialog;
        final ReleaseInfo release;
        final View progressContainer;
        final ProgressBar progressBar;
        final TextView progressStatus;
        final TextView progressPct;
        final TextView progressBytes;
        final TextView errorBox;
        final TextView primaryBtn;
        final TextView secondaryBtn;
        DialogPhase phase = DialogPhase.PROMPT;
        File verifiedApkFile = null;

        DialogUi(
            AppCompatActivity host,
            Dialog dialog,
            ReleaseInfo release,
            View progressContainer,
            ProgressBar progressBar,
            TextView progressStatus,
            TextView progressPct,
            TextView progressBytes,
            TextView errorBox,
            TextView primaryBtn,
            TextView secondaryBtn
        ) {
            this.host = host;
            this.dialog = dialog;
            this.release = release;
            this.progressContainer = progressContainer;
            this.progressBar = progressBar;
            this.progressStatus = progressStatus;
            this.progressPct = progressPct;
            this.progressBytes = progressBytes;
            this.errorBox = errorBox;
            this.primaryBtn = primaryBtn;
            this.secondaryBtn = secondaryBtn;
        }
    }

    private UpdateChecker() {}

    /**
     * Automatic launch check. Silent when offline/up-to-date/error and respects "Later" cooldown.
     */
    public static void checkForUpdate(@NonNull AppCompatActivity activity) {
        if (sessionPromptCompleted) return;
        runUpdateCheck(activity, false);
    }

    /**
     * Manual user-triggered check (from About modal). Ignores "Later" cooldown and reports status.
     */
    public static void checkForUpdateManual(@NonNull AppCompatActivity activity) {
        activity.runOnUiThread(() ->
            Toast.makeText(activity, R.string.update_checking_toast, Toast.LENGTH_SHORT).show()
        );
        runUpdateCheck(activity, true);
    }

    /**
     * Called from MainActivity.onResume() so returning from "Install unknown apps" settings
     * automatically resumes launching the verified system package installer.
     */
    public static void onResume(@NonNull AppCompatActivity activity) {
        if (!awaitingInstallPermission) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !activity.getPackageManager().canRequestPackageInstalls()) {
            return;
        }
        File apk = pendingInstallFile;
        awaitingInstallPermission = false;
        if (apk != null && apk.isFile()) {
            DialogUi ui = activeDialogUiRef.get();
            if (ui != null && ui.dialog.isShowing()) {
                setDialogPhase(ui, DialogPhase.READY_TO_INSTALL, null);
            }
            launchSystemInstaller(activity, apk);
        }
    }

    /**
     * Dismisses any showing update dialog and cancels an in-flight download on Activity destroy.
     */
    public static void dismissActiveDialog() {
        cancelDownload.set(true);
        Dialog existing = activeDialogRef.get();
        activeDialogRef = new WeakReference<>(null);
        activeDialogUiRef = new WeakReference<>(null);
        if (existing != null) {
            try {
                if (existing.isShowing()) {
                    existing.dismiss();
                }
            } catch (Throwable ignored) {}
        }
    }

    private static void runUpdateCheck(@NonNull AppCompatActivity activity, boolean isManual) {
        final String currentVersion = BuildConfig.VERSION_NAME;
        final long currentVersionCode = BuildConfig.VERSION_CODE;
        if (!checkInFlight.compareAndSet(false, true)) {
            return;
        }

        final WeakReference<AppCompatActivity> activityRef = new WeakReference<>(activity);

        Thread thread = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(API_URL);
                if (!"https".equalsIgnoreCase(url.getProtocol())) {
                    if (isManual) notifyManualToast(activityRef, R.string.update_check_failed_toast, null);
                    return;
                }
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(API_TIMEOUT_MS);
                conn.setReadTimeout(API_TIMEOUT_MS);
                conn.setInstanceFollowRedirects(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
                conn.setRequestProperty("User-Agent", USER_AGENT);

                if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
                    if (isManual) notifyManualToast(activityRef, R.string.update_check_failed_toast, null);
                    return;
                }

                String rawJson = readBoundedBody(conn);
                if (rawJson == null || rawJson.isEmpty()) {
                    if (isManual) notifyManualToast(activityRef, R.string.update_check_failed_toast, null);
                    return;
                }

                final ReleaseInfo release = parseReleaseJson(rawJson, currentVersion, currentVersionCode);
                if (release == null) {
                    if (isManual) {
                        notifyManualToast(
                            activityRef,
                            R.string.update_up_to_date_toast,
                            UpdateVersionHelper.formatVersionBadge(currentVersion)
                        );
                    }
                    return;
                }

                AppCompatActivity host = activityRef.get();
                if (!isHostUsable(host)) return;

                if (!isManual && !release.forceUpdate && isDismissedRecently(host, release.tagName)) {
                    return;
                }

                host.runOnUiThread(() -> showUpdateDialogIfSafe(host, release, currentVersion, currentVersionCode, isManual));
            } catch (Throwable ignored) {
                if (isManual) notifyManualToast(activityRef, R.string.update_check_failed_toast, null);
            } finally {
                if (conn != null) conn.disconnect();
                checkInFlight.set(false);
            }
        }, "LudoXUpdateChecker");
        thread.setDaemon(true);
        thread.start();
    }

    private static void notifyManualToast(WeakReference<AppCompatActivity> ref, int resId, @Nullable String arg) {
        AppCompatActivity host = ref.get();
        if (host == null || host.isFinishing() || host.isDestroyed()) return;
        host.runOnUiThread(() -> {
            if (host.isFinishing() || host.isDestroyed()) return;
            String msg = arg != null ? host.getString(resId, arg) : host.getString(resId);
            Toast.makeText(host, msg, Toast.LENGTH_SHORT).show();
        });
    }

    private static boolean isDismissedRecently(@NonNull Context context, @NonNull String tagName) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String savedTag = prefs.getString(PREF_DISMISSED_TAG, "");
        long savedAt = prefs.getLong(PREF_DISMISSED_AT, 0L);
        if (!tagName.equalsIgnoreCase(savedTag)) return false;
        return (System.currentTimeMillis() - savedAt) < LATER_COOLDOWN_MS;
    }

    private static void rememberDismissedTag(@NonNull Context context, @NonNull String tagName) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(PREF_DISMISSED_TAG, tagName)
            .putLong(PREF_DISMISSED_AT, System.currentTimeMillis())
            .apply();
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
                if (sb.length() + read > MAX_RESPONSE_CHARS) return null;
                sb.append(buf, 0, read);
            }
            return sb.toString();
        } catch (Throwable ignored) {
            return null;
        }
    }

    @Nullable
    static ReleaseInfo parseReleaseJson(@NonNull String rawJson, @NonNull String installedVersion, long installedVersionCode) {
        try {
            JSONObject json = new JSONObject(rawJson);
            boolean isDraft = json.optBoolean("draft", false);
            boolean isPrerelease = json.optBoolean("prerelease", false);
            String tagName = json.optString("tag_name", "").trim();
            String releaseName = json.optString("name", "").trim();
            String rawBody = json.optString("body", "");

            if (!UpdateVersionHelper.isUpdateAvailable(
                tagName,
                releaseName,
                rawBody,
                installedVersion,
                installedVersionCode,
                isDraft,
                isPrerelease
            )) {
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
                        asset.optString("browser_download_url", ""),
                        asset.optLong("size", -1L),
                        asset.optString("digest", "")
                    ));
                }
            }

            UpdateVersionHelper.SelectedAsset selected = UpdateVersionHelper.selectBestApkAsset(candidates);
            boolean hasDirectApk = selected != null;
            String downloadUrl;
            String assetName;
            long sizeBytes;
            String sha256;
            if (selected != null) {
                downloadUrl = selected.downloadUrl;
                assetName = selected.name;
                sizeBytes = selected.sizeBytes;
                sha256 = selected.expectedSha256Hex;
            } else {
                String htmlUrl = json.optString("html_url", "").trim();
                downloadUrl = UpdateVersionHelper.isTrustedHttpsGitHubUrl(htmlUrl)
                    ? htmlUrl
                    : RELEASES_FALLBACK_URL;
                assetName = UpdateVersionHelper.PREFERRED_APK_NAME;
                sizeBytes = -1L;
                sha256 = null;
            }

            String notes = UpdateVersionHelper.formatReleaseNotes(rawBody);
            boolean forceUpdate = UpdateVersionHelper.isForceUpdate(rawBody);
            Long remoteCode = UpdateVersionHelper.extractVersionCode(releaseName, rawBody);
            return new ReleaseInfo(tagName, notes, downloadUrl, assetName, sizeBytes, sha256, hasDirectApk, forceUpdate, remoteCode);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static boolean isHostUsable(@Nullable AppCompatActivity host) {
        return host != null
            && !host.isFinishing()
            && !host.isDestroyed()
            && host.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED);
    }

    private static void showUpdateDialogIfSafe(
        @NonNull AppCompatActivity host,
        @NonNull ReleaseInfo release,
        @NonNull String currentVersion,
        long currentVersionCode,
        boolean isManual
    ) {
        if ((!isManual && sessionPromptCompleted) || !isHostUsable(host)) {
            return;
        }
        Dialog existing = activeDialogRef.get();
        if (existing != null && existing.isShowing()) {
            return;
        }

        try {
            boolean isDark = (host instanceof MainActivity mainActivity) && mainActivity.isDarkTheme();
            DialogUi ui = buildStyledDialog(host, release, currentVersion, currentVersionCode, isDark);
            activeDialogRef = new WeakReference<>(ui.dialog);
            activeDialogUiRef = new WeakReference<>(ui);
            sessionPromptCompleted = true;
            ui.dialog.show();

            Window window = ui.dialog.getWindow();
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
    private static DialogUi buildStyledDialog(
        @NonNull AppCompatActivity host,
        @NonNull ReleaseInfo release,
        @NonNull String currentVersion,
        long currentVersionCode,
        boolean isDark
    ) {
        Dialog dialog = new Dialog(host);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        View root = LayoutInflater.from(host).inflate(R.layout.dialog_update_available, null, false);
        dialog.setContentView(root);
        dialog.setCancelable(!release.forceUpdate);
        dialog.setCanceledOnTouchOutside(!release.forceUpdate);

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
        int errorBg = Color.parseColor(isDark ? "#3B1E1F" : "#FDECEC");
        int errorText = Color.parseColor(isDark ? "#FFB4AB" : "#BA1A1A");
        int errorBorder = Color.parseColor(isDark ? "#93000A" : "#D9383A");

        root.setBackground(makeTactileBox(host, cardBg, inkBorder, lipColor, 20, 2, 5));

        View iconFrame = root.findViewById(R.id.update_icon_frame);
        iconFrame.setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 14, 2));

        TextView eyebrow = root.findViewById(R.id.update_eyebrow);
        eyebrow.setBackground(makeRoundedBox(host, eyebrowBg, eyebrowBorder, 99, 1));
        eyebrow.setTextColor(eyebrowText);
        if (release.forceUpdate) {
            eyebrow.setText("REQUIRED UPDATE");
        }

        ((TextView) root.findViewById(R.id.update_title)).setTextColor(textMain);
        ((TextView) root.findViewById(R.id.update_subtitle)).setTextColor(textMuted);

        root.findViewById(R.id.update_version_row).setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 12, 2));
        ((TextView) root.findViewById(R.id.update_current_label)).setTextColor(textMuted);
        TextView currentVerView = root.findViewById(R.id.update_current_version);
        currentVerView.setTextColor(textMain);
        currentVerView.setText(UpdateVersionHelper.formatVersionBadge(currentVersion) + " (" + currentVersionCode + ")");

        ((TextView) root.findViewById(R.id.update_arrow)).setTextColor(primary);
        ((TextView) root.findViewById(R.id.update_latest_label)).setTextColor(textMuted);
        TextView latestVerView = root.findViewById(R.id.update_latest_version);
        latestVerView.setBackground(makeRoundedBox(host, latestPillBg, primary, 8, 1));
        latestVerView.setTextColor(primary);
        String latestLabel = UpdateVersionHelper.formatVersionBadge(release.tagName);
        if (release.remoteVersionCode != null && release.remoteVersionCode > 0) {
            latestLabel += " (" + release.remoteVersionCode + ")";
        }
        latestVerView.setText(latestLabel);

        ((TextView) root.findViewById(R.id.update_notes_heading)).setTextColor(textMuted);
        ScrollView notesScroll = root.findViewById(R.id.update_notes_scroll);
        notesScroll.setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 12, 1));
        TextView notesBody = root.findViewById(R.id.update_notes_body);
        notesBody.setTextColor(textMain);
        notesBody.setText(release.displayNotes);

        notesScroll.post(() -> {
            int maxHeight = dp(host, 165);
            if (notesScroll.getHeight() > maxHeight) {
                ViewGroup.LayoutParams lp = notesScroll.getLayoutParams();
                lp.height = maxHeight;
                notesScroll.setLayoutParams(lp);
            }
        });

        View progressContainer = root.findViewById(R.id.update_progress_container);
        progressContainer.setBackground(makeRoundedBox(host, surfaceLow, inkBorder, 12, 1));
        ProgressBar progressBar = root.findViewById(R.id.update_progress_bar);
        progressBar.setProgressTintList(ColorStateList.valueOf(primary));
        progressBar.setProgressBackgroundTintList(ColorStateList.valueOf(secondaryBg));
        TextView progressStatus = root.findViewById(R.id.update_progress_status);
        progressStatus.setTextColor(textMain);
        TextView progressPct = root.findViewById(R.id.update_progress_pct);
        progressPct.setTextColor(primary);
        TextView progressBytes = root.findViewById(R.id.update_progress_bytes);
        progressBytes.setTextColor(textMuted);

        TextView errorBox = root.findViewById(R.id.update_error_box);
        errorBox.setBackground(makeRoundedBox(host, errorBg, errorBorder, 10, 1));
        errorBox.setTextColor(errorText);

        TextView securityNote = root.findViewById(R.id.update_security_note);
        securityNote.setTextColor(textMuted);
        if (release.hasDirectApk) {
            String sizePart = release.expectedSizeBytes > 0
                ? " (" + UpdateVersionHelper.formatBytes(release.expectedSizeBytes) + ")"
                : "";
            securityNote.setText("Downloads " + release.assetName + sizePart + " · verified before install");
        } else {
            securityNote.setText("No APK asset attached — opens GitHub Releases page");
        }

        TextView primaryBtn = root.findViewById(R.id.update_btn_download);
        primaryBtn.setTextColor(onPrimary);
        primaryBtn.setBackground(makeTactileButton(host, primary, inkBorder, primaryLip, 12));

        TextView secondaryBtn = root.findViewById(R.id.update_btn_later);
        secondaryBtn.setTextColor(textMain);
        secondaryBtn.setBackground(makeTactileButton(host, secondaryBg, inkBorder, lipColor, 12));

        DialogUi ui = new DialogUi(
            host, dialog, release, progressContainer, progressBar,
            progressStatus, progressPct, progressBytes, errorBox, primaryBtn, secondaryBtn
        );

        setDialogPhase(ui, DialogPhase.PROMPT, null);

        primaryBtn.setOnClickListener(v -> {
            if (ui.phase == DialogPhase.DOWNLOADING || ui.phase == DialogPhase.VERIFYING) {
                return;
            }
            if (!release.hasDirectApk) {
                openReleasePage(host, release.downloadUrl);
                if (!release.forceUpdate) dismissSafely(dialog);
                return;
            }
            if (ui.phase == DialogPhase.READY_TO_INSTALL && ui.verifiedApkFile != null && ui.verifiedApkFile.isFile()) {
                attemptInstall(ui, ui.verifiedApkFile);
                return;
            }
            if (ui.phase == DialogPhase.NEEDS_PERMISSION && ui.verifiedApkFile != null && ui.verifiedApkFile.isFile()) {
                openUnknownAppSourcesSettings(host, ui.verifiedApkFile);
                return;
            }
            startApkDownload(ui);
        });

        secondaryBtn.setOnClickListener(v -> {
            if (ui.phase == DialogPhase.DOWNLOADING) {
                cancelDownload.set(true);
                return;
            }
            if (release.forceUpdate) return;
            rememberDismissedTag(host, release.tagName);
            dismissSafely(dialog);
        });

        dialog.setOnCancelListener(d -> {
            if (ui.phase == DialogPhase.DOWNLOADING) {
                cancelDownload.set(true);
            } else if (!release.forceUpdate) {
                rememberDismissedTag(host, release.tagName);
            }
        });
        dialog.setOnDismissListener(d -> {
            if (activeDialogRef.get() == d) {
                activeDialogRef = new WeakReference<>(null);
                activeDialogUiRef = new WeakReference<>(null);
            }
        });

        return ui;
    }

    private static void setDialogPhase(@NonNull DialogUi ui, @NonNull DialogPhase phase, @Nullable String message) {
        ui.phase = phase;
        switch (phase) {
            case PROMPT -> {
                ui.progressContainer.setVisibility(View.GONE);
                ui.errorBox.setVisibility(View.GONE);
                ui.primaryBtn.setEnabled(true);
                ui.primaryBtn.setAlpha(1f);
                ui.primaryBtn.setText(ui.release.hasDirectApk ? R.string.update_now_btn : R.string.update_open_page_btn);
                ui.secondaryBtn.setVisibility(ui.release.forceUpdate ? View.GONE : View.VISIBLE);
                ui.secondaryBtn.setEnabled(true);
                ui.secondaryBtn.setText(R.string.update_later_btn);
                ui.dialog.setCancelable(!ui.release.forceUpdate);
                ui.dialog.setCanceledOnTouchOutside(!ui.release.forceUpdate);
            }
            case DOWNLOADING -> {
                ui.progressContainer.setVisibility(View.VISIBLE);
                ui.errorBox.setVisibility(View.GONE);
                ui.progressBar.setIndeterminate(true);
                ui.progressStatus.setText(R.string.update_preparing_download);
                ui.progressPct.setText("");
                ui.progressBytes.setText("");
                ui.primaryBtn.setEnabled(false);
                ui.primaryBtn.setAlpha(0.65f);
                ui.primaryBtn.setText(R.string.update_downloading_btn);
                ui.secondaryBtn.setVisibility(View.VISIBLE);
                ui.secondaryBtn.setEnabled(true);
                ui.secondaryBtn.setText(R.string.update_cancel_btn);
                ui.dialog.setCancelable(false);
                ui.dialog.setCanceledOnTouchOutside(false);
            }
            case VERIFYING -> {
                ui.progressContainer.setVisibility(View.VISIBLE);
                ui.errorBox.setVisibility(View.GONE);
                ui.progressBar.setIndeterminate(true);
                ui.progressStatus.setText("Verifying APK integrity & signature…");
                ui.progressPct.setText("100%");
                ui.primaryBtn.setEnabled(false);
                ui.primaryBtn.setAlpha(0.65f);
                ui.primaryBtn.setText(R.string.update_verifying_btn);
                ui.secondaryBtn.setEnabled(false);
            }
            case READY_TO_INSTALL -> {
                ui.progressContainer.setVisibility(View.VISIBLE);
                ui.errorBox.setVisibility(View.GONE);
                ui.progressBar.setIndeterminate(false);
                ui.progressBar.setProgress(100);
                ui.progressStatus.setText("Verified & ready to install");
                ui.progressPct.setText("100%");
                ui.primaryBtn.setEnabled(true);
                ui.primaryBtn.setAlpha(1f);
                ui.primaryBtn.setText(R.string.update_install_btn);
                ui.secondaryBtn.setVisibility(ui.release.forceUpdate ? View.GONE : View.VISIBLE);
                ui.secondaryBtn.setEnabled(true);
                ui.secondaryBtn.setText(R.string.update_later_btn);
                ui.dialog.setCancelable(!ui.release.forceUpdate);
                ui.dialog.setCanceledOnTouchOutside(!ui.release.forceUpdate);
            }
            case NEEDS_PERMISSION -> {
                ui.progressContainer.setVisibility(View.VISIBLE);
                ui.progressBar.setIndeterminate(false);
                ui.progressBar.setProgress(100);
                ui.progressStatus.setText("Permission needed to install update");
                ui.progressPct.setText("100%");
                ui.errorBox.setVisibility(View.VISIBLE);
                ui.errorBox.setText(message != null ? message : ui.host.getString(R.string.update_allow_sources_hint));
                ui.primaryBtn.setEnabled(true);
                ui.primaryBtn.setAlpha(1f);
                ui.primaryBtn.setText(R.string.update_allow_install_btn);
                ui.secondaryBtn.setVisibility(ui.release.forceUpdate ? View.GONE : View.VISIBLE);
                ui.secondaryBtn.setEnabled(true);
                ui.secondaryBtn.setText(R.string.update_later_btn);
                ui.dialog.setCancelable(!ui.release.forceUpdate);
                ui.dialog.setCanceledOnTouchOutside(!ui.release.forceUpdate);
            }
            case ERROR -> {
                ui.progressContainer.setVisibility(View.GONE);
                ui.errorBox.setVisibility(View.VISIBLE);
                ui.errorBox.setText(message != null ? message : "Download failed. Please check your connection and try again.");
                ui.primaryBtn.setEnabled(true);
                ui.primaryBtn.setAlpha(1f);
                ui.primaryBtn.setText(R.string.update_retry_btn);
                ui.secondaryBtn.setVisibility(ui.release.forceUpdate ? View.GONE : View.VISIBLE);
                ui.secondaryBtn.setEnabled(true);
                ui.secondaryBtn.setText(R.string.update_later_btn);
                ui.dialog.setCancelable(!ui.release.forceUpdate);
                ui.dialog.setCanceledOnTouchOutside(!ui.release.forceUpdate);
            }
        }
    }

    private static void startApkDownload(@NonNull DialogUi ui) {
        if (!downloadInFlight.compareAndSet(false, true)) return;
        cancelDownload.set(false);
        setDialogPhase(ui, DialogPhase.DOWNLOADING, null);

        final AppCompatActivity host = ui.host;
        final ReleaseInfo release = ui.release;

        Thread dlThread = new Thread(() -> {
            HttpURLConnection conn = null;
            File updateDir = new File(host.getCacheDir(), UPDATE_DIR_NAME);
            File partFile = new File(updateDir, UPDATE_PART_NAME);
            File finalFile = new File(updateDir, UPDATE_FILE_NAME);
            try {
                if (!updateDir.exists() && !updateDir.mkdirs()) {
                    throw new IllegalStateException("Could not create update cache folder.");
                }
                safeDelete(partFile);
                safeDelete(finalFile);

                conn = openVerifiedHttpsConnection(release.downloadUrl);
                long contentLen = conn.getContentLengthLong();
                long totalExpected = contentLen > 0 ? contentLen : release.expectedSizeBytes;
                if (totalExpected > MAX_APK_BYTES) {
                    throw new IllegalStateException("Update file size exceeds safety limit.");
                }

                MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                long downloaded = 0L;
                long lastUiUpdate = 0L;
                byte[] buffer = new byte[16 * 1024];

                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream());
                    BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(partFile))
                ) {
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (cancelDownload.get()) {
                            safeDelete(partFile);
                            host.runOnUiThread(() -> {
                                if (ui.dialog.isShowing()) setDialogPhase(ui, DialogPhase.PROMPT, null);
                            });
                            return;
                        }
                        downloaded += read;
                        if (downloaded > MAX_APK_BYTES) {
                            throw new IllegalStateException("Download exceeded maximum allowed APK size.");
                        }
                        out.write(buffer, 0, read);
                        sha256.update(buffer, 0, read);

                        long now = SystemClock.uptimeMillis();
                        if (now - lastUiUpdate >= 80L) {
                            lastUiUpdate = now;
                            final long dNow = downloaded;
                            final long tNow = totalExpected;
                            host.runOnUiThread(() -> updateProgressUi(ui, dNow, tNow));
                        }
                    }
                    out.flush();
                }

                if (contentLen > 0 && downloaded != contentLen) {
                    throw new IllegalStateException("Download was incomplete. Please retry.");
                }
                if (downloaded < MIN_APK_BYTES) {
                    throw new IllegalStateException("Downloaded file is not a valid APK package.");
                }

                final long finalDownloaded = downloaded;
                host.runOnUiThread(() -> {
                    updateProgressUi(ui, finalDownloaded, finalDownloaded);
                    if (ui.dialog.isShowing()) setDialogPhase(ui, DialogPhase.VERIFYING, null);
                });

                String computedSha256 = bytesToHex(sha256.digest());
                String verifyError = verifyDownloadedApk(host, partFile, computedSha256, release.expectedSha256Hex);
                if (verifyError != null) {
                    safeDelete(partFile);
                    final String err = verifyError;
                    host.runOnUiThread(() -> {
                        if (ui.dialog.isShowing()) setDialogPhase(ui, DialogPhase.ERROR, err);
                    });
                    return;
                }

                if (!partFile.renameTo(finalFile)) {
                    throw new IllegalStateException("Could not finalize verified APK file.");
                }

                ui.verifiedApkFile = finalFile;
                pendingInstallFile = finalFile;

                host.runOnUiThread(() -> {
                    if (!isHostUsable(host)) return;
                    if (ui.dialog.isShowing()) setDialogPhase(ui, DialogPhase.READY_TO_INSTALL, null);
                    attemptInstall(ui, finalFile);
                });
            } catch (Throwable t) {
                safeDelete(partFile);
                String msg = t.getMessage() != null && !t.getMessage().trim().isEmpty()
                    ? t.getMessage().trim()
                    : "Download failed. Check your internet connection and retry.";
                final String finalMsg = msg;
                host.runOnUiThread(() -> {
                    if (ui.dialog.isShowing()) setDialogPhase(ui, DialogPhase.ERROR, finalMsg);
                });
            } finally {
                if (conn != null) conn.disconnect();
                downloadInFlight.set(false);
            }
        }, "LudoXUpdateDownloader");
        dlThread.setDaemon(true);
        dlThread.start();
    }

    /**
     * Follows redirects manually up to MAX_REDIRECTS while enforcing HTTPS + trusted GitHub hosts on every hop.
     */
    @NonNull
    private static HttpURLConnection openVerifiedHttpsConnection(@NonNull String startUrl) throws Exception {
        String currentUrl = startUrl;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!UpdateVersionHelper.isTrustedHttpsGitHubUrl(currentUrl)) {
                throw new SecurityException("Blocked untrusted download URL.");
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(DL_CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(DL_READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/octet-stream");
            conn.setRequestProperty("User-Agent", USER_AGENT);

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_OK) {
                return conn;
            }
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IllegalStateException("Invalid redirect from GitHub Releases.");
                }
                currentUrl = new URL(new URL(currentUrl), location.trim()).toString();
                continue;
            }
            conn.disconnect();
            throw new IllegalStateException("Download failed (HTTP " + code + ").");
        }
        throw new IllegalStateException("Too many redirects while downloading update.");
    }

    private static void updateProgressUi(@NonNull DialogUi ui, long downloaded, long total) {
        if (!ui.dialog.isShowing()) return;
        ui.progressStatus.setText("Downloading " + ui.release.assetName + "…");
        if (total > 0) {
            int pct = (int) Math.max(0, Math.min(100, (downloaded * 100L) / total));
            ui.progressBar.setIndeterminate(false);
            ui.progressBar.setProgress(pct);
            ui.progressPct.setText(pct + "%");
            ui.progressBytes.setText(
                UpdateVersionHelper.formatBytes(downloaded) + " / " + UpdateVersionHelper.formatBytes(total)
            );
        } else {
            ui.progressBar.setIndeterminate(true);
            ui.progressPct.setText("");
            ui.progressBytes.setText(UpdateVersionHelper.formatBytes(downloaded));
        }
    }

    /**
     * Multi-layer verification before handing the APK to Android's package installer.
     * Returns null when valid, or a user-facing error message when rejected.
     */
    @Nullable
    private static String verifyDownloadedApk(
        @NonNull AppCompatActivity host,
        @NonNull File apkFile,
        @NonNull String computedSha256Hex,
        @Nullable String expectedSha256Hex
    ) {
        // 1. ZIP/APK magic header check (PK\x03\x04)
        try (FileInputStream fis = new FileInputStream(apkFile)) {
            byte[] magic = new byte[4];
            if (fis.read(magic) != 4
                || magic[0] != 0x50 || magic[1] != 0x4B || magic[2] != 0x03 || magic[3] != 0x04) {
                return "Invalid APK file (corrupted download).";
            }
        } catch (Throwable ignored) {
            return "Could not read downloaded APK file.";
        }

        // 2. GitHub release asset SHA-256 digest match (when provided by GitHub API)
        if (expectedSha256Hex != null && !expectedSha256Hex.equalsIgnoreCase(computedSha256Hex)) {
            return "APK integrity check failed (SHA-256 mismatch). Please retry.";
        }

        // 3. Android package archive validation (packageName + versionCode non-downgrade)
        PackageManager pm = host.getPackageManager();
        String path = apkFile.getAbsolutePath();
        PackageInfo archiveInfo;
        PackageInfo installedInfo;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                PackageManager.PackageInfoFlags flags =
                    PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES);
                archiveInfo = pm.getPackageArchiveInfo(path, flags);
                installedInfo = pm.getPackageInfo(host.getPackageName(), flags);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                int flags = PackageManager.GET_SIGNING_CERTIFICATES;
                archiveInfo = pm.getPackageArchiveInfo(path, flags);
                installedInfo = pm.getPackageInfo(host.getPackageName(), flags);
            } else {
                //noinspection deprecation
                int flags = PackageManager.GET_SIGNATURES;
                archiveInfo = pm.getPackageArchiveInfo(path, flags);
                installedInfo = pm.getPackageInfo(host.getPackageName(), flags);
            }
        } catch (Throwable ignored) {
            return "Failed to inspect downloaded APK package.";
        }

        if (archiveInfo == null || archiveInfo.packageName == null) {
            return "Downloaded file is not a valid Android APK.";
        }
        if (!host.getPackageName().equals(archiveInfo.packageName)) {
            return "Update rejected: package ID does not match LudoX.";
        }

        long archiveVersionCode = getVersionCode(archiveInfo);
        long installedVersionCode = getVersionCode(installedInfo);
        if (archiveVersionCode < installedVersionCode) {
            return "Update rejected: downloaded version is older than the installed app.";
        }

        // 4. Signing certificate verification (ensures in-place upgrade preserves user data)
        Set<String> archiveCerts = extractCertSha256Set(archiveInfo);
        Set<String> installedCerts = extractCertSha256Set(installedInfo);
        if (archiveCerts.isEmpty()) {
            return "Update rejected: downloaded APK is unsigned.";
        }
        if (!installedCerts.isEmpty()) {
            boolean matchFound = false;
            for (String c : archiveCerts) {
                if (installedCerts.contains(c)) {
                    matchFound = true;
                    break;
                }
            }
            if (!matchFound) {
                return "Update rejected: APK signing certificate does not match this installation.";
            }
        }

        return null;
    }

    private static long getVersionCode(@NonNull PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        //noinspection deprecation
        return info.versionCode;
    }

    @NonNull
    private static Set<String> extractCertSha256Set(@NonNull PackageInfo info) {
        Set<String> out = new HashSet<>();
        try {
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                SigningInfo signingInfo = info.signingInfo;
                if (signingInfo != null) {
                    sigs = signingInfo.hasMultipleSigners()
                        ? signingInfo.getApkContentsSigners()
                        : signingInfo.getSigningCertificateHistory();
                }
            } else {
                //noinspection deprecation
                sigs = info.signatures;
            }
            if (sigs == null) return out;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature sig : sigs) {
                if (sig == null) continue;
                out.add(bytesToHex(md.digest(sig.toByteArray())));
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private static void attemptInstall(@NonNull DialogUi ui, @NonNull File apkFile) {
        AppCompatActivity host = ui.host;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !host.getPackageManager().canRequestPackageInstalls()) {
            awaitingInstallPermission = true;
            pendingInstallFile = apkFile;
            setDialogPhase(ui, DialogPhase.NEEDS_PERMISSION, host.getString(R.string.update_allow_sources_hint));
            return;
        }
        awaitingInstallPermission = false;
        launchSystemInstaller(host, apkFile);
    }

    private static void openUnknownAppSourcesSettings(@NonNull AppCompatActivity host, @NonNull File apkFile) {
        awaitingInstallPermission = true;
        pendingInstallFile = apkFile;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + host.getPackageName())
                );
                host.startActivity(intent);
            } catch (Throwable ignored) {
                Toast.makeText(host, R.string.update_allow_sources_hint, Toast.LENGTH_LONG).show();
            }
        } else {
            launchSystemInstaller(host, apkFile);
        }
    }

    private static void launchSystemInstaller(@NonNull AppCompatActivity host, @NonNull File apkFile) {
        try {
            Uri apkUri = FileProvider.getUriForFile(
                host,
                host.getPackageName() + ".fileprovider",
                apkFile
            );
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            host.startActivity(intent);
        } catch (Throwable ignored) {
            Toast.makeText(host, R.string.update_installer_error, Toast.LENGTH_LONG).show();
        }
    }

    private static void openReleasePage(@NonNull AppCompatActivity host, @NonNull String url) {
        if (!UpdateVersionHelper.isTrustedHttpsGitHubUrl(url)) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            host.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException ignored) {
            Toast.makeText(host, R.string.update_open_error, Toast.LENGTH_SHORT).show();
        }
    }

    private static void dismissSafely(@NonNull Dialog dialog) {
        try {
            if (dialog.isShowing()) dialog.dismiss();
        } catch (Throwable ignored) {}
    }

    private static void safeDelete(@Nullable File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private static String bytesToHex(byte[] bytes) {
        char[] hex = new char[bytes.length * 2];
        final char[] digits = "0123456789abcdef".toCharArray();
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            hex[i * 2] = digits[v >>> 4];
            hex[i * 2 + 1] = digits[v & 0x0F];
        }
        return new String(hex);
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
}
