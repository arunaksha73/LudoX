(function () {
  'use strict';

  const COLORS = ['red', 'green', 'yellow', 'blue'];

  const COLOR_META = {
    red: { label: 'Red Yard', short: 'Red', startIndex: 0 },
    green: { label: 'Green Yard', short: 'Green', startIndex: 13 },
    yellow: { label: 'Yellow Yard', short: 'Yellow', startIndex: 26 },
    blue: { label: 'Blue Yard', short: 'Blue', startIndex: 39 }
  };

  // Verified 52-cell clockwise outer track (row, col in 0..14)
  const TRACK = [
    [6,1],[6,2],[6,3],[6,4],[6,5],
    [5,6],[4,6],[3,6],[2,6],[1,6],[0,6],
    [0,7],[0,8],
    [1,8],[2,8],[3,8],[4,8],[5,8],
    [6,9],[6,10],[6,11],[6,12],[6,13],[6,14],
    [7,14],[8,14],
    [8,13],[8,12],[8,11],[8,10],[8,9],
    [9,8],[10,8],[11,8],[12,8],[13,8],[14,8],
    [14,7],[14,6],
    [13,6],[12,6],[11,6],[10,6],[9,6],
    [8,5],[8,4],[8,3],[8,2],[8,1],[8,0],
    [7,0],[6,0]
  ];

  // 5-cell colored home stretches leading into center triangle (progress 51..55)
  const HOME_STRETCH = {
    red: [[7,1],[7,2],[7,3],[7,4],[7,5]],
    green: [[1,7],[2,7],[3,7],[4,7],[5,7]],
    yellow: [[7,13],[7,12],[7,11],[7,10],[7,9]],
    blue: [[13,7],[12,7],[11,7],[10,7],[9,7]]
  };

  const START_INDICES = new Set([0, 13, 26, 39]);
  const STAR_INDICES = new Set([8, 21, 34, 47]);
  const FINISH_PROGRESS = 56;

  function getTrackIndex(color, progress) {
    if (progress < 0 || progress > 50) return -1;
    return (COLOR_META[color].startIndex + progress) % 52;
  }

  function getCellCoords(color, progress) {
    if (progress >= 0 && progress <= 50) {
      return TRACK[getTrackIndex(color, progress)];
    }
    if (progress >= 51 && progress <= 55) {
      return HOME_STRETCH[color][progress - 51];
    }
    return null; // Yard (-1) or Finish (56)
  }

  function isTrackSafe(trackIdx, settings) {
    if (trackIdx < 0) return true;
    if (START_INDICES.has(trackIdx)) return true;
    if (settings && settings.safeStarCells !== false && STAR_INDICES.has(trackIdx)) return true;
    return false;
  }

  function createMatch(config) {
    // config: { title, modeLabel, mode ('local'|'solo'), difficulty, quickTable, players: [{color, name, role, avatar}] }
    const players = config.players.map((p) => ({
      color: p.color,
      name: (p.name || p.color).trim().slice(0, 16) || p.color,
      role: p.role === 'Bot' ? 'Bot' : 'Human',
      avatar: p.avatar || 'crown',
      difficulty: p.difficulty || config.difficulty || 'Medium',
      pawns: config.quickTable ? [0, -1, -1, -1] : [-1, -1, -1, -1],
      captures: 0
    }));

    return {
      version: 1,
      id: 'match_' + Date.now(),
      title: config.title || (config.mode === 'solo' ? 'Solo Table' : 'Family Table'),
      mode: config.mode === 'solo' ? 'solo' : 'local',
      modeLabel: config.modeLabel || (config.mode === 'solo' ? `Solo vs ${config.difficulty || 'Medium'} AI` : 'Pass & Play'),
      difficulty: config.difficulty || 'Medium',
      quickTable: !!config.quickTable,
      players,
      currentIdx: 0,
      turnNumber: 1,
      dice: null,
      consecutiveSixes: 0,
      phase: 'ROLLING', // 'ROLLING' | 'MOVING' | 'FINISHED'
      status: 'ACTIVE', // 'ACTIVE' | 'FINISHED'
      elapsedSec: 0,
      startedAt: Date.now(),
      lastEvent: null,
      winnerColor: null,
      rankings: []
    };
  }

  function getCurrentPlayer(state) {
    return state.players[state.currentIdx] || state.players[0];
  }

  function getLegalMoves(state, player, roll) {
    if (!player || !roll || roll < 1 || roll > 6) return [];
    const moves = [];
    for (let i = 0; i < 4; i++) {
      const pos = player.pawns[i];
      if (pos === FINISH_PROGRESS) continue;
      if (pos === -1) {
        if (roll === 6) {
          moves.push({ pawnIdx: i, from: -1, to: 0, isExit: true, isFinish: false });
        }
      } else if (pos + roll <= FINISH_PROGRESS) {
        moves.push({
          pawnIdx: i,
          from: pos,
          to: pos + roll,
          isExit: false,
          isFinish: pos + roll === FINISH_PROGRESS
        });
      }
    }
    return moves;
  }

  function countPawnsAtTrack(state, trackIdx, excludeColor) {
    const byColor = {};
    state.players.forEach((p) => {
      if (excludeColor && p.color === excludeColor) return;
      p.pawns.forEach((pos, idx) => {
        if (pos >= 0 && pos <= 50 && getTrackIndex(p.color, pos) === trackIdx) {
          if (!byColor[p.color]) byColor[p.color] = [];
          byColor[p.color].push({ player: p, pawnIdx: idx });
        }
      });
    });
    return byColor;
  }

  function getCapturablePawns(state, moverColor, destProgress, settings) {
    if (destProgress < 0 || destProgress > 50) return [];
    const trackIdx = getTrackIndex(moverColor, destProgress);
    if (isTrackSafe(trackIdx, settings)) return [];
    const opponents = countPawnsAtTrack(state, trackIdx, moverColor);
    const captured = [];
    Object.keys(opponents).forEach((oppColor) => {
      // Single unprotected pawn is captured; 2+ same-color pawns form a defensive blockade
      if (opponents[oppColor].length === 1) {
        captured.push({
          color: oppColor,
          pawnIdx: opponents[oppColor][0].pawnIdx,
          trackIdx
        });
      }
    });
    return captured;
  }

  function advanceTurn(state) {
    state.currentIdx = (state.currentIdx + 1) % state.players.length;
    state.turnNumber += 1;
    state.consecutiveSixes = 0;
    state.phase = 'ROLLING';
  }

  function rollDice(state, forcedRoll, settings) {
    const roll = forcedRoll >= 1 && forcedRoll <= 6 ? forcedRoll : (Math.floor(Math.random() * 6) + 1);
    const player = getCurrentPlayer(state);
    state.dice = roll;

    if (roll === 6) {
      state.consecutiveSixes += 1;
      if (settings && settings.consecutiveSixPenalty && state.consecutiveSixes >= 3) {
        const forfeitedPlayer = player.name;
        advanceTurn(state);
        state.lastEvent = {
          type: 'penalty',
          text: `${forfeitedPlayer} rolled three 6s — turn forfeited!`
        };
        return { roll, forfeited: true, noMoves: false, legalMoves: [] };
      }
    }

    const legalMoves = getLegalMoves(state, player, roll);
    if (legalMoves.length === 0) {
      const noMovePlayer = player.name;
      advanceTurn(state);
      state.lastEvent = {
        type: 'nomove',
        text: `${noMovePlayer} rolled ${roll} — no legal moves`
      };
      return { roll, forfeited: false, noMoves: true, legalMoves: [] };
    }

    state.phase = 'MOVING';
    state.lastEvent = null;
    return { roll, forfeited: false, noMoves: false, legalMoves };
  }

  function computeStepPath(color, from, to) {
    // Returns array of progress integers stepped through (excluding start, including end)
    if (from === -1 && to === 0) return [0];
    const steps = [];
    for (let p = from + 1; p <= to; p++) {
      steps.push(p);
    }
    return steps;
  }

  function computeRankings(state) {
    const enriched = state.players.map((p, idx) => {
      const finished = p.pawns.filter((pos) => pos === FINISH_PROGRESS).length;
      const totalProgress = p.pawns.reduce((acc, pos) => acc + (pos < 0 ? 0 : pos), 0);
      return {
        color: p.color,
        name: p.name,
        role: p.role,
        avatar: p.avatar,
        finished,
        totalProgress,
        captures: p.captures,
        isWinner: p.color === state.winnerColor,
        origIdx: idx
      };
    });
    enriched.sort((a, b) => {
      if (a.isWinner !== b.isWinner) return a.isWinner ? -1 : 1;
      if (b.finished !== a.finished) return b.finished - a.finished;
      if (b.totalProgress !== a.totalProgress) return b.totalProgress - a.totalProgress;
      if (b.captures !== a.captures) return b.captures - a.captures;
      return a.origIdx - b.origIdx;
    });
    const basePts = [150, 90, 60, 30];
    return enriched.map((row, idx) => Object.assign({}, row, {
      rank: idx + 1,
      points: basePts[idx] !== undefined ? basePts[idx] : 20
    }));
  }

  function computeRewards(state, rankings) {
    const first = rankings[0];
    const humanWinner = first && first.role === 'Human';
    const diffMult = state.difficulty === 'Hard' ? 1.4 : state.difficulty === 'Easy' ? 0.8 : 1.0;
    const totalHumanCaptures = rankings
      .filter((r) => r.role === 'Human')
      .reduce((acc, r) => acc + r.captures, 0);
    const coins = Math.round(((humanWinner ? 180 : 75) + totalHumanCaptures * 20) * (state.mode === 'solo' ? diffMult : 1.05));
    const xp = Math.round(((humanWinner ? 90 : 40) + totalHumanCaptures * 10) * (state.mode === 'solo' ? diffMult : 1.0));
    return {
      coins: Math.max(40, coins),
      xp: Math.max(25, xp)
    };
  }

  function applyMove(state, pawnIdx, settings) {
    const player = getCurrentPlayer(state);
    const roll = state.dice;
    const legal = getLegalMoves(state, player, roll);
    const move = legal.find((m) => m.pawnIdx === pawnIdx);
    if (!move) return null;

    const captured = getCapturablePawns(state, player.color, move.to, settings);
    player.pawns[pawnIdx] = move.to;

    captured.forEach((cap) => {
      const opp = state.players.find((p) => p.color === cap.color);
      if (opp) {
        opp.pawns[cap.pawnIdx] = -1;
        player.captures += 1;
      }
    });

    const finishedCount = player.pawns.filter((p) => p === FINISH_PROGRESS).length;
    const won = finishedCount === 4;

    if (won) {
      state.status = 'FINISHED';
      state.phase = 'FINISHED';
      state.winnerColor = player.color;
      state.rankings = computeRankings(state);
      return {
        move,
        playerColor: player.color,
        playerName: player.name,
        captured,
        reachedHome: move.isFinish,
        bonusTurn: false,
        won: true,
        path: computeStepPath(player.color, move.from, move.to)
      };
    }

    const captureBonus = captured.length > 0 && (!settings || settings.captureBonusTurn !== false);
    const bonusTurn = roll === 6 || captureBonus || move.isFinish;

    if (bonusTurn) {
      // Keep consecutiveSixes only when the bonus came from rolling 6
      if (roll !== 6) {
        state.consecutiveSixes = 0;
      }
      state.phase = 'ROLLING';
    } else {
      advanceTurn(state);
    }

    return {
      move,
      playerColor: player.color,
      playerName: player.name,
      captured,
      reachedHome: move.isFinish,
      bonusTurn,
      won: false,
      path: computeStepPath(player.color, move.from, move.to)
    };
  }

  function isTrackThreatened(state, color, trackIdx, settings) {
    if (trackIdx < 0 || isTrackSafe(trackIdx, settings)) return false;
    // Check if any opponent pawn can reach trackIdx in 1..6 steps
    for (const opp of state.players) {
      if (opp.color === color) continue;
      for (const pos of opp.pawns) {
        if (pos < 0 || pos > 50) continue;
        const oppTrack = getTrackIndex(opp.color, pos);
        const dist = (trackIdx - oppTrack + 52) % 52;
        if (dist >= 1 && dist <= 6 && pos + dist <= 50) {
          return true;
        }
      }
    }
    return false;
  }

  function chooseAiMove(state, difficulty, settings) {
    const player = getCurrentPlayer(state);
    const legal = getLegalMoves(state, player, state.dice);
    if (legal.length === 0) return -1;
    if (legal.length === 1) return legal[0].pawnIdx;

    const diff = difficulty || player.difficulty || 'Medium';

    if (diff === 'Easy') {
      // Relaxed, beginner-friendly weighting
      let best = legal[0];
      let bestScore = -Infinity;
      legal.forEach((m) => {
        let score = Math.random() * 60;
        if (m.isFinish) score += 80;
        if (m.isExit) score += 35;
        score += (m.to + 1) * 0.4;
        if (score > bestScore) {
          bestScore = score;
          best = m;
        }
      });
      return best.pawnIdx;
    }

    let bestMove = legal[0];
    let bestScore = -Infinity;
    const activeCount = player.pawns.filter((p) => p >= 0 && p < FINISH_PROGRESS).length;

    legal.forEach((m) => {
      let score = 0;
      const fromTrack = getTrackIndex(player.color, m.from);
      const toTrack = getTrackIndex(player.color, m.to);
      const captures = getCapturablePawns(state, player.color, m.to, settings);
      const currentlyThreatened = fromTrack >= 0 && isTrackThreatened(state, player.color, fromTrack, settings);
      const destThreatened = toTrack >= 0 && isTrackThreatened(state, player.color, toTrack, settings);

      // Own pawns already at destination (forming a blockade)
      const alliesAtDest = toTrack >= 0
        ? player.pawns.filter((p, idx) => idx !== m.pawnIdx && p >= 0 && p <= 50 && getTrackIndex(player.color, p) === toTrack).length
        : 0;

      if (m.isFinish) {
        score += 1000;
      }

      if (captures.length > 0) {
        score += diff === 'Hard' ? 680 : 480;
        // Prefer capturing opponents closer to their home
        captures.forEach((c) => {
          const opp = state.players.find((p) => p.color === c.color);
          if (opp) score += opp.pawns[c.pawnIdx] * (diff === 'Hard' ? 3.5 : 1.5);
        });
      }

      if (m.isExit) {
        score += activeCount < 2 ? 360 : 210;
      }

      if (m.to >= 51 && m.from <= 50) {
        score += diff === 'Hard' ? 280 : 220;
      } else if (m.to >= 51) {
        score += 90 + (m.to - 50) * 18;
      }

      if (toTrack >= 0 && isTrackSafe(toTrack, settings)) {
        score += diff === 'Hard' ? 210 : 165;
      }

      if (diff === 'Hard') {
        if (alliesAtDest >= 1 && toTrack >= 0 && !isTrackSafe(toTrack, settings)) {
          score += 240; // Defensive 2-pawn blockade
        }
        if (currentlyThreatened && (!destThreatened || (toTrack >= 0 && isTrackSafe(toTrack, settings)))) {
          score += 260 + m.from * 3;
        }
        if (destThreatened && alliesAtDest === 0) {
          score -= 170 + m.to * 2.5;
        }
        // Avoid breaking an existing blockade when a better move exists
        if (fromTrack >= 0 && !isTrackSafe(fromTrack, settings)) {
          const alliesAtFrom = player.pawns.filter((p, idx) => idx !== m.pawnIdx && p >= 0 && p <= 50 && getTrackIndex(player.color, p) === fromTrack).length;
          if (alliesAtFrom === 1 && !m.isFinish && captures.length === 0) {
            score -= 80;
          }
        }
      } else {
        // Medium
        if (currentlyThreatened && !destThreatened) score += 120;
        if (destThreatened) score -= 75;
      }

      // General forward progress preference
      score += Math.max(0, m.to) * (diff === 'Hard' ? 1.8 : 1.2);
      // Small deterministic-ish tiebreaker
      score += Math.random() * (diff === 'Hard' ? 4 : 18);

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    });

    return bestMove.pawnIdx;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}m ${String(rem).padStart(2, '0')}s`;
  }

  window.LudoEngine = {
    COLORS,
    COLOR_META,
    TRACK,
    HOME_STRETCH,
    START_INDICES,
    STAR_INDICES,
    FINISH_PROGRESS,
    getTrackIndex,
    getCellCoords,
    isTrackSafe,
    createMatch,
    getCurrentPlayer,
    getLegalMoves,
    getCapturablePawns,
    rollDice,
    applyMove,
    computeRankings,
    computeRewards,
    chooseAiMove,
    formatDuration
  };
})();
