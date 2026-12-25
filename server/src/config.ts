import 'dotenv/config';

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  publicBaseUrl: string;
  inviteBaseUrl: string;
  apkDownloadUrl: string;
  corsOrigins: string[] | true;
  androidPackageName: string;
  androidSha256Fingerprints: string[];
  roomTtlMs: number;
  disconnectGraceMs: number;
  turnTimeoutMs: number;
  stateFilePath: string;
}

function parseIntEnv(key: string, fallback: number, min: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function loadConfig(overrides?: Partial<ServerConfig>): ServerConfig {
  const corsRaw = (process.env.CORS_ORIGINS ?? '').trim();
  let corsOrigins: string[] | true = true;
  if (corsRaw && corsRaw !== '*') {
    corsOrigins = corsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const fpRaw = (process.env.ANDROID_SHA256_CERT_FINGERPRINTS ?? '').trim();
  const fingerprints = fpRaw
    ? fpRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const publicBaseUrl = stripTrailingSlash(
    process.env.PUBLIC_BASE_URL || 'https://play.ludox.app'
  );
  const inviteBaseUrl = stripTrailingSlash(
    process.env.INVITE_BASE_URL || publicBaseUrl
  );

  const cfg: ServerConfig = {
    port: parseIntEnv('PORT', 3000, 0),
    nodeEnv: process.env.NODE_ENV || 'development',
    publicBaseUrl,
    inviteBaseUrl,
    apkDownloadUrl:
      process.env.APK_DOWNLOAD_URL ||
      'https://github.com/arunaksha73/LudoX/releases/latest',
    corsOrigins,
    androidPackageName: process.env.ANDROID_PACKAGE_NAME || 'com.ludotable.game',
    androidSha256Fingerprints: fingerprints,
    roomTtlMs: parseIntEnv('ROOM_TTL_MS', 30 * 60 * 1000, 1000),
    disconnectGraceMs: parseIntEnv('DISCONNECT_GRACE_MS', 45 * 1000, 1000),
    turnTimeoutMs: parseIntEnv('TURN_TIMEOUT_MS', 30 * 1000, 1000),
    stateFilePath: (process.env.STATE_FILE_PATH ?? '').trim(),
  };

  return { ...cfg, ...overrides };
}
