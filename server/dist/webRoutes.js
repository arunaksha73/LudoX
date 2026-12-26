import { generateLiveKitParticipantToken, isLiveKitConfigured } from './livekit.js';
import { isValidRoomCode } from './roomStore.js';
function escapeHtml(str) {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
        return fwd.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
}
export function registerWebRoutes(app, config, store, matchmaker, limiter, startedAt) {
    // Health check for hosting platforms (Render, Railway, Fly.io, Docker)
    app.get('/health', (_req, res) => {
        res.json({
            ok: true,
            service: 'ludox-multiplayer-server',
            version: '1.0.0',
            rooms: store.rooms.size,
            sessions: store.sessions.size,
            matchmakingQueued: matchmaker.getTotalQueued(),
            uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        });
    });
    // Android App Links domain verification file
    app.get('/.well-known/assetlinks.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        const payload = [
            {
                relation: ['delegate_permission/common.handle_all_urls'],
                target: {
                    namespace: 'android_app',
                    package_name: config.androidPackageName,
                    sha256_cert_fingerprints: config.androidSha256Fingerprints,
                },
            },
        ];
        res.json(payload);
    });
    // Public room availability check (does NOT expose session IDs or reconnect tokens)
    app.get('/api/rooms/:roomCode', (req, res) => {
        const ip = getClientIp(req);
        if (!limiter.allow(`http:room:${ip}`, { max: 40, windowMs: 60_000 })) {
            res.status(429).json({ error: 'Too many requests. Please slow down.' });
            return;
        }
        const rawCode = String(req.params.roomCode || '').trim();
        if (!isValidRoomCode(rawCode)) {
            res.status(400).json({ exists: false, error: 'Room code must be 6 digits.' });
            return;
        }
        const summary = store.getRoomSummary(rawCode);
        if (!summary.exists) {
            res.status(404).json(summary);
            return;
        }
        res.json(summary);
    });
    // Authenticated LiveKit Cloud voice token endpoint (room-isolated & membership-checked)
    app.post('/api/livekit/token', async (req, res) => {
        const ip = getClientIp(req);
        if (!limiter.allow(`http:livekit:ip:${ip}`, { max: 20, windowMs: 60_000 })) {
            res.status(429).json({ error: 'Too many token requests. Please wait a moment.' });
            return;
        }
        const body = (req.body && typeof req.body === 'object' ? req.body : {});
        const rawCode = typeof body.roomCode === 'string' ? body.roomCode.trim() : '';
        const playerId = typeof body.playerId === 'string' ? body.playerId.trim() : '';
        const reconnectToken = typeof body.reconnectToken === 'string' ? body.reconnectToken.trim() : '';
        if (!isValidRoomCode(rawCode)) {
            res.status(400).json({ error: 'Valid 6-digit room code is required.' });
            return;
        }
        if (!playerId || !reconnectToken) {
            res.status(401).json({ error: 'Authentication credentials are required.' });
            return;
        }
        const session = store.verifyToken(playerId, reconnectToken);
        if (!session) {
            res.status(401).json({ error: 'Invalid or expired player session.' });
            return;
        }
        if (!limiter.allow(`http:livekit:player:${session.playerId}`, { max: 12, windowMs: 60_000 })) {
            res.status(429).json({ error: 'Too many token requests. Please slow down.' });
            return;
        }
        const room = store.rooms.get(rawCode);
        if (!room || Date.now() >= room.expiresAt) {
            res.status(404).json({ error: 'Room not found or expired.' });
            return;
        }
        if (room.status === 'finished') {
            res.status(403).json({ error: 'Voice chat is closed because this match has finished.' });
            return;
        }
        const roomPlayer = room.players.get(session.playerId);
        if (!roomPlayer || roomPlayer.departed) {
            res.status(403).json({ error: 'You are not an active member of this room.' });
            return;
        }
        if (!isLiveKitConfigured(config)) {
            res.status(503).json({ error: 'Voice chat is not configured on this server.' });
            return;
        }
        try {
            const result = await generateLiveKitParticipantToken({
                config,
                roomCode: room.roomCode,
                playerId: session.playerId,
                playerName: roomPlayer.name,
            });
            res.setHeader('Cache-Control', 'no-store');
            res.json({
                serverUrl: result.serverUrl,
                token: result.token,
            });
        }
        catch (err) {
            const errType = err instanceof Error ? err.name : typeof err;
            console.error(`[LudoX Server] LiveKit token generation failed (errorType=${errType}).`);
            res.status(500).json({ error: 'Failed to generate voice chat token.' });
        }
    });
    // WhatsApp shareable invitation link + APK fallback landing page
    app.get('/join/:roomCode', (req, res) => {
        const rawCode = String(req.params.roomCode || '').trim();
        const valid = isValidRoomCode(rawCode);
        const summary = valid ? store.getRoomSummary(rawCode) : null;
        const apkUrl = escapeHtml(config.apkDownloadUrl);
        const safeCode = escapeHtml(valid ? rawCode : '------');
        const intentUrl = valid
            ? `intent://join/${rawCode}#Intent;scheme=ludox;package=${encodeURIComponent(config.androidPackageName)};S.browser_fallback_url=${encodeURIComponent(config.apkDownloadUrl)};end`
            : config.apkDownloadUrl;
        let statusText = 'Enter this 6-digit code in LudoX to join.';
        let statusClass = 'status--neutral';
        if (!valid) {
            statusText = 'This invitation link contains an invalid room code.';
            statusClass = 'status--error';
        }
        else if (!summary || !summary.exists) {
            statusText = summary?.expired
                ? 'This room has expired. Ask your friend for a new code.'
                : 'Room not found or already closed.';
            statusClass = 'status--error';
        }
        else if (summary.started) {
            statusText = 'Match has already started. Rejoin in LudoX if you are already seated.';
            statusClass = 'status--warn';
        }
        else if (summary.full) {
            statusText = `Room is full (${summary.playerCount}/${summary.maxPlayers} players).`;
            statusClass = 'status--warn';
        }
        else {
            statusText = `Open lobby · ${summary.playerCount}/${summary.maxPlayers} players waiting`;
            statusClass = 'status--ok';
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.status(valid && summary?.exists ? 200 : 404).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Join LudoX Room ${safeCode}</title>
  <meta property="og:title" content="Join my LudoX game! Room ${safeCode}" />
  <meta property="og:description" content="Tap to join room ${safeCode} in LudoX and play real-time Ludo together." />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 20px; background: #FDF9F1; color: #1C1C17;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%; max-width: 390px; background: #FFFFFF;
      border: 2px solid #1C1C17; border-bottom-width: 5px; border-radius: 18px;
      padding: 24px; text-align: center;
    }
    .logo {
      width: 56px; height: 56px; margin: 0 auto 12px; border-radius: 14px;
      border: 2px solid #1C1C17; padding: 6px;
      display: grid; grid-template-columns: 1fr 1fr; gap: 3px; background: #FFFFFF;
    }
    .logo span { border-radius: 4px; border: 1px solid #1C1C17; }
    .r { background: #D9383A; } .g { background: #1F6E4A; }
    .b { background: #2463B8; } .y { background: #E5A017; }
    h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: -0.3px; }
    .sub { margin: 0 0 18px; color: #3F4942; font-size: 14px; }
    .code-box {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 32px; font-weight: 700; letter-spacing: 6px;
      background: #FDF4DC; border: 2px solid #1C1C17; border-radius: 12px;
      padding: 12px 16px; margin-bottom: 12px;
    }
    .status {
      display: inline-block; font-size: 13px; font-weight: 600;
      padding: 5px 12px; border-radius: 999px; border: 1.5px solid #1C1C17;
      margin-bottom: 20px;
    }
    .status--ok { background: #E7F4EC; color: #005535; }
    .status--warn { background: #FDF4DC; color: #6B3F00; }
    .status--error { background: #FDECEC; color: #BA1A1A; }
    .status--neutral { background: #F1EDE6; color: #1C1C17; }
    .btn {
      display: block; width: 100%; padding: 13px 16px; border-radius: 12px;
      border: 2px solid #1C1C17; border-bottom-width: 4px;
      font-weight: 700; font-size: 15px; text-decoration: none; margin-bottom: 10px;
    }
    .btn-primary { background: #005535; color: #FFFFFF; }
    .btn-secondary { background: #FFFFFF; color: #1C1C17; }
    .note { margin: 14px 0 0; font-size: 12px; color: #3F4942; line-height: 1.4; }
  </style>
</head>
<body>
  <main class="card">
    <div class="logo" aria-hidden="true">
      <span class="r"></span><span class="g"></span>
      <span class="b"></span><span class="y"></span>
    </div>
    <h1>Join LudoX</h1>
    <p class="sub">You've been invited to a private real-time Ludo match.</p>
    <div class="code-box">${safeCode}</div>
    <div class="status ${statusClass}">${escapeHtml(statusText)}</div>
    <a class="btn btn-primary" href="${escapeHtml(intentUrl)}">Open in LudoX</a>
    <a class="btn btn-secondary" href="${apkUrl}">Download LudoX APK</a>
    <p class="note">
      If LudoX isn't installed yet, download and install the APK above, then open
      <strong>Online Multiplayer → Join With Code</strong> and enter <strong>${safeCode}</strong>.
    </p>
  </main>
</body>
</html>`);
    });
    app.get('/', (_req, res) => {
        res.json({
            service: 'LudoX Online Multiplayer Server',
            health: '/health',
            assetlinks: '/.well-known/assetlinks.json',
            joinPattern: '/join/<6-digit-code>',
        });
    });
}
//# sourceMappingURL=webRoutes.js.map