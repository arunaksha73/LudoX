(function () {
  'use strict';

  const S = window.LudoStorage;

  const hasMpBridge = () =>
    typeof window.AndroidBridge === 'object' &&
    window.AndroidBridge !== null &&
    typeof window.AndroidBridge.mpCreateRoom === 'function';

  let localUid = '';
  let connected = false;
  let serverTimeOffsetMs = 0;
  let activeRoomCode = '';
  let handlers = {
    onRoomUpdate: null,
    onRoomError: null,
    onConnectionChange: null
  };
  let pendingActions = {}; // actionName -> [{ resolve, reject }]

  function enqueue(action) {
    return new Promise((resolve, reject) => {
      if (!pendingActions[action]) pendingActions[action] = [];
      pendingActions[action].push({ resolve, reject });
    });
  }

  function settle(action, ok, rawJson) {
    const queue = pendingActions[action];
    if (!queue || queue.length === 0) return;
    const item = queue.shift();
    let parsed = {};
    try {
      parsed = rawJson ? JSON.parse(rawJson) : {};
    } catch (_) {
      parsed = {};
    }
    if (ok) {
      item.resolve(parsed);
    } else {
      item.reject(new Error(parsed.error || 'Online action failed.'));
    }
  }

  function isAvailable() {
    return hasMpBridge();
  }

  function isConfigured() {
    if (!hasMpBridge()) return false;
    try {
      return !!window.AndroidBridge.isFirebaseConfigured();
    } catch (_) {
      return false;
    }
  }

  function getLocalPlayerId() {
    if (localUid) return localUid;
    if (hasMpBridge() && typeof window.AndroidBridge.getMultiplayerUid === 'function') {
      try {
        localUid = window.AndroidBridge.getMultiplayerUid() || '';
      } catch (_) {}
    }
    return localUid;
  }

  function getServerNow() {
    return Date.now() + serverTimeOffsetMs;
  }

  function isConnected() {
    return connected;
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

  function getActiveRoomCode() {
    return activeRoomCode || S.getOnlineRoom();
  }

  function clearActiveRoomCode() {
    activeRoomCode = '';
    S.clearOnlineRoom();
  }

  function requireBridge(action) {
    if (!hasMpBridge()) {
      return Promise.reject(new Error('Online Multiplayer runs inside the Android APK. Build & install the APK to play online.'));
    }
    if (!isConfigured()) {
      return Promise.reject(new Error('Firebase is not configured yet. Add your project keys in FirebaseConfig.java.'));
    }
    return null;
  }

  function createRoom(playerName, settings) {
    const err = requireBridge('create');
    if (err) return err;
    const cleanName = saveLocalName(playerName || getLocalName() || 'Player') || 'Player';
    const promise = enqueue('create');
    window.AndroidBridge.mpCreateRoom(cleanName, JSON.stringify(settings || {}));
    return promise.then((res) => {
      activeRoomCode = res.roomCode || '';
      if (res.uid) localUid = res.uid;
      if (activeRoomCode) S.saveOnlineRoom(activeRoomCode);
      return res;
    });
  }

  function joinRoom(roomCode, playerName) {
    const err = requireBridge('join');
    if (err) return err;
    const cleanCode = String(roomCode || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(cleanCode)) {
      return Promise.reject(new Error('Enter a valid 6-character room code.'));
    }
    const cleanName = saveLocalName(playerName || getLocalName() || 'Player') || 'Player';
    const promise = enqueue('join');
    window.AndroidBridge.mpJoinRoom(cleanCode, cleanName);
    return promise.then((res) => {
      activeRoomCode = res.roomCode || cleanCode;
      if (res.uid) localUid = res.uid;
      if (activeRoomCode) S.saveOnlineRoom(activeRoomCode);
      return res;
    });
  }

  function leaveRoom(roomCode) {
    const code = String(roomCode || activeRoomCode || S.getOnlineRoom() || '').trim().toUpperCase();
    activeRoomCode = '';
    S.clearOnlineRoom();
    if (!hasMpBridge()) {
      return Promise.resolve({});
    }
    const promise = enqueue('leave');
    window.AndroidBridge.mpLeaveRoom(code);
    return promise.catch(() => ({}));
  }

  function startGame(roomCode) {
    const err = requireBridge('start');
    if (err) return err;
    const code = String(roomCode || activeRoomCode || '').trim().toUpperCase();
    const promise = enqueue('start');
    window.AndroidBridge.mpStartGame(code);
    return promise;
  }

  function subscribeToRoom(roomCode, nextHandlers) {
    if (nextHandlers && typeof nextHandlers === 'object') {
      handlers = Object.assign({}, handlers, nextHandlers);
    }
    if (!hasMpBridge()) return;
    const code = String(roomCode || activeRoomCode || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return;
    activeRoomCode = code;
    S.saveOnlineRoom(code);
    window.AndroidBridge.mpSubscribeRoom(code);
  }

  function setHandlers(nextHandlers) {
    if (nextHandlers && typeof nextHandlers === 'object') {
      handlers = Object.assign({}, handlers, nextHandlers);
    }
  }

  function unsubscribe() {
    if (hasMpBridge() && typeof window.AndroidBridge.mpUnsubscribeRoom === 'function') {
      window.AndroidBridge.mpUnsubscribeRoom();
    }
  }

  function submitTurn(roomCode, expectedTurnNumber, expectedPhase, patch) {
    const err = requireBridge('turn');
    if (err) return err;
    const code = String(roomCode || activeRoomCode || '').trim().toUpperCase();
    const promise = enqueue('turn');
    window.AndroidBridge.mpSubmitTurn(
      code,
      Number(expectedTurnNumber) || 1,
      String(expectedPhase || 'ROLLING'),
      JSON.stringify(patch || {})
    );
    return promise;
  }

  function copyRoomCode(roomCode) {
    const code = String(roomCode || activeRoomCode || '').trim().toUpperCase();
    if (!code) return Promise.resolve(false);
    try {
      if (hasMpBridge() && typeof window.AndroidBridge.copyToClipboard === 'function') {
        window.AndroidBridge.copyToClipboard(code);
        return Promise.resolve(true);
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(code).then(() => true).catch(() => false);
      }
    } catch (_) {}
    return Promise.resolve(false);
  }

  // ---------- Native Bridge Callbacks ----------
  function _onAuthReady(uid) {
    if (uid) localUid = String(uid);
  }

  function _onConnectionChange(isConn) {
    connected = !!isConn;
    if (typeof handlers.onConnectionChange === 'function') {
      handlers.onConnectionChange(connected);
    }
  }

  function _onServerTimeOffset(offsetMs) {
    const n = Number(offsetMs);
    if (Number.isFinite(n)) serverTimeOffsetMs = n;
  }

  function _onRoomUpdate(rawJson) {
    let room = null;
    if (rawJson) {
      try {
        room = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
      } catch (_) {
        room = null;
      }
    }
    if (typeof handlers.onRoomUpdate === 'function') {
      handlers.onRoomUpdate(room);
    }
  }

  function _onRoomError(scope, message) {
    if (typeof handlers.onRoomError === 'function') {
      handlers.onRoomError(scope, message);
    }
  }

  function _onActionResult(action, ok, rawJson) {
    settle(action, !!ok, rawJson);
  }

  window.LudoMultiplayer = {
    isAvailable,
    isConfigured,
    isConnected,
    getLocalPlayerId,
    getServerNow,
    getLocalName,
    saveLocalName,
    getActiveRoomCode,
    clearActiveRoomCode,
    setHandlers,
    createRoom,
    joinRoom,
    leaveRoom,
    startGame,
    subscribeToRoom,
    unsubscribe,
    submitTurn,
    copyRoomCode,
    _onAuthReady,
    _onConnectionChange,
    _onServerTimeOffset,
    _onRoomUpdate,
    _onRoomError,
    _onActionResult
  };
})();
