(function () {
  'use strict';

  const S = window.LudoStorage;
  const E = window.LudoEngine;
  const A = window.LudoAudio;
  const I = window.LudoIcons;
  const M = window.LudoMultiplayer;
  const ONLINE_TURN_SECONDS = 30;

  const AVATARS = ['crown', 'pets', 'star', 'bolt', 'sports_esports'];
  const BOT_NAMES = ['Mia', 'Aria', 'Kai', 'Noah'];
  const DIFF_COPY = {
    Easy: 'Easy bots make relaxed, beginner-friendly moves without aggressive captures.',
    Medium: 'Medium bots balance capturing opponents with moving pawns toward safe stars.',
    Hard: 'Hard bots prioritize captures, blockades, and exact home-column finishes.'
  };
  const PIP_LAYOUTS = {
    1: [0,0,0,0,1,0,0,0,0],
    2: [1,0,0,0,0,0,0,0,1],
    3: [1,0,0,0,1,0,0,0,1],
    4: [1,0,1,0,0,0,1,0,1],
    5: [1,0,1,0,1,0,1,0,1],
    6: [1,0,1,1,0,1,1,0,1]
  };
  const DIE_ROTATIONS = {
    1: { x: 0, y: 0 },
    2: { x: 0, y: -90 },
    3: { x: -90, y: 0 },
    4: { x: 90, y: 0 },
    5: { x: 0, y: 90 },
    6: { x: 0, y: 180 }
  };
  const COLOR_SOFT_BG = {
    red: 'var(--soft-red)',
    green: 'var(--soft-green)',
    yellow: 'var(--soft-yellow)',
    blue: 'var(--soft-blue)'
  };
  const COLOR_HEX = {
    red: '#D9383A',
    green: '#1F6E4A',
    yellow: '#E5A017',
    blue: '#2463B8'
  };
  const BOARD_THEMES = [
    {
      id: 'classic',
      name: 'Classic Parchment',
      price: 0,
      desc: 'Crisp tabletop default',
      frame: '#FDF9F1',
      swatches: ['#D9383A', '#1F6E4A', '#E5A017', '#2463B8']
    },
    {
      id: 'warm-wood',
      name: 'Warm Wood',
      price: 150,
      desc: 'Honey-oak & espresso ink',
      frame: '#8C562C',
      swatches: ['#FBF1DE', '#D97724', '#4A2E1A', '#E4C99E']
    },
    {
      id: 'midnight-felt',
      name: 'Midnight Felt',
      price: 300,
      desc: 'Casino green & brass trim',
      frame: '#0E2F23',
      swatches: ['#1A4B38', '#B9913D', '#E5A017', '#123628']
    },
    {
      id: 'artisan-folk',
      name: 'Artisan Folk Art',
      price: 500,
      desc: 'Painted border & carved rings',
      frame: '#B8422C',
      swatches: ['#FDF4E3', '#E5A017', '#1F6E4A', '#2463B8']
    }
  ];
  const DICE_SKINS = [
    {
      id: 'classic',
      name: 'Ivory Classic',
      price: 0,
      desc: 'Cream face, red 1-pip',
      bg: '#FDF9F1',
      pip: '#1C1C17',
      one: '#D9383A',
      border: '#1C1C17'
    },
    {
      id: 'amber',
      name: 'Amber Brass',
      price: 120,
      desc: 'Warm amber, dark ink pips',
      bg: '#E5A017',
      pip: '#1C1C17',
      one: '#8A1C14',
      border: '#3B2400'
    },
    {
      id: 'forest',
      name: 'Forest Matte',
      price: 220,
      desc: 'Deep green, gold 1-pip',
      bg: '#005535',
      pip: '#FDF9F1',
      one: '#F4C542',
      border: '#003822'
    },
    {
      id: 'obsidian',
      name: 'Obsidian Gold',
      price: 350,
      desc: 'Charcoal cube, gold pips',
      bg: '#1C1C17',
      pip: '#F4C542',
      one: '#FFD966',
      border: '#C99A2E'
    }
  ];

  let settings = S.getSettings();
  let cosmetics = S.getCosmetics();
  let profile = S.getProfile();
  let lobby = S.getLobby();
  let activeMatch = S.getActiveMatch();
  let lastResultMatch = null;
  let lastRewards = null;

  let currentScreen = 'home-menu';
  let settingsReturnScreen = 'home-menu';
  let loginReturnScreen = null;
  let isBusy = false; // prevents double taps during dice roll / hop animations / AI turn
  let aiTimer = null;
  let rollTimer = null;
  let landSoundTimer = null;
  let autoMoveTimer = null;
  let handoffTimer = null;
  let hopTimer = null;
  let activeHopRestore = null;
  let dieCubeEl = null;
  let dieSpinDir = 1;
  let seatDieRefs = {}; // color -> { btn, cube }
  let lastDiceByColor = { red: 6, green: 6, yellow: 6, blue: 6 };
  let matchTimer = null;
  let toastTimer = null;
  let confettiRaf = null;
  let lastShownHomeCoins = null;
  let homeCoinsRaf = null;
  let editingSeatColor = null;
  let boardCells = {}; // "r,c" -> DOM element
  let yardSlots = {}; // "color,idx" -> DOM element
  let centerFinishGroup = null;
  let currentLegalMoves = [];

  // Online Multiplayer state
  let isOnlineGame = false;
  let onlineRoom = null;
  let onlineTimerInterval = null;
  let lastSeenDiceSeq = 0;
  let lastSeenActionSeq = 0;
  let onlineSubmitting = false;
  let onlineFinishedShown = false;
  let onlineAvatar = profile.avatar || 'crown';
  const REACTION_EMOJIS = {
    thumbs_up: '👍',
    laugh: '😂',
    wow: '😮',
    cry: '😢',
    angry: '😡',
    party: '🎉'
  };
  const REACTION_COOLDOWN_MS = 3000;
  let activeReactionEls = {}; // playerId -> { el, timer }
  let reactionCooldownUntil = 0;
  let reactionCooldownTimer = null;
  let reactionTrayCloseTimer = null;
  // Online Voice Chat & Room Messaging state
  let chatMessages = [];
  let chatSeenIds = new Set();
  let chatUnreadCount = 0;
  let chatPanelOpen = false;
  let chatSending = false;
  let voiceState = 'off'; // off | connecting | on | muted | error | permission_denied | permission_permanently_denied
  let voiceError = '';
  let voiceParticipants = {}; // playerId -> { micPublished, muted, speaking }
  let onlineMmTarget = 2;
  let onlineCreateMax = 4;
  let pendingDeepLinkCode = '';
  let onlineHubBusy = null; // null | 'mm' | 'create' | 'join' | 'rejoin'
  let onlineLastConnError = '';
  let onlineConnectingHint = '';

  const $ = (id) => document.getElementById(id);

  // ---------- Helpers ----------
  function haptic(type) {
    if (settings.hapticFeedback) S.vibrate(type || 'tap');
  }

  function showToast(msg, ms) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { el.hidden = true; }, ms || 2100);
  }

  function applyTheme(isDark) {
    document.documentElement.classList.toggle('dark', !!isDark);
    ['home-theme-btn', 'login-theme-btn'].forEach((btnId) => {
      const btn = $(btnId);
      const iconEl = btn?.querySelector('[data-icon]');
      if (iconEl) {
        iconEl.setAttribute('data-icon', isDark ? 'light_mode' : 'dark_mode');
        I.hydrateIcons(btn);
      }
    });
    S.setNativeTheme(!!isDark);
  }

  function clearAiTimer() {
    if (aiTimer !== null) {
      window.clearTimeout(aiTimer);
      aiTimer = null;
    }
  }

  function clearAutoMoveTimer() {
    if (autoMoveTimer !== null) {
      window.clearTimeout(autoMoveTimer);
      autoMoveTimer = null;
    }
  }

  function getAnimSpeed() {
    const s = Number(settings.gameSpeed);
    return s === 1.5 || s === 2 ? s : 1;
  }

  function applyAnimSpeed() {
    document.documentElement.style.setProperty('--anim-speed', String(getAnimSpeed()));
  }

  function applyAppVersion() {
    let version = '';
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.getAppVersion === 'function') {
        version = String(window.AndroidBridge.getAppVersion() || '').trim();
      }
    } catch (_) {}
    const aboutEl = $('about-version-prefix');
    if (aboutEl) {
      aboutEl.textContent = version ? `Version ${version} · ` : '';
    }
    const settingsEl = $('settings-version-text');
    if (settingsEl) {
      settingsEl.textContent = version
        ? `Installed version: ${version}`
        : 'Check GitHub Releases for the latest version';
    }
  }

  function triggerUpdateCheck() {
    A.play('tap');
    haptic('tap');
    if (window.AndroidBridge && typeof window.AndroidBridge.checkForUpdates === 'function') {
      window.AndroidBridge.checkForUpdates();
    } else {
      showToast('In-app updates are available in the LudoX Android APK.');
    }
  }

  function applyCosmetics() {
    const boardScreen = $('screen-active-board');
    if (boardScreen) {
      boardScreen.setAttribute('data-board-theme', cosmetics.boardTheme || 'classic');
    }
    const skin = cosmetics.diceSkin || 'classic';
    const dieEl = $('die-face');
    if (dieEl) {
      dieEl.setAttribute('data-dice-skin', skin);
    }
    Object.values(seatDieRefs).forEach((ref) => {
      if (ref && ref.btn) ref.btn.setAttribute('data-dice-skin', skin);
    });
  }

  function clearHandoffTimer() {
    if (handoffTimer !== null) {
      window.clearTimeout(handoffTimer);
      handoffTimer = null;
    }
  }

  function hideHandoffBanner() {
    clearHandoffTimer();
    const banner = $('handoff-banner');
    if (banner) banner.hidden = true;
  }

  function showHandoffBanner(player) {
    hideHandoffBanner();
    if (!activeMatch || activeMatch.mode !== 'local' || !player || player.role !== 'Human') return;
    if (currentScreen !== 'active-board') return;
    const banner = $('handoff-banner');
    if (!banner) return;
    banner.textContent = `Pass to ${player.name}`;
    banner.className = `handoff-banner bg-soft-${player.color}`;
    banner.hidden = false;
    void banner.offsetWidth;
    const wait = Math.round(900 / Math.min(getAnimSpeed(), 1.5));
    handoffTimer = window.setTimeout(() => {
      handoffTimer = null;
      if (banner) banner.hidden = true;
    }, wait);
  }

  function cancelHopAnimation() {
    if (hopTimer !== null) {
      window.clearTimeout(hopTimer);
      hopTimer = null;
    }
    if (typeof activeHopRestore === 'function') {
      const restore = activeHopRestore;
      activeHopRestore = null;
      restore();
    }
  }

  function clearRollTimers() {
    if (rollTimer !== null) {
      window.clearTimeout(rollTimer);
      rollTimer = null;
    }
    if (landSoundTimer !== null) {
      window.clearTimeout(landSoundTimer);
      landSoundTimer = null;
    }
    clearAutoMoveTimer();
    cancelHopAnimation();
  }

  function stopMatchTimer() {
    if (matchTimer !== null) {
      window.clearInterval(matchTimer);
      matchTimer = null;
    }
  }

  function startMatchTimer() {
    stopMatchTimer();
    matchTimer = window.setInterval(() => {
      if (currentScreen === 'active-board' && activeMatch && activeMatch.status === 'ACTIVE') {
        activeMatch.elapsedSec = (activeMatch.elapsedSec || 0) + 1;
      }
    }, 1000);
  }

  function stopConfetti() {
    if (confettiRaf !== null) {
      window.cancelAnimationFrame(confettiRaf);
      confettiRaf = null;
    }
    const canvas = $('confetti-canvas');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.hidden = true;
    }
  }

  function closeAllModals() {
    ['modal-about', 'modal-seat-name', 'modal-leave', 'modal-reset-stats', 'modal-rules', 'modal-shop'].forEach((id) => {
      const m = $(id);
      if (m) m.hidden = true;
    });
  }

  function showScreen(name) {
    clearAiTimer();
    clearRollTimers();
    hideHandoffBanner();
    stopConfetti();
    closeAllModals();
    currentScreen = name;
    S.setKeepScreenOn(name === 'active-board');

    const map = {
      'login': 'screen-login',
      'home-menu': 'screen-home-menu',
      'home-lobby': 'screen-home-lobby',
      'online-hub': 'screen-online-hub',
      'online-matchmaking': 'screen-online-matchmaking',
      'online-lobby': 'screen-online-lobby',
      'solo-setup': 'screen-solo-setup',
      'active-board': 'screen-active-board',
      'match-results': 'screen-match-results',
      'settings-rules': 'screen-settings-rules',
      'statistics-history': 'screen-statistics-history'
    };

    if (!map[name]) {
      console.warn('[LudoX] Unknown screen requested:', name);
      return;
    }

    Object.keys(map).forEach((k) => {
      const el = $(map[k]);
      if (el) el.hidden = k !== name;
    });

    if (name === 'active-board') {
      startMatchTimer();
      if (isOnlineGame) startOnlineTimer();
    } else {
      stopMatchTimer();
      stopOnlineTimer();
      if (!isOnlineGame && activeMatch && activeMatch.status === 'ACTIVE') {
        S.saveActiveMatch(activeMatch);
      }
    }

    if (name === 'login') refreshLoginScreen();
    if (name === 'home-menu') refreshHomeMenu();
    if (name === 'home-lobby') refreshLobby();
    if (name === 'online-hub') refreshOnlineHub();
    if (name === 'online-lobby') refreshOnlineLobby();
    if (name === 'solo-setup') refreshSoloSetup();
    if (name === 'settings-rules') refreshSettings();
    if (name === 'statistics-history') refreshStats();
    if (name !== 'active-board') {
      clearAllReactions();
      closeChatPanel();
    }

    window.scrollTo(0, 0);
  }

  function buildResumeLabel(match) {
    if (!match || !Array.isArray(match.players) || match.players.length === 0) return '';
    const curr = E.getCurrentPlayer(match);
    const botCount = match.players.filter((p) => p.role === 'Bot').length;
    if (match.mode === 'solo' && botCount > 0) {
      return `Turn ${match.turnNumber} · ${curr.name} (${botCount} Bot${botCount > 1 ? 's' : ''})`;
    }
    return `Turn ${match.turnNumber} · ${curr.name} to roll`;
  }

  // ---------- 0. Local Email Login ----------
  function refreshLoginScreen() {
    const input = $('login-email-input');
    const errEl = $('login-email-error');
    const guestBtn = $('login-guest-btn');
    const subEl = $('login-subtitle');
    const existing = S.getUserEmail();
    if (input) {
      input.value = loginReturnScreen ? existing : '';
      input.classList.remove('is-invalid');
    }
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
    if (guestBtn) {
      guestBtn.textContent = loginReturnScreen ? 'Cancel' : 'Play as guest';
    }
    if (subEl) {
      subEl.textContent = loginReturnScreen
        ? 'Update the email saved on this device for your local progress.'
        : 'Add your email to label your local progress on this device.';
    }
  }

  function showLoginError(message) {
    const input = $('login-email-input');
    const errEl = $('login-email-error');
    if (input) input.classList.add('is-invalid');
    if (errEl) {
      errEl.textContent = message;
      errEl.hidden = false;
    }
  }

  function submitLocalEmail() {
    const input = $('login-email-input');
    const raw = input ? input.value : '';
    const clean = S.normalizeEmail(raw);
    if (!clean) {
      showLoginError('Please enter your email address, or tap Play as guest.');
      if (input) input.focus();
      return;
    }
    if (!S.isValidEmail(clean)) {
      showLoginError('Please enter a valid email address (for example, name@example.com).');
      if (input) input.focus();
      return;
    }
    S.linkLocalAccount(clean);
    settings = S.getSettings();
    A.play('tap');
    haptic('tap');
    const dest = loginReturnScreen || 'home-menu';
    loginReturnScreen = null;
    showScreen(dest);
    showToast(`Saved ${clean} on this device`);
  }

  // ---------- 1. Home Menu ----------
  function refreshHomeCoins(animate) {
    const valEl = $('home-coins-value');
    const btnEl = $('home-coins-btn');
    if (!valEl) return;
    const raw = S.getStats().totalCoins;
    const target = Number.isFinite(Number(raw)) ? Math.max(0, Math.floor(Number(raw))) : 0;

    if (homeCoinsRaf !== null) {
      window.cancelAnimationFrame(homeCoinsRaf);
      homeCoinsRaf = null;
    }

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const prev = lastShownHomeCoins;
    lastShownHomeCoins = target;

    if (!animate || reducedMotion || prev === null || prev === target) {
      valEl.textContent = target.toLocaleString();
      if (animate && btnEl && prev !== null && prev !== target) {
        btnEl.classList.remove('is-updated');
        void btnEl.offsetWidth;
        btnEl.classList.add('is-updated');
      }
      return;
    }

    if (btnEl) {
      btnEl.classList.remove('is-updated');
      void btnEl.offsetWidth;
      btnEl.classList.add('is-updated');
    }

    const duration = 420;
    const startTime = performance.now();
    const tick = (now) => {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(prev + (target - prev) * eased);
      valEl.textContent = current.toLocaleString();
      if (progress < 1) {
        homeCoinsRaf = window.requestAnimationFrame(tick);
      } else {
        homeCoinsRaf = null;
      }
    };
    homeCoinsRaf = window.requestAnimationFrame(tick);
  }

  function refreshHomeMenu() {
    activeMatch = S.getActiveMatch();
    const contBtn = $('home-continue-btn');
    if (activeMatch && activeMatch.status === 'ACTIVE') {
      contBtn.hidden = false;
      $('home-continue-meta').textContent = buildResumeLabel(activeMatch);
    } else {
      contBtn.hidden = true;
    }
    refreshHomeCoins(lastShownHomeCoins !== null);
    applyTheme(settings.darkTheme);
  }

  // ---------- 2. Home Mode Lobby ----------
  function applyLobbyPlayerCount(count) {
    const order = ['red', 'green', 'yellow', 'blue'];
    const activeColors = count === 2
      ? ['red', 'yellow']
      : count === 3
        ? ['red', 'green', 'yellow']
        : order.slice();

    order.forEach((color) => {
      if (!lobby.seats[color]) {
        lobby.seats[color] = { name: E.COLOR_META[color].short, role: 'Human' };
      }
      if (!activeColors.includes(color)) {
        lobby.seats[color].role = 'Open';
      } else if (lobby.mode === 'solo') {
        lobby.seats[color].role = color === 'yellow' ? 'Human' : 'Bot';
      } else if (lobby.seats[color].role === 'Open') {
        lobby.seats[color].role = 'Human';
      }
    });

    S.saveLobby(lobby);
    refreshLobby();
  }

  function refreshLobby() {
    activeMatch = S.getActiveMatch();
    const resBtn = $('lobby-resume-btn');
    if (activeMatch && activeMatch.status === 'ACTIVE') {
      resBtn.hidden = false;
      $('lobby-resume-meta').textContent = buildResumeLabel(activeMatch);
    } else {
      resBtn.hidden = true;
    }

    const isSolo = lobby.mode === 'solo';
    $('lobby-tab-local').classList.toggle('is-active', !isSolo);
    $('lobby-tab-local').setAttribute('aria-selected', String(!isSolo));
    $('lobby-tab-solo').classList.toggle('is-active', isSolo);
    $('lobby-tab-solo').setAttribute('aria-selected', String(isSolo));

    $('lobby-quick-toggle').setAttribute('aria-checked', String(!!lobby.quickTable));

    const grid = $('lobby-seats-grid');
    grid.innerHTML = '';
    const order = ['red', 'green', 'yellow', 'blue'];
    const roleOptions = [
      { label: 'Human', role: 'Human', activeClass: 'is-active-human' },
      { label: 'Bot', role: 'Bot', activeClass: 'is-active-bot' }
    ];
    let humanCount = 0;
    let botCount = 0;

    order.forEach((color) => {
      const seat = lobby.seats[color] || { name: E.COLOR_META[color].short, role: 'Human' };
      if (seat.role === 'Open') return; // Show only active player rows
      if (seat.role === 'Human') humanCount++;
      if (seat.role === 'Bot') botCount++;

      const colorLabel = E.COLOR_META[color].short;
      const row = document.createElement('div');
      row.className = `seat-row bg-soft-${color}`;

      // Left: Colour dot (with SR label) + tappable name + plain pencil icon
      const info = document.createElement('div');
      info.className = 'seat-info';

      const dot = document.createElement('span');
      dot.className = `seat-dot bg-ludo-${color}`;
      dot.setAttribute('aria-hidden', 'true');

      const srColor = document.createElement('span');
      srColor.className = 'sr-only';
      srColor.textContent = `${colorLabel} player`;

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'seat-edit-btn';
      nameBtn.setAttribute('aria-label', `Rename ${colorLabel} player ${seat.name}`);
      nameBtn.innerHTML = `<span class="seat-edit-name">${escapeHtml(seat.name)}</span><span class="seat-edit-pencil" aria-hidden="true">${I.svgIcon('edit', 14)}</span>`;
      nameBtn.addEventListener('click', () => {
        A.unlock(); A.play('tap'); haptic('tap');
        editingSeatColor = color;
        $('seat-name-input').value = seat.name;
        $('seat-modal-title').textContent = `Rename ${colorLabel} Player`;
        $('modal-seat-name').hidden = false;
        window.setTimeout(() => $('seat-name-input').focus(), 60);
      });

      info.appendChild(dot);
      info.appendChild(srColor);
      info.appendChild(nameBtn);

      // Right: 2-option Human / Bot toggle
      const seg = document.createElement('div');
      seg.className = 'seat-role-seg';
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', `${colorLabel} player type`);

      roleOptions.forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isActive = seat.role === opt.role;
        btn.className = `seat-role-btn${isActive ? ` ${opt.activeClass}` : ''}`;
        btn.textContent = opt.label;
        btn.setAttribute('aria-pressed', String(isActive));
        btn.addEventListener('click', () => {
          A.unlock();
          if (seat.role === opt.role) {
            A.play('tap');
            return;
          }
          A.play('tap');
          haptic('tap');
          lobby.seats[color].role = opt.role;
          S.saveLobby(lobby);
          refreshLobby();
        });
        seg.appendChild(btn);
      });

      row.appendChild(info);
      row.appendChild(seg);
      grid.appendChild(row);
    });

    const activeCount = humanCount + botCount;
    document.querySelectorAll('#lobby-count-presets .count-preset-btn').forEach((btn) => {
      const matches = Number(btn.dataset.count) === activeCount;
      btn.classList.toggle('is-active', matches);
      btn.setAttribute('aria-pressed', String(matches));
    });

    const startBtn = $('lobby-start-btn');
    const startLabel = $('lobby-start-label');
    const hasHuman = humanCount > 0;
    if (startBtn) {
      startBtn.disabled = activeCount < 2 || !hasHuman;
    }
    if (startLabel) {
      startLabel.textContent = !hasHuman
        ? 'Add at least one human'
        : `Start Match · ${activeCount} Players`;
    }
  }

  function startMatchFromLobby() {
    const order = ['red', 'green', 'yellow', 'blue'];
    let humanAssignedAvatar = false;
    const players = order
      .filter((c) => lobby.seats[c] && lobby.seats[c].role !== 'Open')
      .map((c) => {
        const isHuman = lobby.seats[c].role === 'Human';
        const avatar = isHuman && !humanAssignedAvatar ? profile.avatar : (isHuman ? 'crown' : 'pets');
        if (isHuman) humanAssignedAvatar = true;
        return {
          color: c,
          name: lobby.seats[c].name || c,
          role: lobby.seats[c].role,
          avatar,
          difficulty: profile.difficulty || 'Medium'
        };
      });

    if (players.length < 2) {
      showToast('Select at least 2 players to start');
      return;
    }

    const humanCount = players.filter((p) => p.role === 'Human').length;
    if (humanCount === 0) {
      showToast('Add at least one human');
      return;
    }
    const isSoloMode = lobby.mode === 'solo' || humanCount === 1;
    const match = E.createMatch({
      title: isSoloMode ? 'Solo Table' : 'Family Table',
      mode: isSoloMode ? 'solo' : 'local',
      modeLabel: isSoloMode ? `Solo vs ${profile.difficulty} AI` : 'Pass & Play',
      difficulty: profile.difficulty || 'Medium',
      quickTable: !!lobby.quickTable,
      players
    });
    launchMatch(match);
  }

  // ---------- 3. Solo AI Setup ----------
  function refreshSoloSetup() {
    $('solo-player-name').value = profile.name || 'Maya';
    const avBtn = $('solo-avatar-btn');
    avBtn.className = `avatar-btn bg-ludo-${profile.color} pressable`;
    const iconSpan = $('solo-avatar-icon');
    iconSpan.setAttribute('data-icon', profile.avatar || 'crown');
    I.hydrateIcons(avBtn);

    document.querySelectorAll('#solo-color-dots .color-dot').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.color === profile.color);
    });
    document.querySelectorAll('#solo-count-btns .seg-btn').forEach((btn) => {
      btn.classList.toggle('is-selected', Number(btn.dataset.count) === Number(profile.tableSize));
    });
    document.querySelectorAll('#solo-diff-btns .seg-btn').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.diff === profile.difficulty);
    });
    $('solo-diff-desc').textContent = DIFF_COPY[profile.difficulty] || DIFF_COPY.Medium;
  }

  function startSoloMatch() {
    const cleanName = ($('solo-player-name').value || '').trim().slice(0, 16) || 'Player';
    profile.name = cleanName;
    S.saveProfile(profile);

    const size = Math.max(2, Math.min(4, Number(profile.tableSize) || 4));
    const userColor = E.COLORS.includes(profile.color) ? profile.color : 'yellow';
    // Clockwise opponent selection: opposite for 2P feels most classic!
    const userIdx = E.COLORS.indexOf(userColor);
    let selectedColors = [userColor];
    if (size === 2) {
      selectedColors.push(E.COLORS[(userIdx + 2) % 4]);
    } else if (size === 3) {
      selectedColors.push(E.COLORS[(userIdx + 1) % 4], E.COLORS[(userIdx + 2) % 4]);
    } else {
      selectedColors = E.COLORS.slice();
    }
    // Keep turn order clockwise starting with the user's color
    selectedColors.sort((a, b) => ((E.COLORS.indexOf(a) - userIdx + 4) % 4) - ((E.COLORS.indexOf(b) - userIdx + 4) % 4));

    let botIdx = 0;
    const players = selectedColors.map((c) => {
      if (c === userColor) {
        return {
          color: c,
          name: cleanName,
          role: 'Human',
          avatar: profile.avatar || 'crown',
          difficulty: profile.difficulty
        };
      }
      const bName = BOT_NAMES[botIdx % BOT_NAMES.length];
      botIdx++;
      return {
        color: c,
        name: bName,
        role: 'Bot',
        avatar: 'smart_toy',
        difficulty: profile.difficulty
      };
    });

    const match = E.createMatch({
      title: 'Solo Match',
      mode: 'solo',
      modeLabel: `Solo vs ${profile.difficulty} AI`,
      difficulty: profile.difficulty,
      quickTable: false,
      players
    });
    launchMatch(match);
  }

  // ---------- 4. Active Match Board ----------
  // Canonical clockwise corner seats: 0=Red(TL), 1=Green(TR), 2=Yellow(BR), 3=Blue(BL)
  const SEAT_INDEX_BY_COLOR = { red: 0, green: 1, yellow: 2, blue: 3 };
  // HUD tray element IDs ordered clockwise from Top-Left matching visualSlot 0..3
  const TRAY_SLOT_IDS = ['tray-red', 'tray-green', 'tray-yellow', 'tray-blue'];

  function getCanonicalSeat(color) {
    return SEAT_INDEX_BY_COLOR[color] !== undefined ? SEAT_INDEX_BY_COLOR[color] : 0;
  }

  function getLocalSeat(match) {
    if (!match || !Array.isArray(match.players)) return null;
    if (match.mode === 'online') {
      const myId = M ? M.getPlayerId() : '';
      const me = myId ? match.players.find((p) => p.uid === myId) : null;
      if (!me) return null;
      return Number.isInteger(me.seatIndex) ? me.seatIndex : getCanonicalSeat(me.color);
    }
    if (match.mode === 'solo') {
      const human = match.players.find((p) => p.role === 'Human');
      if (!human) return null;
      return Number.isInteger(human.seatIndex) ? human.seatIndex : getCanonicalSeat(human.color);
    }
    // pass_and_play ('local'): board remains fixed & unrotated
    return null;
  }

  function getVisualSlot(canonicalSeat, localSeat) {
    if (localSeat === null || localSeat === undefined) return canonicalSeat;
    return (canonicalSeat - localSeat + 2 + 4) % 4;
  }

  function getBoardRotationDeg(localSeat) {
    if (localSeat === null || localSeat === undefined) return 0;
    return ((2 - localSeat) * 90 + 360) % 360;
  }

  function applyBoardOrientation() {
    const board = $('ludo-board');
    if (!board) return;
    const localSeat = getLocalSeat(activeMatch);
    const rotationDeg = getBoardRotationDeg(localSeat);
    if (rotationDeg === 0) {
      board.classList.remove('is-rotated');
      board.style.removeProperty('--board-rot');
      board.style.removeProperty('--board-counter-rot');
    } else {
      board.classList.add('is-rotated');
      board.style.setProperty('--board-rot', `${rotationDeg}deg`);
      board.style.setProperty('--board-counter-rot', `${-rotationDeg}deg`);
    }
  }

  function buildBoardSkeleton() {
    const board = $('ludo-board');
    if (!board) return;
    board.innerHTML = '';
    boardCells = {};
    yardSlots = {};
    applyBoardOrientation();

    // 4 Home Yards matching exact Stitch geometry
    const yards = [
      { color: 'red', r: 1, c: 1 },
      { color: 'green', r: 1, c: 10 },
      { color: 'blue', r: 10, c: 1 },
      { color: 'yellow', r: 10, c: 10 }
    ];
    yards.forEach(({ color, r, c }) => {
      const yard = document.createElement('div');
      yard.style.gridRow = `${r} / span 6`;
      yard.style.gridColumn = `${c} / span 6`;
      yard.className = `board-yard bg-ludo-${color}`;

      const inner = document.createElement('div');
      inner.className = 'board-yard-inner';

      for (let i = 0; i < 4; i++) {
        const slot = document.createElement('div');
        slot.className = 'yard-slot';
        inner.appendChild(slot);
        yardSlots[`${color},${i}`] = slot;
      }
      yard.appendChild(inner);
      board.appendChild(yard);
    });

    // Center 3x3 Finish Goal SVG
    const center = document.createElement('div');
    center.style.gridRow = '7 / span 3';
    center.style.gridColumn = '7 / span 3';
    center.className = 'board-center';
    center.innerHTML = `
      <svg viewBox="0 0 100 100" aria-label="Finish goal">
        <polygon points="0,0 50,50 0,100" fill="#D9383A" stroke="#1C1C17" stroke-width="2"/>
        <polygon points="0,0 100,0 50,50" fill="#1F6E4A" stroke="#1C1C17" stroke-width="2"/>
        <polygon points="100,0 100,100 50,50" fill="#E5A017" stroke="#1C1C17" stroke-width="2"/>
        <polygon points="0,100 100,100 50,50" fill="#2463B8" stroke="#1C1C17" stroke-width="2"/>
        <circle cx="50" cy="50" r="14" fill="#FDF9F1" stroke="#1C1C17" stroke-width="2"/>
        <g id="center-finish-dots"></g>
      </svg>
    `;
    board.appendChild(center);
    centerFinishGroup = center.querySelector('#center-finish-dots');

    const startCoordMap = {
      '6,1': 'red',
      '1,8': 'green',
      '8,13': 'yellow',
      '13,6': 'blue'
    };
    const starCoordSet = new Set(['2,6', '6,12', '12,8', '8,2']);

    for (let r = 0; r < 15; r++) {
      for (let c = 0; c < 15; c++) {
        const inTL = r < 6 && c < 6;
        const inTR = r < 6 && c >= 9;
        const inBL = r >= 9 && c < 6;
        const inBR = r >= 9 && c >= 9;
        const inCenter = r >= 6 && r < 9 && c >= 6 && c < 9;
        if (inTL || inTR || inBL || inBR || inCenter) continue;

        const cell = document.createElement('div');
        cell.style.gridRow = String(r + 1);
        cell.style.gridColumn = String(c + 1);
        const key = `${r},${c}`;
        cell.className = 'board-cell';

        // Home stretches
        if (r === 7 && c >= 1 && c <= 5) cell.style.backgroundColor = COLOR_SOFT_BG.red;
        if (c === 7 && r >= 1 && r <= 5) cell.style.backgroundColor = COLOR_SOFT_BG.green;
        if (r === 7 && c >= 9 && c <= 13) cell.style.backgroundColor = COLOR_SOFT_BG.yellow;
        if (c === 7 && r >= 9 && r <= 13) cell.style.backgroundColor = COLOR_SOFT_BG.blue;

        if (startCoordMap[key]) {
          const sc = startCoordMap[key];
          cell.style.backgroundColor = COLOR_HEX[sc];
          cell.dataset.startColor = sc;
        }
        if (starCoordSet.has(key)) {
          cell.classList.add('board-cell--star');
          cell.dataset.isStar = '1';
        }

        board.appendChild(cell);
        boardCells[key] = cell;
      }
    }
  }

  function usesPerSeatDice(match) {
    return !!(match && (match.mode === 'solo' || match.mode === 'local'));
  }

  function buildDieCubeInside(dieBtn) {
    dieBtn.innerHTML = '';

    const shadow = document.createElement('span');
    shadow.className = 'die-shadow';
    shadow.setAttribute('aria-hidden', 'true');

    const burst = document.createElement('span');
    burst.className = 'die-burst';
    burst.setAttribute('aria-hidden', 'true');

    const stage = document.createElement('span');
    stage.className = 'die-stage';
    stage.setAttribute('aria-hidden', 'true');

    const scene = document.createElement('span');
    scene.className = 'die-scene';

    const cube = document.createElement('span');
    cube.className = 'die-cube';

    for (let face = 1; face <= 6; face++) {
      const side = document.createElement('span');
      side.className = `die-side die-side--${face}`;
      PIP_LAYOUTS[face].forEach((hasPip) => {
        const pip = document.createElement('span');
        if (hasPip) {
          pip.className = face === 1 ? 'die-pip die-pip--red' : 'die-pip';
        }
        side.appendChild(pip);
      });
      cube.appendChild(side);
    }

    scene.appendChild(cube);
    stage.appendChild(scene);
    dieBtn.appendChild(shadow);
    dieBtn.appendChild(burst);
    dieBtn.appendChild(stage);
    return cube;
  }

  function ensureDieCube() {
    const die = $('die-face');
    if (!die) return null;
    if (dieCubeEl && die.contains(dieCubeEl)) return dieCubeEl;
    dieCubeEl = buildDieCubeInside(die);
    return dieCubeEl;
  }

  function ensureSeatDie(color) {
    const existing = seatDieRefs[color];
    if (existing && existing.btn && existing.cube) return existing;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'die-face die-face--seat';
    btn.setAttribute('data-seat-color', color);
    btn.setAttribute('data-dice-skin', cosmetics.diceSkin || 'classic');
    btn.setAttribute('aria-label', `${E.COLOR_META[color].short} die`);
    btn.addEventListener('click', () => onSeatDieClick(color));
    const cube = buildDieCubeInside(btn);
    const ref = { btn, cube };
    seatDieRefs[color] = ref;
    return ref;
  }

  function onSeatDieClick(color) {
    if (!activeMatch || !usesPerSeatDice(activeMatch)) return;
    if (activeMatch.status !== 'ACTIVE' || activeMatch.phase !== 'ROLLING' || isBusy) return;
    const curr = E.getCurrentPlayer(activeMatch);
    if (!curr || curr.color !== color || curr.role !== 'Human') return;
    A.unlock();
    performRoll();
  }

  function getDieTarget(color) {
    if (usesPerSeatDice(activeMatch) && color) {
      const ref = ensureSeatDie(color);
      return { die: ref.btn, cube: ref.cube };
    }
    return { die: $('die-face'), cube: ensureDieCube() };
  }

  function snapSpecificDie(die, cube, val) {
    if (!die || !cube) return;
    const face = val >= 1 && val <= 6 ? val : 6;
    const rot = DIE_ROTATIONS[face];
    cube.classList.remove('is-spinning');
    cube.style.transform = `translateZ(var(--die-neg-half)) rotateX(${rot.x}deg) rotateY(${rot.y}deg)`;
    void cube.offsetWidth;
    die.setAttribute('aria-label', val ? `Dice showing ${val}` : 'Tap to roll dice');
  }

  function snapDieToFace(val, color) {
    const { die, cube } = getDieTarget(color);
    snapSpecificDie(die, cube, val);
  }

  function triggerDieClass(cls, color) {
    const { die } = getDieTarget(color);
    if (!die) return;
    die.classList.remove(cls);
    void die.offsetWidth;
    die.classList.add(cls);
  }

  function clearAllDieAnimClasses() {
    document.querySelectorAll('.die-face').forEach((d) => {
      d.classList.remove('is-rolling', 'is-six-burst', 'is-penalty-shake', 'is-ready');
    });
  }

  function renderDieFace(val, rolling) {
    if (!rolling) {
      if (usesPerSeatDice(activeMatch) && activeMatch) {
        const curr = E.getCurrentPlayer(activeMatch);
        if (val >= 1 && val <= 6 && curr) {
          lastDiceByColor[curr.color] = val;
        }
        activeMatch.players.forEach((p) => {
          const ref = ensureSeatDie(p.color);
          const showVal = p.color === curr.color && val >= 1 && val <= 6 ? val : (lastDiceByColor[p.color] || 6);
          if (!ref.btn.classList.contains('is-rolling')) {
            snapSpecificDie(ref.btn, ref.cube, showVal);
          }
        });
      } else {
        snapDieToFace(val);
      }
    }
  }

  function renderTrays() {
    if (!activeMatch) return;
    const current = E.getCurrentPlayer(activeMatch);
    const localSeat = getLocalSeat(activeMatch);
    const perSeat = usesPerSeatDice(activeMatch);
    const canRollNow = activeMatch.status === 'ACTIVE' && activeMatch.phase === 'ROLLING' && !isBusy;

    E.COLORS.forEach((color) => {
      const canonicalSeat = getCanonicalSeat(color);
      const visualSlot = getVisualSlot(canonicalSeat, localSeat);
      const el = $(TRAY_SLOT_IDS[visualSlot]);
      if (!el) return;
      const isRightSide = visualSlot === 1 || visualSlot === 2;
      const player = activeMatch.players.find((p) => p.color === color);
      if (!player) {
        el.className = `player-tray is-inactive${isRightSide && perSeat ? ' player-tray--die-left' : ''}`;
        el.innerHTML = `
          <div class="player-tray-content">
            <span class="tray-avatar bg-ludo-${color}" style="opacity:0.5;">–</span>
            <div class="min-w-0">
              <div class="tray-name text-muted">Open</div>
              <div class="text-label-sm text-muted">No player</div>
            </div>
          </div>
        `;
        return;
      }

      const isActive = player.color === current.color && activeMatch.status === 'ACTIVE';
      const homeCount = player.pawns.filter((p) => p === E.FINISH_PROGRESS).length;
      const initial = (player.name || color)[0].toUpperCase();

      el.className = `player-tray${isActive ? ` is-active is-active-${color}` : ''}${isRightSide && perSeat ? ' player-tray--die-left' : ''}`;

      // Keep the seat's 3D die DOM node intact across re-renders so active roll animations never clip/reset
      let infoWrap = el.querySelector('.player-tray-content');
      if (!infoWrap) {
        el.innerHTML = '';
        infoWrap = document.createElement('div');
        infoWrap.className = 'player-tray-content';
        el.appendChild(infoWrap);
      }

      infoWrap.innerHTML = `
        <span class="tray-avatar bg-ludo-${color}">${escapeHtml(initial)}</span>
        <div class="min-w-0 flex-1">
          <div class="tray-meta-row flex items-center gap-xs min-w-0">
            <span class="tray-name">${escapeHtml(player.name)}</span>
            ${player.role === 'Bot' ? '<span class="text-label-sm text-muted" style="font-size:10px;">Bot</span>' : ''}
            ${isOnlineGame ? `<span class="tray-online-dot${player.online === false ? ' is-offline' : ''}" aria-label="${player.online === false ? 'Offline' : 'Online'}"></span>` : ''}
            ${isOnlineGame ? renderTrayVoiceBadgeHtml(player.uid) : ''}
            ${isActive ? `<span class="active-dot bg-ludo-${color}" aria-label="Active turn"></span>` : ''}
          </div>
          <div class="text-label-sm text-muted tabular-nums">${homeCount}/4 Home${isOnlineGame && player.departed ? ' · Left' : (isOnlineGame && player.online === false ? ' · Reconnecting' : '')}</div>
        </div>
      `;

      const existingDie = el.querySelector('.die-face--seat');
      if (perSeat) {
        const seatRef = ensureSeatDie(color);
        seatRef.btn.setAttribute('data-dice-skin', cosmetics.diceSkin || 'classic');
        const isMyTurnDie = isActive && canRollNow;
        const canHumanTap = isMyTurnDie && player.role === 'Human';
        seatRef.btn.disabled = !canHumanTap;
        seatRef.btn.classList.toggle('is-ready', canHumanTap);
        seatRef.btn.classList.toggle('is-dimmed', !isActive);
        if (existingDie !== seatRef.btn) {
          if (existingDie) existingDie.remove();
          el.appendChild(seatRef.btn);
        }
        if (!seatRef.btn.classList.contains('is-rolling')) {
          const val = isActive && activeMatch.dice >= 1 && activeMatch.dice <= 6
            ? activeMatch.dice
            : (lastDiceByColor[color] || 6);
          snapSpecificDie(seatRef.btn, seatRef.cube, val);
        }
      } else if (existingDie) {
        existingDie.remove();
      }
    });
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderBoardPawns(highlightMoves) {
    if (!activeMatch) return;
    if (Object.keys(boardCells).length === 0) buildBoardSkeleton();

    const current = E.getCurrentPlayer(activeMatch);
    const canActLocal = !isOnlineGame || isMyOnlineTurn();
    const isHumanTurnWaiting =
      current.role === 'Human' &&
      canActLocal &&
      !onlineSubmitting &&
      activeMatch.status === 'ACTIVE' &&
      activeMatch.phase === 'ROLLING' &&
      !isBusy;
    const movableSet = new Set();
    if (highlightMoves && current.role === 'Human' && canActLocal && !isBusy && !onlineSubmitting) {
      highlightMoves.forEach((m) => movableSet.add(m.pawnIdx));
    }

    // Clear yard slots, cell contents & destination previews (keep star/start background markers)
    const centerEl = document.querySelector('#ludo-board .board-center');
    if (centerEl) centerEl.classList.remove('is-dest-finish');

    Object.values(yardSlots).forEach((slot) => { slot.innerHTML = ''; });
    Object.keys(boardCells).forEach((key) => {
      const cell = boardCells[key];
      cell.classList.remove(
        'is-dest-preview',
        'is-dest-capture',
        'is-dest-red',
        'is-dest-green',
        'is-dest-yellow',
        'is-dest-blue'
      );
      cell.innerHTML = '';
      if (cell.dataset.isStar === '1' && settings.safeStarCells) {
        const star = document.createElement('span');
        star.className = 'board-star-icon';
        star.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${I.PATHS.star_outline}</svg>`;
        cell.appendChild(star);
      } else if (cell.dataset.startColor) {
        const sc = cell.dataset.startColor;
        const star = document.createElement('span');
        star.className = `board-star-icon ${sc === 'yellow' ? 'board-star-icon--on-yellow' : 'board-star-icon--on-color'}`;
        star.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${I.PATHS.star_outline}</svg>`;
        cell.appendChild(star);
      }
    });

    // Collect track/home pawns per cell
    const cellGroups = {};
    const finishedCounts = { red: 0, green: 0, yellow: 0, blue: 0 };

    activeMatch.players.forEach((player) => {
      player.pawns.forEach((pos, idx) => {
        const isCurrentPlayer = player.color === current.color;
        const isMovable = isCurrentPlayer && movableSet.has(idx);
        const isTurnBounce = isCurrentPlayer && isHumanTurnWaiting && pos !== E.FINISH_PROGRESS;

        if (pos === -1) {
          const slot = yardSlots[`${player.color},${idx}`];
          if (slot) {
            const pawnBtn = document.createElement(isMovable ? 'button' : 'div');
            if (isMovable) {
              pawnBtn.type = 'button';
              pawnBtn.setAttribute('aria-label', `Move ${player.name} pawn out of yard`);
              pawnBtn.addEventListener('click', () => onHumanSelectPawn(idx));
            }
            const bounceCls = isMovable ? ' is-movable' : (isTurnBounce ? ' is-turn-bounce' : '');
            pawnBtn.className = `yard-pawn-btn bg-ludo-${player.color}${bounceCls}`;
            if (isMovable || isTurnBounce) {
              pawnBtn.style.setProperty('--bounce-delay', `${idx * 90}ms`);
            }
            pawnBtn.innerHTML = '<span class="yard-pawn-core"></span>';
            slot.appendChild(pawnBtn);
          }
          return;
        }

        if (pos === E.FINISH_PROGRESS) {
          finishedCounts[player.color] += 1;
          return;
        }

        const coords = E.getCellCoords(player.color, pos);
        if (!coords) return;
        const key = `${coords[0]},${coords[1]}`;
        if (!cellGroups[key]) cellGroups[key] = [];
        cellGroups[key].push({ color: player.color, player, pawnIdx: idx, isMovable, isTurnBounce });
      });
    });

    // Render pawns on each occupied cell with clean stacking & blockade markers
    const cellsWithMovablePawn = new Set();
    Object.keys(cellGroups).forEach((key) => {
      const cell = boardCells[key];
      const list = cellGroups[key];
      if (!cell || !list || list.length === 0) return;

      // Replace star marker with pawns while keeping cell clickable
      cell.innerHTML = '';
      const cluster = document.createElement('div');
      cluster.className = 'pawn-cluster';

      // Count same-color pawns on tile to detect blockades
      const countsByColor = {};
      list.forEach((item) => {
        countsByColor[item.color] = (countsByColor[item.color] || 0) + 1;
      });

      const movableItems = list.filter((it) => it.isMovable);
      const total = list.length;

      list.forEach((item, orderIdx) => {
        const isBlockade = countsByColor[item.color] >= 2 && key !== '6,1' && key !== '1,8' && key !== '8,13' && key !== '13,6';
        const el = document.createElement(item.isMovable ? 'button' : 'div');
        if (item.isMovable) {
          el.type = 'button';
          el.setAttribute('aria-label', `Move ${item.player.name} pawn ${item.pawnIdx + 1}`);
          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onHumanSelectPawn(item.pawnIdx);
          });
        }
        let sizeClass = '';
        if (total === 2) sizeClass = ' track-pawn--pair';
        else if (total >= 3) sizeClass = ' track-pawn--multi';
        // Only pulse the topmost movable pawn in a same-color stack so visual stays crisp
        const firstMovable = movableItems.length > 0 && item === movableItems[0];
        const showMovable = item.isMovable && (total === 1 || firstMovable || movableItems.length > 1);
        const showTurnBounce = !showMovable && item.isTurnBounce && !item.isMovable;
        const bounceCls = showMovable ? ' is-movable' : (showTurnBounce ? ' is-turn-bounce' : '');
        el.className = `track-pawn bg-ludo-${item.color}${sizeClass}${isBlockade ? ' blockade-ring' : ''}${bounceCls}`;
        if (showMovable || showTurnBounce) {
          el.style.setProperty('--bounce-delay', `${item.pawnIdx * 90}ms`);
        }
        el.innerHTML = '<span class="track-pawn-core"></span>';
        cluster.appendChild(el);
        // Cap visible mini-pawns visually at 4 + badge if somehow more
        if (orderIdx >= 3 && total > 4) {
          const badge = document.createElement('span');
          badge.className = 'pawn-stack-badge';
          badge.textContent = String(total);
          cell.appendChild(badge);
        }
      });

      // Allow tapping anywhere on a cell that has a movable pawn (bigger touch target!)
      if (movableItems.length > 0 && total >= 1) {
        cellsWithMovablePawn.add(key);
        cell.style.cursor = 'pointer';
        cell.onclick = () => {
          if (!isBusy) onHumanSelectPawn(movableItems[0].pawnIdx);
        };
      } else {
        cell.style.cursor = '';
        cell.onclick = null;
      }

      cell.appendChild(cluster);
    });

    // Clear click handler on empty cells
    Object.keys(boardCells).forEach((key) => {
      if (!cellGroups[key]) {
        boardCells[key].style.cursor = '';
        boardCells[key].onclick = null;
      }
    });

    // Destination previews for legal human moves
    if (highlightMoves && current.role === 'Human' && !isBusy && highlightMoves.length > 0) {
      const destTargets = {};
      highlightMoves.forEach((m) => {
        if (m.isFinish) {
          if (centerEl) centerEl.classList.add('is-dest-finish');
          return;
        }
        const coords = E.getCellCoords(current.color, m.to);
        if (!coords) return;
        const key = `${coords[0]},${coords[1]}`;
        const cell = boardCells[key];
        if (!cell) return;
        if (!destTargets[key]) destTargets[key] = { pawns: [], isCapture: false };
        destTargets[key].pawns.push(m.pawnIdx);
        if (E.getCapturablePawns(activeMatch, current.color, m.to, settings).length > 0) {
          destTargets[key].isCapture = true;
        }
      });

      Object.keys(destTargets).forEach((key) => {
        const cell = boardCells[key];
        const info = destTargets[key];
        if (!cell) return;
        cell.classList.add(`is-dest-${current.color}`);
        cell.classList.add(info.isCapture ? 'is-dest-capture' : 'is-dest-preview');
        // Bonus direct-tap convenience only when unambiguous and not already holding a movable pawn
        if (!cellsWithMovablePawn.has(key) && info.pawns.length === 1) {
          const targetPawnIdx = info.pawns[0];
          cell.style.cursor = 'pointer';
          cell.onclick = () => {
            if (!isBusy) onHumanSelectPawn(targetPawnIdx);
          };
        }
      });
    }

    // Render finished pawn counts in center triangles
    if (centerFinishGroup) {
      const labelPos = {
        red: { x: 18, y: 54 },
        green: { x: 50, y: 24 },
        yellow: { x: 82, y: 54 },
        blue: { x: 50, y: 84 }
      };
      let svgContent = '';
      E.COLORS.forEach((c) => {
        const cnt = finishedCounts[c];
        if (cnt > 0) {
          const p = labelPos[c];
          svgContent += `<text x="${p.x}" y="${p.y}" text-anchor="middle" fill="${c === 'yellow' ? '#1C1C17' : '#FFFFFF'}" font-size="16" font-weight="700" font-family="monospace">${cnt}</text>`;
        }
      });
      centerFinishGroup.innerHTML = svgContent;
    }
  }

  function refreshBoardHeaderAndTray() {
    if (!activeMatch) return;
    $('board-title').textContent = activeMatch.title;
    $('board-subtitle').textContent = `Turn ${activeMatch.turnNumber} · ${activeMatch.modeLabel}`;
    const sIcon = $('board-sound-icon');
    sIcon.setAttribute('data-icon', settings.soundEffects ? 'volume_up' : 'volume_off');
    I.hydrateIcons($('board-sound-btn'));

    const curr = E.getCurrentPlayer(activeMatch);
    $('turn-callout').textContent = `${curr.name}'s Turn`;

    const turnBar = $('online-turn-bar');
    if (turnBar) {
      turnBar.hidden = !isOnlineGame;
      if (isOnlineGame && onlineRoom) {
        $('online-board-code').textContent = onlineRoom.roomCode || '';
        const connDot = $('online-board-conn');
        if (connDot) {
          connDot.className = `online-status-dot ${M.isConnected() ? 'is-online' : 'is-offline'}`;
        }
      }
      if (!isOnlineGame) closeReactionTray();
      updateReactionButtonUI();
    }
    const commsBar = $('online-comms-bar');
    if (commsBar) {
      commsBar.hidden = !isOnlineGame;
      if (isOnlineGame) {
        updateVoiceUI();
        updateChatUnreadBadge();
        updateChatConnUI();
      } else {
        closeChatPanel();
      }
    }

    const perSeat = usesPerSeatDice(activeMatch);
    const boardScreen = $('screen-active-board');
    if (boardScreen) {
      boardScreen.classList.toggle('is-per-seat-dice', perSeat);
    }

    const rollBtn = $('roll-btn');
    const dieBtn = $('die-face');
    const myTurn = !isOnlineGame || isMyOnlineTurn();
    const canHumanRoll = activeMatch.phase === 'ROLLING' && curr.role === 'Human' && myTurn && !isBusy && !onlineSubmitting && activeMatch.status === 'ACTIVE';
    rollBtn.disabled = !canHumanRoll || perSeat;
    dieBtn.disabled = !canHumanRoll || perSeat;
    dieBtn.classList.toggle('is-ready', canHumanRoll && !perSeat);

    if (perSeat) {
      E.COLORS.forEach((c) => {
        const ref = seatDieRefs[c];
        if (!ref) return;
        const isCurr = c === curr.color && activeMatch.status === 'ACTIVE';
        const allowTap = isCurr && canHumanRoll;
        ref.btn.disabled = !allowTap;
        ref.btn.classList.toggle('is-ready', allowTap);
        ref.btn.classList.toggle('is-dimmed', !isCurr);
      });
    }

    if (activeMatch.phase === 'ROLLING') {
      if (isOnlineGame && !myTurn) {
        $('turn-hint').textContent = curr.online === false
          ? `${curr.name} disconnected…`
          : `Waiting for ${curr.name}…`;
      } else {
        $('turn-hint').textContent = curr.role === 'Bot'
          ? 'Bot is rolling…'
          : (activeMatch.consecutiveSixes > 0
            ? `Bonus roll (${activeMatch.consecutiveSixes}×6)`
            : (perSeat ? 'Tap your glowing die to roll' : 'Tap Roll Dice'));
      }
    } else if (activeMatch.phase === 'MOVING') {
      if (isOnlineGame && !myTurn) {
        $('turn-hint').textContent = `${curr.name} rolled ${activeMatch.dice}…`;
      } else {
        $('turn-hint').textContent = curr.role === 'Bot'
          ? `Bot rolled ${activeMatch.dice}`
          : `Rolled ${activeMatch.dice} · Tap a ${E.COLOR_META[curr.color].short} pawn`;
      }
    }
  }

  function renderBoardAll() {
    applyBoardOrientation();
    renderTrays();
    refreshBoardHeaderAndTray();
    renderDieFace(activeMatch ? activeMatch.dice : null, false);
    if (activeMatch && activeMatch.phase === 'MOVING') {
      const curr = E.getCurrentPlayer(activeMatch);
      currentLegalMoves = E.getLegalMoves(activeMatch, curr, activeMatch.dice);
    } else {
      currentLegalMoves = [];
    }
    renderBoardPawns(currentLegalMoves);
  }

  function launchMatch(match) {
    if (isOnlineGame) M.voiceLeaveRoom();
    resetCommsState();
    isOnlineGame = false;
    onlineRoom = null;
    stopOnlineTimer();
    activeMatch = match;
    isBusy = false;
    clearRollTimers();
    hideHandoffBanner();
    applyCosmetics();
    lastDiceByColor = { red: 6, green: 6, yellow: 6, blue: 6 };
    clearAllDieAnimClasses();
    S.saveActiveMatch(activeMatch);
    buildBoardSkeleton();
    showScreen('active-board');
    renderBoardAll();
    maybeTriggerBot();
  }

  function resumeActiveMatch() {
    activeMatch = S.getActiveMatch();
    if (!activeMatch || activeMatch.status !== 'ACTIVE') {
      showToast('No saved match to continue');
      return;
    }
    if (isOnlineGame) M.voiceLeaveRoom();
    resetCommsState();
    isOnlineGame = false;
    onlineRoom = null;
    stopOnlineTimer();
    isBusy = false;
    clearRollTimers();
    hideHandoffBanner();
    applyCosmetics();
    lastDiceByColor = { red: 6, green: 6, yellow: 6, blue: 6 };
    const resumeCurr = E.getCurrentPlayer(activeMatch);
    if (resumeCurr && activeMatch.dice >= 1 && activeMatch.dice <= 6) {
      lastDiceByColor[resumeCurr.color] = activeMatch.dice;
    }
    clearAllDieAnimClasses();
    buildBoardSkeleton();
    showScreen('active-board');
    renderBoardAll();
    maybeTriggerBot();
    maybeAutoMoveSingle(500);
  }

  // ---------- 2B. Online Multiplayer (Authoritative Socket.IO) ----------
  function getActiveMatchSettings() {
    if (isOnlineGame && onlineRoom && onlineRoom.rules) {
      return Object.assign({}, settings, onlineRoom.rules);
    }
    return settings;
  }

  function isMyOnlineTurn() {
    if (!isOnlineGame || !onlineRoom) return true;
    const myId = M.getPlayerId();
    return !!myId && onlineRoom.currentTurn === myId;
  }

  function sortPlayersByServerSeat(list) {
    return list.slice().sort((a, b) => {
      const sa = Number.isInteger(a.seatIndex) ? a.seatIndex : (SEAT_INDEX_BY_COLOR[a.color] ?? 99);
      const sb = Number.isInteger(b.seatIndex) ? b.seatIndex : (SEAT_INDEX_BY_COLOR[b.color] ?? 99);
      return sa - sb;
    });
  }

  function roomToMatch(room) {
    const rawPlayers = Array.isArray(room && room.players) ? room.players : [];
    const mapped = rawPlayers.map((p) => {
      const color = SEAT_INDEX_BY_COLOR[p.color] !== undefined ? p.color : 'red';
      return {
        uid: p.playerId,
        color,
        seatIndex: Number.isInteger(p.seatIndex) ? p.seatIndex : SEAT_INDEX_BY_COLOR[color],
        name: (p.name || 'Player').slice(0, 16),
        role: 'Human',
        avatar: p.avatar || 'crown',
        difficulty: 'Medium',
        pawns: Array.isArray(p.tokens) && p.tokens.length === 4 ? p.tokens.map((v) => Number(v)) : [-1, -1, -1, -1],
        captures: Number(p.captures) || 0,
        online: p.connected !== false,
        departed: !!p.departed,
        ready: !!p.ready,
        lastSeen: Number(p.lastSeen) || 0
      };
    });
    const players = sortPlayersByServerSeat(mapped);

    const curIdx = Math.max(0, players.findIndex((p) => p.uid === room.currentTurn));
    const winner = room.winnerId ? players.find((p) => p.uid === room.winnerId) : null;

    return {
      version: 1,
      id: `online_${room.roomCode}`,
      title: `Room ${room.roomCode}`,
      mode: 'online',
      modeLabel: room.isMatchmade ? 'Quick Match' : 'Online Match',
      roomCode: room.roomCode,
      hostId: room.hostId,
      difficulty: 'Medium',
      quickTable: false,
      players,
      currentIdx: curIdx,
      turnNumber: Number(room.turnNumber) || 1,
      dice: room.diceValue >= 1 && room.diceValue <= 6 ? Number(room.diceValue) : null,
      consecutiveSixes: Number(room.consecutiveSixes) || 0,
      phase: room.phase || 'ROLLING',
      status: room.status === 'playing' ? 'ACTIVE' : room.status === 'finished' ? 'FINISHED' : 'WAITING',
      elapsedSec: activeMatch && activeMatch.id === `online_${room.roomCode}` ? (activeMatch.elapsedSec || 0) : 0,
      turnStartedAt: Number(room.turnStartedAt) || M.getServerNow(),
      turnDeadline: Number(room.turnDeadline) || (M.getServerNow() + ONLINE_TURN_SECONDS * 1000),
      winnerColor: winner ? winner.color : null,
      rankings: Array.isArray(room.rankings) ? room.rankings.map((r) => Object.assign({}, r, { role: 'Human' })) : []
    };
  }

  function updateOnlineConnPills() {
    const conn = M.isConnected();
    const netOk = M.isNetworkAvailable();
    const st = M.getConnectionState ? M.getConnectionState() : (conn ? 'connected' : 'connecting');

    const hubPill = $('online-conn-pill');
    if (hubPill) {
      if (!netOk || st === 'no-net') {
        hubPill.className = 'pill pill--role';
        hubPill.textContent = 'No Net';
      } else if (conn || st === 'connected') {
        hubPill.className = 'pill pill--offline';
        hubPill.textContent = 'Online';
      } else if (st === 'error') {
        hubPill.className = 'pill pill--role';
        hubPill.textContent = 'Offline';
      } else {
        hubPill.className = 'pill pill--role';
        hubPill.textContent = 'Connecting…';
      }
    }

    const lobbyPill = $('online-lobby-conn-pill');
    if (lobbyPill) {
      lobbyPill.className = `pill ${conn && netOk ? 'pill--offline' : 'pill--role'}`;
      lobbyPill.textContent = conn && netOk ? 'Connected' : (st === 'error' ? 'Offline' : 'Reconnecting…');
    }

    const boardDot = $('online-board-conn');
    if (boardDot) {
      boardDot.className = `online-status-dot ${conn && netOk ? 'is-online' : 'is-offline'}`;
    }

    updateChatConnUI();
    updateOnlineHubUI();
  }

  function updateOnlineHubUI() {
    const nameInput = $('online-player-name');
    const nameVal = (nameInput ? nameInput.value : M.getLocalName()).trim();
    const hasName = nameVal.length > 0;
    const netOk = M.isNetworkAvailable();
    const conn = M.isConnected();
    const st = M.getConnectionState ? M.getConnectionState() : (conn ? 'connected' : 'connecting');
    const errMsg = onlineLastConnError || (M.getConnectionError ? M.getConnectionError() : '');

    const banner = $('online-config-banner');
    const bannerText = $('online-config-text');
    const retryBtn = $('online-retry-btn');

    if (banner && bannerText) {
      if (!netOk || st === 'no-net') {
        banner.hidden = false;
        bannerText.textContent = 'No internet connection detected. Check Wi-Fi or mobile data and tap Retry.';
        if (retryBtn) retryBtn.hidden = false;
      } else if (st === 'error') {
        banner.hidden = false;
        bannerText.textContent = errMsg || `Unable to reach LudoX server (${M.getServerUrl ? M.getServerUrl() : 'https://ludox-server-5ey5.onrender.com'}).`;
        if (retryBtn) retryBtn.hidden = false;
      } else if (st === 'connecting' && onlineConnectingHint) {
        banner.hidden = false;
        bannerText.textContent = onlineConnectingHint;
        if (retryBtn) retryBtn.hidden = true;
      } else if (!hasName) {
        banner.hidden = false;
        bannerText.textContent = 'Enter your player name (1–16 characters) to play online.';
        if (retryBtn) retryBtn.hidden = true;
      } else {
        banner.hidden = true;
        if (retryBtn) retryBtn.hidden = true;
      }
    }

    const mmBtn = $('online-mm-btn');
    const mmLabel = $('online-mm-label');
    const createBtn = $('online-create-btn');
    const createLabel = $('online-create-label');
    const joinBtn = $('online-join-btn');
    const rejoinBtn = $('online-rejoin-btn');

    const readyToAct = netOk && conn && hasName && !onlineHubBusy;
    if (mmBtn) mmBtn.disabled = !readyToAct;
    if (createBtn) createBtn.disabled = !readyToAct;
    if (joinBtn) joinBtn.disabled = !readyToAct;
    if (rejoinBtn) rejoinBtn.disabled = !netOk || !conn || !!onlineHubBusy;

    if (mmLabel) {
      mmLabel.textContent = onlineHubBusy === 'mm'
        ? 'Searching…'
        : (!netOk || st === 'no-net' ? 'No Internet' : (conn ? 'Find Match' : (st === 'error' ? 'Server Offline' : 'Connecting…')));
    }
    if (createLabel) {
      createLabel.textContent = onlineHubBusy === 'create'
        ? 'Creating…'
        : (!netOk || st === 'no-net' ? 'No Internet' : (conn ? 'Create Room' : (st === 'error' ? 'Server Offline' : 'Connecting…')));
    }
    if (joinBtn) {
      joinBtn.textContent = onlineHubBusy === 'join' ? 'Joining…' : 'Join';
    }
  }

  function refreshOnlineHub(forceConnect) {
    const nameInput = $('online-player-name');
    if (nameInput && !nameInput.value) {
      nameInput.value = M.getLocalName();
    }
    const avIcon = $('online-avatar-icon');
    if (avIcon) {
      avIcon.setAttribute('data-icon', onlineAvatar);
      I.hydrateIcons($('online-avatar-btn'));
    }

    document.querySelectorAll('#online-mm-count-btns [data-mm-count]').forEach((b) => {
      const active = Number(b.dataset.mmCount) === onlineMmTarget;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('#online-create-count-btns [data-create-count]').forEach((b) => {
      const active = Number(b.dataset.createCount) === onlineCreateMax;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });

    const curState = M.getConnectionState ? M.getConnectionState() : 'idle';
    if (forceConnect || (curState !== 'connected' && curState !== 'connecting')) {
      onlineLastConnError = '';
      M.connect(nameInput ? nameInput.value : M.getLocalName(), onlineAvatar, !!forceConnect);
    }

    const savedCode = M.getActiveRoomCode();
    const rejoinBtn = $('online-rejoin-btn');
    const rejoinMeta = $('online-rejoin-meta');
    if (rejoinBtn && rejoinMeta) {
      if (savedCode) {
        rejoinBtn.hidden = false;
        rejoinMeta.textContent = `Room ${savedCode} · Tap to reconnect`;
      } else {
        rejoinBtn.hidden = true;
      }
    }

    updateOnlineConnPills();
  }

  function refreshOnlineLobby() {
    updateOnlineConnPills();
    if (!onlineRoom) return;
    const code = onlineRoom.roomCode || '------';
    const inviteUrl = M.normalizeInviteUrl ? M.normalizeInviteUrl(code, onlineRoom.inviteUrl) : (onlineRoom.inviteUrl || M.buildInviteUrl(code));
    $('online-room-code').textContent = code;
    $('online-invite-url').textContent = inviteUrl;

    const players = sortPlayersByServerSeat(Array.isArray(onlineRoom.players) ? onlineRoom.players : []);
    const maxP = Number(onlineRoom.maxPlayers) || 4;
    $('online-players-count').textContent = `${players.length} / ${maxP}`;

    const listEl = $('online-players-list');
    listEl.innerHTML = '';

    const myId = M.getPlayerId();
    players.forEach((p) => {
      const color = p.color || 'red';
      const isOnline = p.connected !== false;
      const isHost = p.playerId === onlineRoom.hostId;
      const isMe = p.playerId === myId;

      const row = document.createElement('div');
      row.className = `seat-row bg-soft-${color}`;
      const readyLabel = isHost ? 'Host' : (p.ready ? 'Ready' : 'Not Ready');
      const readyClass = isHost ? 'online-tag--host' : (p.ready ? 'online-tag--ready' : 'online-tag--not-ready');
      row.innerHTML = `
        <div class="seat-info">
          <span class="avatar-sm bg-ludo-${color}">${I.svgIcon(p.avatar || 'crown', 16)}</span>
          <div class="seat-text">
            <div class="flex items-center gap-xs">
              <span class="seat-edit-name" style="font-size:14px;font-weight:700;">${escapeHtml(p.name || 'Player')}</span>
              ${isMe ? '<span class="online-tag online-tag--you">You</span>' : ''}
            </div>
            <span class="flex items-center gap-xs">
              <span class="online-status-dot ${isOnline ? 'is-online' : 'is-offline'}" aria-hidden="true"></span>
              <span class="seat-sub">${E.COLOR_META[color] ? E.COLOR_META[color].short : color} · ${isOnline ? 'Online' : 'Offline'}</span>
            </span>
          </div>
        </div>
        <span class="online-tag ${readyClass} shrink-0">${readyLabel}</span>
      `;
      listEl.appendChild(row);
    });

    const amHost = !!myId && onlineRoom.hostId === myId;
    const myPlayer = players.find((p) => p.playerId === myId);
    const nonHostUnready = players.filter((p) => p.playerId !== onlineRoom.hostId && !p.ready).length;

    const readyBtn = $('online-ready-btn');
    const readyLabelEl = $('online-ready-label');
    const startBtn = $('online-start-btn');
    const hostHint = $('online-host-hint');

    if (amHost) {
      readyBtn.hidden = true;
      startBtn.hidden = false;
      const canStart = players.length >= 2 && nonHostUnready === 0;
      startBtn.disabled = !canStart;
      if (players.length < 2) {
        hostHint.textContent = 'Share your code or WhatsApp link — need at least 2 players.';
      } else if (nonHostUnready > 0) {
        hostHint.textContent = `Waiting for ${nonHostUnready} player${nonHostUnready > 1 ? 's' : ''} to tap Ready…`;
      } else {
        hostHint.textContent = `${players.length} players ready! Tap Start Match.`;
      }
    } else {
      startBtn.hidden = true;
      readyBtn.hidden = false;
      const amReady = !!(myPlayer && myPlayer.ready);
      readyBtn.className = amReady ? 'btn-secondary pressable' : 'btn-primary pressable';
      readyLabelEl.textContent = amReady ? 'Not Ready' : "I'm Ready";
      hostHint.textContent = amReady
        ? 'Ready! Waiting for the host to start…'
        : "Tap I'm Ready when you're set to play.";
    }
  }

  function enterOnlineMatch(room) {
    isOnlineGame = true;
    onlineRoom = room;
    onlineFinishedShown = false;
    onlineSubmitting = false;
    isBusy = false;
    lastSeenDiceSeq = room.lastDiceRoll && room.lastDiceRoll.seq ? Number(room.lastDiceRoll.seq) : 0;
    lastSeenActionSeq = room.lastAction && room.lastAction.seq ? Number(room.lastAction.seq) : 0;

    activeMatch = roomToMatch(room);
    clearRollTimers();
    hideHandoffBanner();
    applyCosmetics();
    clearAllDieAnimClasses();
    buildBoardSkeleton();
    showScreen('active-board');
    renderBoardAll();
    if (M && typeof M.voicePrepareRoom === 'function') {
      M.voicePrepareRoom(room.roomCode);
    }
    if (M && typeof M.requestChatHistory === 'function') {
      M.requestChatHistory().catch(() => {});
    }
    if (isMyOnlineTurn() && activeMatch.phase === 'MOVING') {
      maybeAutoMoveSingle();
    }
  }

  function animateRemoteDieRoll(rollVal, callback) {
    const speed = getAnimSpeed();
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const die = $('die-face');
    const cube = ensureDieCube();
    A.play('roll');
    haptic('roll');

    if (!reducedMotion && die && cube) {
      snapDieToFace(activeMatch ? activeMatch.dice : null);
      die.classList.remove('is-ready', 'is-six-burst', 'is-penalty-shake', 'is-rolling');
      void die.offsetWidth;

      dieSpinDir = -dieSpinDir;
      const extraX = (Math.random() < 0.5 ? 2 : 3) * 360;
      const extraY = (Math.random() < 0.5 ? 2 : 3) * 360 * dieSpinDir;
      const targetRot = DIE_ROTATIONS[rollVal] || DIE_ROTATIONS[6];

      cube.classList.add('is-spinning');
      die.classList.add('is-rolling');
      cube.style.transform = `translateZ(var(--die-neg-half)) rotateX(${targetRot.x + extraX}deg) rotateY(${targetRot.y + extraY}deg)`;

      landSoundTimer = window.setTimeout(() => {
        landSoundTimer = null;
        if (currentScreen !== 'active-board') return;
        A.play('step');
        haptic('step');
      }, Math.round(420 / speed));
    }

    rollTimer = window.setTimeout(() => {
      rollTimer = null;
      if (die) die.classList.remove('is-rolling');
      snapDieToFace(rollVal);
      if (rollVal === 6 && !reducedMotion) {
        triggerDieClass('is-six-burst');
      }
      if (typeof callback === 'function') callback();
    }, reducedMotion ? Math.round(160 / speed) : Math.round(680 / speed));
  }

  function closeReactionTray() {
    if (reactionTrayCloseTimer) {
      window.clearTimeout(reactionTrayCloseTimer);
      reactionTrayCloseTimer = null;
    }
    const tray = $('reaction-tray');
    const toggle = $('reaction-toggle-btn');
    if (tray) tray.hidden = true;
    if (toggle) {
      toggle.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
    }
  }

  function clearAllReactions() {
    closeReactionTray();
    Object.keys(activeReactionEls).forEach((pid) => {
      const entry = activeReactionEls[pid];
      if (entry && entry.timer) window.clearTimeout(entry.timer);
      if (entry && entry.el && entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
      delete activeReactionEls[pid];
    });
  }

  function updateReactionButtonUI() {
    const toggle = $('reaction-toggle-btn');
    const onCooldown = Date.now() < reactionCooldownUntil;
    if (toggle) {
      toggle.classList.toggle('is-muted', !!settings.muteReactions);
      toggle.classList.toggle('is-cooldown', onCooldown);
    }
    document.querySelectorAll('#reaction-tray .reaction-choice').forEach((btn) => {
      btn.disabled = onCooldown;
    });
  }

  function showReactionBubble(playerId, reactionId) {
    if (!isOnlineGame || currentScreen !== 'active-board' || !activeMatch) return;
    if (settings.muteReactions) return;
    const emoji = REACTION_EMOJIS[reactionId];
    if (!emoji) return;

    const sender = activeMatch.players.find((p) => p.uid === playerId);
    if (!sender) return;

    const canonicalSeat = getCanonicalSeat(sender.color);
    const visualSlot = getVisualSlot(canonicalSeat, getLocalSeat(activeMatch));
    const trayEl = $(TRAY_SLOT_IDS[visualSlot]);
    if (!trayEl) return;

    // Replace any existing reaction from this same player
    const prev = activeReactionEls[playerId];
    if (prev) {
      if (prev.timer) window.clearTimeout(prev.timer);
      if (prev.el && prev.el.parentNode) prev.el.parentNode.removeChild(prev.el);
      delete activeReactionEls[playerId];
    }

    const bubble = document.createElement('div');
    const isRightSide = visualSlot === 1 || visualSlot === 2;
    bubble.className = `reaction-bubble reaction-bubble--${reactionId}${isRightSide ? ' reaction-bubble--left' : ''}`;
    bubble.setAttribute('aria-hidden', 'true');

    const emojiSpan = document.createElement('span');
    emojiSpan.className = 'reaction-bubble__emoji';
    emojiSpan.textContent = emoji;
    bubble.appendChild(emojiSpan);

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reducedMotion && reactionId === 'cry') {
      const tear = document.createElement('span');
      tear.className = 'reaction-tear';
      bubble.appendChild(tear);
    } else if (!reducedMotion && reactionId === 'party') {
      const palette = ['#D9383A', '#1F6E4A', '#FFD859', '#2463B8', '#F58529', '#DD2A7B'];
      const bursts = [
        { dx: '-24px', dy: '-20px', rot: '110deg' },
        { dx: '24px', dy: '-18px', rot: '-95deg' },
        { dx: '-28px', dy: '4px', rot: '75deg' },
        { dx: '28px', dy: '6px', rot: '-120deg' },
        { dx: '-8px', dy: '-28px', rot: '160deg' },
        { dx: '12px', dy: '-26px', rot: '-150deg' }
      ];
      bursts.forEach((b, idx) => {
        const piece = document.createElement('span');
        piece.className = 'reaction-confetti';
        piece.style.setProperty('--dx', b.dx);
        piece.style.setProperty('--dy', b.dy);
        piece.style.setProperty('--rot', b.rot);
        piece.style.setProperty('--c', palette[idx % palette.length]);
        bubble.appendChild(piece);
      });
    }

    trayEl.appendChild(bubble);

    const cleanupMs = reducedMotion ? 1500 : 2100;
    const timer = window.setTimeout(() => {
      if (bubble.parentNode) bubble.parentNode.removeChild(bubble);
      if (activeReactionEls[playerId] && activeReactionEls[playerId].el === bubble) {
        delete activeReactionEls[playerId];
      }
    }, cleanupMs);

    activeReactionEls[playerId] = { el: bubble, timer };
  }

  function sendQuickReaction(reactionId, btnEl) {
    if (!isOnlineGame || !activeMatch || activeMatch.status !== 'ACTIVE') return;
    if (!REACTION_EMOJIS[reactionId]) return;
    if (Date.now() < reactionCooldownUntil) {
      showToast('Wait a moment before reacting again', 1100);
      return;
    }

    // Play the reaction animation once inside the tray
    if (btnEl) {
      const em = btnEl.querySelector('.reaction-choice__emoji');
      if (em) {
        em.setAttribute('data-reaction', reactionId);
        em.classList.remove('is-playing');
        void em.offsetWidth;
        em.classList.add('is-playing');
        window.setTimeout(() => em.classList.remove('is-playing'), 460);
      }
    }

    A.play('tap');
    haptic('tap');
    reactionCooldownUntil = Date.now() + REACTION_COOLDOWN_MS;
    if (reactionCooldownTimer) window.clearTimeout(reactionCooldownTimer);
    updateReactionButtonUI();
    reactionCooldownTimer = window.setTimeout(() => {
      reactionCooldownTimer = null;
      updateReactionButtonUI();
    }, REACTION_COOLDOWN_MS + 40);

    if (reactionTrayCloseTimer) window.clearTimeout(reactionTrayCloseTimer);
    reactionTrayCloseTimer = window.setTimeout(() => {
      reactionTrayCloseTimer = null;
      closeReactionTray();
    }, 390);

    if (M && typeof M.sendReaction === 'function') {
      M.sendReaction(reactionId).catch((err) => {
        showToast((err && err.message) || 'Could not send reaction', 1500);
      });
    }
  }

  // ---------- Online Voice Chat & Room Messaging ----------
  function renderTrayVoiceBadgeHtml(playerId) {
    if (!playerId) return '';
    const info = voiceParticipants && voiceParticipants[playerId];
    if (!info) return '';
    if (info.muted || !info.micPublished) {
      return `<span class="tray-voice-badge is-muted" aria-label="Microphone muted" title="Muted">${I.svgIcon('mic_off', 10)}</span>`;
    }
    return `<span class="tray-voice-badge is-live${info.speaking ? ' is-speaking' : ''}" aria-label="${info.speaking ? 'Speaking' : 'Microphone on'}" title="${info.speaking ? 'Speaking' : 'Mic On'}">${I.svgIcon('mic', 10)}</span>`;
  }

  function updateVoiceUI() {
    const btn = $('voice-mic-btn');
    const icon = $('voice-mic-icon');
    const label = $('voice-mic-label');
    const settingsBtn = $('voice-settings-btn');
    if (!btn || !icon || !label) return;

    const myId = M ? M.getPlayerId() : '';
    const mySpeaking = !!(myId && voiceParticipants[myId] && voiceParticipants[myId].speaking && voiceState === 'on');

    const map = {
      off: { cls: 'is-off', icon: 'mic_off', label: 'Mic Off', aria: 'Enable microphone', pressed: false },
      connecting: { cls: 'is-connecting', icon: 'mic', label: 'Connecting…', aria: 'Connecting to voice chat', pressed: false },
      on: { cls: 'is-on', icon: 'mic', label: 'Mic On', aria: 'Mute microphone', pressed: true },
      muted: { cls: 'is-muted', icon: 'mic_off', label: 'Muted', aria: 'Unmute microphone', pressed: false },
      error: { cls: 'is-error', icon: 'mic_off', label: 'Retry Mic', aria: 'Retry voice chat connection', pressed: false },
      permission_denied: { cls: 'is-denied', icon: 'mic_off', label: 'Mic Denied', aria: 'Request microphone permission', pressed: false },
      permission_permanently_denied: { cls: 'is-denied', icon: 'mic_off', label: 'Mic Blocked', aria: 'Open Android settings to enable microphone', pressed: false }
    };
    const spec = map[voiceState] || map.off;
    btn.className = `comms-btn voice-mic-btn ${spec.cls}${mySpeaking ? ' is-speaking' : ''} pressable`;
    btn.setAttribute('aria-label', spec.aria);
    btn.setAttribute('aria-pressed', String(spec.pressed));
    icon.setAttribute('data-icon', spec.icon);
    I.hydrateIcons(btn);
    label.textContent = spec.label;
    if (settingsBtn) {
      settingsBtn.hidden = voiceState !== 'permission_permanently_denied';
    }
  }

  function handleVoiceEvent(eventName, payload) {
    if (eventName !== 'state' || !payload || typeof payload !== 'object') return;
    const prevState = voiceState;
    const prevError = voiceError;
    voiceState = String(payload.state || 'off');
    voiceError = String(payload.error || '');
    voiceParticipants = (payload.participants && typeof payload.participants === 'object') ? payload.participants : {};
    updateVoiceUI();
    if (isOnlineGame && currentScreen === 'active-board' && activeMatch) {
      renderTrays();
    }
    if (voiceError && (voiceState !== prevState || voiceError !== prevError) && (voiceState === 'error' || voiceState === 'permission_denied' || voiceState === 'permission_permanently_denied')) {
      showToast(voiceError, 3600);
    }
  }

  function formatChatTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function updateChatConnUI() {
    const dot = $('chat-conn-dot');
    const roomLabel = $('chat-room-label');
    if (dot) {
      const ok = M && M.isConnected() && M.isNetworkAvailable();
      dot.className = `online-status-dot ${ok ? 'is-online' : 'is-offline'}`;
    }
    if (roomLabel) {
      roomLabel.textContent = onlineRoom && onlineRoom.roomCode ? `#${onlineRoom.roomCode}` : '';
    }
  }

  function updateChatUnreadBadge() {
    const badge = $('chat-unread-badge');
    if (!badge) return;
    if (chatUnreadCount > 0 && !chatPanelOpen) {
      badge.hidden = false;
      badge.textContent = chatUnreadCount > 99 ? '99+' : String(chatUnreadCount);
    } else {
      badge.hidden = true;
      badge.textContent = '0';
    }
  }

  function showChatError(msg) {
    const banner = $('chat-error-banner');
    if (!banner) return;
    if (!msg) {
      banner.hidden = true;
      banner.textContent = '';
      return;
    }
    banner.textContent = String(msg);
    banner.hidden = false;
  }

  function renderChatMessages() {
    const list = $('chat-messages');
    const empty = $('chat-empty-state');
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);

    if (chatMessages.length === 0) {
      if (empty) {
        empty.hidden = false;
        list.appendChild(empty);
      } else {
        const div = document.createElement('div');
        div.id = 'chat-empty-state';
        div.className = 'chat-empty-state';
        div.textContent = 'No messages yet. Say hello to the table!';
        list.appendChild(div);
      }
      return;
    }

    const myId = M ? M.getPlayerId() : '';
    const roster = (onlineRoom && Array.isArray(onlineRoom.players)) ? onlineRoom.players : [];

    chatMessages.forEach((m) => {
      if (!m || typeof m !== 'object') return;
      const isMine = !!myId && m.senderId === myId;
      const matchPlayer = roster.find((p) => p.playerId === m.senderId);
      const color = (matchPlayer && SEAT_INDEX_BY_COLOR[matchPlayer.color] !== undefined) ? matchPlayer.color : 'green';
      const avatarKey = AVATARS.includes(m.senderAvatar) ? m.senderAvatar : 'crown';

      const row = document.createElement('div');
      row.className = `chat-msg${isMine ? ' is-mine' : ''}`;

      const avatarEl = document.createElement('span');
      avatarEl.className = `chat-msg__avatar bg-ludo-${color}`;
      avatarEl.setAttribute('aria-hidden', 'true');
      const iconPath = I.PATHS[avatarKey] || I.PATHS.crown;
      avatarEl.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">${iconPath}</svg>`;

      const bubble = document.createElement('div');
      bubble.className = 'chat-msg__bubble';

      const meta = document.createElement('div');
      meta.className = 'chat-msg__meta';

      const nameEl = document.createElement('span');
      nameEl.className = 'chat-msg__name';
      nameEl.textContent = isMine ? 'You' : String(m.senderName || 'Player');

      const timeEl = document.createElement('span');
      timeEl.className = 'chat-msg__time';
      timeEl.textContent = formatChatTime(m.ts);

      meta.appendChild(nameEl);
      meta.appendChild(timeEl);

      const textEl = document.createElement('div');
      textEl.className = 'chat-msg__text';
      textEl.textContent = String(m.text || '');

      bubble.appendChild(meta);
      bubble.appendChild(textEl);
      row.appendChild(avatarEl);
      row.appendChild(bubble);
      list.appendChild(row);
    });

    list.scrollTop = list.scrollHeight;
  }

  function appendChatMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (onlineRoom && msg.roomCode && msg.roomCode !== onlineRoom.roomCode) return;
    const id = String(msg.id || '');
    if (id && chatSeenIds.has(id)) return;
    if (id) chatSeenIds.add(id);

    chatMessages.push(msg);
    if (chatMessages.length > 100) {
      const removed = chatMessages.shift();
      if (removed && removed.id) chatSeenIds.delete(String(removed.id));
    }

    const myId = M ? M.getPlayerId() : '';
    if (!chatPanelOpen && msg.senderId !== myId) {
      chatUnreadCount += 1;
      updateChatUnreadBadge();
    }
    if (chatPanelOpen) {
      renderChatMessages();
    }
  }

  function openChatPanel() {
    if (!isOnlineGame) return;
    const panel = $('chat-panel');
    const toggle = $('chat-toggle-btn');
    if (!panel) return;
    closeReactionTray();
    chatPanelOpen = true;
    chatUnreadCount = 0;
    panel.hidden = false;
    if (toggle) toggle.setAttribute('aria-expanded', 'true');
    updateChatUnreadBadge();
    updateChatConnUI();
    showChatError('');
    renderChatMessages();
    if (M && typeof M.requestChatHistory === 'function') {
      M.requestChatHistory().catch(() => {});
    }
  }

  function closeChatPanel() {
    chatPanelOpen = false;
    const panel = $('chat-panel');
    const toggle = $('chat-toggle-btn');
    if (panel) panel.hidden = true;
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    updateChatUnreadBadge();
  }

  function resetCommsState() {
    chatMessages = [];
    chatSeenIds = new Set();
    chatUnreadCount = 0;
    chatSending = false;
    voiceState = 'off';
    voiceError = '';
    voiceParticipants = {};
    closeChatPanel();
    showChatError('');
    const input = $('chat-input');
    if (input) input.value = '';
    const sendBtn = $('chat-send-btn');
    if (sendBtn) sendBtn.disabled = false;
    renderChatMessages();
    updateChatUnreadBadge();
    updateVoiceUI();
  }

  function sendChatFromUI() {
    if (!isOnlineGame || !onlineRoom || chatSending) return;
    const input = $('chat-input');
    const sendBtn = $('chat-send-btn');
    if (!input) return;
    const text = input.value.trim();
    if (!text) {
      showChatError('Type a message before sending.');
      return;
    }
    if (text.length > 500) {
      showChatError('Messages cannot exceed 500 characters.');
      return;
    }
    if (!M.isConnected() || !M.isNetworkAvailable()) {
      showChatError('Reconnecting to server… try again in a moment.');
      return;
    }
    showChatError('');
    chatSending = true;
    if (sendBtn) sendBtn.disabled = true;

    M.sendChatMessage(text)
      .then((res) => {
        input.value = '';
        if (res && res.message) appendChatMessage(res.message);
      })
      .catch((err) => {
        showChatError(err && err.message ? err.message : 'Message could not be delivered.');
      })
      .finally(() => {
        chatSending = false;
        if (sendBtn) sendBtn.disabled = false;
      });
  }

  function handleOnlineEvent(eventName, data) {
    if (eventName === 'connecting') {
      onlineLastConnError = '';
      onlineConnectingHint = (data && data.message) ? String(data.message) : '';
      updateOnlineConnPills();
      return;
    }

    if (eventName === 'auth:ready') {
      onlineLastConnError = '';
      onlineConnectingHint = '';
      updateOnlineConnPills();
      if (pendingDeepLinkCode) {
        attemptPendingDeepLinkJoin();
      }
      return;
    }

    if (eventName === 'auth:error' || eventName === 'connect_error' || eventName === 'error') {
      onlineConnectingHint = '';
      onlineLastConnError = (data && data.error) ? String(data.error) : 'Unable to reach online server.';
      updateOnlineConnPills();
      if (currentScreen === 'online-hub' || currentScreen === 'online-matchmaking' || currentScreen === 'online-lobby') {
        showToast(onlineLastConnError, 2600);
      }
      return;
    }

    if (eventName === 'matchmaking:queue') {
      if (currentScreen === 'online-matchmaking' && Number(data.targetPlayers) === onlineMmTarget) {
        $('online-mm-count').textContent = `${data.count || 0} / ${onlineMmTarget} Waiting`;
      }
      return;
    }

    if (eventName === 'matchmaking:matched' && data.room) {
      onlineRoom = data.room;
      showToast('Match found! Starting game…', 1400);
      enterOnlineMatch(data.room);
      return;
    }

    if (eventName === 'room:expired') {
      if (M && typeof M.voiceLeaveRoom === 'function') M.voiceLeaveRoom();
      resetCommsState();
      onlineRoom = null;
      stopOnlineTimer();
      isOnlineGame = false;
      showToast('Room expired');
      showScreen('online-hub');
      return;
    }

    if (eventName === 'player:disconnected') {
      if (isOnlineGame && currentScreen === 'active-board') {
        showToast(`${data.name || 'Player'} disconnected — waiting to reconnect…`, 2200);
      }
      return;
    }

    if (eventName === 'player:reconnected') {
      if (isOnlineGame && currentScreen === 'active-board') {
        showToast(`${data.name || 'Player'} reconnected!`, 1600);
      }
      return;
    }

    if (eventName === 'turn:skipped') {
      if (isOnlineGame && currentScreen === 'active-board') {
        showToast(data.reason === 'timeout' ? 'Turn timer expired — turn passed' : 'Disconnected player turn skipped', 1800);
      }
      return;
    }

    if (eventName === 'room:reaction') {
      if (data && data.playerId && data.reactionId) {
        showReactionBubble(String(data.playerId), String(data.reactionId));
      }
      return;
    }

    if (eventName === 'chat:message') {
      if (data && typeof data === 'object') {
        appendChatMessage(data);
      }
      return;
    }

    if (eventName === 'chat:history') {
      if (data && Array.isArray(data.messages)) {
        if (!onlineRoom || !data.roomCode || data.roomCode === onlineRoom.roomCode) {
          chatMessages = [];
          chatSeenIds = new Set();
          data.messages.forEach((m) => {
            if (m && m.id && !chatSeenIds.has(String(m.id))) {
              chatSeenIds.add(String(m.id));
              chatMessages.push(m);
            }
          });
          if (chatPanelOpen) renderChatMessages();
        }
      }
      return;
    }

    if (eventName === 'chat:error') {
      if (data && data.error) {
        showChatError(String(data.error));
      }
      return;
    }

    if (eventName === 'room:state' || eventName === 'game:started') {
      const room = eventName === 'game:started' ? data.room : data;
      if (room && room.roomCode) {
        handleOnlineRoomState(room);
      }
    }
  }

  function handleOnlineRoomState(room) {
    onlineRoom = room;
    if (room.status === 'waiting') {
      if (currentScreen === 'online-lobby') {
        refreshOnlineLobby();
      } else if (currentScreen === 'online-hub' || currentScreen === 'online-matchmaking') {
        showScreen('online-lobby');
      }
      return;
    }

    if (room.status === 'playing') {
      if (!isOnlineGame || currentScreen !== 'active-board') {
        enterOnlineMatch(room);
        return;
      }

      const nextMatch = roomToMatch(room);
      const diceEvt = room.lastDiceRoll && room.lastDiceRoll.seq ? room.lastDiceRoll : null;
      const actionEvt = room.lastAction && room.lastAction.seq ? room.lastAction : null;
      const hasNewDice = diceEvt && Number(diceEvt.seq) !== lastSeenDiceSeq;
      const hasNewAction = actionEvt && Number(actionEvt.seq) !== lastSeenActionSeq;

      onlineSubmitting = false;

      if (hasNewDice) {
        lastSeenDiceSeq = Number(diceEvt.seq);
        if (hasNewAction) {
          lastSeenActionSeq = Number(actionEvt.seq);
        }
        isBusy = true;
        document.querySelectorAll('.is-turn-bounce').forEach((el) => el.classList.remove('is-turn-bounce'));

        const finishDiceSync = () => {
          activeMatch = nextMatch;
          if (diceEvt.forfeited) {
            triggerDieClass('is-penalty-shake');
            A.play('penalty');
            haptic('penalty');
            showToast('Three 6s! Turn forfeited', 1800);
          } else if (diceEvt.noMoves) {
            showToast(`Rolled ${diceEvt.roll} · No legal moves`, 1400);
          }
          isBusy = false;
          renderBoardAll();
          if (isMyOnlineTurn() && activeMatch.phase === 'MOVING') {
            maybeAutoMoveSingle();
          }
        };

        if (diceEvt.skipped) {
          finishDiceSync();
        } else {
          animateRemoteDieRoll(Number(diceEvt.roll) || 6, finishDiceSync);
        }
        return;
      }

      if (hasNewAction) {
        lastSeenActionSeq = Number(actionEvt.seq);
        isBusy = true;
        const hopPath = Array.isArray(actionEvt.path) ? actionEvt.path : [];

        const applyAfterHop = () => {
          activeMatch = nextMatch;
          isBusy = false;
          renderBoardAll();
          if (Array.isArray(actionEvt.captured) && actionEvt.captured.length > 0) {
            A.play('capture');
            haptic('capture');
            spawnCaptureVfx(actionEvt.captured, actionEvt.color);
            showToast(`${actionEvt.playerName || 'Player'} captured a pawn!`, 1500);
          } else if (actionEvt.reachedHome) {
            A.play('home');
            haptic('home');
            showToast(`${actionEvt.playerName || 'Player'} brought a pawn home!`, 1400);
          }
        };

        if (activeMatch && hopPath.length > 0) {
          animateHopSteps(actionEvt.color, Number(actionEvt.pawnIdx), hopPath, applyAfterHop);
        } else {
          applyAfterHop();
        }
        return;
      }

      if (!isBusy) {
        activeMatch = nextMatch;
        renderBoardAll();
      } else {
        renderTrays();
      }
      return;
    }

    if (room.status === 'finished' && !onlineFinishedShown) {
      onlineFinishedShown = true;
      stopOnlineTimer();
      activeMatch = roomToMatch(room);
      isBusy = false;
      A.play('win');
      haptic('win');
      finishMatch(activeMatch);
    }
  }

  function startOnlineTimer() {
    stopOnlineTimer();
    onlineTimerInterval = window.setInterval(() => {
      if (!isOnlineGame || currentScreen !== 'active-board' || !onlineRoom || onlineRoom.status !== 'playing') {
        return;
      }
      const now = M.getServerNow();
      const deadline = Number(onlineRoom.turnDeadline) || (now + ONLINE_TURN_SECONDS * 1000);
      const remainingMs = Math.max(0, deadline - now);
      const remainingSec = Math.ceil(remainingMs / 1000);
      const ratio = Math.max(0, Math.min(1, remainingMs / (ONLINE_TURN_SECONDS * 1000)));

      const fill = $('online-timer-fill');
      const txt = $('online-timer-text');
      if (fill) {
        fill.style.transform = `scaleX(${ratio})`;
        fill.classList.toggle('is-urgent', remainingSec <= 8);
      }
      if (txt) {
        txt.textContent = `${remainingSec}s`;
        txt.classList.toggle('is-urgent', remainingSec <= 8);
      }
    }, 250);
  }

  function stopOnlineTimer() {
    if (onlineTimerInterval !== null) {
      window.clearInterval(onlineTimerInterval);
      onlineTimerInterval = null;
    }
  }

  function submitOnlineRoll() {
    if (!onlineRoom || !activeMatch || !isMyOnlineTurn() || onlineSubmitting || isBusy) return;
    onlineSubmitting = true;
    isBusy = true;
    clearRollTimers();
    refreshBoardHeaderAndTray();
    document.querySelectorAll('.is-turn-bounce').forEach((el) => el.classList.remove('is-turn-bounce'));

    M.rollDice().catch((err) => {
      onlineSubmitting = false;
      isBusy = false;
      showToast(err && err.message ? err.message : 'Unable to roll dice');
      renderBoardAll();
    });
  }

  function submitOnlineMove(pawnIdx) {
    if (!onlineRoom || !activeMatch || !isMyOnlineTurn() || onlineSubmitting || isBusy) return;
    clearAutoMoveTimer();
    onlineSubmitting = true;
    isBusy = true;
    refreshBoardHeaderAndTray();

    M.movePawn(pawnIdx).catch((err) => {
      onlineSubmitting = false;
      isBusy = false;
      showToast(err && err.message ? err.message : 'Invalid move');
      renderBoardAll();
    });
  }

  function leaveOnlineRoomFlow(targetScreen) {
    if (M && typeof M.voiceLeaveRoom === 'function') M.voiceLeaveRoom();
    resetCommsState();
    stopOnlineTimer();
    isOnlineGame = false;
    onlineRoom = null;
    activeMatch = null;
    onlineSubmitting = false;
    onlineFinishedShown = false;
    lastSeenDiceSeq = 0;
    lastSeenActionSeq = 0;
    M.leaveRoom();
    showScreen(targetScreen || 'online-hub');
  }

  function openLeaveModal() {
    const titleEl = $('leave-title');
    const descEl = $('leave-desc');
    const confirmBtn = $('leave-confirm-btn');
    const homeBtn = $('leave-home-btn');
    if (isOnlineGame) {
      if (titleEl) titleEl.textContent = 'Leave Online Match?';
      if (descEl) descEl.textContent = 'Leaving ends your participation in this match and you will not be able to rejoin.';
      if (confirmBtn) confirmBtn.textContent = 'Leave & Return to Online Hub';
      if (homeBtn) homeBtn.textContent = 'Leave & Go to Home';
    } else {
      if (titleEl) titleEl.textContent = 'Pause Match?';
      if (descEl) descEl.textContent = 'Your current turn and pawn positions are saved automatically on this device so you can continue anytime.';
      if (confirmBtn) confirmBtn.textContent = 'Save & Return to Lobby';
      if (homeBtn) homeBtn.textContent = 'Save & Go to Home';
    }
    $('modal-leave').hidden = false;
  }

  function handleIncomingDeepLink(roomCode) {
    const clean = String(roomCode || '').trim();
    const errEl = $('online-join-error');
    const codeInput = $('online-join-code');

    if (clean === 'INVALID' || !/^\d{6}$/.test(clean)) {
      pendingDeepLinkCode = '';
      showScreen('online-hub');
      if (errEl) {
        errEl.textContent = 'Invalid invite link. Enter a valid 6-digit room code.';
        errEl.hidden = false;
      }
      showToast('Invalid room invite link.', 2600);
      return;
    }

    // Prevent duplicate navigation if player is already inside this exact room
    if (onlineRoom && onlineRoom.roomCode === clean && (currentScreen === 'online-lobby' || currentScreen === 'active-board')) {
      showToast(`Already in room ${clean}.`, 1800);
      return;
    }

    if (errEl) errEl.hidden = true;
    if (codeInput) codeInput.value = clean;

    // Avoid silently abandoning a different live online match; pre-fill code for intentional join
    if (isOnlineGame && currentScreen === 'active-board' && onlineRoom && onlineRoom.roomCode !== clean) {
      pendingDeepLinkCode = '';
      showScreen('online-hub');
      showToast(`Invite code ${clean} loaded. Tap Join to switch rooms.`, 2800);
      return;
    }

    pendingDeepLinkCode = clean;
    showScreen('online-hub');

    const savedName = M.getLocalName();
    if (!savedName) {
      showToast(`Invited to room ${clean}! Enter your name to join.`, 2500);
      const nameInput = $('online-player-name');
      if (nameInput) nameInput.focus();
      return;
    }
    if (M.isConnected()) {
      attemptPendingDeepLinkJoin();
    } else {
      showToast(`Connecting to join room ${clean}…`, 2200);
      M.connect(savedName, onlineAvatar);
    }
  }

  function attemptPendingDeepLinkJoin() {
    if (!pendingDeepLinkCode || !M.isConnected()) return;
    const code = pendingDeepLinkCode;
    pendingDeepLinkCode = '';
    const errEl = $('online-join-error');
    const codeInput = $('online-join-code');
    if (codeInput) codeInput.value = code;
    const name = ($('online-player-name')?.value || '').trim() || M.getLocalName() || 'Player';
    onlineHubBusy = 'join';
    updateOnlineHubUI();
    M.joinRoom(code, name, onlineAvatar)
      .then((res) => {
        if (errEl) errEl.hidden = true;
        if (res.room) {
          onlineRoom = res.room;
          if (res.room.status === 'playing') enterOnlineMatch(res.room);
          else showScreen('online-lobby');
        }
      })
      .catch((err) => {
        const msg = err && err.message ? err.message : 'Could not join invited room';
        if (errEl) {
          errEl.textContent = msg;
          errEl.hidden = false;
        }
        showToast(msg, 2800);
      })
      .finally(() => {
        onlineHubBusy = null;
        updateOnlineHubUI();
      });
  }

  function maybeAutoMoveSingle(delayMs) {
    clearAutoMoveTimer();
    if (!activeMatch || activeMatch.status !== 'ACTIVE' || activeMatch.phase !== 'MOVING' || currentScreen !== 'active-board') return;
    const curr = E.getCurrentPlayer(activeMatch);
    if (curr.role !== 'Human') return;

    const isSingleMove = currentLegalMoves.length === 1;
    const isAutoOpenSix = !!(
      settings.autoOpenOnSix &&
      activeMatch.dice === 6 &&
      currentLegalMoves.length === 4 &&
      curr.pawns.every((p) => p === -1)
    );
    if (!isSingleMove && !isAutoOpenSix) return;

    const onlyMove = isAutoOpenSix
      ? (currentLegalMoves.find((m) => m.pawnIdx === 0) || currentLegalMoves[0])
      : currentLegalMoves[0];
    const hintEl = $('turn-hint');
    if (hintEl) {
      hintEl.textContent = isAutoOpenSix
        ? 'Rolled 6 · Auto-opening…'
        : `Rolled ${activeMatch.dice} · Auto-moving…`;
    }

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const speed = getAnimSpeed();
    const wait = typeof delayMs === 'number'
      ? delayMs
      : Math.round((reducedMotion ? 220 : 420) / speed);

    autoMoveTimer = window.setTimeout(() => {
      autoMoveTimer = null;
      if (!activeMatch || activeMatch.status !== 'ACTIVE' || activeMatch.phase !== 'MOVING' || currentScreen !== 'active-board' || isBusy) return;
      const activeCurr = E.getCurrentPlayer(activeMatch);
      if (activeCurr.color !== curr.color || activeCurr.role !== 'Human') return;
      if (isSingleMove) {
        if (currentLegalMoves.length !== 1 || currentLegalMoves[0].pawnIdx !== onlyMove.pawnIdx) return;
      } else {
        if (
          !settings.autoOpenOnSix ||
          activeMatch.dice !== 6 ||
          currentLegalMoves.length !== 4 ||
          !activeCurr.pawns.every((p) => p === -1)
        ) return;
      }
      performMove(onlyMove.pawnIdx);
    }, wait);
  }

  function maybeTriggerBot() {
    clearAiTimer();
    if (!activeMatch || activeMatch.status !== 'ACTIVE' || currentScreen !== 'active-board') return;
    const curr = E.getCurrentPlayer(activeMatch);
    if (curr.role !== 'Bot') return;

    const speed = getAnimSpeed();
    if (activeMatch.phase === 'ROLLING') {
      aiTimer = window.setTimeout(() => {
        if (currentScreen !== 'active-board' || !activeMatch || activeMatch.status !== 'ACTIVE') return;
        performRoll();
      }, Math.round(620 / speed));
    } else if (activeMatch.phase === 'MOVING') {
      aiTimer = window.setTimeout(() => {
        if (currentScreen !== 'active-board' || !activeMatch || activeMatch.status !== 'ACTIVE') return;
        const idx = E.chooseAiMove(activeMatch, curr.difficulty || activeMatch.difficulty, settings);
        if (idx >= 0) performMove(idx);
      }, Math.round(600 / speed));
    }
  }

  function performRoll() {
    if (!activeMatch || activeMatch.status !== 'ACTIVE' || activeMatch.phase !== 'ROLLING' || isBusy) return;
    if (isOnlineGame) {
      submitOnlineRoll();
      return;
    }
    isBusy = true;
    clearRollTimers();
    hideHandoffBanner();
    const curr = E.getCurrentPlayer(activeMatch);
    refreshBoardHeaderAndTray();
    document.querySelectorAll('.is-turn-bounce').forEach((el) => el.classList.remove('is-turn-bounce'));

    A.play('roll');
    haptic('roll');

    const speed = getAnimSpeed();
    const targetRoll = Math.floor(Math.random() * 6) + 1;
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rollColor = curr.color;
    const { die, cube } = getDieTarget(rollColor);

    if (!reducedMotion && die && cube) {
      snapSpecificDie(die, cube, activeMatch.dice || lastDiceByColor[rollColor]);
      die.classList.remove('is-ready', 'is-six-burst', 'is-penalty-shake', 'is-rolling');
      void die.offsetWidth;

      dieSpinDir = -dieSpinDir;
      const extraX = (Math.random() < 0.5 ? 2 : 3) * 360;
      const extraY = (Math.random() < 0.5 ? 2 : 3) * 360 * dieSpinDir;
      const targetRot = DIE_ROTATIONS[targetRoll];

      cube.classList.add('is-spinning');
      die.classList.add('is-rolling');
      cube.style.transform = `translateZ(var(--die-neg-half)) rotateX(${targetRot.x + extraX}deg) rotateY(${targetRot.y + extraY}deg)`;

      landSoundTimer = window.setTimeout(() => {
        landSoundTimer = null;
        if (currentScreen !== 'active-board' || !activeMatch) return;
        A.play('step');
        haptic('step');
      }, Math.round(420 / speed));
    } else if (die) {
      die.classList.remove('is-ready', 'is-six-burst', 'is-penalty-shake', 'is-rolling');
    }

    rollTimer = window.setTimeout(() => {
      rollTimer = null;
      if (!activeMatch || currentScreen !== 'active-board') {
        isBusy = false;
        return;
      }

      if (die) die.classList.remove('is-rolling');
      lastDiceByColor[rollColor] = targetRoll;
      snapSpecificDie(die, cube, targetRoll);

      const result = E.rollDice(activeMatch, targetRoll, settings);
      S.saveActiveMatch(activeMatch);

      if (result.forfeited) {
        triggerDieClass('is-penalty-shake', rollColor);
        A.play('penalty');
        haptic('penalty');
        showToast(`Three 6s! ${curr.name} forfeited turn`, 2000);
        $('turn-hint').textContent = 'Three 6s! Turn forfeited';
        rollTimer = window.setTimeout(() => {
          rollTimer = null;
          if (die) die.classList.remove('is-penalty-shake');
          isBusy = false;
          if (!activeMatch || currentScreen !== 'active-board') return;
          renderBoardAll();
          const nextCurr = E.getCurrentPlayer(activeMatch);
          if (activeMatch.mode === 'local' && nextCurr.role === 'Human' && nextCurr.color !== curr.color) {
            showHandoffBanner(nextCurr);
          }
          maybeTriggerBot();
        }, Math.round(950 / speed));
        return;
      }

      if (result.roll === 6 && !reducedMotion) {
        triggerDieClass('is-six-burst', rollColor);
      }

      if (result.noMoves) {
        showToast(`${curr.name} rolled ${result.roll} · No legal moves`, 1500);
        $('turn-hint').textContent = `Rolled ${result.roll} · No legal moves`;
        rollTimer = window.setTimeout(() => {
          rollTimer = null;
          isBusy = false;
          if (!activeMatch || currentScreen !== 'active-board') return;
          renderBoardAll();
          const nextCurr = E.getCurrentPlayer(activeMatch);
          if (activeMatch.mode === 'local' && nextCurr.role === 'Human' && nextCurr.color !== curr.color) {
            showHandoffBanner(nextCurr);
          }
          maybeTriggerBot();
        }, Math.round(900 / speed));
        return;
      }

      currentLegalMoves = result.legalMoves;
      isBusy = false;
      refreshBoardHeaderAndTray();
      renderBoardPawns(currentLegalMoves);

      // If bot turn, pick and move after brief readable pause
      if (curr.role === 'Bot') {
        maybeTriggerBot();
      } else {
        maybeAutoMoveSingle();
      }
    }, reducedMotion ? Math.round(160 / speed) : Math.round(700 / speed));
  }

  function onHumanSelectPawn(pawnIdx) {
    if (!activeMatch || activeMatch.status !== 'ACTIVE' || activeMatch.phase !== 'MOVING' || isBusy) return;
    if (isOnlineGame && !isMyOnlineTurn()) return;
    const curr = E.getCurrentPlayer(activeMatch);
    if (curr.role !== 'Human') return;
    const valid = currentLegalMoves.some((m) => m.pawnIdx === pawnIdx);
    if (!valid) return;
    clearAutoMoveTimer();
    A.unlock();
    performMove(pawnIdx);
  }

  function animateHopSteps(color, pawnIdx, path, onDone) {
    cancelHopAnimation();
    const matchRef = activeMatch;
    const player = matchRef && matchRef.players.find((p) => p.color === color);
    if (!player || !path || path.length === 0) {
      onDone();
      return;
    }
    const speed = getAnimSpeed();
    let stepIdx = 0;
    const origPos = player.pawns[pawnIdx];
    activeHopRestore = () => {
      player.pawns[pawnIdx] = origPos;
    };

    function nextHop() {
      hopTimer = null;
      if (!activeMatch || activeMatch !== matchRef || currentScreen !== 'active-board') {
        cancelHopAnimation();
        return;
      }
      const stepPos = path[stepIdx];
      player.pawns[pawnIdx] = stepPos;
      renderBoardPawns([]);
      // Brief hop feedback on the stepped cell
      const coords = E.getCellCoords(color, stepPos);
      if (coords) {
        const cell = boardCells[`${coords[0]},${coords[1]}`];
        const pawnEl = cell?.querySelector('.track-pawn');
        if (pawnEl) pawnEl.classList.add('is-hopping');
      }
      if (stepIdx === 0 && origPos === -1) {
        A.play('exit'); haptic('tap');
      } else {
        A.play('step'); haptic('step');
      }
      stepIdx++;
      if (stepIdx < path.length) {
        hopTimer = window.setTimeout(nextHop, Math.round(115 / speed));
      } else {
        hopTimer = window.setTimeout(() => {
          hopTimer = null;
          if (!activeMatch || activeMatch !== matchRef || currentScreen !== 'active-board') {
            cancelHopAnimation();
            return;
          }
          cancelHopAnimation(); // restore origPos so engine applyMove commits cleanly
          onDone();
        }, Math.round(90 / speed));
      }
    }
    nextHop();
  }

  function spawnCaptureVfx(capturedList, captorColor) {
    if (!capturedList || capturedList.length === 0) return;
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const capCoords = E.TRACK[capturedList[0].trackIdx];
    const capCell = capCoords ? boardCells[`${capCoords[0]},${capCoords[1]}`] : null;
    if (capCell) {
      capCell.classList.remove('is-captured-flash');
      void capCell.offsetWidth;
      capCell.classList.add('is-captured-flash');
    }

    if (reducedMotion) return;

    const boardFrame = document.querySelector('#screen-active-board .board-frame');
    if (capCell && boardFrame) {
      const frameRect = boardFrame.getBoundingClientRect();
      const cellRect = capCell.getBoundingClientRect();
      const cx = cellRect.left - frameRect.left + cellRect.width / 2;
      const cy = cellRect.top - frameRect.top + cellRect.height / 2;

      const burst = document.createElement('div');
      burst.className = 'capture-burst';
      burst.style.left = `${cx}px`;
      burst.style.top = `${cy}px`;
      const colors = [
        COLOR_HEX[capturedList[0].color] || '#D9383A',
        COLOR_HEX[captorColor] || '#E5A017',
        '#E5A017',
        '#FDF9F1'
      ];
      for (let i = 0; i < 8; i++) {
        const angle = (Math.PI * 2 * i) / 8 + (Math.random() - 0.5) * 0.25;
        const dist = 24 + Math.random() * 14;
        const p = document.createElement('span');
        p.className = 'capture-particle';
        p.style.setProperty('--dx', `${Math.round(Math.cos(angle) * dist)}px`);
        p.style.setProperty('--dy', `${Math.round(Math.sin(angle) * dist)}px`);
        p.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 260)}deg`);
        p.style.setProperty('--p-color', colors[i % colors.length]);
        burst.appendChild(p);
      }
      boardFrame.appendChild(burst);
      window.setTimeout(() => { burst.remove(); }, 520);

      const callout = document.createElement('div');
      callout.className = 'capture-callout';
      callout.textContent = 'Captured!';
      callout.style.left = `${Math.max(46, Math.min(frameRect.width - 46, cx))}px`;
      callout.style.top = `${Math.max(20, cy - 6)}px`;
      boardFrame.appendChild(callout);
      window.setTimeout(() => { callout.remove(); }, 850);
    }

    capturedList.forEach((cap) => {
      const slot = yardSlots[`${cap.color},${cap.pawnIdx}`];
      if (slot) {
        slot.classList.remove('is-yard-return');
        void slot.offsetWidth;
        slot.classList.add('is-yard-return');
        window.setTimeout(() => { slot.classList.remove('is-yard-return'); }, 450);
      }
    });
  }

  function performMove(pawnIdx) {
    if (!activeMatch || activeMatch.status !== 'ACTIVE' || activeMatch.phase !== 'MOVING' || isBusy) return;
    if (isOnlineGame) {
      submitOnlineMove(pawnIdx);
      return;
    }
    const curr = E.getCurrentPlayer(activeMatch);
    const move = currentLegalMoves.find((m) => m.pawnIdx === pawnIdx);
    if (!move) return;

    clearAutoMoveTimer();
    hideHandoffBanner();
    isBusy = true;
    const prevColor = curr.color;
    const hopPath = [];
    if (move.from === -1 && move.to === 0) hopPath.push(0);
    else for (let p = move.from + 1; p <= move.to; p++) hopPath.push(p);

    animateHopSteps(curr.color, pawnIdx, hopPath, () => {
      const outcome = E.applyMove(activeMatch, pawnIdx, settings);
      if (!outcome) {
        isBusy = false;
        renderBoardAll();
        return;
      }

      if (outcome.captured && outcome.captured.length > 0) {
        A.play('capture');
        haptic('capture');
        showToast(`${outcome.playerName} captured a pawn!`, 1700);
      } else if (outcome.reachedHome && !outcome.won) {
        A.play('home');
        haptic('home');
        showToast(`${outcome.playerName} brought a pawn home!`, 1600);
      } else if (outcome.bonusTurn && activeMatch.dice === 6) {
        showToast(`${outcome.playerName} gets a bonus roll!`, 1200);
      }

      if (outcome.won) {
        A.play('win');
        haptic('win');
        S.clearActiveMatch();
        finishMatch(activeMatch);
        return;
      }

      S.saveActiveMatch(activeMatch);
      isBusy = false;
      renderBoardAll();

      if (outcome.captured && outcome.captured.length > 0) {
        spawnCaptureVfx(outcome.captured, outcome.playerColor);
      }

      const nextCurr = E.getCurrentPlayer(activeMatch);
      if (activeMatch.mode === 'local' && nextCurr.role === 'Human' && nextCurr.color !== prevColor) {
        showHandoffBanner(nextCurr);
      }

      maybeTriggerBot();
    });
  }

  // ---------- 5. Match Completion, Persistence & Results ----------
  function finishMatch(match) {
    stopMatchTimer();
    if (match && match.mode === 'online') {
      if (M && typeof M.voiceLeaveRoom === 'function') M.voiceLeaveRoom();
      resetCommsState();
    }
    const rankings = match.rankings && match.rankings.length > 0 ? match.rankings : E.computeRankings(match);
    const rewards = E.computeRewards(match, rankings);
    lastResultMatch = JSON.parse(JSON.stringify(match));
    lastRewards = rewards;

    // Update persistent stats locally (guard against awarding rewards twice for the same match)
    const stats = S.getStats();
    const alreadyRewarded = !!(match.id && stats.recentMatches.some((m) => m && m.id === match.id));
    const displayRewards = alreadyRewarded ? { coins: 0, xp: 0 } : rewards;
    const winner = rankings[0];
    const primaryHuman = rankings.find((r) => r.role === 'Human');
    const primaryWon = primaryHuman && primaryHuman.rank === 1;

    if (!alreadyRewarded) {
      stats.totalMatches += 1;
      if (primaryWon) stats.totalWins += 1;
      stats.totalCoins += rewards.coins;

      rankings.forEach((r) => {
        if (r.role !== 'Human') return;
        stats.totalCaptures += r.captures;
        const key = r.name.toLowerCase();
        if (!stats.profiles[key]) {
          stats.profiles[key] = {
            name: r.name,
            avatar: r.avatar || 'crown',
            color: r.color,
            matches: 0,
            wins: 0,
            captures: 0,
            xp: 0
          };
        }
        const p = stats.profiles[key];
        p.matches += 1;
        if (r.rank === 1) p.wins += 1;
        p.captures += r.captures;
        p.color = r.color;
        p.avatar = r.avatar || p.avatar || 'crown';
        p.xp += r.rank === 1 ? rewards.xp : Math.max(20, Math.round(rewards.xp * (r.rank === 2 ? 0.55 : 0.35)));
      });

      const modeBadge = match.mode === 'solo'
        ? `Solo vs ${match.difficulty} AI (${match.players.length}P)`
        : match.mode === 'online'
          ? `${match.modeLabel || 'Online Match'} (${match.players.length}P)`
          : `Pass & Play (${match.players.length}P)`;

      stats.recentMatches.unshift({
        id: match.id,
        date: new Date().toISOString(),
        modeLabel: modeBadge,
        winnerName: winner.role === 'Bot' ? `Bot ${winner.name}` : winner.name,
        turns: match.turnNumber,
        durationSec: match.elapsedSec || 0,
        humanRank: primaryHuman ? primaryHuman.rank : 1
      });
      if (stats.recentMatches.length > 50) stats.recentMatches.length = 50;
      S.saveStats(stats);
    }

    // Render Results UI
    const winColor = winner.color;
    $('results-hero').className = `results-hero bg-soft-${winColor}`;
    const badge = $('results-badge');
    badge.className = `pill bg-ludo-${winColor}`;
    badge.textContent = `1st Place · ${E.COLOR_META[winColor].label}`;
    $('results-winner-title').textContent = `${winner.name} Wins!`;
    $('results-summary').textContent = `All four pawns crossed the finish line in ${match.turnNumber} turns.`;
    $('results-duration').textContent = E.formatDuration(match.elapsedSec);
    $('results-coins').textContent = `+${displayRewards.coins}`;
    $('results-xp').textContent = `+${displayRewards.xp} XP`;

    const list = $('results-standings-list');
    list.innerHTML = '';
    rankings.forEach((r) => {
      const row = document.createElement('div');
      row.className = `card--row${r.rank === 1 ? ` card--row-winner bg-soft-${r.color}` : ''}`;
      row.innerHTML = `
        <div class="flex items-center gap-sm min-w-0">
          <span class="rank-num ${r.rank === 1 ? 'rank-num--1' : 'rank-num--other'} tabular-nums">${r.rank}</span>
          <span class="seat-dot-sm bg-ludo-${r.color}"></span>
          <div class="min-w-0">
            <div class="font-title text-title-md">${escapeHtml(r.name)}${r.role === 'Bot' ? ' (Bot)' : ''}</div>
            <div class="text-label-sm text-muted tabular-nums">${r.captures} capture${r.captures === 1 ? '' : 's'} · ${r.finished}/4 home</div>
          </div>
        </div>
        <span class="font-mono text-mono-sm ${r.rank === 1 ? 'text-primary' : 'text-muted'} tabular-nums">+${r.points} pts</span>
      `;
      list.appendChild(row);
    });

    activeMatch = null;
    isBusy = false;
    showScreen('match-results');
    launchConfetti();
  }

  function launchConfetti() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = $('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.hidden = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth;
    const H = window.innerHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const palette = ['#D9383A', '#1F6E4A', '#E5A017', '#2463B8', '#FDF9F1'];
    const parts = Array.from({ length: 65 }, (_, i) => ({
      x: Math.random() * W,
      y: -20 - Math.random() * 140,
      w: 6 + Math.random() * 6,
      h: 8 + Math.random() * 7,
      vx: (Math.random() - 0.5) * 3.2,
      vy: 2.2 + Math.random() * 3.0,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.2,
      color: palette[i % palette.length]
    }));

    const startTime = Date.now();
    function frame() {
      if (Date.now() - startTime > 3200 || currentScreen !== 'match-results') {
        stopConfetti();
        return;
      }
      ctx.clearRect(0, 0, W, H);
      parts.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.strokeStyle = '#1C1C17';
        ctx.lineWidth = 1;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.strokeRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      confettiRaf = window.requestAnimationFrame(frame);
    }
    confettiRaf = window.requestAnimationFrame(frame);
  }

  // ---------- 6. Settings, Rules & Customize Shop ----------
  function refreshSettings() {
    document.querySelectorAll('[data-setting]').forEach((btn) => {
      const key = btn.dataset.setting;
      btn.setAttribute('aria-checked', String(!!settings[key]));
    });
    const speed = getAnimSpeed();
    const speedLabel = $('settings-speed-label');
    if (speedLabel) speedLabel.textContent = `${speed}×`;
    document.querySelectorAll('#settings-speed-btns [data-speed]').forEach((btn) => {
      btn.classList.toggle('is-selected', Number(btn.dataset.speed) === speed);
    });
    const emailEl = $('settings-email-value');
    const changeBtn = $('settings-change-email-btn');
    const removeBtn = $('settings-remove-email-btn');
    const savedEmail = S.getUserEmail();
    if (emailEl) {
      emailEl.textContent = savedEmail || 'Playing as guest';
    }
    if (changeBtn) {
      changeBtn.textContent = savedEmail ? 'Change email' : 'Add email';
    }
    if (removeBtn) {
      removeBtn.hidden = !savedEmail;
    }
  }

  function renderShop() {
    const stats = S.getStats();
    const balanceEl = $('shop-coins-balance');
    if (balanceEl) balanceEl.textContent = stats.totalCoins.toLocaleString();

    const boardsGrid = $('shop-boards-grid');
    if (boardsGrid) {
      boardsGrid.innerHTML = '';
      BOARD_THEMES.forEach((item) => {
        const unlocked = cosmetics.unlockedBoards.includes(item.id);
        const equipped = cosmetics.boardTheme === item.id;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `shop-item${equipped ? ' is-equipped' : unlocked ? '' : ' is-locked'}`;
        btn.setAttribute('aria-label', `${item.name}: ${equipped ? 'Equipped' : unlocked ? 'Equip' : `${item.price} coins`}`);
        const swatchesHtml = item.swatches.map((hex) => `<span style="background-color:${hex};"></span>`).join('');
        btn.innerHTML = `
          <span class="shop-preview-board" style="background-color:${item.frame};" aria-hidden="true">${swatchesHtml}</span>
          <span class="shop-item-title">${escapeHtml(item.name)}</span>
          <span class="shop-item-desc">${escapeHtml(item.desc)}</span>
          <span class="shop-item-action">${equipped ? 'Equipped' : unlocked ? 'Equip' : `${item.price} Coins`}</span>
        `;
        btn.addEventListener('click', () => handleShopPurchase('board', item));
        boardsGrid.appendChild(btn);
      });
    }

    const diceGrid = $('shop-dice-grid');
    if (diceGrid) {
      diceGrid.innerHTML = '';
      const fivePips = PIP_LAYOUTS[5];
      DICE_SKINS.forEach((item) => {
        const unlocked = cosmetics.unlockedDice.includes(item.id);
        const equipped = cosmetics.diceSkin === item.id;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `shop-item${equipped ? ' is-equipped' : unlocked ? '' : ' is-locked'}`;
        btn.setAttribute('aria-label', `${item.name}: ${equipped ? 'Equipped' : unlocked ? 'Equip' : `${item.price} coins`}`);
        const pipsHtml = fivePips.map((has, idx) =>
          has
            ? `<span style="background-color:${idx === 4 ? item.one : item.pip};"></span>`
            : '<span></span>'
        ).join('');
        btn.innerHTML = `
          <span class="shop-preview-die-wrap" aria-hidden="true">
            <span class="shop-preview-die" style="background-color:${item.bg};border-color:${item.border};">${pipsHtml}</span>
          </span>
          <span class="shop-item-title">${escapeHtml(item.name)}</span>
          <span class="shop-item-desc">${escapeHtml(item.desc)}</span>
          <span class="shop-item-action">${equipped ? 'Equipped' : unlocked ? 'Equip' : `${item.price} Coins`}</span>
        `;
        btn.addEventListener('click', () => handleShopPurchase('dice', item));
        diceGrid.appendChild(btn);
      });
    }
  }

  function openShopModal() {
    renderShop();
    const modal = $('modal-shop');
    if (modal) modal.hidden = false;
  }

  function handleShopPurchase(kind, item) {
    const isBoard = kind === 'board';
    const unlockedList = isBoard ? cosmetics.unlockedBoards : cosmetics.unlockedDice;
    const currentId = isBoard ? cosmetics.boardTheme : cosmetics.diceSkin;

    if (currentId === item.id) {
      A.play('tap');
      return;
    }

    if (unlockedList.includes(item.id)) {
      if (isBoard) cosmetics.boardTheme = item.id;
      else cosmetics.diceSkin = item.id;
      S.saveCosmetics(cosmetics);
      applyCosmetics();
      A.play('tap');
      haptic('tap');
      renderShop();
      showToast(`Equipped ${item.name}`);
      return;
    }

    const stats = S.getStats();
    if (stats.totalCoins < item.price) {
      const shortage = item.price - stats.totalCoins;
      A.play('tap');
      showToast(`Need ${shortage.toLocaleString()} more Coins`);
      return;
    }

    stats.totalCoins -= item.price;
    S.saveStats(stats);
    unlockedList.push(item.id);
    if (isBoard) cosmetics.boardTheme = item.id;
    else cosmetics.diceSkin = item.id;
    S.saveCosmetics(cosmetics);
    applyCosmetics();
    A.play('home');
    haptic('home');
    renderShop();
    refreshSettings();
    refreshHomeCoins(true);
    showToast(`Unlocked ${item.name}!`);
  }

  // ---------- 7. Statistics & History ----------
  function refreshStats() {
    const stats = S.getStats();
    const rate = stats.totalMatches > 0 ? Math.round((stats.totalWins / stats.totalMatches) * 100) : 0;
    $('stat-wins').textContent = String(stats.totalWins);
    $('stat-winrate').textContent = `${rate}%`;
    $('stat-captures').textContent = String(stats.totalCaptures);
    $('stat-coins-label').textContent = stats.totalCoins > 0 ? `${stats.totalCoins.toLocaleString()} Coins` : 'Offline Storage';

    const pList = $('stats-profiles-list');
    pList.innerHTML = '';
    const profiles = Object.values(stats.profiles).sort((a, b) => b.xp - a.xp);
    if (profiles.length === 0) {
      pList.innerHTML = '<div class="empty-state">No profiles yet. Finish a match to save your wins, captures, and XP locally.</div>';
    } else {
      profiles.forEach((p, idx) => {
        const row = document.createElement('div');
        row.className = 'card--row';
        row.innerHTML = `
          <div class="flex items-center gap-sm min-w-0">
            <span class="avatar-sm bg-ludo-${p.color || 'red'}">${I.svgIcon(p.avatar || 'crown', 17)}</span>
            <div class="min-w-0">
              <div class="font-title text-title-md">${escapeHtml(p.name)}</div>
              <div class="text-label-sm text-muted tabular-nums">${p.matches} match${p.matches === 1 ? '' : 'es'} · ${p.wins} win${p.wins === 1 ? '' : 's'}</div>
            </div>
          </div>
          <span class="font-mono text-mono-sm ${idx === 0 ? 'text-primary' : 'text-muted'} tabular-nums">${p.xp.toLocaleString()} XP</span>
        `;
        pList.appendChild(row);
      });
    }

    const hList = $('stats-history-list');
    hList.innerHTML = '';
    if (stats.recentMatches.length === 0) {
      hList.innerHTML = '<div class="empty-state">Your completed matches will appear here automatically.</div>';
    } else {
      stats.recentMatches.slice(0, 15).forEach((m) => {
        const suffix = m.humanRank === 1 ? 'st' : m.humanRank === 2 ? 'nd' : m.humanRank === 3 ? 'rd' : 'th';
        const row = document.createElement('div');
        row.className = 'card--row';
        row.innerHTML = `
          <div class="min-w-0">
            <div class="text-label-lg">${escapeHtml(m.modeLabel)}</div>
            <div class="text-label-sm text-muted tabular-nums">${escapeHtml(m.winnerName)} won · ${m.turns} turns</div>
          </div>
          <span class="pill ${m.humanRank === 1 ? 'pill--rank-1' : 'pill--rank-other'} tabular-nums">${m.humanRank}${suffix}</span>
        `;
        hList.appendChild(row);
      });
    }
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // Keep Web Audio unlocked on user gestures (idempotent; resumes suspended contexts cleanly)
    document.addEventListener('pointerdown', () => A.unlock(), { passive: true });
    // Mirror pause/resume cleanly for browser tabs as well as Android WebView
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        A.pauseAll();
      } else {
        settings = S.getSettings();
        A.syncMusic();
      }
    });

    // Home Menu
    const homeCoinsBtn = $('home-coins-btn');
    if (homeCoinsBtn) {
      homeCoinsBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        openShopModal();
      });
    }
    $('home-theme-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      settings.darkTheme = !settings.darkTheme;
      S.saveSettings(settings);
      applyTheme(settings.darkTheme);
    });
    $('home-continue-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); resumeActiveMatch(); });
    $('home-solo-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); showScreen('solo-setup'); });
    $('home-multi-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      lobby.mode = 'local';
      S.saveLobby(lobby);
      showScreen('home-lobby');
    });
    $('home-online-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      showScreen('online-hub');
    });

    // Online Hub, Matchmaking & Waiting Lobby
    $('online-hub-back-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      showScreen('home-menu');
    });
    $('online-avatar-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      const idx = AVATARS.indexOf(onlineAvatar);
      onlineAvatar = AVATARS[(idx + 1) % AVATARS.length];
      refreshOnlineHub(false);
    });
    $('online-player-name').addEventListener('input', () => {
      M.saveLocalName($('online-player-name').value);
      updateOnlineHubUI();
    });
    $('online-join-code').addEventListener('input', () => {
      const el = $('online-join-code');
      el.value = el.value.replace(/\D/g, '').slice(0, 6);
      const errEl = $('online-join-error');
      if (errEl) errEl.hidden = true;
    });
    $('online-retry-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      onlineLastConnError = '';
      refreshOnlineHub(true);
    });
    document.querySelectorAll('#online-mm-count-btns [data-mm-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        onlineMmTarget = Number(btn.dataset.mmCount) || 2;
        document.querySelectorAll('#online-mm-count-btns [data-mm-count]').forEach((b) => {
          const active = Number(b.dataset.mmCount) === onlineMmTarget;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });
    document.querySelectorAll('#online-create-count-btns [data-create-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        onlineCreateMax = Number(btn.dataset.createCount) || 4;
        document.querySelectorAll('#online-create-count-btns [data-create-count]').forEach((b) => {
          const active = Number(b.dataset.createCount) === onlineCreateMax;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });
    $('online-mm-btn').addEventListener('click', () => {
      if (onlineHubBusy) return;
      const name = ($('online-player-name').value || '').trim();
      if (!name) {
        showToast('Enter your player name first.');
        $('online-player-name').focus();
        return;
      }
      A.play('tap'); haptic('tap');
      onlineHubBusy = 'mm';
      updateOnlineHubUI();
      M.joinMatchmaking(name, onlineAvatar, onlineMmTarget, {
        consecutiveSixPenalty: !!settings.consecutiveSixPenalty,
        captureBonusTurn: !!settings.captureBonusTurn,
        safeStarCells: !!settings.safeStarCells
      })
        .then((res) => {
          if (res.status === 'matched' && res.room) {
            enterOnlineMatch(res.room);
          } else {
            $('online-mm-title').textContent = `Finding ${onlineMmTarget}-player match…`;
            $('online-mm-count').textContent = `${res.queueCount || 1} / ${onlineMmTarget} Waiting`;
            showScreen('online-matchmaking');
          }
        })
        .catch((err) => showToast(err && err.message ? err.message : 'Unable to start matchmaking', 2600))
        .finally(() => {
          onlineHubBusy = null;
          updateOnlineHubUI();
        });
    });
    $('online-mm-cancel-btn').addEventListener('click', () => {
      const cancelBtn = $('online-mm-cancel-btn');
      if (cancelBtn.disabled) return;
      cancelBtn.disabled = true;
      A.play('tap'); haptic('tap');
      M.cancelMatchmaking().finally(() => {
        cancelBtn.disabled = false;
        showScreen('online-hub');
      });
    });
    $('online-rejoin-btn').addEventListener('click', () => {
      if (onlineHubBusy) return;
      const code = M.getActiveRoomCode();
      if (!code) return;
      A.play('tap'); haptic('tap');
      onlineHubBusy = 'rejoin';
      updateOnlineHubUI();
      M.reconnectRoom(code)
        .then((res) => {
          if (res.room) {
            onlineRoom = res.room;
            if (res.room.status === 'playing') enterOnlineMatch(res.room);
            else showScreen('online-lobby');
          }
        })
        .catch((err) => {
          showToast(err && err.message ? err.message : 'Could not rejoin room', 2600);
          refreshOnlineHub(false);
        })
        .finally(() => {
          onlineHubBusy = null;
          updateOnlineHubUI();
        });
    });
    $('online-create-btn').addEventListener('click', () => {
      if (onlineHubBusy) return;
      const name = ($('online-player-name').value || '').trim();
      if (!name) {
        showToast('Enter your player name first.');
        $('online-player-name').focus();
        return;
      }
      A.play('tap'); haptic('tap');
      onlineHubBusy = 'create';
      updateOnlineHubUI();
      M.createRoom(name, onlineAvatar, onlineCreateMax, {
        consecutiveSixPenalty: !!settings.consecutiveSixPenalty,
        captureBonusTurn: !!settings.captureBonusTurn,
        safeStarCells: !!settings.safeStarCells
      })
        .then((res) => {
          onlineRoom = res.room || null;
          showScreen('online-lobby');
        })
        .catch((err) => showToast(err && err.message ? err.message : 'Unable to create room', 2600))
        .finally(() => {
          onlineHubBusy = null;
          updateOnlineHubUI();
        });
    });
    $('online-join-btn').addEventListener('click', () => {
      if (onlineHubBusy) return;
      const name = ($('online-player-name').value || '').trim();
      const errEl = $('online-join-error');
      if (!name) {
        showToast('Enter your player name first.');
        $('online-player-name').focus();
        return;
      }
      const code = ($('online-join-code').value || '').trim();
      if (!/^\d{6}$/.test(code)) {
        if (errEl) {
          errEl.textContent = 'Enter a valid 6-digit room code.';
          errEl.hidden = false;
        }
        showToast('Enter a valid 6-digit room code.');
        $('online-join-code').focus();
        return;
      }
      if (errEl) errEl.hidden = true;
      A.play('tap'); haptic('tap');
      onlineHubBusy = 'join';
      updateOnlineHubUI();
      M.joinRoom(code, name, onlineAvatar)
        .then((res) => {
          onlineRoom = res.room || null;
          if (res.room && res.room.status === 'playing') {
            enterOnlineMatch(res.room);
          } else {
            showScreen('online-lobby');
          }
        })
        .catch((err) => {
          const msg = err && err.message ? err.message : 'Unable to join room';
          if (errEl) {
            errEl.textContent = msg;
            errEl.hidden = false;
          }
          showToast(msg, 2600);
        })
        .finally(() => {
          onlineHubBusy = null;
          updateOnlineHubUI();
        });
    });
    $('online-lobby-back-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      leaveOnlineRoomFlow();
    });
    $('online-leave-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      leaveOnlineRoomFlow();
    });
    $('online-copy-code-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      const code = onlineRoom ? onlineRoom.roomCode : M.getActiveRoomCode();
      M.copyRoomCode(code).then((ok) => {
        showToast(ok ? `Copied code ${code}` : `Room code: ${code}`);
      });
    });
    $('online-copy-link-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      const code = onlineRoom ? onlineRoom.roomCode : M.getActiveRoomCode();
      const rawUrl = onlineRoom ? onlineRoom.inviteUrl : '';
      const url = M.normalizeInviteUrl ? M.normalizeInviteUrl(code, rawUrl) : (rawUrl || M.buildInviteUrl(code));
      M.copyInviteLink(url).then((ok) => {
        showToast(ok ? 'Invite link copied!' : url);
      });
    });
    $('online-whatsapp-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      const code = onlineRoom ? onlineRoom.roomCode : M.getActiveRoomCode();
      const rawUrl = onlineRoom ? onlineRoom.inviteUrl : '';
      const url = M.normalizeInviteUrl ? M.normalizeInviteUrl(code, rawUrl) : (rawUrl || M.buildInviteUrl(code));
      M.shareInvite(code, url);
    });
    $('online-ready-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      if (!onlineRoom) return;
      const myId = M.getPlayerId();
      const me = (onlineRoom.players || []).find((p) => p.playerId === myId);
      const nextReady = !(me && me.ready);
      M.setReady(nextReady).catch((err) => {
        showToast(err && err.message ? err.message : 'Unable to update ready status');
      });
    });
    $('online-start-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      M.startGame().catch((err) => {
        showToast(err && err.message ? err.message : 'Unable to start match');
      });
    });
    $('home-stats-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); showScreen('statistics-history'); });
    $('home-settings-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      settingsReturnScreen = 'home-menu';
      showScreen('settings-rules');
    });
    $('home-about-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      $('modal-about').hidden = false;
    });
    $('about-close-btn').addEventListener('click', () => { A.play('tap'); $('modal-about').hidden = true; });
    $('modal-about').addEventListener('click', (e) => { if (e.target === $('modal-about')) $('modal-about').hidden = true; });
    $('about-check-update-btn').addEventListener('click', triggerUpdateCheck);
    const settingsCheckUpdateBtn = $('settings-check-update-btn');
    if (settingsCheckUpdateBtn) {
      settingsCheckUpdateBtn.addEventListener('click', triggerUpdateCheck);
    }

    // Lobby
    $('lobby-back-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); showScreen('home-menu'); });
    $('lobby-rules-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      $('modal-rules').hidden = false;
    });
    $('lobby-resume-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); resumeActiveMatch(); });
    $('lobby-tab-local').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      lobby.mode = 'local';
      lobby.seats.red.role = 'Human';
      lobby.seats.green.role = 'Human';
      lobby.seats.yellow.role = 'Human';
      lobby.seats.blue.role = 'Bot';
      S.saveLobby(lobby);
      refreshLobby();
    });
    $('lobby-tab-solo').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      lobby.mode = 'solo';
      lobby.seats.red.role = 'Bot';
      lobby.seats.green.role = 'Bot';
      lobby.seats.yellow.role = 'Human';
      lobby.seats.blue.role = 'Bot';
      S.saveLobby(lobby);
      refreshLobby();
    });
    $('lobby-quick-toggle').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      lobby.quickTable = !lobby.quickTable;
      S.saveLobby(lobby);
      $('lobby-quick-toggle').setAttribute('aria-checked', String(lobby.quickTable));
    });
    document.querySelectorAll('#lobby-count-presets .count-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        A.play('tap');
        haptic('tap');
        applyLobbyPlayerCount(Number(btn.dataset.count));
      });
    });
    $('lobby-start-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); startMatchFromLobby(); });

    // Seat name modal
    $('seat-modal-close').addEventListener('click', () => { $('modal-seat-name').hidden = true; });
    $('modal-seat-name').addEventListener('click', (e) => { if (e.target === $('modal-seat-name')) $('modal-seat-name').hidden = true; });
    $('seat-name-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('seat-name-save').click();
    });
    $('seat-name-save').addEventListener('click', () => {
      const val = ($('seat-name-input').value || '').trim().slice(0, 16);
      if (editingSeatColor && val) {
        lobby.seats[editingSeatColor].name = val;
        S.saveLobby(lobby);
        refreshLobby();
      }
      $('modal-seat-name').hidden = true;
    });

    // Solo Setup
    $('solo-back-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); showScreen('home-menu'); });
    $('solo-avatar-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      const idx = AVATARS.indexOf(profile.avatar);
      profile.avatar = AVATARS[(idx + 1) % AVATARS.length];
      S.saveProfile(profile);
      refreshSoloSetup();
    });
    $('solo-player-name').addEventListener('input', () => {
      profile.name = $('solo-player-name').value.slice(0, 16);
      S.saveProfile(profile);
    });
    document.querySelectorAll('#solo-color-dots .color-dot').forEach((btn) => {
      btn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        profile.color = btn.dataset.color;
        S.saveProfile(profile);
        refreshSoloSetup();
      });
    });
    document.querySelectorAll('#solo-count-btns .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        profile.tableSize = Number(btn.dataset.count);
        S.saveProfile(profile);
        refreshSoloSetup();
      });
    });
    document.querySelectorAll('#solo-diff-btns .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        profile.difficulty = btn.dataset.diff;
        S.saveProfile(profile);
        refreshSoloSetup();
      });
    });
    $('solo-start-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); startSoloMatch(); });

    // Active Board
    $('board-back-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      openLeaveModal();
    });
    $('leave-confirm-btn').addEventListener('click', () => {
      A.play('tap');
      if (isOnlineGame) {
        leaveOnlineRoomFlow();
        return;
      }
      cancelHopAnimation();
      if (activeMatch) S.saveActiveMatch(activeMatch);
      showScreen('home-lobby');
    });
    $('leave-home-btn').addEventListener('click', () => {
      A.play('tap');
      if (isOnlineGame) {
        leaveOnlineRoomFlow('home-menu');
        return;
      }
      cancelHopAnimation();
      if (activeMatch) S.saveActiveMatch(activeMatch);
      showScreen('home-menu');
    });
    $('leave-cancel-btn').addEventListener('click', () => { A.play('tap'); $('modal-leave').hidden = true; });
    $('modal-leave').addEventListener('click', (e) => { if (e.target === $('modal-leave')) $('modal-leave').hidden = true; });

    $('board-sound-btn').addEventListener('click', () => {
      settings.soundEffects = !settings.soundEffects;
      S.saveSettings(settings);
      refreshBoardHeaderAndTray();
      showToast(settings.soundEffects ? 'Sound effects on' : 'Sound effects muted', 1200);
    });

    $('roll-btn').addEventListener('click', () => {
      A.unlock();
      if (!activeMatch || isBusy) return;
      const curr = E.getCurrentPlayer(activeMatch);
      if (curr.role === 'Human' && activeMatch.phase === 'ROLLING' && (!isOnlineGame || isMyOnlineTurn())) performRoll();
    });
    $('die-face').addEventListener('click', () => {
      A.unlock();
      if (!activeMatch || isBusy) return;
      const curr = E.getCurrentPlayer(activeMatch);
      if (curr.role === 'Human' && activeMatch.phase === 'ROLLING' && (!isOnlineGame || isMyOnlineTurn())) performRoll();
    });

    // Results
    $('results-replay-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      if (lastResultMatch && lastResultMatch.mode === 'online') {
        if (M && typeof M.voiceLeaveRoom === 'function') M.voiceLeaveRoom();
        resetCommsState();
        isOnlineGame = false;
        onlineRoom = null;
        showScreen('online-hub');
        return;
      }
      if (lastResultMatch) {
        const match = E.createMatch({
          title: lastResultMatch.title,
          mode: lastResultMatch.mode,
          modeLabel: lastResultMatch.modeLabel,
          difficulty: lastResultMatch.difficulty,
          quickTable: lastResultMatch.quickTable,
          players: lastResultMatch.players.map((p) => ({
            color: p.color,
            name: p.name,
            role: p.role,
            avatar: p.avatar,
            difficulty: p.difficulty
          }))
        });
        launchMatch(match);
      } else {
        showScreen('home-lobby');
      }
    });
    $('results-lobby-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      if (lastResultMatch && lastResultMatch.mode === 'online') {
        if (M && typeof M.voiceLeaveRoom === 'function') M.voiceLeaveRoom();
        resetCommsState();
        isOnlineGame = false;
        onlineRoom = null;
        showScreen('online-hub');
        return;
      }
      showScreen('home-lobby');
    });

    // Settings
    $('settings-back-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); showScreen(settingsReturnScreen); });
    document.querySelectorAll('[data-setting]').forEach((sw) => {
      sw.addEventListener('click', () => {
        const key = sw.dataset.setting;
        settings[key] = !settings[key];
        S.saveSettings(settings);
        sw.setAttribute('aria-checked', String(settings[key]));
        haptic('tap');
        if (key === 'soundEffects' && settings.soundEffects) A.play('tap');
        if (key === 'backgroundMusic') A.syncMusic();
        if (key === 'darkTheme') applyTheme(settings.darkTheme);
        if (key === 'safeStarCells' && activeMatch && activeMatch.status === 'ACTIVE') {
          renderBoardAll();
        }
        if (key === 'muteReactions') {
          updateReactionButtonUI();
          if (settings.muteReactions) clearAllReactions();
        }
      });
    });

    // Quick Emoji Reactions (online matches only)
    const reactToggleBtn = $('reaction-toggle-btn');
    const reactTray = $('reaction-tray');
    if (reactToggleBtn && reactTray) {
      reactToggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!isOnlineGame || !activeMatch || activeMatch.status !== 'ACTIVE') return;
        A.play('tap'); haptic('tap');
        if (reactionTrayCloseTimer) {
          window.clearTimeout(reactionTrayCloseTimer);
          reactionTrayCloseTimer = null;
        }
        const willOpen = reactTray.hidden;
        reactTray.hidden = !willOpen;
        reactToggleBtn.classList.toggle('is-open', willOpen);
        reactToggleBtn.setAttribute('aria-expanded', String(willOpen));
      });
      reactTray.addEventListener('click', (e) => {
        e.stopPropagation();
      });
      reactTray.querySelectorAll('.reaction-choice[data-reaction]').forEach((btn) => {
        btn.addEventListener('click', () => {
          sendQuickReaction(btn.dataset.reaction, btn);
        });
      });
      document.addEventListener('click', () => {
        if (!reactTray.hidden) closeReactionTray();
      });
    }

    // Online Voice Chat & Room Messaging Controls
    const voiceMicBtn = $('voice-mic-btn');
    if (voiceMicBtn) {
      voiceMicBtn.addEventListener('click', () => {
        if (!isOnlineGame || !onlineRoom) return;
        A.play('tap'); haptic('tap');
        if (voiceState === 'permission_permanently_denied') {
          M.voiceOpenAppSettings();
          return;
        }
        M.voiceToggleMic(onlineRoom.roomCode);
      });
    }
    const voiceSettingsBtn = $('voice-settings-btn');
    if (voiceSettingsBtn) {
      voiceSettingsBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        M.voiceOpenAppSettings();
      });
    }
    const chatToggleBtn = $('chat-toggle-btn');
    if (chatToggleBtn) {
      chatToggleBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        if (chatPanelOpen) closeChatPanel();
        else openChatPanel();
      });
    }
    const chatCloseBtn = $('chat-close-btn');
    if (chatCloseBtn) {
      chatCloseBtn.addEventListener('click', () => {
        A.play('tap');
        closeChatPanel();
      });
    }
    const chatForm = $('chat-form');
    if (chatForm) {
      chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        sendChatFromUI();
      });
    }
    const chatInput = $('chat-input');
    if (chatInput) {
      chatInput.addEventListener('input', () => {
        if (chatInput.value.length <= 500) showChatError('');
      });
    }
    document.querySelectorAll('.chat-emoji-btn[data-chat-emoji]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('chat-input');
        if (!input) return;
        const snippet = btn.dataset.chatEmoji || '';
        const next = `${input.value}${input.value && !input.value.endsWith(' ') ? ' ' : ''}${snippet}`.slice(0, 500);
        input.value = next;
        input.focus();
      });
    });

    // Animation speed selector
    document.querySelectorAll('#settings-speed-btns [data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSpeed = Number(btn.dataset.speed);
        settings.gameSpeed = nextSpeed === 1.5 || nextSpeed === 2 ? nextSpeed : 1;
        S.saveSettings(settings);
        applyAnimSpeed();
        refreshSettings();
        A.play('tap');
        haptic('tap');
      });
    });

    // Local Email Login screen & Settings email controls
    const loginThemeBtn = $('login-theme-btn');
    if (loginThemeBtn) {
      loginThemeBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        settings.darkTheme = !settings.darkTheme;
        S.saveSettings(settings);
        applyTheme(settings.darkTheme);
      });
    }
    const loginForm = $('login-form');
    if (loginForm) {
      loginForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitLocalEmail();
      });
    }
    const loginInput = $('login-email-input');
    if (loginInput) {
      loginInput.addEventListener('input', () => {
        loginInput.classList.remove('is-invalid');
        const errEl = $('login-email-error');
        if (errEl) errEl.hidden = true;
      });
      loginInput.addEventListener('focus', () => {
        window.setTimeout(() => {
          try { loginInput.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
        }, 220);
      });
    }
    const loginGuestBtn = $('login-guest-btn');
    if (loginGuestBtn) {
      loginGuestBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        if (loginReturnScreen) {
          const dest = loginReturnScreen;
          loginReturnScreen = null;
          showScreen(dest);
          return;
        }
        S.markLoginGuest();
        showScreen('home-menu');
      });
    }
    const changeEmailBtn = $('settings-change-email-btn');
    if (changeEmailBtn) {
      changeEmailBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        loginReturnScreen = 'settings-rules';
        showScreen('login');
      });
    }
    const removeEmailBtn = $('settings-remove-email-btn');
    if (removeEmailBtn) {
      removeEmailBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        S.clearLocalEmail();
        settings = S.getSettings();
        refreshSettings();
        showToast('Email removed. Your stats and settings were kept.');
      });
    }

    // Share LudoX (Settings)
    const shareLinkBtn = $('settings-share-link-btn');
    if (shareLinkBtn) {
      shareLinkBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        if (S.shareAppLink()) return;
        const shareText = 'Play LudoX with me! Download:\nhttps://github.com/arunaksha73/LudoX/releases/latest/download/LudoX.apk';
        if (navigator.share) {
          navigator.share({ title: 'Play LudoX with me!', text: shareText }).catch(() => {
            showToast('Unable to open share sheet.');
          });
        } else {
          M.copyInviteLink(shareText).then((ok) => {
            showToast(ok ? 'Download link copied!' : 'Unable to share link.');
          });
        }
      });
    }
    const sendApkBtn = $('settings-send-apk-btn');
    if (sendApkBtn) {
      sendApkBtn.addEventListener('click', () => {
        A.play('tap'); haptic('tap');
        if (S.shareAppApk()) return;
        showToast('Open LudoX on Android to send the APK.');
      });
    }

    // Themes & Dice Shop modal
    $('shop-close-btn').addEventListener('click', () => { A.play('tap'); $('modal-shop').hidden = true; });
    $('modal-shop').addEventListener('click', (e) => { if (e.target === $('modal-shop')) $('modal-shop').hidden = true; });

    // Quick Rules modal
    $('rules-close-btn').addEventListener('click', () => { A.play('tap'); $('modal-rules').hidden = true; });
    $('modal-rules').addEventListener('click', (e) => { if (e.target === $('modal-rules')) $('modal-rules').hidden = true; });
    $('rules-customize-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      $('modal-rules').hidden = true;
      settingsReturnScreen = 'home-lobby';
      showScreen('settings-rules');
    });

    // External developer links
    document.querySelectorAll('[data-external-link]').forEach((link) => {
      link.addEventListener('click', (e) => {
        A.play('tap');
        haptic('tap');
        const href = link.getAttribute('href') || '';
        if (window.AndroidBridge && typeof window.AndroidBridge.openExternalUrl === 'function') {
          e.preventDefault();
          S.openExternalUrl(href);
        }
      });
    });

    // Statistics
    $('stats-back-btn').addEventListener('click', () => { A.play('tap'); haptic('tap'); showScreen('home-menu'); });
    $('stats-clear-btn').addEventListener('click', () => {
      A.play('tap'); haptic('tap');
      $('modal-reset-stats').hidden = false;
    });
    $('reset-stats-confirm').addEventListener('click', () => {
      S.resetStats();
      $('modal-reset-stats').hidden = true;
      refreshStats();
      refreshSettings();
      refreshHomeCoins(true);
      showToast('Statistics reset');
    });
    $('reset-stats-cancel').addEventListener('click', () => { $('modal-reset-stats').hidden = true; });
    $('modal-reset-stats').addEventListener('click', (e) => { if (e.target === $('modal-reset-stats')) $('modal-reset-stats').hidden = true; });
  }

  // ---------- Android Hardware Back & Lifecycle ----------
  window.LudoApp = {
    handleBack() {
      const openModal = ['modal-about', 'modal-seat-name', 'modal-leave', 'modal-reset-stats', 'modal-rules', 'modal-shop']
        .find((id) => $(id) && !$(id).hidden);
      if (openModal) {
        $(openModal).hidden = true;
        return 'handled';
      }
      if (currentScreen === 'online-matchmaking') {
        M.cancelMatchmaking().finally(() => showScreen('online-hub'));
        return 'handled';
      }
      if (currentScreen === 'online-lobby') {
        leaveOnlineRoomFlow();
        return 'handled';
      }
      if (currentScreen === 'online-hub') {
        showScreen('home-menu');
        return 'handled';
      }
      if (currentScreen === 'active-board') {
        if (chatPanelOpen) {
          closeChatPanel();
          return 'handled';
        }
        const reactTray = $('reaction-tray');
        if (reactTray && !reactTray.hidden) {
          closeReactionTray();
          return 'handled';
        }
        openLeaveModal();
        return 'handled';
      }
      if (currentScreen === 'login') {
        if (loginReturnScreen) {
          const dest = loginReturnScreen;
          loginReturnScreen = null;
          showScreen(dest);
          return 'handled';
        }
        return 'exit';
      }
      if (currentScreen === 'settings-rules') {
        showScreen(settingsReturnScreen);
        return 'handled';
      }
      if (currentScreen !== 'home-menu') {
        if (currentScreen === 'match-results' && lastResultMatch && lastResultMatch.mode === 'online') {
          if (M && typeof M.voiceLeaveRoom === 'function') M.voiceLeaveRoom();
          resetCommsState();
          isOnlineGame = false;
          onlineRoom = null;
        }
        showScreen('home-menu');
        return 'handled';
      }
      return 'exit';
    },
    onPause() {
      A.pauseAll();
      clearAiTimer();
      clearRollTimers();
      clearAllReactions();
      hideHandoffBanner();
      isBusy = false;
      S.setKeepScreenOn(false);
      clearAllDieAnimClasses();
      stopMatchTimer();
      stopOnlineTimer();
      if (!isOnlineGame && activeMatch && activeMatch.status === 'ACTIVE') {
        S.saveActiveMatch(activeMatch);
      }
    },
    onResume() {
      settings = S.getSettings();
      cosmetics = S.getCosmetics();
      applyTheme(settings.darkTheme);
      applyAnimSpeed();
      applyCosmetics();
      A.syncMusic();
      if (currentScreen === 'home-menu') {
        refreshHomeCoins(true);
      }
      if (currentScreen === 'active-board') {
        S.setKeepScreenOn(true);
        startMatchTimer();
        if (isOnlineGame) startOnlineTimer();
        if (activeMatch && activeMatch.status === 'ACTIVE') {
          renderDieFace(activeMatch.dice, false);
          refreshBoardHeaderAndTray();
          renderBoardPawns(currentLegalMoves);
          maybeTriggerBot();
        }
      }
    }
  };

  // ---------- Boot ----------
  function init() {
    I.hydrateIcons(document);
    applyTheme(settings.darkTheme);
    applyAnimSpeed();
    applyAppVersion();
    applyCosmetics();
    if (M) {
      M.setHandlers({
        onEvent: handleOnlineEvent,
        onConnectionChange: () => updateOnlineConnPills(),
        onDeepLink: handleIncomingDeepLink,
        onVoiceEvent: handleVoiceEvent
      });
    }
    bindEvents();
    const pendingCode = M ? M.consumePendingInvite() : '';
    if (pendingCode) {
      refreshHomeMenu();
      showScreen('home-menu');
      A.syncMusic();
      handleIncomingDeepLink(pendingCode);
    } else if (!S.hasCompletedLogin()) {
      loginReturnScreen = null;
      showScreen('login');
      A.syncMusic();
    } else {
      refreshHomeMenu();
      showScreen('home-menu');
      A.syncMusic();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
