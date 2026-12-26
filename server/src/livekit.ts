import { AccessToken, TrackSource } from 'livekit-server-sdk';
import type { ServerConfig } from './config.js';
import { isValidRoomCode } from './roomStore.js';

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
  return config.livekitUrl.startsWith('wss://') || config.livekitUrl.startsWith('ws://');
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
  if (!isLiveKitConfigured(config)) {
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
    serverUrl: config.livekitUrl,
    token,
  };
}
