import crypto from 'node:crypto';
import http from 'node:http';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { Server } from 'socket.io';
import { loadConfig } from './config.js';
import { advanceTurn, applyMoveAuthoritative, getCurrentPlayer, rollDiceAuthoritative, secureDiceRoll, } from './engine.js';
import { Matchmaker } from './matchmaker.js';
import { RateLimiter } from './rateLimit.js';
import { isValidRoomCode, MAX_ROOM_CHAT_HISTORY, RoomStore, sanitizeAvatar, sanitizeChatText, sanitizeName, sanitizeRules, } from './roomStore.js';
import { registerWebRoutes } from './webRoutes.js';
const ALLOWED_REACTION_IDS = new Set([
    'thumbs_up',
    'laugh',
    'wow',
    'cry',
    'angry',
    'party',
]);
function safeAck(ack, payload) {
    if (typeof ack === 'function') {
        ack(payload);
    }
}
function asString(value) {
    return typeof value === 'string' ? value : '';
}
export function createLudoServer(options) {
    const config = loadConfig(options?.configOverrides);
    const rng = options?.rng ?? secureDiceRoll;
    const startedAt = Date.now();
    const store = new RoomStore(config.inviteBaseUrl, config.roomTtlMs, config.turnTimeoutMs, config.stateFilePath);
    const matchmaker = new Matchmaker();
    const limiter = new RateLimiter();
    const app = express();
    app.set('trust proxy', 1);
    app.use(helmet({
        contentSecurityPolicy: false, // Allows inline styles on /join/:roomCode fallback page
    }));
    app.use(cors({
        origin: config.corsOrigins,
        credentials: true,
    }));
    app.use(express.json({ limit: '32kb' }));
    registerWebRoutes(app, config, store, matchmaker, limiter, startedAt);
    const httpServer = http.createServer(app);
    const io = new Server(httpServer, {
        cors: {
            origin: config.corsOrigins,
            methods: ['GET', 'POST'],
            credentials: true,
        },
        transports: ['websocket', 'polling'],
        pingInterval: 10_000,
        pingTimeout: 10_000,
        maxHttpBufferSize: 64 * 1024,
    });
    function emitRoomState(room) {
        io.to(room.roomCode).emit('room:state', store.toPublicView(room));
    }
    function emitQueueStatus(size) {
        const count = matchmaker.getQueueSize(size);
        io.emit('matchmaking:queue', { targetPlayers: size, count });
    }
    function getSession(socket) {
        const data = socket.data;
        if (!data.playerId)
            return null;
        return store.sessions.get(data.playerId) ?? null;
    }
    function requireRateLimit(socket, event, max, windowMs, ack) {
        const data = socket.data;
        const key = `${event}:${data.playerId || data.ip}`;
        if (!limiter.allow(key, { max, windowMs })) {
            safeAck(ack, { ok: false, error: 'Too many requests. Please wait a moment.' });
            return false;
        }
        return true;
    }
    function clearActiveRoomForPlayers(room) {
        for (const p of room.players.values()) {
            const s = store.sessions.get(p.playerId);
            if (s && s.activeRoomCode === room.roomCode) {
                s.activeRoomCode = null;
            }
        }
    }
    function handlePlayerLeaveRoom(session, room, socket) {
        const player = room.players.get(session.playerId);
        if (!player)
            return;
        if (socket) {
            socket.leave(room.roomCode);
        }
        session.activeRoomCode = null;
        room.updatedAt = Date.now();
        if (room.status === 'waiting') {
            room.players.delete(session.playerId);
            room.turnOrder = room.turnOrder.filter((id) => id !== session.playerId);
            if (room.players.size === 0) {
                store.rooms.delete(room.roomCode);
                store.saveSnapshot();
                return;
            }
            if (room.hostId === session.playerId) {
                const nextHost = Array.from(room.players.values()).sort((a, b) => a.seatIndex - b.seatIndex)[0];
                room.hostId = nextHost.playerId;
            }
            store.saveSnapshot();
            emitRoomState(room);
            return;
        }
        // Active or finished match: mark departed while preserving board tokens
        player.connected = false;
        player.departed = true;
        player.socketId = null;
        player.disconnectedAt = Date.now();
        player.reconnectDeadline = null;
        player.lastSeen = Date.now();
        if (room.status === 'playing' && room.game) {
            const remaining = Array.from(room.players.values()).filter((p) => !p.departed);
            if (remaining.length === 1) {
                const winner = remaining[0];
                room.game.status = 'FINISHED';
                room.game.phase = 'FINISHED';
                room.game.winnerId = winner.playerId;
                room.game.winnerColor = winner.color;
                room.status = 'finished';
                clearActiveRoomForPlayers(room);
                io.to(room.roomCode).emit('game:finished', {
                    roomCode: room.roomCode,
                    winnerId: winner.playerId,
                    winnerColor: winner.color,
                    reason: 'opponent_left',
                });
            }
            else {
                const cur = getCurrentPlayer(room.game);
                if (cur.playerId === session.playerId) {
                    advanceTurn(room.game);
                    room.turnStartedAt = Date.now();
                    room.turnDeadline = Date.now() + config.turnTimeoutMs;
                }
            }
        }
        store.saveSnapshot();
        emitRoomState(room);
    }
    function advancePastOfflineOrTimedOutTurn(room, reason) {
        if (room.status !== 'playing' || !room.game || room.game.status !== 'ACTIVE')
            return;
        const prev = getCurrentPlayer(room.game);
        advanceTurn(room.game);
        const now = Date.now();
        room.turnStartedAt = now;
        room.turnDeadline = now + config.turnTimeoutMs;
        room.updatedAt = now;
        room.actionSeq += 1;
        room.lastDiceRoll = {
            seq: room.actionSeq,
            by: prev.playerId,
            color: prev.color,
            roll: room.game.dice,
            skipped: true,
            reason,
            ts: now,
        };
        io.to(room.roomCode).emit('turn:skipped', {
            roomCode: room.roomCode,
            skippedPlayerId: prev.playerId,
            reason,
            nextTurn: getCurrentPlayer(room.game).playerId,
        });
        store.saveSnapshot();
        emitRoomState(room);
    }
    // Authoritative server sweep: room expiration, disconnect grace, and 30s turn timeout
    const sweepInterval = setInterval(() => {
        const now = Date.now();
        for (const [code, room] of store.rooms.entries()) {
            if (now >= room.expiresAt) {
                io.to(code).emit('room:expired', { roomCode: code });
                for (const p of room.players.values()) {
                    const s = store.sessions.get(p.playerId);
                    if (s && s.activeRoomCode === code) {
                        s.activeRoomCode = null;
                    }
                }
                store.rooms.delete(code);
                continue;
            }
            if (room.status === 'playing' && room.game && room.game.status === 'ACTIVE') {
                let changed = false;
                for (const p of room.players.values()) {
                    if (!p.connected && !p.departed && p.reconnectDeadline && now >= p.reconnectDeadline) {
                        p.departed = true;
                        p.reconnectDeadline = null;
                        changed = true;
                    }
                }
                if (changed) {
                    const remaining = Array.from(room.players.values()).filter((p) => !p.departed);
                    if (remaining.length === 1) {
                        const winner = remaining[0];
                        room.game.status = 'FINISHED';
                        room.game.phase = 'FINISHED';
                        room.game.winnerId = winner.playerId;
                        room.game.winnerColor = winner.color;
                        room.status = 'finished';
                        room.updatedAt = now;
                        clearActiveRoomForPlayers(room);
                        io.to(code).emit('game:finished', {
                            roomCode: code,
                            winnerId: winner.playerId,
                            winnerColor: winner.color,
                            reason: 'disconnect_timeout',
                        });
                        emitRoomState(room);
                        continue;
                    }
                }
                const cur = getCurrentPlayer(room.game);
                const curRoomPlayer = room.players.get(cur.playerId);
                if (curRoomPlayer?.departed) {
                    advancePastOfflineOrTimedOutTurn(room, 'disconnect');
                }
                else if (now >= room.turnDeadline) {
                    advancePastOfflineOrTimedOutTurn(room, 'timeout');
                }
            }
        }
    }, 500);
    sweepInterval.unref();
    io.on('connection', (socket) => {
        const fwd = socket.handshake.headers['x-forwarded-for'];
        const ip = typeof fwd === 'string' && fwd.trim()
            ? fwd.split(',')[0].trim()
            : socket.handshake.address || 'unknown';
        socket.data.ip = ip;
        const onSafe = (event, handler) => {
            socket.on(event, (payload, ack) => {
                try {
                    handler(payload, ack);
                }
                catch {
                    safeAck(ack, { ok: false, error: 'Unable to process request.' });
                }
            });
        };
        // 1. Authenticate / Restore Persistent Player Session
        onSafe('session:auth', (payload, ack) => {
            if (!requireRateLimit(socket, 'auth', 20, 60_000, ack))
                return;
            const p = (payload && typeof payload === 'object' ? payload : {});
            const { session, reconnectToken, restored } = store.createOrVerifySession(p.playerId, p.reconnectToken, p.name, p.avatar);
            socket.data.playerId = session.playerId;
            const activeRoom = session.activeRoomCode ? store.rooms.get(session.activeRoomCode) ?? null : null;
            const activeRoomPlayer = activeRoom ? activeRoom.players.get(session.playerId) : null;
            const resumableRoomCode = activeRoom && activeRoom.status !== 'finished' && activeRoomPlayer && !activeRoomPlayer.departed
                ? activeRoom.roomCode
                : null;
            if (!resumableRoomCode && session.activeRoomCode) {
                session.activeRoomCode = null;
            }
            safeAck(ack, {
                ok: true,
                playerId: session.playerId,
                reconnectToken,
                restored,
                activeRoomCode: resumableRoomCode,
                serverTime: Date.now(),
            });
        });
        // 2. Create Private Room (6-digit numeric code)
        onSafe('room:create', (payload, ack) => {
            if (!requireRateLimit(socket, 'create', 10, 60_000, ack))
                return;
            const session = getSession(socket);
            if (!session) {
                safeAck(ack, { ok: false, error: 'Authenticate session first.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            if (typeof p.name === 'string' && p.name.trim())
                session.name = sanitizeName(p.name);
            if (typeof p.avatar === 'string')
                session.avatar = sanitizeAvatar(p.avatar);
            // Leave any existing waiting room cleanly
            if (session.activeRoomCode) {
                const oldRoom = store.rooms.get(session.activeRoomCode);
                if (oldRoom)
                    handlePlayerLeaveRoom(session, oldRoom, socket);
            }
            matchmaker.removePlayer(session.playerId);
            const maxRaw = Number(p.maxPlayers);
            const maxPlayers = maxRaw === 2 || maxRaw === 3 ? maxRaw : 4;
            const rules = sanitizeRules(p.rules);
            const room = store.createRoom(session, socket.id, maxPlayers, rules, false);
            socket.join(room.roomCode);
            const view = store.toPublicView(room);
            safeAck(ack, {
                ok: true,
                roomCode: room.roomCode,
                inviteUrl: view.inviteUrl,
                room: view,
            });
        });
        // 3. Join Private Room (by 6-digit code or deep link)
        onSafe('room:join', (payload, ack) => {
            if (!requireRateLimit(socket, 'join', 25, 60_000, ack))
                return;
            const session = getSession(socket);
            if (!session) {
                safeAck(ack, { ok: false, error: 'Authenticate session first.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            const code = asString(p.roomCode).trim();
            if (!isValidRoomCode(code)) {
                safeAck(ack, { ok: false, error: 'Enter a valid 6-digit room code.' });
                return;
            }
            const room = store.rooms.get(code);
            if (!room) {
                safeAck(ack, { ok: false, error: 'Room not found. Check the code and try again.' });
                return;
            }
            const now = Date.now();
            if (now >= room.expiresAt) {
                store.rooms.delete(code);
                safeAck(ack, { ok: false, error: 'This room has expired.' });
                return;
            }
            if (typeof p.name === 'string' && p.name.trim())
                session.name = sanitizeName(p.name);
            if (typeof p.avatar === 'string')
                session.avatar = sanitizeAvatar(p.avatar);
            matchmaker.removePlayer(session.playerId);
            // Rejoin cleanly if already seated and still eligible (disconnected during active/waiting room)
            const existingPlayer = room.players.get(session.playerId);
            if (existingPlayer) {
                if (room.status === 'finished') {
                    if (session.activeRoomCode === room.roomCode)
                        session.activeRoomCode = null;
                    safeAck(ack, { ok: false, error: 'This match has already finished.' });
                    return;
                }
                if (existingPlayer.departed) {
                    if (session.activeRoomCode === room.roomCode)
                        session.activeRoomCode = null;
                    safeAck(ack, { ok: false, error: 'You already left this match.' });
                    return;
                }
                existingPlayer.connected = true;
                existingPlayer.departed = false;
                existingPlayer.socketId = socket.id;
                existingPlayer.disconnectedAt = null;
                existingPlayer.reconnectDeadline = null;
                existingPlayer.lastSeen = now;
                if (room.status === 'waiting') {
                    existingPlayer.name = session.name;
                    existingPlayer.avatar = session.avatar;
                }
                session.activeRoomCode = room.roomCode;
                socket.join(room.roomCode);
                room.updatedAt = now;
                store.saveSnapshot();
                const view = store.toPublicView(room);
                emitRoomState(room);
                safeAck(ack, { ok: true, room: view, reconnected: true });
                return;
            }
            if (room.status !== 'waiting') {
                safeAck(ack, { ok: false, error: 'This match has already started.' });
                return;
            }
            if (room.players.size >= room.maxPlayers) {
                safeAck(ack, {
                    ok: false,
                    error: `Room is full (${room.players.size}/${room.maxPlayers} players).`,
                });
                return;
            }
            if (session.activeRoomCode && session.activeRoomCode !== code) {
                const oldRoom = store.rooms.get(session.activeRoomCode);
                if (oldRoom)
                    handlePlayerLeaveRoom(session, oldRoom, socket);
            }
            const seat = store.pickNextSeat(room);
            room.players.set(session.playerId, {
                playerId: session.playerId,
                name: session.name,
                avatar: session.avatar,
                color: seat.color,
                seatIndex: seat.seatIndex,
                ready: false,
                connected: true,
                departed: false,
                socketId: socket.id,
                disconnectedAt: null,
                reconnectDeadline: null,
                lastSeen: now,
            });
            store.syncTurnOrder(room);
            session.activeRoomCode = room.roomCode;
            room.updatedAt = now;
            room.expiresAt = now + config.roomTtlMs;
            socket.join(room.roomCode);
            store.saveSnapshot();
            const view = store.toPublicView(room);
            emitRoomState(room);
            safeAck(ack, { ok: true, room: view, reconnected: false });
        });
        // 4. Secure Reconnection using persistent playerId + reconnectToken
        onSafe('room:reconnect', (payload, ack) => {
            if (!requireRateLimit(socket, 'reconnect', 20, 60_000, ack))
                return;
            const p = (payload && typeof payload === 'object' ? payload : {});
            const playerId = asString(p.playerId);
            const reconnectToken = asString(p.reconnectToken);
            const code = asString(p.roomCode).trim();
            const session = store.verifyToken(playerId, reconnectToken);
            if (!session) {
                safeAck(ack, { ok: false, error: 'Invalid or expired reconnect session.' });
                return;
            }
            if (!isValidRoomCode(code)) {
                safeAck(ack, { ok: false, error: 'Invalid room code.' });
                return;
            }
            const room = store.rooms.get(code);
            if (!room || Date.now() >= room.expiresAt) {
                session.activeRoomCode = null;
                safeAck(ack, { ok: false, error: 'Room no longer exists or has expired.' });
                return;
            }
            const roomPlayer = room.players.get(session.playerId);
            if (!roomPlayer) {
                session.activeRoomCode = null;
                safeAck(ack, { ok: false, error: 'You are not seated in this room.' });
                return;
            }
            if (room.status === 'finished') {
                session.activeRoomCode = null;
                safeAck(ack, { ok: false, error: 'This match has already finished.' });
                return;
            }
            if (roomPlayer.departed) {
                session.activeRoomCode = null;
                safeAck(ack, { ok: false, error: 'You already left this match.' });
                return;
            }
            socket.data.playerId = session.playerId;
            roomPlayer.connected = true;
            roomPlayer.departed = false;
            roomPlayer.socketId = socket.id;
            roomPlayer.disconnectedAt = null;
            roomPlayer.reconnectDeadline = null;
            roomPlayer.lastSeen = Date.now();
            session.activeRoomCode = room.roomCode;
            room.updatedAt = Date.now();
            socket.join(room.roomCode);
            store.saveSnapshot();
            const view = store.toPublicView(room);
            io.to(room.roomCode).emit('player:reconnected', {
                roomCode: room.roomCode,
                playerId: session.playerId,
                name: roomPlayer.name,
            });
            emitRoomState(room);
            safeAck(ack, { ok: true, room: view });
        });
        // 5. Ready / Not Ready toggle in Waiting Lobby
        onSafe('room:ready', (payload, ack) => {
            if (!requireRateLimit(socket, 'ready', 30, 30_000, ack))
                return;
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                safeAck(ack, { ok: false, error: 'Not currently in a room.' });
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room || room.status !== 'waiting') {
                safeAck(ack, { ok: false, error: 'Lobby is not accepting ready changes.' });
                return;
            }
            const player = room.players.get(session.playerId);
            if (!player) {
                safeAck(ack, { ok: false, error: 'Player not found in room.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            player.ready = !!p.ready;
            player.lastSeen = Date.now();
            room.updatedAt = Date.now();
            store.saveSnapshot();
            emitRoomState(room);
            safeAck(ack, { ok: true, ready: player.ready });
        });
        // 6. Leave Room
        onSafe('room:leave', (_payload, ack) => {
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                safeAck(ack, { ok: true });
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (room) {
                handlePlayerLeaveRoom(session, room, socket);
            }
            else {
                session.activeRoomCode = null;
            }
            safeAck(ack, { ok: true });
        });
        // 7. Host Start Game
        onSafe('room:start', (_payload, ack) => {
            if (!requireRateLimit(socket, 'start', 10, 30_000, ack))
                return;
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                safeAck(ack, { ok: false, error: 'Not in a room.' });
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room) {
                safeAck(ack, { ok: false, error: 'Room not found.' });
                return;
            }
            if (room.hostId !== session.playerId) {
                safeAck(ack, { ok: false, error: 'Only the host can start the game.' });
                return;
            }
            if (room.status !== 'waiting') {
                safeAck(ack, { ok: false, error: 'Match already started.' });
                return;
            }
            if (room.players.size < 2) {
                safeAck(ack, { ok: false, error: 'Need at least 2 players to start.' });
                return;
            }
            const nonHostUnready = Array.from(room.players.values()).filter((p) => p.playerId !== room.hostId && !p.ready);
            if (nonHostUnready.length > 0) {
                safeAck(ack, { ok: false, error: 'Wait for all joined players to mark Ready.' });
                return;
            }
            const hostPlayer = room.players.get(room.hostId);
            if (hostPlayer)
                hostPlayer.ready = true;
            store.initializeGameState(room);
            const view = store.toPublicView(room);
            io.to(room.roomCode).emit('game:started', { roomCode: room.roomCode, room: view });
            emitRoomState(room);
            safeAck(ack, { ok: true, room: view });
        });
        // 8. Authoritative Server Dice Roll (client CANNOT submit dice value)
        onSafe('game:roll', (payload, ack) => {
            if (!requireRateLimit(socket, 'roll', 30, 15_000, ack))
                return;
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                safeAck(ack, { ok: false, error: 'Not in an active match.' });
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room || room.status !== 'playing' || !room.game || room.game.status !== 'ACTIVE') {
                safeAck(ack, { ok: false, error: 'Match is not active.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            if (typeof p.actionId === 'string' && room.processedActionIds.includes(p.actionId.trim().slice(0, 64))) {
                safeAck(ack, { ok: true, duplicate: true, room: store.toPublicView(room) });
                return;
            }
            if (room.game.phase !== 'ROLLING') {
                safeAck(ack, { ok: false, error: 'Not currently waiting for a dice roll.' });
                return;
            }
            const cur = getCurrentPlayer(room.game);
            if (cur.playerId !== session.playerId) {
                safeAck(ack, { ok: false, error: 'It is not your turn.' });
                return;
            }
            store.recordActionId(room, p.actionId);
            const result = rollDiceAuthoritative(room.game, room.rules, rng);
            const now = Date.now();
            room.actionSeq += 1;
            room.turnStartedAt = now;
            room.turnDeadline = now + config.turnTimeoutMs;
            room.updatedAt = now;
            room.expiresAt = now + config.roomTtlMs;
            room.lastDiceRoll = {
                seq: room.actionSeq,
                by: result.byPlayerId,
                color: result.byColor,
                roll: result.roll,
                forfeited: result.forfeited,
                noMoves: result.noMoves,
                ts: now,
            };
            store.saveSnapshot();
            io.to(room.roomCode).emit('game:rolled', {
                ...room.lastDiceRoll,
                legalMoves: result.legalMoves,
            });
            emitRoomState(room);
            safeAck(ack, { ok: true, roll: result.roll, forfeited: result.forfeited, noMoves: result.noMoves });
        });
        // 9. Authoritative Server Move Validation
        onSafe('game:move', (payload, ack) => {
            if (!requireRateLimit(socket, 'move', 30, 15_000, ack))
                return;
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                safeAck(ack, { ok: false, error: 'Not in an active match.' });
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room || room.status !== 'playing' || !room.game || room.game.status !== 'ACTIVE') {
                safeAck(ack, { ok: false, error: 'Match is not active.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            if (typeof p.actionId === 'string' && room.processedActionIds.includes(p.actionId.trim().slice(0, 64))) {
                safeAck(ack, { ok: true, duplicate: true, room: store.toPublicView(room) });
                return;
            }
            if (room.game.phase !== 'MOVING') {
                safeAck(ack, { ok: false, error: 'Roll the dice before moving a pawn.' });
                return;
            }
            const cur = getCurrentPlayer(room.game);
            if (cur.playerId !== session.playerId) {
                safeAck(ack, { ok: false, error: 'It is not your turn.' });
                return;
            }
            const pawnIdx = p.pawnIdx;
            if (typeof pawnIdx !== 'number' || !Number.isInteger(pawnIdx) || pawnIdx < 0 || pawnIdx > 3) {
                safeAck(ack, { ok: false, error: 'Invalid pawn index.' });
                return;
            }
            store.recordActionId(room, p.actionId);
            const outcome = applyMoveAuthoritative(room.game, pawnIdx, room.rules);
            if (!outcome) {
                safeAck(ack, { ok: false, error: 'Illegal move.' });
                return;
            }
            const now = Date.now();
            room.actionSeq += 1;
            room.updatedAt = now;
            room.expiresAt = now + config.roomTtlMs;
            if (outcome.won) {
                room.status = 'finished';
                clearActiveRoomForPlayers(room);
            }
            else {
                room.turnStartedAt = now;
                room.turnDeadline = now + config.turnTimeoutMs;
            }
            room.lastAction = {
                seq: room.actionSeq,
                type: 'move',
                by: outcome.byPlayerId,
                color: outcome.byColor,
                playerName: outcome.playerName,
                pawnIdx: outcome.move.pawnIdx,
                from: outcome.move.from,
                to: outcome.move.to,
                captured: outcome.captured,
                reachedHome: outcome.reachedHome,
                bonusTurn: outcome.bonusTurn,
                won: outcome.won,
                roll: outcome.roll,
                path: outcome.path,
                ts: now,
            };
            store.saveSnapshot();
            io.to(room.roomCode).emit('game:moved', room.lastAction);
            if (outcome.won) {
                io.to(room.roomCode).emit('game:finished', {
                    roomCode: room.roomCode,
                    winnerId: outcome.byPlayerId,
                    winnerColor: outcome.byColor,
                    rankings: room.game.rankings,
                });
            }
            emitRoomState(room);
            safeAck(ack, { ok: true, outcome: room.lastAction });
        });
        // 9b. Ephemeral Quick Emoji Reactions (online matches only; never alters game state or timers)
        onSafe('room:reaction', (payload, ack) => {
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                safeAck(ack, { ok: false, error: 'Not in an active match.' });
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room || room.status !== 'playing') {
                safeAck(ack, { ok: false, error: 'Match is not active.' });
                return;
            }
            const player = room.players.get(session.playerId);
            if (!player || player.departed) {
                safeAck(ack, { ok: false, error: 'Player is not active in this room.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            const reactionId = typeof p.reactionId === 'string' ? p.reactionId : '';
            if (!ALLOWED_REACTION_IDS.has(reactionId)) {
                safeAck(ack, { ok: false, error: 'Invalid reaction.' });
                return;
            }
            if (!requireRateLimit(socket, 'reaction', 1, 3_000, ack))
                return;
            io.to(room.roomCode).emit('room:reaction', {
                playerId: session.playerId,
                reactionId,
                ts: Date.now(),
            });
            safeAck(ack, { ok: true, reactionId });
        });
        // 9c. Room-Isolated Real-Time Text Chat (validated membership, sender, length & rate limit)
        onSafe('chat:send', (payload, ack) => {
            const failChat = (error) => {
                socket.emit('chat:error', { error });
                safeAck(ack, { ok: false, error });
            };
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                failChat('Join an online room to send messages.');
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room || Date.now() >= room.expiresAt) {
                failChat('Room not found or expired.');
                return;
            }
            if (room.status === 'finished') {
                failChat('Chat is closed because this match has finished.');
                return;
            }
            const player = room.players.get(session.playerId);
            if (!player || player.departed) {
                failChat('You are not an active member of this room.');
                return;
            }
            if (!limiter.allow(`chat:send:${session.playerId}`, { max: 5, windowMs: 5_000 })) {
                failChat('You are sending messages too fast. Please wait a moment.');
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            const checked = sanitizeChatText(p.text);
            if (!checked.ok) {
                failChat(checked.error);
                return;
            }
            const msg = {
                id: crypto.randomUUID(),
                roomCode: room.roomCode,
                senderId: session.playerId,
                senderName: player.name,
                senderAvatar: player.avatar,
                text: checked.text,
                ts: Date.now(),
            };
            room.chatMessages.push(msg);
            if (room.chatMessages.length > MAX_ROOM_CHAT_HISTORY) {
                room.chatMessages.splice(0, room.chatMessages.length - MAX_ROOM_CHAT_HISTORY);
            }
            room.updatedAt = msg.ts;
            store.saveSnapshot();
            io.to(room.roomCode).emit('chat:message', msg);
            safeAck(ack, { ok: true, message: msg });
        });
        onSafe('chat:history:request', (_payload, ack) => {
            const failChat = (error) => {
                socket.emit('chat:error', { error });
                safeAck(ack, { ok: false, error });
            };
            const session = getSession(socket);
            if (!session || !session.activeRoomCode) {
                failChat('Join an online room to view chat history.');
                return;
            }
            const room = store.rooms.get(session.activeRoomCode);
            if (!room || Date.now() >= room.expiresAt || room.status === 'finished') {
                failChat('Room chat is unavailable.');
                return;
            }
            const player = room.players.get(session.playerId);
            if (!player || player.departed) {
                failChat('You are not an active member of this room.');
                return;
            }
            if (!requireRateLimit(socket, 'chat_history', 10, 30_000, ack))
                return;
            const payloadOut = { roomCode: room.roomCode, messages: room.chatMessages };
            socket.emit('chat:history', payloadOut);
            safeAck(ack, { ok: true, ...payloadOut });
        });
        // 10. Real-Player Quick Matchmaking (ZERO bots)
        onSafe('matchmaking:join', (payload, ack) => {
            if (!requireRateLimit(socket, 'mm', 15, 60_000, ack))
                return;
            const session = getSession(socket);
            if (!session) {
                safeAck(ack, { ok: false, error: 'Authenticate session first.' });
                return;
            }
            const p = (payload && typeof payload === 'object' ? payload : {});
            if (typeof p.name === 'string' && p.name.trim())
                session.name = sanitizeName(p.name);
            if (typeof p.avatar === 'string')
                session.avatar = sanitizeAvatar(p.avatar);
            const tRaw = Number(p.targetPlayers);
            const targetPlayers = tRaw === 3 || tRaw === 4 ? tRaw : 2;
            if (session.activeRoomCode) {
                const oldRoom = store.rooms.get(session.activeRoomCode);
                if (oldRoom && oldRoom.status === 'waiting') {
                    handlePlayerLeaveRoom(session, oldRoom, socket);
                }
                else if (oldRoom && oldRoom.status === 'playing') {
                    safeAck(ack, { ok: false, error: 'Finish or leave your current match first.' });
                    return;
                }
            }
            const { queued, matched } = matchmaker.enqueue({
                playerId: session.playerId,
                socketId: socket.id,
                name: session.name,
                avatar: session.avatar,
                targetPlayers,
                joinedAt: Date.now(),
            });
            if (!matched) {
                emitQueueStatus(targetPlayers);
                safeAck(ack, {
                    ok: true,
                    status: 'searching',
                    targetPlayers,
                    queueCount: queued.length,
                });
                return;
            }
            // Create an authoritative room with all matched real players and start immediately!
            const hostSession = store.sessions.get(matched[0].playerId);
            const rules = sanitizeRules(p.rules);
            const room = store.createRoom(hostSession, matched[0].socketId, targetPlayers, rules, true);
            const firstSock = io.sockets.sockets.get(matched[0].socketId);
            if (firstSock)
                firstSock.join(room.roomCode);
            for (let i = 1; i < matched.length; i++) {
                const entry = matched[i];
                const s = store.sessions.get(entry.playerId);
                if (!s)
                    continue;
                const seat = store.pickNextSeat(room);
                room.players.set(s.playerId, {
                    playerId: s.playerId,
                    name: s.name,
                    avatar: s.avatar,
                    color: seat.color,
                    seatIndex: seat.seatIndex,
                    ready: true,
                    connected: true,
                    departed: false,
                    socketId: entry.socketId,
                    disconnectedAt: null,
                    reconnectDeadline: null,
                    lastSeen: Date.now(),
                });
                s.activeRoomCode = room.roomCode;
                const sock = io.sockets.sockets.get(entry.socketId);
                if (sock)
                    sock.join(room.roomCode);
            }
            store.syncTurnOrder(room);
            store.initializeGameState(room);
            const view = store.toPublicView(room);
            io.to(room.roomCode).emit('matchmaking:matched', { room: view });
            emitRoomState(room);
            emitQueueStatus(targetPlayers);
            safeAck(ack, { ok: true, status: 'matched', room: view });
        });
        onSafe('matchmaking:cancel', (_payload, ack) => {
            const session = getSession(socket);
            if (session) {
                const affected = matchmaker.removePlayer(session.playerId);
                for (const s of affected)
                    emitQueueStatus(s);
            }
            safeAck(ack, { ok: true });
        });
        // 11. Disconnect handling (graceful window for reconnection!)
        socket.on('disconnect', () => {
            const session = getSession(socket);
            if (!session)
                return;
            const affected = matchmaker.removePlayer(session.playerId);
            for (const s of affected)
                emitQueueStatus(s);
            if (!session.activeRoomCode)
                return;
            const room = store.rooms.get(session.activeRoomCode);
            if (!room)
                return;
            const player = room.players.get(session.playerId);
            if (!player || player.socketId !== socket.id)
                return;
            const now = Date.now();
            player.connected = false;
            player.socketId = null;
            player.disconnectedAt = now;
            player.reconnectDeadline = now + config.disconnectGraceMs;
            player.lastSeen = now;
            room.updatedAt = now;
            store.saveSnapshot();
            io.to(room.roomCode).emit('player:disconnected', {
                roomCode: room.roomCode,
                playerId: session.playerId,
                name: player.name,
                reconnectDeadline: player.reconnectDeadline,
            });
            emitRoomState(room);
        });
    });
    async function close() {
        clearInterval(sweepInterval);
        await new Promise((resolve) => io.close(() => resolve()));
        await new Promise((resolve) => {
            if (httpServer.listening) {
                httpServer.close(() => resolve());
            }
            else {
                resolve();
            }
        });
    }
    return { app, httpServer, io, store, matchmaker, config, close };
}
// Direct CLI entrypoint
const isMain = typeof process.argv[1] === 'string' &&
    (process.argv[1].endsWith('index.js') || process.argv[1].endsWith('index.ts'));
if (isMain) {
    const srv = createLudoServer();
    srv.httpServer.listen(srv.config.port, '0.0.0.0', () => {
        console.log(`[LudoX Server] Listening on port ${srv.config.port} (${srv.config.nodeEnv})`);
        console.log(`[LudoX Server] Health: http://localhost:${srv.config.port}/health`);
        console.log(`[LudoX Server] Invite base: ${srv.config.inviteBaseUrl}/join/<6-digit-code>`);
    });
    const shutdown = () => {
        console.log('[LudoX Server] Shutting down gracefully...');
        srv.store.saveSnapshot();
        srv.close().then(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
//# sourceMappingURL=index.js.map