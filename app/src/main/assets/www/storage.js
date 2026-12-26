(function () {
  'use strict';

  const hasBridge = () =>
    typeof window.AndroidBridge === 'object' &&
    window.AndroidBridge !== null &&
    typeof window.AndroidBridge.loadData === 'function';

  function readRaw(key) {
    try {
      if (hasBridge()) {
        return window.AndroidBridge.loadData(key) || '';
      }
      return window.localStorage.getItem(key) || '';
    } catch (_) {
      return '';
    }
  }

  function writeRaw(key, value) {
    try {
      if (hasBridge()) {
        window.AndroidBridge.saveData(key, value);
      } else {
        window.localStorage.setItem(key, value);
      }
    } catch (_) {
      // Ignore storage quota or WebView errors gracefully
    }
  }

  function remove(key) {
    try {
      if (hasBridge()) {
        window.AndroidBridge.removeData(key);
      } else {
        window.localStorage.removeItem(key);
      }
    } catch (_) {}
  }

  function get(key, fallback) {
    const raw = readRaw(key);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function set(key, value) {
    try {
      writeRaw(key, JSON.stringify(value));
    } catch (_) {}
  }

  function vibrate(type) {
    try {
      if (hasBridge() && typeof window.AndroidBridge.vibrate === 'function') {
        window.AndroidBridge.vibrate(type || 'tap');
      } else if (navigator.vibrate) {
        navigator.vibrate(type === 'capture' ? 70 : type === 'win' ? [40, 30, 80] : 18);
      }
    } catch (_) {}
  }

  function setNativeTheme(isDark) {
    try {
      if (hasBridge() && typeof window.AndroidBridge.setTheme === 'function') {
        window.AndroidBridge.setTheme(!!isDark);
      }
    } catch (_) {}
  }

  function exitApp() {
    try {
      if (hasBridge() && typeof window.AndroidBridge.exitApp === 'function') {
        window.AndroidBridge.exitApp();
      }
    } catch (_) {}
  }

  function setKeepScreenOn(enabled) {
    try {
      if (
        typeof window.AndroidBridge === 'object' &&
        window.AndroidBridge !== null &&
        typeof window.AndroidBridge.setKeepScreenOn === 'function'
      ) {
        window.AndroidBridge.setKeepScreenOn(!!enabled);
      }
    } catch (_) {}
  }

  function openExternalUrl(url) {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return;
    try {
      if (
        typeof window.AndroidBridge === 'object' &&
        window.AndroidBridge !== null &&
        typeof window.AndroidBridge.openExternalUrl === 'function'
      ) {
        window.AndroidBridge.openExternalUrl(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (_) {}
  }

  function shareAppLink() {
    try {
      if (
        typeof window.AndroidBridge === 'object' &&
        window.AndroidBridge !== null &&
        typeof window.AndroidBridge.shareAppLink === 'function'
      ) {
        window.AndroidBridge.shareAppLink();
        return true;
      }
    } catch (_) {}
    return false;
  }

  function shareAppApk() {
    try {
      if (
        typeof window.AndroidBridge === 'object' &&
        window.AndroidBridge !== null &&
        typeof window.AndroidBridge.shareAppApk === 'function'
      ) {
        window.AndroidBridge.shareAppApk();
        return true;
      }
    } catch (_) {}
    return false;
  }

  const DEFAULT_SETTINGS = {
    consecutiveSixPenalty: true,
    captureBonusTurn: true,
    safeStarCells: true,
    soundEffects: true,
    backgroundMusic: true,
    hapticFeedback: true,
    darkTheme: false,
    gameSpeed: 1,
    autoOpenOnSix: false,
    muteReactions: false
  };

  const DEFAULT_COSMETICS = {
    boardTheme: 'classic',
    diceSkin: 'classic',
    unlockedBoards: ['classic'],
    unlockedDice: ['classic']
  };

  const DEFAULT_PROFILE = {
    name: 'Maya',
    avatar: 'crown',
    color: 'yellow',
    tableSize: 4,
    difficulty: 'Medium'
  };

  const DEFAULT_LOBBY = {
    mode: 'local',
    quickTable: false,
    seats: {
      red: { name: 'Maya', role: 'Human' },
      green: { name: 'Leo', role: 'Human' },
      yellow: { name: 'Sam', role: 'Human' },
      blue: { name: 'Mia', role: 'Bot' }
    }
  };

  const DEFAULT_STATS = {
    totalWins: 0,
    totalMatches: 0,
    totalCaptures: 0,
    totalCoins: 0,
    profiles: {},
    recentMatches: []
  };

  window.LudoStorage = {
    KEYS: {
      SETTINGS: 'ludo_settings',
      PROFILE: 'ludo_profile',
      LOBBY: 'ludo_lobby',
      ACTIVE_MATCH: 'ludo_active_match',
      STATS: 'ludo_stats',
      COSMETICS: 'ludo_cosmetics',
      ONLINE_NAME: 'ludo_online_name',
      ONLINE_ROOM: 'ludo_online_room',
      USER_EMAIL: 'ludo_user_email',
      LOGIN_COMPLETED: 'ludo_login_completed'
    },
    get,
    set,
    remove,
    vibrate,
    setNativeTheme,
    setKeepScreenOn,
    exitApp,
    openExternalUrl,
    shareAppLink,
    shareAppApk,
    getSettings: () => Object.assign({}, DEFAULT_SETTINGS, get('ludo_settings', {})),
    saveSettings: (s) => set('ludo_settings', s),
    getCosmetics: () => {
      const saved = get('ludo_cosmetics', null);
      if (!saved || typeof saved !== 'object') {
        return JSON.parse(JSON.stringify(DEFAULT_COSMETICS));
      }
      const boards = Array.isArray(saved.unlockedBoards) ? saved.unlockedBoards.slice() : ['classic'];
      if (!boards.includes('classic')) boards.unshift('classic');
      const dice = Array.isArray(saved.unlockedDice) ? saved.unlockedDice.slice() : ['classic'];
      if (!dice.includes('classic')) dice.unshift('classic');
      return {
        boardTheme: typeof saved.boardTheme === 'string' && boards.includes(saved.boardTheme) ? saved.boardTheme : 'classic',
        diceSkin: typeof saved.diceSkin === 'string' && dice.includes(saved.diceSkin) ? saved.diceSkin : 'classic',
        unlockedBoards: boards,
        unlockedDice: dice
      };
    },
    saveCosmetics: (c) => set('ludo_cosmetics', c),
    getProfile: () => Object.assign({}, DEFAULT_PROFILE, get('ludo_profile', {})),
    saveProfile: (p) => set('ludo_profile', p),
    getOnlineName: () => {
      const n = get('ludo_online_name', '');
      return typeof n === 'string' && n.trim() ? n.trim().slice(0, 16) : '';
    },
    saveOnlineName: (name) => set('ludo_online_name', String(name || '').trim().slice(0, 16)),
    getOnlineRoom: () => {
      const c = get('ludo_online_room', '');
      return typeof c === 'string' && /^[A-Z0-9]{6}$/.test(c) ? c : '';
    },
    saveOnlineRoom: (code) => set('ludo_online_room', String(code || '').trim().toUpperCase().slice(0, 6)),
    clearOnlineRoom: () => remove('ludo_online_room'),
    getLobby: () => {
      const saved = get('ludo_lobby', null);
      if (!saved || !saved.seats) return JSON.parse(JSON.stringify(DEFAULT_LOBBY));
      return {
        mode: saved.mode === 'solo' ? 'solo' : 'local',
        quickTable: !!saved.quickTable,
        seats: Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_LOBBY.seats)), saved.seats)
      };
    },
    saveLobby: (l) => set('ludo_lobby', l),
    getActiveMatch: () => get('ludo_active_match', null),
    saveActiveMatch: (m) => set('ludo_active_match', m),
    clearActiveMatch: () => remove('ludo_active_match'),
    getStats: () => {
      const s = get('ludo_stats', null);
      if (!s || typeof s !== 'object') return JSON.parse(JSON.stringify(DEFAULT_STATS));
      const out = {
        totalWins: s.totalWins || 0,
        totalMatches: s.totalMatches || 0,
        totalCaptures: s.totalCaptures || 0,
        totalCoins: s.totalCoins || 0,
        profiles: s.profiles && typeof s.profiles === 'object' ? s.profiles : {},
        recentMatches: Array.isArray(s.recentMatches) ? s.recentMatches : []
      };
      if (typeof s.ownerEmail === 'string' && s.ownerEmail) out.ownerEmail = s.ownerEmail;
      return out;
    },
    saveStats: (s) => set('ludo_stats', s),
    resetStats: () => {
      const fresh = JSON.parse(JSON.stringify(DEFAULT_STATS));
      const email = readRaw('ludo_user_email').trim().toLowerCase();
      if (email) fresh.ownerEmail = email;
      set('ludo_stats', fresh);
    },
    normalizeEmail: (raw) => String(raw || '').trim().toLowerCase(),
    isValidEmail: (raw) => {
      const clean = String(raw || '').trim().toLowerCase();
      if (!clean || clean.length > 254 || /\s/.test(clean)) return false;
      return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/.test(clean);
    },
    getUserEmail: () => {
      const raw = readRaw('ludo_user_email');
      return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    },
    hasCompletedLogin: () => {
      return readRaw('ludo_login_completed') === 'true' || !!readRaw('ludo_user_email').trim();
    },
    markLoginGuest: () => {
      writeRaw('ludo_login_completed', 'true');
    },
    linkLocalAccount: (rawEmail) => {
      const clean = String(rawEmail || '').trim().toLowerCase();
      if (!clean) return '';
      writeRaw('ludo_user_email', clean);
      writeRaw('ludo_login_completed', 'true');
      // Link existing stats and settings in place without erasing any saved data
      const existingStats = get('ludo_stats', null);
      const statsToSave = existingStats && typeof existingStats === 'object'
        ? Object.assign({}, existingStats, { ownerEmail: clean })
        : Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATS)), { ownerEmail: clean });
      set('ludo_stats', statsToSave);
      const existingSettings = get('ludo_settings', null);
      const settingsToSave = existingSettings && typeof existingSettings === 'object'
        ? Object.assign({}, existingSettings, { ownerEmail: clean })
        : Object.assign({}, DEFAULT_SETTINGS, { ownerEmail: clean });
      set('ludo_settings', settingsToSave);
      return clean;
    },
    clearLocalEmail: () => {
      remove('ludo_user_email');
      writeRaw('ludo_login_completed', 'true');
      const existingStats = get('ludo_stats', null);
      if (existingStats && typeof existingStats === 'object' && 'ownerEmail' in existingStats) {
        delete existingStats.ownerEmail;
        set('ludo_stats', existingStats);
      }
      const existingSettings = get('ludo_settings', null);
      if (existingSettings && typeof existingSettings === 'object' && 'ownerEmail' in existingSettings) {
        delete existingSettings.ownerEmail;
        set('ludo_settings', existingSettings);
      }
    }
  };
})();
