import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GameRules,
  GameState,
  LegalMove,
  LudoColor,
  PlayerGameState,
} from './engine.js';
import {
  COLORS,
  DEFAULT_RULES,
  getCurrentPlayer,
  getLegalMoves,
} from './engine.js';

export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface SessionRecord {
  playerId: string;
  tokenHash: string;
  name: string;
  avatar: string;
  activeRoomCode: string | null;
  createdAt: number;
  lastSeen: number;
}

export interface RoomPlayer {
  playerId: string;
  name: string;
  avatar: string;
  color: LudoColor;
  seatIndex: number;
  ready: boolean;
  connected: boolean;
  departed: boolean;
  socketId: string | null;
  disconnectedAt: number | null;
  reconnectDeadline: number | null;
  lastSeen: number;
}

export interface ChatMessage {
  id: string;
  roomCode: string;
  senderId: string;
  senderName: string;
  senderAvatar: string;
  text: string;
  ts: number;
}

export interface RoomRecord {
  roomCode: string;
  status: RoomStatus;
  hostId: string;
  maxPlayers: 2 | 3 | 4;
  isMatchmade: boolean;
  rules: GameRules;
  players: Map<string, RoomPlayer>;
  turnOrder: string[];
  game: GameState | null;
  turnStartedAt: number;
  turnDeadline: number;
  actionSeq: number;
  lastDiceRoll: Record<string, unknown> | null;
  lastAction: Record<string, unknown> | null;
  processedActionIds: string[];
  chatMessages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export interface PublicPlayerView {
  playerId: string;
  name: string;
  avatar: string;
  color: LudoColor;
  seatIndex: number;
  ready: boolean;
  connected: boolean;
  departed: boolean;
  lastSeen: number;
  tokens: [number, number, number, number];
  captures: number;
}

export interface PublicRoomView {
  roomCode: string;
  inviteUrl: string;
  status: RoomStatus;
  hostId: string;
  maxPlayers: 2 | 3 | 4;
  isMatchmade: boolean;
  rules: GameRules;
  players: PublicPlayerView[];
  turnOrder: string[];
  currentTurn: string | null;
  turnNumber: number;
  diceValue: number | null;
  consecutiveSixes: number;
  phase: 'WAITING' | 'ROLLING' | 'MOVING' | 'FINISHED';
  legalMoves: LegalMove[];
  winnerId: string | null;
  winnerColor: LudoColor | null;
  rankings: GameState['rankings'];
  turnStartedAt: number;
  turnDeadline: number;
  serverTime: number;
  actionSeq: number;
  lastDiceRoll: Record<string, unknown> | null;
  lastAction: Record<string, unknown> | null;
  updatedAt: number;
  expiresAt: number;
}

const VALID_AVATARS = new Set(['crown', 'pets', 'star', 'bolt', 'sports_esports']);
const ROOM_CODE_REGEX = /^\d{6}$/;
export const MAX_CHAT_MESSAGE_LENGTH = 500;
export const MAX_ROOM_CHAT_HISTORY = 100;

export function sanitizeChatText(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Message must be text.' };
  }
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
  if (!normalized) {
    return { ok: false, error: 'Message cannot be empty.' };
  }
  if (normalized.length > MAX_CHAT_MESSAGE_LENGTH) {
    return { ok: false, error: `Message cannot exceed ${MAX_CHAT_MESSAGE_LENGTH} characters.` };
  }
  return { ok: true, text: normalized };
}

/**
 * Canonical clockwise corner indices matching app/src/main/assets/www/app.js:
 * - red    (0): top-left yard,     track startIndex 0
 * - green  (1): top-right yard,    track startIndex 13
 * - yellow (2): bottom-right yard, track startIndex 26 (opposite red)
 * - blue   (3): bottom-left yard,  track startIndex 39 (opposite green)
 */
export const CANONICAL_SEAT_INDEX: Record<LudoColor, number> = {
  red: 0,
  green: 1,
  yellow: 2,
  blue: 3,
};

// Always seat the first two players diagonally opposite (red & yellow),
// even inside a 3P/4P room that starts with only 2 players.
const SEAT_JOIN_ORDER: readonly LudoColor[] = ['red', 'yellow', 'green', 'blue'];

export function isValidRoomCode(raw: unknown): raw is string {
  return typeof raw === 'string' && ROOM_CODE_REGEX.test(raw.trim());
}

export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 16);
  return clean || 'Player';
}

export function sanitizeAvatar(raw: unknown): string {
  return typeof raw === 'string' && VALID_AVATARS.has(raw) ? raw : 'crown';
}

export function sanitizeRules(raw: unknown): GameRules {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_RULES };
  const r = raw as Record<string, unknown>;
  return {
    consecutiveSixPenalty:
      typeof r.consecutiveSixPenalty === 'boolean'
        ? r.consecutiveSixPenalty
        : DEFAULT_RULES.consecutiveSixPenalty,
    captureBonusTurn:
      typeof r.captureBonusTurn === 'boolean'
        ? r.captureBonusTurn
        : DEFAULT_RULES.captureBonusTurn,
    safeStarCells:
      typeof r.safeStarCells === 'boolean'
        ? r.safeStarCells
        : DEFAULT_RULES.safeStarCells,
  };
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function timingSafeHashEquals(rawToken: string, storedHash: string): boolean {
  const actual = Buffer.from(hashToken(rawToken), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export class RoomStore {
  public readonly sessions = new Map<string, SessionRecord>();
  public readonly rooms = new Map<string, RoomRecord>();

  constructor(
    private readonly inviteBaseUrl: string,
    private readonly roomTtlMs: number,
    private readonly turnTimeoutMs: number,
    private readonly stateFilePath = ''
  ) {
    this.loadSnapshot();
  }

  public createOrVerifySession(
    rawPlayerId?: unknown,
    rawToken?: unknown,
    rawName?: unknown,
    rawAvatar?: unknown
  ): { session: SessionRecord; reconnectToken: string; restored: boolean } {
    const now = Date.now();
    if (
      typeof rawPlayerId === 'string' &&
      typeof rawToken === 'string' &&
      rawToken.length >= 32
    ) {
      const existing = this.sessions.get(rawPlayerId);
      if (existing && timingSafeHashEquals(rawToken, existing.tokenHash)) {
        existing.lastSeen = now;
        if (typeof rawName === 'string' && rawName.trim()) {
          existing.name = sanitizeName(rawName);
        }
        if (typeof rawAvatar === 'string') {
          existing.avatar = sanitizeAvatar(rawAvatar);
        }
        return { session: existing, reconnectToken: rawToken, restored: true };
      }
    }

    const playerId = crypto.randomUUID();
    const reconnectToken = crypto.randomBytes(32).toString('hex');
    const session: SessionRecord = {
      playerId,
      tokenHash: hashToken(reconnectToken),
      name: sanitizeName(rawName),
      avatar: sanitizeAvatar(rawAvatar),
      activeRoomCode: null,
      createdAt: now,
      lastSeen: now,
    };
    this.sessions.set(playerId, session);
    return { session, reconnectToken, restored: false };
  }

  public verifyToken(playerId: string, token: string): SessionRecord | null {
    const session = this.sessions.get(playerId);
    if (!session) return null;
    if (!token || token.length < 32) return null;
    if (!timingSafeHashEquals(token, session.tokenHash)) return null;
    session.lastSeen = Date.now();
    return session;
  }

  public generateUniqueRoomCode(): string {
    for (let i = 0; i < 64; i++) {
      const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Failed to allocate unique 6-digit room code');
  }

  public createRoom(
    host: SessionRecord,
    socketId: string,
    maxPlayers: 2 | 3 | 4,
    rules: GameRules,
    isMatchmade = false
  ): RoomRecord {
    const now = Date.now();
    const code = this.generateUniqueRoomCode();
    const hostPlayer: RoomPlayer = {
      playerId: host.playerId,
      name: host.name,
      avatar: host.avatar,
      color: COLORS[0],
      seatIndex: 0,
      ready: isMatchmade,
      connected: true,
      departed: false,
      socketId,
      disconnectedAt: null,
      reconnectDeadline: null,
      lastSeen: now,
    };
    const players = new Map<string, RoomPlayer>();
    players.set(host.playerId, hostPlayer);

    const room: RoomRecord = {
      roomCode: code,
      status: 'waiting',
      hostId: host.playerId,
      maxPlayers,
      isMatchmade,
      rules,
      players,
      turnOrder: [host.playerId],
      game: null,
      turnStartedAt: now,
      turnDeadline: now + this.turnTimeoutMs,
      actionSeq: 0,
      lastDiceRoll: null,
      lastAction: null,
      processedActionIds: [],
      chatMessages: [],
      createdAt: now,
      updatedAt: now,
      expiresAt: now + this.roomTtlMs,
    };

    host.activeRoomCode = code;
    this.rooms.set(code, room);
    this.saveSnapshot();
    return room;
  }

  public pickNextSeat(room: RoomRecord): { color: LudoColor; seatIndex: number } {
    const usedColors = new Set<LudoColor>();
    const usedSeats = new Set<number>();
    for (const p of room.players.values()) {
      usedColors.add(p.color);
      usedSeats.add(p.seatIndex);
    }

    for (const c of SEAT_JOIN_ORDER) {
      const idx = CANONICAL_SEAT_INDEX[c];
      if (!usedColors.has(c) && !usedSeats.has(idx)) {
        return { color: c, seatIndex: idx };
      }
    }

    throw new Error('All board seats are occupied.');
  }

  public syncTurnOrder(room: RoomRecord): void {
    room.turnOrder = Array.from(room.players.values())
      .sort((a, b) => a.seatIndex - b.seatIndex)
      .map((p) => p.playerId);
  }

  public initializeGameState(room: RoomRecord): GameState {
    const ordered = Array.from(room.players.values()).sort(
      (a, b) => a.seatIndex - b.seatIndex
    );
    room.turnOrder = ordered.map((p) => p.playerId);

    const gamePlayers: PlayerGameState[] = ordered.map((p) => ({
      playerId: p.playerId,
      color: p.color,
      name: p.name,
      avatar: p.avatar,
      pawns: [-1, -1, -1, -1],
      captures: 0,
    }));

    const now = Date.now();
    room.status = 'playing';
    room.turnStartedAt = now;
    room.turnDeadline = now + this.turnTimeoutMs;
    room.updatedAt = now;
    room.expiresAt = now + this.roomTtlMs;
    room.lastDiceRoll = null;
    room.lastAction = null;
    room.processedActionIds = [];

    const state: GameState = {
      players: gamePlayers,
      currentIdx: 0,
      turnNumber: 1,
      dice: null,
      consecutiveSixes: 0,
      phase: 'ROLLING',
      status: 'ACTIVE',
      winnerColor: null,
      winnerId: null,
      rankings: [],
    };
    room.game = state;
    this.saveSnapshot();
    return state;
  }

  public recordActionId(room: RoomRecord, actionId: unknown): boolean {
    if (typeof actionId !== 'string' || !actionId.trim()) return true;
    const clean = actionId.trim().slice(0, 64);
    if (room.processedActionIds.includes(clean)) {
      return false; // Duplicate action
    }
    room.processedActionIds.push(clean);
    if (room.processedActionIds.length > 64) {
      room.processedActionIds.shift();
    }
    return true;
  }

  public getRoomSummary(code: string): {
    exists: boolean;
    expired?: boolean;
    roomCode: string;
    status?: RoomStatus;
    playerCount?: number;
    maxPlayers?: number;
    full?: boolean;
    started?: boolean;
  } {
    const now = Date.now();
    const room = this.rooms.get(code);
    if (!room) {
      return { exists: false, roomCode: code };
    }
    if (now >= room.expiresAt) {
      return { exists: false, expired: true, roomCode: code };
    }
    return {
      exists: true,
      roomCode: room.roomCode,
      status: room.status,
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers,
      full: room.players.size >= room.maxPlayers,
      started: room.status !== 'waiting',
    };
  }

  public toPublicView(room: RoomRecord): PublicRoomView {
    const ordered = Array.from(room.players.values()).sort(
      (a, b) => a.seatIndex - b.seatIndex
    );

    const game = room.game;
    const players: PublicPlayerView[] = ordered.map((p) => {
      const gp = game?.players.find((g) => g.playerId === p.playerId);
      return {
        playerId: p.playerId,
        name: p.name,
        avatar: p.avatar,
        color: p.color,
        seatIndex: p.seatIndex,
        ready: p.ready,
        connected: p.connected,
        departed: p.departed,
        lastSeen: p.lastSeen,
        tokens: gp ? ([...gp.pawns] as [number, number, number, number]) : [-1, -1, -1, -1],
        captures: gp ? gp.captures : 0,
      };
    });

    const curPlayer = game ? getCurrentPlayer(game) : null;
    const legalMoves =
      game && game.phase === 'MOVING' && curPlayer
        ? getLegalMoves(curPlayer, game.dice)
        : [];

    return {
      roomCode: room.roomCode,
      inviteUrl: `${this.inviteBaseUrl}/join/${room.roomCode}`,
      status: room.status,
      hostId: room.hostId,
      maxPlayers: room.maxPlayers,
      isMatchmade: room.isMatchmade,
      rules: { ...room.rules },
      players,
      turnOrder: ordered.map((p) => p.playerId),
      currentTurn: curPlayer ? curPlayer.playerId : room.hostId,
      turnNumber: game ? game.turnNumber : 1,
      diceValue: game ? game.dice : null,
      consecutiveSixes: game ? game.consecutiveSixes : 0,
      phase: room.status === 'waiting' ? 'WAITING' : game ? game.phase : 'FINISHED',
      legalMoves,
      winnerId: game ? game.winnerId : null,
      winnerColor: game ? game.winnerColor : null,
      rankings: game ? game.rankings : [],
      turnStartedAt: room.turnStartedAt,
      turnDeadline: room.turnDeadline,
      serverTime: Date.now(),
      actionSeq: room.actionSeq,
      lastDiceRoll: room.lastDiceRoll,
      lastAction: room.lastAction,
      updatedAt: room.updatedAt,
      expiresAt: room.expiresAt,
    };
  }

  public saveSnapshot(): void {
    if (!this.stateFilePath) return;
    try {
      const dir = path.dirname(this.stateFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const data = {
        sessions: Array.from(this.sessions.values()),
        rooms: Array.from(this.rooms.values()).map((r) => ({
          ...r,
          players: Array.from(r.players.values()),
        })),
      };
      fs.writeFileSync(this.stateFilePath, JSON.stringify(data), 'utf8');
    } catch {
      // Non-fatal persistence failure
    }
  }

  private loadSnapshot(): void {
    if (!this.stateFilePath || !fs.existsSync(this.stateFilePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8'));
      const now = Date.now();
      if (Array.isArray(raw.sessions)) {
        for (const s of raw.sessions) {
          if (s && typeof s.playerId === 'string' && typeof s.tokenHash === 'string') {
            this.sessions.set(s.playerId, s);
          }
        }
      }
      if (Array.isArray(raw.rooms)) {
        for (const r of raw.rooms) {
          if (!r || !isValidRoomCode(r.roomCode) || r.expiresAt <= now) continue;
          const pMap = new Map<string, RoomPlayer>();
          for (const p of r.players || []) {
            pMap.set(p.playerId, {
              ...p,
              connected: false,
              socketId: null,
              disconnectedAt: now,
            });
          }
          this.rooms.set(r.roomCode, {
            ...r,
            players: pMap,
            chatMessages: Array.isArray(r.chatMessages) ? r.chatMessages.slice(-MAX_ROOM_CHAT_HISTORY) : [],
          });
        }
      }
    } catch {
      // Ignore corrupt snapshot cleanly
    }
  }
}
