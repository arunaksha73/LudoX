import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createLudoServer, type LudoServerInstance } from '../src/index.js';
import type { PublicRoomView } from '../src/roomStore.js';

interface TestClient {
  socket: Socket;
  playerId: string;
  emitAck: (event: string, payload?: unknown) => Promise<Record<string, unknown>>;
}

let srv: LudoServerInstance;
let baseUrl = '';

async function connectClient(name: string): Promise<TestClient> {
  const socket = ioClient(baseUrl, {
    transports: ['websocket'],
    reconnection: false,
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  const emitAck = (event: string, payload?: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      socket.emit(event, payload ?? {}, (res: Record<string, unknown>) => resolve(res));
    });
  const authRes = await emitAck('session:auth', { name, avatar: 'crown' });
  assert.equal(authRes.ok, true);
  return {
    socket,
    playerId: String(authRes.playerId),
    emitAck,
  };
}

before(async () => {
  srv = createLudoServer({
    configOverrides: {
      port: 0,
      inviteBaseUrl: 'https://play.ludox.app',
      publicBaseUrl: 'https://play.ludox.app',
      disconnectGraceMs: 2500,
      turnTimeoutMs: 5000,
    },
  });
  await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const addr = srv.httpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await srv.close();
});

describe('Online Quick Emoji Reactions', () => {
  it('rejects senders not in an active room', async () => {
    const outsider = await connectClient('Outsider');
    const noRoomRes = await outsider.emitAck('room:reaction', { reactionId: 'thumbs_up' });
    assert.equal(noRoomRes.ok, false);

    // Waiting room before match start is also rejected
    const host = await connectClient('HostWait');
    const cr = await host.emitAck('room:create', { maxPlayers: 2 });
    assert.equal(cr.ok, true);
    const waitingRes = await host.emitAck('room:reaction', { reactionId: 'thumbs_up' });
    assert.equal(waitingRes.ok, false);

    outsider.socket.disconnect();
    host.socket.disconnect();
  });

  it('broadcasts valid reactions using session sender/room, rejects invalid IDs, enforces 3s per-player rate limit, and leaves game state untouched', async () => {
    const a = await connectClient('ReactA');
    const b = await connectClient('ReactB');
    const outsider = await connectClient('Spectator');

    const cr = await a.emitAck('room:create', { maxPlayers: 2 });
    const code = String(cr.roomCode);
    assert.equal((await b.emitAck('room:join', { roomCode: code })).ok, true);
    assert.equal((await b.emitAck('room:ready', { ready: true })).ok, true);
    const started = await a.emitAck('room:start');
    assert.equal(started.ok, true);
    const roomBefore = started.room as PublicRoomView;

    // Invalid reaction IDs are rejected without burning cooldown
    for (const badPayload of [
      { reactionId: 'skull' },
      { reactionId: '👍' },
      { reactionId: '' },
      { reactionId: 123 },
      {},
      null,
    ]) {
      const badRes = await a.emitAck('room:reaction', badPayload);
      assert.equal(badRes.ok, false);
    }

    // Valid reaction broadcasts to all players; spoofed playerId/roomCode in payload are ignored
    let outsiderGotReaction = false;
    outsider.socket.once('room:reaction', () => {
      outsiderGotReaction = true;
    });

    const aRecvP = new Promise<Record<string, unknown>>((resolve) =>
      a.socket.once('room:reaction', (d: Record<string, unknown>) => resolve(d))
    );
    const bRecvP = new Promise<Record<string, unknown>>((resolve) =>
      b.socket.once('room:reaction', (d: Record<string, unknown>) => resolve(d))
    );

    const okRes = await a.emitAck('room:reaction', {
      reactionId: 'party',
      playerId: b.playerId,
      roomCode: '999999',
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.reactionId, 'party');

    const [aEvt, bEvt] = await Promise.all([aRecvP, bRecvP]);
    assert.equal(aEvt.playerId, a.playerId);
    assert.equal(aEvt.reactionId, 'party');
    assert.equal(typeof aEvt.ts, 'number');
    assert.equal(bEvt.playerId, a.playerId);
    assert.equal(bEvt.reactionId, 'party');

    // Rate limit: immediate second reaction from player A is rejected
    const limitedRes = await a.emitAck('room:reaction', { reactionId: 'laugh' });
    assert.equal(limitedRes.ok, false);

    // Rate limit is per-player: player B can still react right away
    const aRecv2P = new Promise<Record<string, unknown>>((resolve) =>
      a.socket.once('room:reaction', (d: Record<string, unknown>) => resolve(d))
    );
    const bOk = await b.emitAck('room:reaction', { reactionId: 'wow' });
    assert.equal(bOk.ok, true);
    const bEvt2 = await aRecv2P;
    assert.equal(bEvt2.playerId, b.playerId);
    assert.equal(bEvt2.reactionId, 'wow');

    // Game state, sequence, and turn timers remain untouched; outsider received nothing
    const roomAfter = srv.store.toPublicView(srv.store.rooms.get(code)!);
    assert.equal(roomAfter.turnStartedAt, roomBefore.turnStartedAt);
    assert.equal(roomAfter.turnDeadline, roomBefore.turnDeadline);
    assert.equal(roomAfter.updatedAt, roomBefore.updatedAt);
    assert.deepEqual(roomAfter.lastDiceRoll, roomBefore.lastDiceRoll);
    assert.deepEqual(roomAfter.lastAction, roomBefore.lastAction);
    assert.equal(outsiderGotReaction, false);

    // After 3s cooldown, player A can react again
    await new Promise((r) => setTimeout(r, 3100));
    const afterCooldown = await a.emitAck('room:reaction', { reactionId: 'angry' });
    assert.equal(afterCooldown.ok, true);

    a.socket.disconnect();
    b.socket.disconnect();
    outsider.socket.disconnect();
  });
});
