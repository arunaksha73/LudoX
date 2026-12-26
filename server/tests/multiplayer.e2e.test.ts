import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createLudoServer, type LudoServerInstance } from '../src/index.js';
import type { PublicRoomView } from '../src/roomStore.js';

interface TestClient {
  socket: Socket;
  playerId: string;
  token: string;
  emitAck: (event: string, payload?: unknown) => Promise<Record<string, unknown>>;
}

let srv: LudoServerInstance;
let baseUrl = '';
const rollQueue: number[] = [];

function queueRolls(...vals: number[]): void {
  rollQueue.push(...vals);
}

async function connectClient(
  name: string,
  auth?: { playerId?: string; reconnectToken?: string }
): Promise<TestClient> {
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
  const authRes = await emitAck('session:auth', {
    name,
    avatar: 'crown',
    ...auth,
  });
  assert.equal(authRes.ok, true);
  return {
    socket,
    playerId: String(authRes.playerId),
    token: String(authRes.reconnectToken),
    emitAck,
  };
}

before(async () => {
  srv = createLudoServer({
    configOverrides: {
      port: 0,
      inviteBaseUrl: 'https://play.ludox.app',
      publicBaseUrl: 'https://play.ludox.app',
      apkDownloadUrl: 'https://github.com/arunaksha73/ludox/releases/latest',
      androidSha256Fingerprints: ['AA:BB:CC:DD'],
      disconnectGraceMs: 2500,
      turnTimeoutMs: 5000,
    },
    rng: () => (rollQueue.length > 0 ? rollQueue.shift()! : 3),
  });
  await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const addr = srv.httpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await srv.close();
});

describe('LudoX HTTP endpoints & App Links', () => {
  it('serves /health and /.well-known/assetlinks.json', async () => {
    const h = await fetch(`${baseUrl}/health`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(h.ok, true);

    const al = (await fetch(`${baseUrl}/.well-known/assetlinks.json`).then((r) =>
      r.json()
    )) as Array<{ target: { package_name: string; sha256_cert_fingerprints: string[] } }>;
    assert.equal(al[0].target.package_name, 'com.ludotable.game');
    assert.deepEqual(al[0].target.sha256_cert_fingerprints, ['AA:BB:CC:DD']);
  });

  it('serves /join/:roomCode fallback HTML with APK download link and room validation', async () => {
    const c1 = await connectClient('Alice');
    const created = await c1.emitAck('room:create', { maxPlayers: 2 });
    const code = String(created.roomCode);
    assert.match(code, /^\d{6}$/);

    const htmlRes = await fetch(`${baseUrl}/join/${code}`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes(code));
    assert.ok(html.includes('Download LudoX APK'));
    assert.ok(html.includes('https://github.com/arunaksha73/ludox/releases/latest'));

    const missing = await fetch(`${baseUrl}/api/rooms/999999`);
    assert.equal(missing.status, 404);
    c1.socket.disconnect();
  });
});

describe('Rooms, Validation, Ready/Start & Authoritative Gameplay', () => {
  it('supports 2P room lifecycle, anti-cheat rejection, capture, triple-6, and reconnect', async () => {
    const p1 = await connectClient('Maya');
    const p2 = await connectClient('Leo');

    const created = await p1.emitAck('room:create', { maxPlayers: 2 });
    assert.equal(created.ok, true);
    const code = String(created.roomCode);
    assert.equal(created.inviteUrl, `https://play.ludox.app/join/${code}`);

    // Invalid code error
    const badCode = await p2.emitAck('room:join', { roomCode: 'ABC' });
    assert.equal(badCode.ok, false);

    // Join valid room
    const joined = await p2.emitAck('room:join', { roomCode: code });
    assert.equal(joined.ok, true);

    // Full room error
    const p3 = await connectClient('Extra');
    const fullErr = await p3.emitAck('room:join', { roomCode: code });
    assert.equal(fullErr.ok, false);
    assert.match(String(fullErr.error), /full/i);
    p3.socket.disconnect();

    // Non-host cannot start
    const nonHostStart = await p2.emitAck('room:start');
    assert.equal(nonHostStart.ok, false);

    // Host cannot start until guest is Ready
    const unreadyStart = await p1.emitAck('room:start');
    assert.equal(unreadyStart.ok, false);

    assert.equal((await p2.emitAck('room:ready', { ready: true })).ok, true);
    const started = await p1.emitAck('room:start');
    assert.equal(started.ok, true);

    // Already-started room rejects new joiner
    const p4 = await connectClient('Late');
    const startedErr = await p4.emitAck('room:join', { roomCode: code });
    assert.equal(startedErr.ok, false);
    assert.match(String(startedErr.error), /started/i);
    p4.socket.disconnect();

    // Anti-cheat: wrong turn rejected
    const wrongTurn = await p2.emitAck('game:roll', { actionId: 'wt-1', diceValue: 6 });
    assert.equal(wrongTurn.ok, false);

    // Anti-cheat: client cannot forge diceValue (server RNG forces 6!)
    queueRolls(6);
    const r1 = await p1.emitAck('game:roll', { actionId: 'roll-1', diceValue: 1 });
    assert.equal(r1.ok, true);
    assert.equal(r1.roll, 6);

    // Duplicate actionId is safely idempotent
    const dup = await p1.emitAck('game:roll', { actionId: 'roll-1' });
    assert.equal(dup.ok, true);
    assert.equal(dup.duplicate, true);

    // Invalid pawn index rejected
    const badPawn = await p1.emitAck('game:move', { pawnIdx: 9, actionId: 'bad-p' });
    assert.equal(badPawn.ok, false);

    // Exit pawn 0 (bonus turn from 6)
    const m1 = await p1.emitAck('game:move', { pawnIdx: 0, actionId: 'mv-1' });
    assert.equal(m1.ok, true);

    // Two more 6s -> triple-6 penalty forfeits turn to Leo!
    queueRolls(6);
    await p1.emitAck('game:roll', { actionId: 'r-6b' });
    await p1.emitAck('game:move', { pawnIdx: 0, actionId: 'm-6b' });
    queueRolls(6);
    const forfeit = await p1.emitAck('game:roll', { actionId: 'r-6c' });
    assert.equal(forfeit.ok, true);
    assert.equal(forfeit.forfeited, true);

    // Reconnect test: Leo drops socket, reconnects with persistent token (NOT socket.id)
    p2.socket.disconnect();
    await new Promise((r) => setTimeout(r, 80));

    // Invalid token must be rejected
    const p2Bad = await connectClient('Attacker');
    const badReconn = await p2Bad.emitAck('room:reconnect', {
      roomCode: code,
      playerId: p2.playerId,
      reconnectToken: '0'.repeat(64),
    });
    assert.equal(badReconn.ok, false);
    p2Bad.socket.disconnect();

    // Valid reconnect restores Leo seamlessly into the active match!
    const p2Back = await connectClient('Leo', {
      playerId: p2.playerId,
      reconnectToken: p2.token,
    });
    const reconn = await p2Back.emitAck('room:reconnect', {
      roomCode: code,
      playerId: p2.playerId,
      reconnectToken: p2.token,
    });
    assert.equal(reconn.ok, true);
    const roomView = reconn.room as PublicRoomView;
    assert.equal(roomView.currentTurn, p2.playerId);
    assert.equal(roomView.players.find((p) => p.playerId === p2.playerId)?.connected, true);

    // Now Leo rolls 6 and moves out!
    queueRolls(6);
    const rLeo = await p2Back.emitAck('game:roll', { actionId: 'leo-r1' });
    assert.equal(rLeo.roll, 6);
    const mLeo = await p2Back.emitAck('game:move', { pawnIdx: 0, actionId: 'leo-m1' });
    assert.equal(mLeo.ok, true);

    p1.socket.disconnect();
    p2Back.socket.disconnect();
  });

  it('supports 3P and 4P rooms and Quick Matchmaking (real players only + cancel)', async () => {
    // Cancel matchmaking test
    const q1 = await connectClient('SoloWaiter');
    const search = await q1.emitAck('matchmaking:join', { targetPlayers: 2 });
    assert.equal(search.status, 'searching');
    assert.equal(search.queueCount, 1);
    await q1.emitAck('matchmaking:cancel');
    assert.equal(srv.matchmaker.getQueueSize(2), 0);
    q1.socket.disconnect();

    // Real 2P Quick Matchmaking
    const mA = await connectClient('Alice');
    const mB = await connectClient('Bob');
    const matchedPromise = new Promise<Record<string, unknown>>((resolve) => {
      mA.socket.once('matchmaking:matched', resolve);
    });
    await mA.emitAck('matchmaking:join', { targetPlayers: 2 });
    const bRes = await mB.emitAck('matchmaking:join', { targetPlayers: 2 });
    assert.equal(bRes.status, 'matched');
    const aMatched = await matchedPromise;
    assert.equal((aMatched.room as PublicRoomView).status, 'playing');
    mA.socket.disconnect();
    mB.socket.disconnect();

    // 4-player room creation & start
    const c = await Promise.all([
      connectClient('P1'),
      connectClient('P2'),
      connectClient('P3'),
      connectClient('P4'),
    ]);
    const cr4 = await c[0].emitAck('room:create', { maxPlayers: 4 });
    const code4 = String(cr4.roomCode);
    for (let i = 1; i < 4; i++) {
      assert.equal((await c[i].emitAck('room:join', { roomCode: code4 })).ok, true);
      assert.equal((await c[i].emitAck('room:ready', { ready: true })).ok, true);
    }
    const start4 = await c[0].emitAck('room:start');
    assert.equal(start4.ok, true);
    const room4 = start4.room as PublicRoomView;
    assert.equal(room4.players.length, 4);
    assert.deepEqual(
      room4.players.map((p) => ({ color: p.color, seatIndex: p.seatIndex })),
      [
        { color: 'red', seatIndex: 0 },
        { color: 'green', seatIndex: 1 },
        { color: 'yellow', seatIndex: 2 },
        { color: 'blue', seatIndex: 3 },
      ]
    );
    c.forEach((x) => x.socket.disconnect());
  });

  it('seats 2 players diagonally opposite in 2P, 3P, and 4P rooms and preserves seats on leave/reconnect', async () => {
    const a = await connectClient('HostSeat');
    const b = await connectClient('GuestSeat');
    const c = await connectClient('ThirdSeat');

    // 1. 2P room: red (0) vs yellow (2) diagonally opposite, identical on both clients
    const cr2 = await a.emitAck('room:create', { maxPlayers: 2 });
    const code2 = String(cr2.roomCode);
    const bStateP = new Promise<PublicRoomView>((resolve) => {
      a.socket.once('room:state', (v: PublicRoomView) => resolve(v));
    });
    const j2 = await b.emitAck('room:join', { roomCode: code2 });
    const aView2 = await bStateP;
    const bView2 = j2.room as PublicRoomView;
    const expected2 = [
      { playerId: a.playerId, color: 'red', seatIndex: 0 },
      { playerId: b.playerId, color: 'yellow', seatIndex: 2 },
    ];
    assert.deepEqual(
      aView2.players.map((p) => ({ playerId: p.playerId, color: p.color, seatIndex: p.seatIndex })),
      expected2
    );
    assert.deepEqual(
      bView2.players.map((p) => ({ playerId: p.playerId, color: p.color, seatIndex: p.seatIndex })),
      expected2
    );
    assert.deepEqual(aView2.turnOrder, [a.playerId, b.playerId]);

    // Host leaves waiting room -> remaining guest stays yellow (2), new joiner takes red (0) opposite
    await a.emitAck('room:leave');
    const jReplacement = await c.emitAck('room:join', { roomCode: code2 });
    assert.deepEqual(
      (jReplacement.room as PublicRoomView).players.map((p) => ({ playerId: p.playerId, color: p.color, seatIndex: p.seatIndex })),
      [
        { playerId: c.playerId, color: 'red', seatIndex: 0 },
        { playerId: b.playerId, color: 'yellow', seatIndex: 2 },
      ]
    );
    await c.emitAck('room:leave');
    await b.emitAck('room:leave');

    // 2. Default 4P Private Room started with only 2 players -> STILL red (0) opposite yellow (2)!
    const cr4 = await a.emitAck('room:create', { maxPlayers: 4 });
    const code4 = String(cr4.roomCode);
    await b.emitAck('room:join', { roomCode: code4 });
    await b.emitAck('room:ready', { ready: true });
    const start2in4 = await a.emitAck('room:start');
    assert.equal(start2in4.ok, true);
    const r2in4 = start2in4.room as PublicRoomView;
    assert.deepEqual(
      r2in4.players.map((p) => ({ playerId: p.playerId, color: p.color, seatIndex: p.seatIndex })),
      expected2
    );

    // Reconnect mid-match preserves exact color & seatIndex
    b.socket.disconnect();
    await new Promise((r) => setTimeout(r, 80));
    const bReconn = await connectClient('GuestSeat', { playerId: b.playerId, reconnectToken: b.token });
    const rec = await bReconn.emitAck('room:reconnect', {
      roomCode: code4,
      playerId: b.playerId,
      reconnectToken: b.token,
    });
    assert.equal(rec.ok, true);
    assert.deepEqual(
      (rec.room as PublicRoomView).players.map((p) => ({ playerId: p.playerId, color: p.color, seatIndex: p.seatIndex })),
      expected2
    );

    // 3. 3P room with 3 players -> sorted clockwise red (0), green (1), yellow (2)
    await a.emitAck('room:leave');
    await bReconn.emitAck('room:leave');
    const cr3 = await a.emitAck('room:create', { maxPlayers: 3 });
    const code3 = String(cr3.roomCode);
    await bReconn.emitAck('room:join', { roomCode: code3 });
    await c.emitAck('room:join', { roomCode: code3 });
    await bReconn.emitAck('room:ready', { ready: true });
    await c.emitAck('room:ready', { ready: true });
    const s3 = await a.emitAck('room:start');
    assert.equal(s3.ok, true);
    assert.deepEqual(
      (s3.room as PublicRoomView).players.map((p) => ({ color: p.color, seatIndex: p.seatIndex })),
      [
        { color: 'red', seatIndex: 0 },
        { color: 'green', seatIndex: 1 },
        { color: 'yellow', seatIndex: 2 },
      ]
    );

    a.socket.disconnect();
    bReconn.socket.disconnect();
    c.socket.disconnect();
  });

  it('blocks rejoining finished or departed matches while allowing reconnect after disconnect', async () => {
    const isolated = createLudoServer({
      configOverrides: { port: 0, disconnectGraceMs: 2500, turnTimeoutMs: 5000 },
    });
    await new Promise<void>((resolve) => isolated.httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(isolated.httpServer.address() as AddressInfo).port}`;
    const connectIso = async (name: string, auth?: { playerId?: string; reconnectToken?: string }): Promise<TestClient> => {
      const socket = ioClient(url, { transports: ['websocket'], reconnection: false });
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      const emitAck = (event: string, payload?: unknown) =>
        new Promise<Record<string, unknown>>((resolve) => {
          socket.emit(event, payload ?? {}, (res: Record<string, unknown>) => resolve(res));
        });
      const authRes = await emitAck('session:auth', { name, avatar: 'crown', ...auth });
      assert.equal(authRes.ok, true);
      return { socket, playerId: String(authRes.playerId), token: String(authRes.reconnectToken), emitAck };
    };

    try {
      const p1 = await connectIso('Stay1');
      const p2 = await connectIso('Stay2');
      const p3 = await connectIso('Leave3');

      // 3P active match: p3 explicitly leaves, p2 only disconnects
      const cr3 = await p1.emitAck('room:create', { maxPlayers: 3 });
      const code3 = String(cr3.roomCode);
      await p2.emitAck('room:join', { roomCode: code3 });
      await p3.emitAck('room:join', { roomCode: code3 });
      await p2.emitAck('room:ready', { ready: true });
      await p3.emitAck('room:ready', { ready: true });
      assert.equal((await p1.emitAck('room:start')).ok, true);

      // p3 explicitly leaves -> departed -> blocked on both room:reconnect and room:join
      assert.equal((await p3.emitAck('room:leave')).ok, true);
      assert.equal(
        (await p3.emitAck('room:reconnect', { roomCode: code3, playerId: p3.playerId, reconnectToken: p3.token })).ok,
        false
      );
      assert.equal((await p3.emitAck('room:join', { roomCode: code3 })).ok, false);
      const p3Auth = await p3.emitAck('session:auth', { playerId: p3.playerId, reconnectToken: p3.token });
      assert.equal(p3Auth.activeRoomCode, null);

      // p2 only disconnects -> still allowed to reconnect via room:reconnect AND room:join
      p2.socket.disconnect();
      await new Promise((r) => setTimeout(r, 80));
      const p2Back = await connectIso('Stay2', { playerId: p2.playerId, reconnectToken: p2.token });
      assert.equal(
        (await p2Back.emitAck('room:reconnect', { roomCode: code3, playerId: p2.playerId, reconnectToken: p2.token })).ok,
        true
      );
      assert.equal((await p2Back.emitAck('room:join', { roomCode: code3 })).ok, true);

      // p2 leaves remaining 2-player active match -> match becomes finished; neither player may rejoin
      assert.equal((await p2Back.emitAck('room:leave')).ok, true);
      assert.equal(
        (await p1.emitAck('room:reconnect', { roomCode: code3, playerId: p1.playerId, reconnectToken: p1.token })).ok,
        false
      );
      assert.equal((await p1.emitAck('room:join', { roomCode: code3 })).ok, false);
      const p1Auth = await p1.emitAck('session:auth', { playerId: p1.playerId, reconnectToken: p1.token });
      assert.equal(p1Auth.activeRoomCode, null);

      p1.socket.disconnect();
      p2Back.socket.disconnect();
      p3.socket.disconnect();
    } finally {
      await isolated.close();
    }
  });

  it('rejects malformed input types and prevents pawnIdx coercion and name/avatar clobbering', async () => {
    const isolated = createLudoServer({
      configOverrides: { port: 0, disconnectGraceMs: 2500, turnTimeoutMs: 5000 },
      rng: () => 6,
    });
    await new Promise<void>((resolve) => isolated.httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(isolated.httpServer.address() as AddressInfo).port}`;
    const connectIso = async (name: string): Promise<TestClient> => {
      const socket = ioClient(url, { transports: ['websocket'], reconnection: false });
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      const emitAck = (event: string, payload?: unknown) =>
        new Promise<Record<string, unknown>>((resolve) => {
          socket.emit(event, payload ?? {}, (res: Record<string, unknown>) => resolve(res));
        });
      const authRes = await emitAck('session:auth', { name, avatar: 'star' });
      assert.equal(authRes.ok, true);
      return { socket, playerId: String(authRes.playerId), token: String(authRes.reconnectToken), emitAck };
    };

    try {
      const a = await connectIso('ValidName');
      const b = await connectIso('Other');

      // Non-string name/avatar must not overwrite existing valid session values
      const cr = await a.emitAck('room:create', { maxPlayers: 2, name: 12345, avatar: { bad: true } });
      assert.equal(cr.ok, true);
      const roomView = cr.room as PublicRoomView;
      assert.equal(roomView.players[0].name, 'ValidName');
      assert.equal(roomView.players[0].avatar, 'star');
      const code = String(cr.roomCode);

      // Non-string roomCode/playerId/reconnectToken fail safely without crashing
      assert.equal((await b.emitAck('room:join', { roomCode: { evil: 1 } })).ok, false);
      assert.equal((await b.emitAck('room:reconnect', { roomCode: 123456, playerId: [], reconnectToken: {} })).ok, false);

      assert.equal((await b.emitAck('room:join', { roomCode: code, name: 99, avatar: false })).ok, true);
      assert.equal((await b.emitAck('room:ready', { ready: true })).ok, true);
      const started = await a.emitAck('room:start');
      assert.equal(started.ok, true);
      assert.equal((started.room as PublicRoomView).players[1].name, 'Other');
      assert.equal((started.room as PublicRoomView).players[1].avatar, 'star');

      // Roll a 6 so moving pawn 0 would be legal, then verify coerced pawnIdx values are rejected
      assert.equal((await a.emitAck('game:roll', { actionId: 'bad-idx-roll' })).ok, true);
      for (const badIdx of [null, false, '', '0', [0], 1.5, -1, 4]) {
        const res = await a.emitAck('game:move', { pawnIdx: badIdx, actionId: `bad-${String(badIdx)}` });
        assert.equal(res.ok, false, `Expected pawnIdx=${JSON.stringify(badIdx)} to be rejected`);
      }
      // Real numeric integer 0 still succeeds
      assert.equal((await a.emitAck('game:move', { pawnIdx: 0, actionId: 'good-move-0' })).ok, true);

      a.socket.disconnect();
      b.socket.disconnect();
    } finally {
      await isolated.close();
    }
  });
});
