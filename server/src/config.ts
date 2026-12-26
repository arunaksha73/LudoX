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
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
  livekitTokenTtlSec: number;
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
  const defaultProductionFingerprints = [
    'AB:1E:8E:D9:4D:17:4C:21:C3:23:54:0D:C3:0A:B1:4E:60:73:D4:B4:61:22:D7:50:87:33:65:2F:96:E0:F2:CA',
  ];
  const fingerprints = fpRaw
    ? fpRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : defaultProductionFingerprints;

  const publicBaseUrl = stripTrailingSlash(
    process.env.PUBLIC_BASE_URL || 'https://ludox-server-5ey5.onrender.com'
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
    livekitUrl: stripTrailingSlash((process.env.LIVEKIT_URL ?? '').trim().replace(/^["'](.*)["']$/, '$1').trim()),
    livekitApiKey: (process.env.LIVEKIT_API_KEY ?? '').trim(),
    livekitApiSecret: (process.env.LIVEKIT_API_SECRET ?? '').trim(),
    livekitTokenTtlSec: parseIntEnv('LIVEKIT_TOKEN_TTL_SEC', 3600, 60),
  };

  return { ...cfg, ...overrides };
}
