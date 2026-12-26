(function () {
  'use strict';

  const S = window.LudoStorage;

  const hasSocketBridge = () =>
    typeof window.AndroidBridge === 'object' &&
    window.AndroidBridge !== null &&
    typeof window.AndroidBridge.mpCreateRoom === 'function';

  // Session storage keys used ONLY in browser WebSocket fallback mode (outside Android APK).
  // Using sessionStorage lets two tabs on http://localhost:8000 join as distinct real players
  // while still preserving playerId/reconnectToken across refreshes within the same tab.
  const LS_PID = 'ludo_ws_player_id';
  const LS_TOK = 'ludo_ws_reconnect_token';
  const LS_ROOM = 'ludo_ws_active_room';

  let connected = false;
  let networkOnline = true;
  let connState = 'idle'; // idle | connecting | connected | error | no-net
  let connError = '';
  let serverTimeOffsetMs = 0;
  let pendingActions = {}; // action -> [{ resolve, reject }]
  let listeners = {
    onConnectionChange: null,
    onEvent: null,
    onDeepLink: null,
    onVoiceEvent: null
  };

  // Browser Socket.IO v4 WebSocket fallback state (never used inside Android APK)
  let ws = null;
  let wsAuthenticated = false;
  let wsAckSeq = 0;
  let wsAckMap = {};
  let wsPendingEmits = [];
  let wsConnectTimer = null;
  let wsWakeTimer = null;
  let wsLatestName = 'Player';
  let wsLatestAvatar = 'crown';

  const PROD_SERVER_URL = 'https://ludox-server-5ey5.onrender.com';
  const COLD_START_TIMEOUT_MS = 45000;
  const WAKE_HINT_MS = 4500;

  function makeActionId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function safeLsGet(key) {
    try { return window.sessionStorage.getItem(key) || ''; } catch (_) { return ''; }
  }
  function safeLsSet(key, val) {
    try {
      if (val) window.sessionStorage.setItem(key, String(val));
      else window.sessionStorage.removeItem(key);
    } catch (_) {}
  }

  function getBrowserServerUrl() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      const override = (params.get('server') || '').trim();
      if (/^https?:\/\/[^/\s]+/i.test(override)) {
        return override.replace(/\/+$/, '');
      }
      const host = (window.location.hostname || '').toLowerCase();
      const isPrivateLan =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        /^10\.\d+\.\d+\.\d+$/.test(host) ||
        /^192\.168\.\d+\.\d+$/.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
      if (window.location.protocol === 'http:' && isPrivateLan) {
        return `http://${host}:3000`;
      }
    } catch (_) {}
    return PROD_SERVER_URL;
  }

  function toWsUrl(httpUrl) {
    const clean = String(httpUrl || '').replace(/\/+$/, '');
    const wsBase = clean.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    return `${wsBase}/socket.io/?EIO=4&transport=websocket`;
  }

  function enqueue(action) {
    const isColdStartAction = action === 'create' || action === 'join' || action === 'reconnect' || action === 'mm_join';
    const timeoutMs = isColdStartAction ? COLD_START_TIMEOUT_MS : 15000;
    return new Promise((resolve, reject) => {
      if (!pendingActions[action]) pendingActions[action] = [];
      const timer = window.setTimeout(() => {
        const q = pendingActions[action];
        if (!q) return;
        const idx = q.findIndex((it) => it.resolve === resolve);
        if (idx >= 0) q.splice(idx, 1);
        reject(new Error('Request timed out. Check your connection or tap Retry.'));
      }, timeoutMs);
      pendingActions[action].push({
        resolve: (v) => { window.clearTimeout(timer); resolve(v); },
        reject: (e) => { window.clearTimeout(timer); reject(e); }
      });
    });
  }

  function settle(action, ok, rawJson) {
    const queue = pendingActions[action];
    if (!queue || queue.length === 0) return;
    const item = queue.shift();
    let parsed = {};
    try {
      parsed = typeof rawJson === 'string' ? JSON.parse(rawJson || '{}') : (rawJson || {});
    } catch (_) {
      parsed = {};
    }
    if (ok && parsed.ok !== false) {
      item.resolve(parsed);
    } else {
      item.reject(new Error(parsed.error || 'Online request failed.'));
    }
  }

  function emitLocalEvent(eventName, data) {
    if (eventName === 'connecting') {
      connState = 'connecting';
      connError = '';
    } else if (eventName === 'auth:ready') {
      connState = 'connected';
      connError = '';
      connected = true;
    } else if (eventName === 'connect_error' || eventName === 'auth:error') {
      connState = networkOnline ? 'error' : 'no-net';
      connError = (data && data.error) ? String(data.error) : 'Unable to connect to LudoX server.';
      connected = false;
    } else if (eventName === 'network') {
      networkOnline = data.online !== false;
      if (!networkOnline) {
        connState = 'no-net';
        connError = 'No internet connection.';
        connected = false;
      }
      if (typeof listeners.onConnectionChange === 'function') {
        listeners.onConnectionChange(connected, networkOnline);
      }
      return;
    }
    if (data && data.serverTime) syncServerTime(data.serverTime);
    if (typeof listeners.onEvent === 'function') {
      listeners.onEvent(eventName, data || {});
    }
  }

  // ---------- Browser Socket.IO v4 WebSocket Fallback ----------
  function wsClearTimers() {
    if (wsConnectTimer !== null) {
      window.clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    if (wsWakeTimer !== null) {
      window.clearTimeout(wsWakeTimer);
      wsWakeTimer = null;
    }
  }

  function wsFailPending(msg) {
    Object.keys(wsAckMap).forEach((k) => {
      const entry = wsAckMap[k];
      if (entry && entry.timer) window.clearTimeout(entry.timer);
      if (entry && entry.cb) entry.cb({ ok: false, error: msg });
      delete wsAckMap[k];
    });
    const queued = wsPendingEmits.splice(0);
    queued.forEach((item) => {
      settle(item.actionKey, false, { ok: false, error: msg });
    });
  }

  function wsSendPacket(str) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(str);
    }
  }

  function wsEmitRaw(event, payload, cb) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      if (cb) cb({ ok: false, error: 'Not connected to LudoX server.' });
      return;
    }
    const id = ++wsAckSeq;
    const timer = window.setTimeout(() => {
      if (!wsAckMap[id]) return;
      delete wsAckMap[id];
      if (cb) cb({ ok: false, error: 'Request timed out. Server did not respond.' });
    }, 12000);
    wsAckMap[id] = { cb, timer };
    wsSendPacket(`42${id}${JSON.stringify([event, payload || {}])}`);
  }

  function wsFlushPending() {
    const queued = wsPendingEmits.splice(0);
    queued.forEach((item) => {
      if (item.timer) window.clearTimeout(item.timer);
      wsSendActionNow(item);
    });
  }

  function wsSendActionNow(item) {
    wsEmitRaw(item.event, item.payload, (res) => {
      const ok = !!(res && res.ok !== false);
      if (ok && item.onSuccess) item.onSuccess(res);
      settle(item.actionKey, ok, res || { ok: false, error: 'No response from server.' });
    });
  }

  function wsQueueOrEmit(event, actionKey, payload, onSuccess) {
    if (!navigator.onLine) {
      settle(actionKey, false, { ok: false, error: 'No internet connection.' });
      return;
    }
    const item = { event, actionKey, payload, onSuccess, timer: null };
    if (ws && ws.readyState === WebSocket.OPEN && wsAuthenticated) {
      wsSendActionNow(item);
      return;
    }
    item.timer = window.setTimeout(() => {
      const idx = wsPendingEmits.indexOf(item);
      if (idx >= 0) wsPendingEmits.splice(idx, 1);
      settle(actionKey, false, {
        ok: false,
        error: connError || `Unable to reach LudoX server (${getServerUrl()}).`
      });
    }, 10000);
    wsPendingEmits.push(item);
    wsConnect(wsLatestName, wsLatestAvatar, false);
  }

  function wsAuthenticate() {
    const payload = {
      name: wsLatestName || 'Player',
      avatar: wsLatestAvatar || 'crown'
    };
    const pid = safeLsGet(LS_PID);
    const tok = safeLsGet(LS_TOK);
    if (pid && tok) {
      payload.playerId = pid;
      payload.reconnectToken = tok;
    }
    wsEmitRaw('session:auth', payload, (res) => {
      wsClearTimers();
      if (res && res.ok) {
        if (res.playerId) safeLsSet(LS_PID, res.playerId);
        if (res.reconnectToken) safeLsSet(LS_TOK, res.reconnectToken);
        if (res.activeRoomCode) safeLsSet(LS_ROOM, res.activeRoomCode);
        else safeLsSet(LS_ROOM, '');
        wsAuthenticated = true;
        connected = true;
        connState = 'connected';
        connError = '';
        if (typeof listeners.onConnectionChange === 'function') {
          listeners.onConnectionChange(true, networkOnline);
        }
        emitLocalEvent('auth:ready', res);
        wsFlushPending();
        if (res.activeRoomCode) {
          reconnectRoom(res.activeRoomCode).catch(() => {});
        }
      } else {
        const msg = (res && res.error) ? res.error : 'Session authentication failed.';
        wsAuthenticated = false;
        connected = false;
        connState = 'error';
        connError = msg;
        wsFailPending(msg);
        emitLocalEvent('auth:error', { ok: false, error: msg });
      }
    });
  }

  function wsHandleMessage(raw) {
    if (typeof raw !== 'string' || !raw) return;
    if (raw === '2') {
      wsSendPacket('3');
      return;
    }
    if (raw.charAt(0) === '0') {
      wsSendPacket('40');
      return;
    }
    if (raw.startsWith('40')) {
      wsAuthenticate();
      return;
    }
    if (raw.startsWith('43')) {
      const m = /^43(\d+)([\s\S]*)$/.exec(raw);
      if (!m) return;
      const id = Number(m[1]);
      const entry = wsAckMap[id];
      if (!entry) return;
      delete wsAckMap[id];
      if (entry.timer) window.clearTimeout(entry.timer);
      let payload = {};
      try {
        const arr = JSON.parse(m[2] || '[]');
        payload = Array.isArray(arr) ? (arr[0] || {}) : arr;
      } catch (_) {
        payload = { ok: false, error: 'Malformed server response.' };
      }
      if (entry.cb) entry.cb(payload);
      return;
    }
    if (raw.startsWith('42')) {
      try {
        const jsonPart = raw.slice(2).replace(/^\d+/, '');
        const arr = JSON.parse(jsonPart);
        if (!Array.isArray(arr) || arr.length === 0) return;
        const eventName = String(arr[0]);
        const data = arr[1] || {};
        if (eventName === 'room:expired' || eventName === 'game:finished') {
          safeLsSet(LS_ROOM, '');
        }
        if (eventName === 'matchmaking:matched' && data.room && data.room.roomCode) {
          safeLsSet(LS_ROOM, data.room.roomCode);
        }
        emitLocalEvent(eventName, data);
      } catch (_) {}
    }
  }

  function wsConnect(name, avatar, forceRetry) {
    if (name && String(name).trim()) wsLatestName = String(name).trim().slice(0, 16);
    if (avatar && String(avatar).trim()) wsLatestAvatar = String(avatar).trim();

    networkOnline = navigator.onLine !== false;
    if (!networkOnline) {
      connState = 'no-net';
      connError = 'No internet connection.';
      emitLocalEvent('network', { online: false });
      return;
    }

    if (typeof WebSocket !== 'function') {
      connState = 'error';
      connError = 'WebSocket is not supported in this browser.';
      emitLocalEvent('connect_error', { ok: false, error: connError });
      return;
    }

    if (ws && !forceRetry) {
      if (ws.readyState === WebSocket.OPEN && wsAuthenticated) {
        if (typeof listeners.onConnectionChange === 'function') {
          listeners.onConnectionChange(true, true);
        }
        return;
      }
      if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
        return;
      }
    }

    if (ws) {
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch (_) {}
      ws = null;
    }

    wsClearTimers();
    wsAuthenticated = false;
    connected = false;
    const serverUrl = getBrowserServerUrl();
    connState = 'connecting';
    connError = '';
    emitLocalEvent('connecting', { serverUrl });

    let failed = false;
    const handleFailure = (msg) => {
      if (failed) return;
      failed = true;
      wsClearTimers();
      wsAuthenticated = false;
      connected = false;
      connState = navigator.onLine === false ? 'no-net' : 'error';
      connError = msg;
      wsFailPending(msg);
      if (typeof listeners.onConnectionChange === 'function') {
        listeners.onConnectionChange(false, navigator.onLine !== false);
      }
      emitLocalEvent('connect_error', { ok: false, error: msg });
    };

    try {
      ws = new WebSocket(toWsUrl(serverUrl));
    } catch (_) {
      handleFailure(`Unable to connect to LudoX server (${serverUrl}).`);
      return;
    }

    wsWakeTimer = window.setTimeout(() => {
      if (!wsAuthenticated && connState === 'connecting') {
        emitLocalEvent('connecting', {
          serverUrl,
          message: 'Waking up LudoX server… this can take up to 45s on first load.'
        });
      }
    }, WAKE_HINT_MS);

    wsConnectTimer = window.setTimeout(() => {
      if (!wsAuthenticated) {
        try { if (ws) ws.close(); } catch (_) {}
        handleFailure(`Timed out connecting to LudoX server (${serverUrl}). It may still be waking up — tap Retry.`);
      }
    }, COLD_START_TIMEOUT_MS);

    ws.onmessage = (evt) => wsHandleMessage(evt.data);
    ws.onerror = () => {
      handleFailure(`Unable to reach LudoX server (${serverUrl}). Make sure the backend is running or deployed.`);
    };
    ws.onclose = () => {
      if (!wsAuthenticated && !failed) {
        handleFailure(`Connection closed by LudoX server (${serverUrl}).`);
      } else if (wsAuthenticated) {
        wsAuthenticated = false;
        connected = false;
        connState = navigator.onLine === false ? 'no-net' : 'error';
        connError = 'Disconnected from LudoX server.';
        if (typeof listeners.onConnectionChange === 'function') {
          listeners.onConnectionChange(false, navigator.onLine !== false);
        }
      }
    };
  }

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => {
      if (!hasSocketBridge()) {
        networkOnline = true;
        emitLocalEvent('network', { online: true });
      }
    });
    window.addEventListener('offline', () => {
      if (!hasSocketBridge()) {
        networkOnline = false;
        emitLocalEvent('network', { online: false });
      }
    });
  }

  // ---------- Public API (Native Bridge on APK, WebSocket v4 in Browser) ----------
  function isAvailable() {
    return hasSocketBridge() || typeof WebSocket === 'function';
  }

  function getTransport() {
    return hasSocketBridge() ? 'native-bridge' : 'browser-ws';
  }

  function getServerUrl() {
    if (hasSocketBridge() && typeof window.AndroidBridge.mpGetServerUrl === 'function') {
      return window.AndroidBridge.mpGetServerUrl() || PROD_SERVER_URL;
    }
    return getBrowserServerUrl();
  }

  function getConnectionState() {
    if (hasSocketBridge()) {
      try {
        if (!window.AndroidBridge.mpIsNetworkAvailable()) return 'no-net';
        if (connected || window.AndroidBridge.mpIsConnected()) return 'connected';
        if (typeof window.AndroidBridge.mpGetConnectionState === 'function') {
          const st = window.AndroidBridge.mpGetConnectionState();
          if (st) return st;
        }
      } catch (_) {}
      return connState;
    }
    if (navigator.onLine === false) return 'no-net';
    return connState;
  }

  function getConnectionError() {
    if (hasSocketBridge() && typeof window.AndroidBridge.mpGetConnectionError === 'function') {
      try {
        return window.AndroidBridge.mpGetConnectionError() || connError;
      } catch (_) {}
    }
    return connError;
  }

  function isConnected() {
    if (!hasSocketBridge()) return connected && wsAuthenticated;
    try {
      return connected || !!window.AndroidBridge.mpIsConnected();
    } catch (_) {
      return connected;
    }
  }

  function isNetworkAvailable() {
    if (!hasSocketBridge()) return navigator.onLine !== false;
    try {
      return !!window.AndroidBridge.mpIsNetworkAvailable();
    } catch (_) {
      return networkOnline;
    }
  }

  function getPlayerId() {
    if (!hasSocketBridge()) return safeLsGet(LS_PID);
    try {
      return window.AndroidBridge.mpGetPlayerId() || '';
    } catch (_) {
      return '';
    }
  }

  function getActiveRoomCode() {
    if (!hasSocketBridge()) return safeLsGet(LS_ROOM);
    try {
      return window.AndroidBridge.mpGetActiveRoomCode() || '';
    } catch (_) {
      return '';
    }
  }

  function getInviteBaseUrl() {
    if (hasSocketBridge() && typeof window.AndroidBridge.mpGetInviteBaseUrl === 'function') {
      return window.AndroidBridge.mpGetInviteBaseUrl() || PROD_SERVER_URL;
    }
    return getBrowserServerUrl();
  }

  function buildInviteUrl(roomCode) {
    const code = String(roomCode || '').trim();
    return `${getInviteBaseUrl().replace(/\/+$/, '')}/join/${code}`;
  }

  function normalizeInviteUrl(roomCode, serverInviteUrl) {
    const code = String(roomCode || '').trim();
    const raw = String(serverInviteUrl || '').trim();
    if (!raw || /:\/\/play\.ludox\.app\//i.test(raw)) {
      return buildInviteUrl(code);
    }
    return raw;
  }

  function getServerNow() {
    return Date.now() + serverTimeOffsetMs;
  }

  function syncServerTime(serverTime) {
    const n = Number(serverTime);
    if (Number.isFinite(n) && n > 0) {
      serverTimeOffsetMs = n - Date.now();
    }
  }

  function getLocalName() {
    const saved = S.getOnlineName();
    if (saved) return saved;
    const prof = S.getProfile();
    return (prof && prof.name ? prof.name : 'Player').slice(0, 16);
  }

  function saveLocalName(name) {
    const clean = String(name || '').trim().slice(0, 16);
    S.saveOnlineName(clean);
    return clean;
  }

  function connect(name, avatar, forceRetry) {
    const cleanName = String(name || getLocalName() || 'Player').trim().slice(0, 16);
    const cleanAvatar = String(avatar || 'crown');
    if (hasSocketBridge()) {
      if (forceRetry && typeof window.AndroidBridge.mpRetryConnect === 'function') {
        window.AndroidBridge.mpRetryConnect(cleanName, cleanAvatar);
      } else {
        window.AndroidBridge.mpConnect(cleanName, cleanAvatar);
      }
      return;
    }
    wsConnect(cleanName, cleanAvatar, !!forceRetry);
  }

  function createRoom(name, avatar, maxPlayers, rules) {
    const cleanName = saveLocalName(name || getLocalName() || 'Player') || 'Player';
    const promise = enqueue('create');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpCreateRoom(
        cleanName,
        String(avatar || 'crown'),
        Number(maxPlayers) || 4,
        JSON.stringify(rules || {})
      );
    } else {
      wsQueueOrEmit(
        'room:create',
        'create',
        { name: cleanName, avatar: String(avatar || 'crown'), maxPlayers: Number(maxPlayers) || 4, rules: rules || {} },
        (res) => { if (res && res.roomCode) safeLsSet(LS_ROOM, res.roomCode); }
      );
    }
    return promise;
  }

  function joinRoom(roomCode, name, avatar) {
    const cleanCode = String(roomCode || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return Promise.reject(new Error('Enter a valid 6-digit room code.'));
    }
    const cleanName = saveLocalName(name || getLocalName() || 'Player') || 'Player';
    const promise = enqueue('join');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpJoinRoom(cleanCode, cleanName, String(avatar || 'crown'));
    } else {
      wsQueueOrEmit(
        'room:join',
        'join',
        { roomCode: cleanCode, name: cleanName, avatar: String(avatar || 'crown') },
        (res) => { if (res && res.room && res.room.roomCode) safeLsSet(LS_ROOM, res.room.roomCode); }
      );
    }
    return promise;
  }

  function reconnectRoom(roomCode) {
    const code = String(roomCode || '').trim();
    const promise = enqueue('reconnect');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpReconnectRoom(code);
    } else {
      const pid = safeLsGet(LS_PID);
      const tok = safeLsGet(LS_TOK);
      if (!pid || !tok) {
        settle('reconnect', false, { ok: false, error: 'No saved session found.' });
      } else {
        wsQueueOrEmit(
          'room:reconnect',
          'reconnect',
          { roomCode: code, playerId: pid, reconnectToken: tok },
          (res) => { if (!res || !res.ok) safeLsSet(LS_ROOM, ''); }
        );
      }
    }
    return promise;
  }

  function setReady(ready) {
    const promise = enqueue('ready');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpSetReady(!!ready);
    } else {
      wsQueueOrEmit('room:ready', 'ready', { ready: !!ready });
    }
    return promise;
  }

  function leaveRoom() {
    const promise = enqueue('leave');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpLeaveRoom();
    } else {
      safeLsSet(LS_ROOM, '');
      if (ws && ws.readyState === WebSocket.OPEN) {
        wsEmitRaw('room:leave', {}, (res) => settle('leave', true, res || { ok: true }));
      } else {
        settle('leave', true, { ok: true });
      }
    }
    return promise.catch(() => ({ ok: true }));
  }

  function startGame() {
    const promise = enqueue('start');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpStartGame();
    } else {
      wsQueueOrEmit('room:start', 'start', {});
    }
    return promise;
  }

  function rollDice() {
    const id = makeActionId('roll');
    const promise = enqueue('roll');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpRollDice(id);
    } else {
      wsQueueOrEmit('game:roll', 'roll', { actionId: id });
    }
    return promise;
  }

  function movePawn(pawnIdx) {
    const id = makeActionId('move');
    const promise = enqueue('move');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpMovePawn(Number(pawnIdx), id);
    } else {
      wsQueueOrEmit('game:move', 'move', { pawnIdx: Number(pawnIdx), actionId: id });
    }
    return promise;
  }

  function sendReaction(reactionId) {
    const id = String(reactionId || '').trim();
    const promise = enqueue('reaction');
    if (hasSocketBridge()) {
      if (typeof window.AndroidBridge.mpSendReaction === 'function') {
        window.AndroidBridge.mpSendReaction(id);
      } else {
        settle('reaction', false, { ok: false, error: 'Reactions require an updated app version.' });
      }
    } else {
      wsQueueOrEmit('room:reaction', 'reaction', { reactionId: id });
    }
    return promise;
  }

  function sendChatMessage(text) {
    const clean = String(text || '');
    const promise = enqueue('chat_send');
    if (hasSocketBridge()) {
      if (typeof window.AndroidBridge.mpSendChatMessage === 'function') {
        window.AndroidBridge.mpSendChatMessage(clean);
      } else {
        settle('chat_send', false, { ok: false, error: 'Chat requires an updated app version.' });
      }
    } else {
      wsQueueOrEmit('chat:send', 'chat_send', { text: clean });
    }
    return promise;
  }

  function requestChatHistory() {
    const promise = enqueue('chat_history');
    if (hasSocketBridge()) {
      if (typeof window.AndroidBridge.mpRequestChatHistory === 'function') {
        window.AndroidBridge.mpRequestChatHistory();
      } else {
        settle('chat_history', false, { ok: false, error: 'Chat requires an updated app version.' });
      }
    } else {
      wsQueueOrEmit('chat:history:request', 'chat_history', {});
    }
    return promise;
  }

  function hasVoiceBridge() {
    return typeof window.AndroidBridge === 'object' &&
      window.AndroidBridge !== null &&
      typeof window.AndroidBridge.voiceToggleMic === 'function';
  }

  function voicePrepareRoom(roomCode) {
    try {
      if (hasVoiceBridge() && typeof window.AndroidBridge.voicePrepareRoom === 'function') {
        window.AndroidBridge.voicePrepareRoom(String(roomCode || '').trim());
      }
    } catch (_) {}
  }

  function voiceToggleMic(roomCode) {
    if (!hasVoiceBridge()) {
      if (typeof listeners.onVoiceEvent === 'function') {
        listeners.onVoiceEvent('state', {
          roomCode: String(roomCode || '').trim(),
          state: 'error',
          micEnabled: false,
          muted: true,
          error: 'Voice chat is available in the LudoX Android app.',
          participants: {}
        });
      }
      return false;
    }
    try {
      window.AndroidBridge.voiceToggleMic(String(roomCode || '').trim());
      return true;
    } catch (_) {
      return false;
    }
  }

  function voiceSetMuted(muted) {
    try {
      if (hasVoiceBridge() && typeof window.AndroidBridge.voiceSetMuted === 'function') {
        window.AndroidBridge.voiceSetMuted(!!muted);
      }
    } catch (_) {}
  }

  function voiceLeaveRoom() {
    try {
      if (hasVoiceBridge() && typeof window.AndroidBridge.voiceLeaveRoom === 'function') {
        window.AndroidBridge.voiceLeaveRoom();
      }
    } catch (_) {}
  }

  function voiceOpenAppSettings() {
    try {
      if (hasVoiceBridge() && typeof window.AndroidBridge.voiceOpenAppSettings === 'function') {
        window.AndroidBridge.voiceOpenAppSettings();
      }
    } catch (_) {}
  }

  function voiceGetState() {
    try {
      if (hasVoiceBridge() && typeof window.AndroidBridge.voiceGetStateJson === 'function') {
        return JSON.parse(window.AndroidBridge.voiceGetStateJson() || '{}');
      }
    } catch (_) {}
    return { state: 'off', micEnabled: false, muted: true, error: '', participants: {} };
  }

  function joinMatchmaking(name, avatar, targetPlayers, rules) {
    const cleanName = saveLocalName(name || getLocalName() || 'Player') || 'Player';
    const promise = enqueue('mm_join');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpJoinMatchmaking(
        cleanName,
        String(avatar || 'crown'),
        Number(targetPlayers) || 2,
        JSON.stringify(rules || {})
      );
    } else {
      wsQueueOrEmit(
        'matchmaking:join',
        'mm_join',
        { name: cleanName, avatar: String(avatar || 'crown'), targetPlayers: Number(targetPlayers) || 2, rules: rules || {} },
        (res) => { if (res && res.status === 'matched' && res.room && res.room.roomCode) safeLsSet(LS_ROOM, res.room.roomCode); }
      );
    }
    return promise;
  }

  function cancelMatchmaking() {
    const promise = enqueue('mm_cancel');
    if (hasSocketBridge()) {
      window.AndroidBridge.mpCancelMatchmaking();
    } else if (ws && ws.readyState === WebSocket.OPEN) {
      wsEmitRaw('matchmaking:cancel', {}, () => settle('mm_cancel', true, { ok: true }));
    } else {
      settle('mm_cancel', true, { ok: true });
    }
    return promise.catch(() => ({ ok: true }));
  }

  function consumePendingInvite() {
    if (!hasSocketBridge() || typeof window.AndroidBridge.mpConsumePendingInvite !== 'function') {
      return '';
    }
    try {
      return window.AndroidBridge.mpConsumePendingInvite() || '';
    } catch (_) {
      return '';
    }
  }

  function shareInvite(roomCode, inviteUrl) {
    const code = String(roomCode || '').trim();
    const url = inviteUrl || buildInviteUrl(code);
    if (hasSocketBridge() && typeof window.AndroidBridge.mpShareInvite === 'function') {
      window.AndroidBridge.mpShareInvite(code, url);
      return Promise.resolve(true);
    }
    const msg = `\uD83C\uDFB2 Join my LudoX game! Let's play Ludo together.\n\nRoom Code: ${code}\n\nTap here to join: ${url}`;
    if (navigator.share) {
      return navigator.share({ title: 'Join my LudoX game!', text: msg }).then(() => true).catch(() => false);
    }
    return copyText(msg);
  }

  function copyText(text) {
    if (!text) return Promise.resolve(false);
    try {
      if (hasSocketBridge() && typeof window.AndroidBridge.copyToClipboard === 'function') {
        window.AndroidBridge.copyToClipboard(text);
        return Promise.resolve(true);
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
      }
    } catch (_) {}
    return Promise.resolve(false);
  }

  function setHandlers(next) {
    if (next && typeof next === 'object') {
      listeners = Object.assign({}, listeners, next);
    }
  }

  // ---------- Native Bridge Callbacks ----------
  function _onConnectionChange(isConn) {
    connected = !!isConn;
    if (connected) {
      connState = 'connected';
      connError = '';
    } else if (!networkOnline) {
      connState = 'no-net';
    }
    if (typeof listeners.onConnectionChange === 'function') {
      listeners.onConnectionChange(connected, networkOnline);
    }
  }

  function _onEvent(eventName, rawJson) {
    let data = {};
    try {
      data = rawJson ? JSON.parse(rawJson) : {};
    } catch (_) {
      data = {};
    }
    emitLocalEvent(eventName, data);
  }

  function _onActionResult(action, ok, rawJson) {
    settle(action, !!ok, rawJson);
  }

  function _onDeepLink(roomCode) {
    const clean = String(roomCode || '').trim();
    if (typeof listeners.onDeepLink === 'function' && (/^\d{6}$/.test(clean) || clean === 'INVALID')) {
      consumePendingInvite();
      listeners.onDeepLink(clean);
    }
  }

  function _onVoiceEvent(eventName, rawJson) {
    let data = {};
    try {
      data = rawJson ? JSON.parse(rawJson) : {};
    } catch (_) {
      data = {};
    }
    if (typeof listeners.onVoiceEvent === 'function') {
      listeners.onVoiceEvent(eventName || 'state', data);
    }
  }

  window.LudoMultiplayer = {
    isAvailable,
    getTransport,
    getServerUrl,
    getConnectionState,
    getConnectionError,
    isConnected,
    isNetworkAvailable,
    getPlayerId,
    getActiveRoomCode,
    getInviteBaseUrl,
    buildInviteUrl,
    normalizeInviteUrl,
    getServerNow,
    syncServerTime,
    getLocalName,
    saveLocalName,
    connect,
    createRoom,
    joinRoom,
    reconnectRoom,
    setReady,
    leaveRoom,
    startGame,
    rollDice,
    movePawn,
    sendReaction,
    sendChatMessage,
    requestChatHistory,
    hasVoiceBridge,
    voicePrepareRoom,
    voiceToggleMic,
    voiceSetMuted,
    voiceLeaveRoom,
    voiceOpenAppSettings,
    voiceGetState,
    joinMatchmaking,
    cancelMatchmaking,
    consumePendingInvite,
    shareInvite,
    copyRoomCode: (code) => copyText(String(code || '').trim()),
    copyInviteLink: (url) => copyText(String(url || '').trim()),
    setHandlers,
    _onConnectionChange,
    _onEvent,
    _onActionResult,
    _onDeepLink,
    _onVoiceEvent
  };
})();
