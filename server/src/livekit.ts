import { AccessToken, TrackSource } from 'livekit-server-sdk';
import type { ServerConfig } from './config.js';
import { isValidRoomCode } from './roomStore.js';

export function normalizeLiveKitUrl(raw: string): string {
  let cleaned = raw.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return '';

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return '';
  }

  if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    return '';
  }

  if (!parsed.hostname) {
    return '';
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  while (segments.length > 0) {
    const last = segments[segments.length - 1].toLowerCase();
    if (last === 'validate') {
      segments.pop();
      continue;
    }
    if (
      last === 'v1' &&
      segments.length >= 2 &&
      segments[segments.length - 2].toLowerCase() === 'rtc'
    ) {
      segments.pop();
      segments.pop();
      continue;
    }
    if (last === 'rtc') {
      segments.pop();
      continue;
    }
    break;
  }

  const pathPart = segments.length > 0 ? `/${segments.join('/')}` : '';
  return `${parsed.protocol}//${parsed.host}${pathPart}`;
}

export function toLiveKitRoomName(roomCode: string): string {
  const clean = roomCode.trim();
  if (!isValidRoomCode(clean)) {
    throw new Error('Invalid room code for LiveKit room mapping.');
  }
  return `LudoX_${clean}`;
}

export function isLiveKitConfigured(config: ServerConfig): boolean {
  if (!config.livekitUrl || !config.livekitApiKey || !config.livekitApiSecret) {
    return false;
  }
  return normalizeLiveKitUrl(config.livekitUrl).length > 0;
}

export interface LiveKitTokenResult {
  serverUrl: string;
  token: string;
}

export async function generateLiveKitParticipantToken(params: {
  config: ServerConfig;
  roomCode: string;
  playerId: string;
  playerName: string;
}): Promise<LiveKitTokenResult> {
  const { config, roomCode, playerId, playerName } = params;
  const serverUrl = normalizeLiveKitUrl(config.livekitUrl);
  if (!serverUrl || !config.livekitApiKey || !config.livekitApiSecret) {
    throw new Error('LiveKit is not configured.');
  }
  const roomName = toLiveKitRoomName(roomCode);
  const accessToken = new AccessToken(config.livekitApiKey, config.livekitApiSecret, {
    identity: playerId,
    name: playerName,
    ttl: config.livekitTokenTtlSec,
  });
  accessToken.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canPublishSources: [TrackSource.MICROPHONE],
    canSubscribe: true,
    canPublishData: false,
  });
  const token = await accessToken.toJwt();
  return {
    serverUrl,
    token,
  };
}
