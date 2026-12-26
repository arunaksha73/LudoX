import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createLudoServer, type LudoServerInstance } from '../src/index.js';
import { normalizeLiveKitUrl } from '../src/livekit.js';
import type { ChatMessage } from '../src/roomStore.js';

interface TestClient {
  socket: Socket;
  playerId: string;
  token: string;
  emitAck: (event: string, payload?: unknown) => Promise<Record<string, unknown>>;
}

const TEST_LIVEKIT_URL = 'wss://example-test.livekit.cloud';
const TEST_LIVEKIT_KEY = 'API_TEST_KEY_ID';
const TEST_LIVEKIT_SECRET = 'test_secret_placeholder_must_be_long_enough_for_hs256_signing_123456';

async function connectClient(baseUrl: string, name: string, avatar = 'crown'): Promise<TestClient> {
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
  const authRes = await emitAck('session:auth', { name, avatar });
  assert.equal(authRes.ok, true);
  return {
    socket,
    playerId: String(authRes.playerId),
    token: String(authRes.reconnectToken),
    emitAck,
  };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('LiveKit token endpoint & room isolation', () => {
  let srv: LudoServerInstance;
  let baseUrl = '';

  before(async () => {
    srv = createLudoServer({
      configOverrides: {
        port: 0,
        livekitUrl: TEST_LIVEKIT_URL,
        livekitApiKey: TEST_LIVEKIT_KEY,
        livekitApiSecret: TEST_LIVEKIT_SECRET,
        livekitTokenTtlSec: 1800,
      },
    });
    await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(srv.httpServer.address() as AddressInfo).port}`;
  });

  after(async () => {
    await srv.close();
  });

  it('validates auth, room membership, isolation, departed/finished rejection, and JWT grants', async () => {
    const a1 = await connectClient(baseUrl, 'RoomA1');
    const a2 = await connectClient(baseUrl, 'RoomA2');
    const b1 = await connectClient(baseUrl, 'RoomB1');

    const crA = await a1.emitAck('room:create', { maxPlayers: 4 });
    const codeA = String(crA.roomCode);
    assert.equal((await a2.emitAck('room:join', { roomCode: codeA })).ok, true);

    const crB = await b1.emitAck('room:create', { maxPlayers: 2 });
    const codeB = String(crB.roomCode);

    // Invalid room code -> 400
    const badCodeRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: 'abc', playerId: a1.playerId, reconnectToken: a1.token }),
    });
    assert.equal(badCodeRes.status, 400);

    // Missing / invalid credentials -> 401
    const noAuthRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeA }),
    });
    assert.equal(noAuthRes.status, 401);

    const forgedRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeA, playerId: a1.playerId, reconnectToken: '0'.repeat(64) }),
    });
    assert.equal(forgedRes.status, 401);

    // Non-existent room -> 404
    const missingRoomRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: '000000', playerId: a1.playerId, reconnectToken: a1.token }),
    });
    assert.equal(missingRoomRes.status, 404);

    // Cross-room access (Room B player requesting Room A token) -> 403
    const crossRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeA, playerId: b1.playerId, reconnectToken: b1.token }),
    });
    assert.equal(crossRes.status, 403);

    // Valid Room A token -> 200 with strict LiveKit grant and NO secrets in body
    const okARes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeA, playerId: a1.playerId, reconnectToken: a1.token }),
    });
    assert.equal(okARes.status, 200);
    const rawTextA = await okARes.text();
    assert.ok(!rawTextA.includes(TEST_LIVEKIT_SECRET), 'Response must never expose API secret');
    assert.ok(!rawTextA.includes(TEST_LIVEKIT_KEY), 'Response must never expose API key');
    const jsonA = JSON.parse(rawTextA) as { serverUrl: string; token: string };
    assert.equal(jsonA.serverUrl, TEST_LIVEKIT_URL);
    const claimsA = decodeJwtPayload(jsonA.token);
    assert.equal(claimsA.sub, a1.playerId);
    assert.equal(claimsA.name, 'RoomA1');
    const videoA = claimsA.video as Record<string, unknown>;
    assert.equal(videoA.room, `LudoX_${codeA}`);
    assert.equal(videoA.roomJoin, true);
    assert.equal(videoA.canPublish, true);
    assert.deepEqual(videoA.canPublishSources, ['microphone']);
    assert.equal(videoA.canSubscribe, true);
    assert.equal(videoA.canPublishData, false);
    assert.ok(Number(claimsA.exp) > Number(claimsA.nbf));

    // Room B gets a completely isolated LiveKit room name
    const okBRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeB, playerId: b1.playerId, reconnectToken: b1.token }),
    });
    assert.equal(okBRes.status, 200);
    const jsonB = (await okBRes.json()) as { serverUrl: string; token: string };
    const claimsB = decodeJwtPayload(jsonB.token);
    assert.equal((claimsB.video as Record<string, unknown>).room, `LudoX_${codeB}`);
    assert.notEqual(
      (claimsA.video as Record<string, unknown>).room,
      (claimsB.video as Record<string, unknown>).room
    );

    // Departed player in active match cannot mint new voice tokens -> 403
    assert.equal((await a2.emitAck('room:ready', { ready: true })).ok, true);
    assert.equal((await a1.emitAck('room:start')).ok, true);
    assert.equal((await a2.emitAck('room:leave')).ok, true);

    const departedRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeA, playerId: a2.playerId, reconnectToken: a2.token }),
    });
    assert.equal(departedRes.status, 403);

    // Finished room (a2 left 2P match) cannot mint tokens for remaining player either -> 403
    const finishedRes = await fetch(`${baseUrl}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode: codeA, playerId: a1.playerId, reconnectToken: a1.token }),
    });
    assert.equal(finishedRes.status, 403);

    a1.socket.disconnect();
    a2.socket.disconnect();
    b1.socket.disconnect();
  });

  it('returns 503 when LiveKit env vars are missing', async () => {
    const unconf = createLudoServer({
      configOverrides: { port: 0, livekitUrl: '', livekitApiKey: '', livekitApiSecret: '' },
    });
    await new Promise<void>((resolve) => unconf.httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(unconf.httpServer.address() as AddressInfo).port}`;
    try {
      const p = await connectClient(url, 'SoloVoice');
      const cr = await p.emitAck('room:create', { maxPlayers: 2 });
      const res = await fetch(`${url}/api/livekit/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: cr.roomCode, playerId: p.playerId, reconnectToken: p.token }),
      });
      assert.equal(res.status, 503);
      p.socket.disconnect();
    } finally {
      await unconf.close();
    }
  });

  it('normalizes LiveKit URLs and rejects invalid ones with 503', async () => {
    assert.equal(normalizeLiveKitUrl('wss://example.livekit.cloud/'), 'wss://example.livekit.cloud');
    assert.equal(normalizeLiveKitUrl('wss://example.livekit.cloud/rtc'), 'wss://example.livekit.cloud');
    assert.equal(normalizeLiveKitUrl('wss://example.livekit.cloud/rtc/v1'), 'wss://example.livekit.cloud');
    assert.equal(normalizeLiveKitUrl('wss://example.livekit.cloud/rtc/validate'), 'wss://example.livekit.cloud');
    assert.equal(normalizeLiveKitUrl('"https://example.livekit.cloud/rtc/"'), 'wss://example.livekit.cloud');
    assert.equal(normalizeLiveKitUrl("  'wss://example.livekit.cloud/livekit/rtc/v1?foo=bar'  "), 'wss://example.livekit.cloud/livekit');
    assert.equal(normalizeLiveKitUrl('http://127.0.0.1:7880/rtc'), 'ws://127.0.0.1:7880');
    assert.equal(normalizeLiveKitUrl('not-a-url'), '');
    assert.equal(normalizeLiveKitUrl('ftp://example.livekit.cloud'), '');
    assert.equal(normalizeLiveKitUrl('wss://'), '');

    const withRtcSuffix = createLudoServer({
      configOverrides: {
        port: 0,
        livekitUrl: '"https://example-test.livekit.cloud/rtc/"',
        livekitApiKey: TEST_LIVEKIT_KEY,
        livekitApiSecret: TEST_LIVEKIT_SECRET,
      },
    });
    await new Promise<void>((resolve) => withRtcSuffix.httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(withRtcSuffix.httpServer.address() as AddressInfo).port}`;
    try {
      const p = await connectClient(url, 'NormalizedVoice');
      const cr = await p.emitAck('room:create', { maxPlayers: 2 });
      const res = await fetch(`${url}/api/livekit/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: cr.roomCode, playerId: p.playerId, reconnectToken: p.token }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { serverUrl: string; token: string };
      assert.equal(body.serverUrl, 'wss://example-test.livekit.cloud');
      assert.equal(body.token.split('.').length, 3);
      p.socket.disconnect();
    } finally {
      await withRtcSuffix.close();
    }

    const badUrl = createLudoServer({
      configOverrides: {
        port: 0,
        livekitUrl: 'ftp://example-test.livekit.cloud',
        livekitApiKey: TEST_LIVEKIT_KEY,
        livekitApiSecret: TEST_LIVEKIT_SECRET,
      },
    });
    await new Promise<void>((resolve) => badUrl.httpServer.listen(0, '127.0.0.1', resolve));
    const badBase = `http://127.0.0.1:${(badUrl.httpServer.address() as AddressInfo).port}`;
    try {
      const p = await connectClient(badBase, 'BadUrlVoice');
      const cr = await p.emitAck('room:create', { maxPlayers: 2 });
      const res = await fetch(`${badBase}/api/livekit/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: cr.roomCode, playerId: p.playerId, reconnectToken: p.token }),
      });
      assert.equal(res.status, 503);
      p.socket.disconnect();
    } finally {
      await badUrl.close();
    }
  });
});

describe('Socket.IO room-isolated chat messaging', () => {
  let srv: LudoServerInstance;
  let baseUrl = '';

  before(async () => {
    srv = createLudoServer({ configOverrides: { port: 0 } });
    await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(srv.httpServer.address() as AddressInfo).port}`;
  });

  after(async () => {
    await srv.close();
  });

  it('isolates rooms, prevents spoofing, validates length, serves history, and rate-limits spam', async () => {
    const a1 = await connectClient(baseUrl, 'Alice', 'crown');
    const a2 = await connectClient(baseUrl, 'Bob', 'star');
    const b1 = await connectClient(baseUrl, 'Eve', 'bolt');
    const loner = await connectClient(baseUrl, 'NoRoom', 'pets');

    // Player not in a room cannot send or read chat
    assert.equal((await loner.emitAck('chat:send', { text: 'hello' })).ok, false);
    assert.equal((await loner.emitAck('chat:history:request')).ok, false);

    const crA = await a1.emitAck('room:create', { maxPlayers: 2 });
    const codeA = String(crA.roomCode);
    await a2.emitAck('room:join', { roomCode: codeA });

    const crB = await b1.emitAck('room:create', { maxPlayers: 2 });
    const codeB = String(crB.roomCode);

    const bReceived: ChatMessage[] = [];
    b1.socket.on('chat:message', (m: ChatMessage) => bReceived.push(m));

    const a2Promise = new Promise<ChatMessage>((resolve) => {
      a2.socket.once('chat:message', resolve);
    });

    // Attempt to spoof senderId, senderName, and target roomCode B -> server MUST ignore them
    const sendOk = await a1.emitAck('chat:send', {
      text: 'Hello team! 🎲🔥',
      senderId: b1.playerId,
      senderName: 'Spoofed',
      roomCode: codeB,
    });
    assert.equal(sendOk.ok, true);
    const msg = await a2Promise;
    assert.equal(msg.roomCode, codeA);
    assert.equal(msg.senderId, a1.playerId);
    assert.equal(msg.senderName, 'Alice');
    assert.equal(msg.senderAvatar, 'crown');
    assert.equal(msg.text, 'Hello team! 🎲🔥');
    assert.ok(typeof msg.id === 'string' && msg.id.length > 0);
    assert.ok(typeof msg.ts === 'number' && msg.ts > 0);

    // Invalid messages rejected
    assert.equal((await a1.emitAck('chat:send', { text: '   ' })).ok, false);
    assert.equal((await a1.emitAck('chat:send', { text: 12345 })).ok, false);
    assert.equal((await a1.emitAck('chat:send', { text: 'x'.repeat(501) })).ok, false);

    // Exact 500-char limit accepted (msg #2)
    assert.equal((await a1.emitAck('chat:send', { text: 'y'.repeat(500) })).ok, true);

    // History returns only Room A messages
    const histA = await a2.emitAck('chat:history:request');
    assert.equal(histA.ok, true);
    assert.equal((histA.messages as ChatMessage[]).length, 2);
    const histB = await b1.emitAck('chat:history:request');
    assert.equal(histB.ok, true);
    assert.equal((histB.messages as ChatMessage[]).length, 0);

    // Rate limit: 5 messages per 5s window -> 6th message rejected
    // Note: 3 valid + 3 invalid calls? Wait: invalid calls consume rate limit slot too because rate limit runs first!
    // Use fresh player a2 who hasn't sent any messages yet:
    for (let i = 1; i <= 5; i++) {
      const r = await a2.emitAck('chat:send', { text: `msg ${i}` });
      assert.equal(r.ok, true, `Expected message #${i} to pass rate limit`);
    }
    const blocked = await a2.emitAck('chat:send', { text: 'spam 6' });
    assert.equal(blocked.ok, false);

    // Wait briefly and confirm Room B never saw any Room A message
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(bReceived.length, 0);

    a1.socket.disconnect();
    a2.socket.disconnect();
    b1.socket.disconnect();
    loner.socket.disconnect();
  });
});
