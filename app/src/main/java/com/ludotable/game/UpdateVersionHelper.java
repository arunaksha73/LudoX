package com.ludotable.game;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure Java helpers for GitHub Release semantic version comparison,
 * asset selection, HTTPS URL validation, and release-note formatting.
 * Kept free of Android framework dependencies so it can be unit-tested on any JVM.
 */
final class UpdateVersionHelper {

    static final String DEFAULT_NOTES =
        "Bug fixes, performance improvements, and gameplay polish.";

    private static final int MAX_NOTES_LENGTH = 2000;

    // Matches v?MAJOR(.MINOR(.PATCH)?) with optional -prerelease and +build metadata
    private static final Pattern SEMVER_PATTERN = Pattern.compile(
        "^[vV]?(\\d{1,9})(?:\\.(\\d{1,9})(?:\\.(\\d{1,9}))?)?(?:-([0-9A-Za-z.-]+))?(?:\\+([0-9A-Za-z.-]+))?$"
    );

    static final class AssetCandidate {
        final String name;
        final String contentType;
        final String downloadUrl;

        AssetCandidate(String name, String contentType, String downloadUrl) {
            this.name = name == null ? "" : name.trim();
            this.contentType = contentType == null ? "" : contentType.trim();
            this.downloadUrl = downloadUrl == null ? "" : downloadUrl.trim();
        }
    }

    private UpdateVersionHelper() {}

    /**
     * Parses MAJOR.MINOR.PATCH from a tag or versionName string.
     * Returns null if malformed or negative/overflowing.
     */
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

    /**
     * Returns > 0 if remoteTag > installedVersion, 0 if equal, < 0 if older.
     * Returns null if either version is invalid.
     */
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

    /**
     * True only when the release is published, stable (non-draft, non-prerelease),
     * has a valid semantic version tag, and is strictly newer than the installed version.
     */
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

    static String formatVersionBadge(String version) {
        if (version == null) return "";
        String clean = version.trim();
        if (clean.isEmpty()) return "";
        if (clean.startsWith("v") || clean.startsWith("V")) {
            return "v" + clean.substring(1);
        }
        return "v" + clean;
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

    /**
     * Picks the best trusted HTTPS .apk asset URL from GitHub Release assets.
     * Prefers non-debug release APKs matching "ludox" when multiple APKs are attached.
     */
    static String selectBestApkUrl(List<AssetCandidate> assets) {
        if (assets == null || assets.isEmpty()) return null;
        String bestUrl = null;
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
            if (lowerName.contains("ludox")) score += 5;
            if (lowerName.contains("release")) score += 4;
            if (lowerName.contains("universal")) score += 2;
            if (lowerName.contains("debug") || lowerName.contains("unsigned")) score -= 6;

            if (score > bestScore) {
                bestScore = score;
                bestUrl = asset.downloadUrl;
            }
        }
        return bestUrl;
    }

    static String formatReleaseNotes(String rawBody) {
        if (rawBody == null) return DEFAULT_NOTES;
        String text = rawBody.replace("\r\n", "\n").replace('\r', '\n').trim();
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

            // Strip markdown heading hashes
            if (line.startsWith("#")) {
                line = line.replaceFirst("^#+\\s*", "");
            }
            // Convert markdown bullets into clean typographic bullets
            if (line.startsWith("- ") || line.startsWith("* ")) {
                line = "\u2022 " + line.substring(2).trim();
            }
            // Strip simple inline bold/code markers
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
