package com.ludotable.game;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure Java helpers for GitHub Release versionCode / semantic version comparison,
 * LudoX.apk asset selection, HTTPS URL validation, SHA-256 parsing, force-update
 * flag detection, and release-note formatting.
 * Free of Android framework dependencies so it can be unit-tested on any JVM.
 */
final class UpdateVersionHelper {

    static final String DEFAULT_NOTES =
        "Bug fixes, performance improvements, and gameplay polish.";

    static final String PREFERRED_APK_NAME = "LudoX.apk";

    private static final int MAX_NOTES_LENGTH = 2000;

    // Matches v?MAJOR(.MINOR(.PATCH)?) with optional -prerelease and +build metadata
    private static final Pattern SEMVER_PATTERN = Pattern.compile(
        "^[vV]?(\\d{1,9})(?:\\.(\\d{1,9})(?:\\.(\\d{1,9}))?)?(?:-([0-9A-Za-z.-]+))?(?:\\+([0-9A-Za-z.-]+))?$"
    );

    // Optional explicit versionCode metadata in release notes or title, e.g. "versionCode: 2" or "build 2"
    private static final Pattern VERSION_CODE_PATTERN = Pattern.compile(
        "(?i)(?:version[_\\s-]?code|vc)\\s*[:=]?\\s*(\\d{1,9})|\\(\\s*build\\s*[:#]?\\s*(\\d{1,9})\\s*\\)"
    );

    // Explicit opt-in flag only; updates are optional by default
    private static final Pattern FORCE_UPDATE_PATTERN = Pattern.compile(
        "(?i)\\[\\s*force[-_\\s]?update\\s*\\]"
    );

    static final class AssetCandidate {
        final String name;
        final String contentType;
        final String downloadUrl;
        final long sizeBytes;
        final String digest;

        AssetCandidate(String name, String contentType, String downloadUrl) {
            this(name, contentType, downloadUrl, -1L, "");
        }

        AssetCandidate(String name, String contentType, String downloadUrl, long sizeBytes, String digest) {
            this.name = name == null ? "" : name.trim();
            this.contentType = contentType == null ? "" : contentType.trim();
            this.downloadUrl = downloadUrl == null ? "" : downloadUrl.trim();
            this.sizeBytes = sizeBytes;
            this.digest = digest == null ? "" : digest.trim();
        }
    }

    static final class SelectedAsset {
        final String name;
        final String downloadUrl;
        final long sizeBytes;
        final String expectedSha256Hex; // lowercase 64-hex or null if absent

        SelectedAsset(String name, String downloadUrl, long sizeBytes, String expectedSha256Hex) {
            this.name = name;
            this.downloadUrl = downloadUrl;
            this.sizeBytes = sizeBytes;
            this.expectedSha256Hex = expectedSha256Hex;
        }
    }

    private UpdateVersionHelper() {}

    static long[] parseSemVer(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        Matcher m = SEMVER_PATTERN.matcher(trimmed);
        if (!m.matches()) return null;
        try {
            long major = Long.parseLong(m.group(1));
            long minor = m.group(2) != null ? Long.parseLong(m.group(2)) : 0L;
            long patch = m.group(3) != null ? Long.parseLong(m.group(3)) : 0L;
            if (major < 0 || minor < 0 || patch < 0) return null;
            return new long[]{major, minor, patch};
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    static boolean isPrereleaseTag(String raw) {
        if (raw == null) return false;
        Matcher m = SEMVER_PATTERN.matcher(raw.trim());
        return m.matches() && m.group(4) != null && !m.group(4).isEmpty();
    }

    static Integer compareVersions(String remoteTag, String installedVersion) {
        long[] remote = parseSemVer(remoteTag);
        long[] local = parseSemVer(installedVersion);
        if (remote == null || local == null) return null;
        for (int i = 0; i < 3; i++) {
            int cmp = Long.compare(remote[i], local[i]);
            if (cmp != 0) return cmp;
        }
        return 0;
    }

    static Long extractVersionCode(String releaseName, String releaseBody) {
        String[] sources = {releaseBody, releaseName};
        for (String src : sources) {
            if (src == null || src.isEmpty()) continue;
            Matcher m = VERSION_CODE_PATTERN.matcher(src);
            if (m.find()) {
                String g = m.group(1) != null ? m.group(1) : m.group(2);
                try {
                    long code = Long.parseLong(g);
                    if (code > 0) return code;
                } catch (NumberFormatException ignored) {
                    // Continue scanning
                }
            }
        }
        return null;
    }

    static boolean isForceUpdate(String releaseBody) {
        return releaseBody != null && FORCE_UPDATE_PATTERN.matcher(releaseBody).find();
    }

    static boolean isNewerStableRelease(
        String remoteTag,
        String installedVersion,
        boolean isDraft,
        boolean isPrerelease
    ) {
        if (isDraft || isPrerelease) return false;
        if (isPrereleaseTag(remoteTag)) return false;
        Integer cmp = compareVersions(remoteTag, installedVersion);
        return cmp != null && cmp > 0;
    }

    /**
     * Compares installed versionCode & versionName against the GitHub release.
     * - Ignores drafts, prereleases, and prerelease-suffixed tags.
     * - Uses numeric versionCode comparison when release explicitly specifies one
     *   (never allows downgrades).
     * - Falls back cleanly to semantic version comparison when no versionCode is embedded.
     */
    static boolean isUpdateAvailable(
        String remoteTag,
        String releaseName,
        String releaseBody,
        String installedVersionName,
        long installedVersionCode,
        boolean isDraft,
        boolean isPrerelease
    ) {
        if (isDraft || isPrerelease || isPrereleaseTag(remoteTag)) {
            return false;
        }
        Long remoteCode = extractVersionCode(releaseName, releaseBody);
        if (remoteCode != null && remoteCode > 0 && installedVersionCode > 0) {
            if (remoteCode < installedVersionCode) return false;
            if (remoteCode > installedVersionCode) return true;
            // Same versionCode: allow update only if semver is strictly newer
            Integer cmp = compareVersions(remoteTag, installedVersionName);
            return cmp != null && cmp > 0;
        }
        return isNewerStableRelease(remoteTag, installedVersionName, false, false);
    }

    static String formatVersionBadge(String version) {
        if (version == null) return "";
        String clean = version.trim();
        if (clean.isEmpty()) return "";
        if (clean.startsWith("v") || clean.startsWith("V")) {
            return "v" + clean.substring(1);
        }
        return "v" + clean;
    }

    static String formatPlainVersion(String version) {
        if (version == null) return "";
        String clean = version.trim();
        if (clean.isEmpty()) return "";
        if (clean.startsWith("v") || clean.startsWith("V")) {
            return clean.substring(1).trim();
        }
        return clean;
    }

    static boolean isSameVersion(String a, String b) {
        if (a == null || b == null) return false;
        String cleanA = a.trim();
        String cleanB = b.trim();
        if (cleanA.isEmpty() || cleanB.isEmpty()) return false;
        Integer cmp = compareVersions(cleanA, cleanB);
        if (cmp != null) {
            return cmp == 0;
        }
        return cleanA.equalsIgnoreCase(cleanB);
    }

    static boolean shouldPostNotification(
        String remoteTag,
        String notifiedTag,
        String skippedTag,
        boolean isManual,
        boolean forceUpdate,
        boolean notificationsAllowed
    ) {
        if (isManual || !notificationsAllowed) return false;
        if (remoteTag == null || remoteTag.trim().isEmpty()) return false;
        if (isSameVersion(notifiedTag, remoteTag)) return false;
        return forceUpdate || !isSameVersion(skippedTag, remoteTag);
    }

    static boolean shouldShowAutoPrompt(
        String remoteTag,
        String dismissedTag,
        long dismissedAtMs,
        String skippedTag,
        long nowMs,
        long cooldownMs,
        boolean forceUpdate,
        boolean sessionDismissedOrShown
    ) {
        if (remoteTag == null || remoteTag.trim().isEmpty()) return false;
        if (sessionDismissedOrShown) return false;
        if (forceUpdate) return true;
        if (isSameVersion(skippedTag, remoteTag)) return false;
        if (isSameVersion(dismissedTag, remoteTag)) {
            return !(dismissedAtMs > 0L && nowMs >= dismissedAtMs && (nowMs - dismissedAtMs) < cooldownMs);
        }
        return true;
    }

    static boolean shouldRunPeriodicCheck(long lastCheckedAtMs, long nowMs, long intervalMs) {
        if (lastCheckedAtMs <= 0L) return true;
        if (nowMs < lastCheckedAtMs) return true;
        return (nowMs - lastCheckedAtMs) >= intervalMs;
    }

    /**
     * Accepts only HTTPS URLs hosted on GitHub domains (github.com or *.githubusercontent.com).
     */
    static boolean isTrustedHttpsGitHubUrl(String rawUrl) {
        if (rawUrl == null) return false;
        String s = rawUrl.trim();
        if (!s.startsWith("https://")) return false;
        try {
            URI uri = URI.create(s);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            if (uri.getUserInfo() != null) return false;
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return false;
            String lower = host.toLowerCase(Locale.ROOT);
            return lower.equals("github.com")
                || lower.equals("www.github.com")
                || lower.endsWith(".github.com")
                || lower.endsWith(".githubusercontent.com");
        } catch (IllegalArgumentException ignored) {
            return false;
        }
    }

    static String parseSha256Digest(String digest) {
        if (digest == null) return null;
        String s = digest.trim().toLowerCase(Locale.ROOT);
        if (s.startsWith("sha256:")) {
            s = s.substring("sha256:".length()).trim();
        }
        return s.matches("^[0-9a-f]{64}$") ? s : null;
    }

    static SelectedAsset selectBestApkAsset(List<AssetCandidate> assets) {
        if (assets == null || assets.isEmpty()) return null;
        AssetCandidate best = null;
        int bestScore = Integer.MIN_VALUE;

        for (AssetCandidate asset : assets) {
            if (asset == null) continue;
            if (!isTrustedHttpsGitHubUrl(asset.downloadUrl)) continue;

            String lowerName = asset.name.toLowerCase(Locale.ROOT);
            String lowerUrl = asset.downloadUrl.toLowerCase(Locale.ROOT);
            String lowerType = asset.contentType.toLowerCase(Locale.ROOT);
            int qIdx = lowerUrl.indexOf('?');
            String pathOnly = qIdx >= 0 ? lowerUrl.substring(0, qIdx) : lowerUrl;

            boolean isApk = lowerName.endsWith(".apk")
                || pathOnly.endsWith(".apk")
                || lowerType.equals("application/vnd.android.package-archive");
            if (!isApk) continue;

            int score = 10;
            if (asset.name.equalsIgnoreCase(PREFERRED_APK_NAME)) score += 100;
            else if (lowerName.contains("ludox")) score += 5;
            if (lowerName.contains("release")) score += 4;
            if (lowerName.contains("universal")) score += 2;
            if (lowerName.contains("debug") || lowerName.contains("unsigned")) score -= 6;

            if (score > bestScore) {
                bestScore = score;
                best = asset;
            }
        }
        if (best == null) return null;
        return new SelectedAsset(
            best.name,
            best.downloadUrl,
            best.sizeBytes,
            parseSha256Digest(best.digest)
        );
    }

    static String selectBestApkUrl(List<AssetCandidate> assets) {
        SelectedAsset asset = selectBestApkAsset(assets);
        return asset != null ? asset.downloadUrl : null;
    }

    static String formatBytes(long bytes) {
        if (bytes <= 0) return "0 KB";
        if (bytes < 1024L * 1024L) {
            return String.format(Locale.US, "%d KB", Math.max(1L, Math.round(bytes / 1024.0)));
        }
        return String.format(Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0));
    }

    static String formatReleaseNotes(String rawBody) {
        if (rawBody == null) return DEFAULT_NOTES;
        String text = FORCE_UPDATE_PATTERN.matcher(rawBody).replaceAll("")
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .trim();
        if (text.isEmpty()) return DEFAULT_NOTES;

        String[] lines = text.split("\n");
        StringBuilder out = new StringBuilder();
        boolean lastWasBlank = false;

        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty()) {
                if (!lastWasBlank && out.length() > 0) {
                    out.append('\n');
                    lastWasBlank = true;
                }
                continue;
            }
            lastWasBlank = false;

            if (line.startsWith("#")) {
                line = line.replaceFirst("^#+\\s*", "");
            }
            if (line.startsWith("- ") || line.startsWith("* ")) {
                line = "\u2022 " + line.substring(2).trim();
            }
            line = line.replace("**", "").replace("`", "");

            if (out.length() > 0) {
                out.append('\n');
            }
            out.append(line);
            if (out.length() >= MAX_NOTES_LENGTH) {
                out.setLength(MAX_NOTES_LENGTH);
                out.append('\u2026');
                break;
            }
        }

        String result = out.toString().trim();
        return result.isEmpty() ? DEFAULT_NOTES : result;
    }
}
