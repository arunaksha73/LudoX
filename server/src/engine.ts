import crypto from 'node:crypto';

export type LudoColor = 'red' | 'green' | 'yellow' | 'blue';
export type GamePhase = 'ROLLING' | 'MOVING' | 'FINISHED';

export const COLORS: readonly LudoColor[] = ['red', 'green', 'yellow', 'blue'];

export const COLOR_META: Record<LudoColor, { label: string; short: string; startIndex: number }> = {
  red: { label: 'Red Yard', short: 'Red', startIndex: 0 },
  green: { label: 'Green Yard', short: 'Green', startIndex: 13 },
  yellow: { label: 'Yellow Yard', short: 'Yellow', startIndex: 26 },
  blue: { label: 'Blue Yard', short: 'Blue', startIndex: 39 },
};

// Mirrors app/src/main/assets/www/engine.js exactly
export const START_INDICES = new Set<number>([0, 13, 26, 39]);
export const STAR_INDICES = new Set<number>([8, 21, 34, 47]);
export const FINISH_PROGRESS = 56;

export interface GameRules {
  consecutiveSixPenalty: boolean;
  captureBonusTurn: boolean;
  safeStarCells: boolean;
}

export const DEFAULT_RULES: GameRules = {
  consecutiveSixPenalty: true,
  captureBonusTurn: true,
  safeStarCells: true,
};

export interface PlayerGameState {
  playerId: string;
  color: LudoColor;
  name: string;
  avatar: string;
  pawns: [number, number, number, number];
  captures: number;
}

export interface LegalMove {
  pawnIdx: number;
  from: number;
  to: number;
  isExit: boolean;
  isFinish: boolean;
}

export interface CapturedPawn {
  playerId: string;
  color: LudoColor;
  pawnIdx: number;
  trackIdx: number;
}

export interface RankingRow {
  playerId: string;
  color: LudoColor;
  name: string;
  avatar: string;
  finished: number;
  totalProgress: number;
  captures: number;
  isWinner: boolean;
  rank: number;
  points: number;
}

export interface GameState {
  players: PlayerGameState[];
  currentIdx: number;
  turnNumber: number;
  dice: number | null;
  consecutiveSixes: number;
  phase: GamePhase;
  status: 'ACTIVE' | 'FINISHED';
  winnerColor: LudoColor | null;
  winnerId: string | null;
  rankings: RankingRow[];
}

export interface RollResult {
  roll: number;
  forfeited: boolean;
  noMoves: boolean;
  legalMoves: LegalMove[];
  byPlayerId: string;
  byColor: LudoColor;
}

export interface MoveOutcome {
  move: LegalMove;
  byPlayerId: string;
  byColor: LudoColor;
  playerName: string;
  captured: CapturedPawn[];
  reachedHome: boolean;
  bonusTurn: boolean;
  won: boolean;
  roll: number;
  path: number[];
}

export type DiceRng = () => number;

export const secureDiceRoll: DiceRng = () => crypto.randomInt(1, 7);

export function getTrackIndex(color: LudoColor, progress: number): number {
  if (progress < 0 || progress > 50) return -1;
  return (COLOR_META[color].startIndex + progress) % 52;
}

export function isTrackSafe(trackIdx: number, rules: GameRules): boolean {
  if (trackIdx < 0) return true;
  if (START_INDICES.has(trackIdx)) return true;
  if (rules.safeStarCells && STAR_INDICES.has(trackIdx)) return true;
  return false;
}

export function getCurrentPlayer(state: GameState): PlayerGameState {
  return state.players[state.currentIdx] ?? state.players[0];
}

export function getLegalMoves(
  player: PlayerGameState,
  roll: number | null
): LegalMove[] {
  if (!roll || roll < 1 || roll > 6) return [];
  const moves: LegalMove[] = [];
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
        isFinish: pos + roll === FINISH_PROGRESS,
      });
    }
  }
  return moves;
}

function getOpponentsAtTrack(
  state: GameState,
  trackIdx: number,
  excludeColor: LudoColor
): Map<LudoColor, Array<{ player: PlayerGameState; pawnIdx: number }>> {
  const byColor = new Map<LudoColor, Array<{ player: PlayerGameState; pawnIdx: number }>>();
  for (const p of state.players) {
    if (p.color === excludeColor) continue;
    for (let idx = 0; idx < 4; idx++) {
      const pos = p.pawns[idx];
      if (pos >= 0 && pos <= 50 && getTrackIndex(p.color, pos) === trackIdx) {
        const list = byColor.get(p.color) ?? [];
        list.push({ player: p, pawnIdx: idx });
        byColor.set(p.color, list);
      }
    }
  }
  return byColor;
}

export function getCapturablePawns(
  state: GameState,
  moverColor: LudoColor,
  destProgress: number,
  rules: GameRules
): CapturedPawn[] {
  if (destProgress < 0 || destProgress > 50) return [];
  const trackIdx = getTrackIndex(moverColor, destProgress);
  if (isTrackSafe(trackIdx, rules)) return [];
  const opponents = getOpponentsAtTrack(state, trackIdx, moverColor);
  const captured: CapturedPawn[] = [];
  for (const [oppColor, entries] of opponents.entries()) {
    // Two or more same-color pawns on one non-safe tile form a defensive blockade
    if (entries.length === 1) {
      captured.push({
        playerId: entries[0].player.playerId,
        color: oppColor,
        pawnIdx: entries[0].pawnIdx,
        trackIdx,
      });
    }
  }
  return captured;
}

export function advanceTurn(state: GameState): void {
  state.currentIdx = (state.currentIdx + 1) % state.players.length;
  state.turnNumber += 1;
  state.consecutiveSixes = 0;
  state.phase = 'ROLLING';
}

export function rollDiceAuthoritative(
  state: GameState,
  rules: GameRules,
  rng: DiceRng = secureDiceRoll
): RollResult {
  const raw = rng();
  const roll = Math.min(6, Math.max(1, Math.floor(raw)));
  const player = getCurrentPlayer(state);
  state.dice = roll;

  if (roll === 6) {
    state.consecutiveSixes += 1;
    if (rules.consecutiveSixPenalty && state.consecutiveSixes >= 3) {
      advanceTurn(state);
      return {
        roll,
        forfeited: true,
        noMoves: false,
        legalMoves: [],
        byPlayerId: player.playerId,
        byColor: player.color,
      };
    }
  }

  const legalMoves = getLegalMoves(player, roll);
  if (legalMoves.length === 0) {
    advanceTurn(state);
    return {
      roll,
      forfeited: false,
      noMoves: true,
      legalMoves: [],
      byPlayerId: player.playerId,
      byColor: player.color,
    };
  }

  state.phase = 'MOVING';
  return {
    roll,
    forfeited: false,
    noMoves: false,
    legalMoves,
    byPlayerId: player.playerId,
    byColor: player.color,
  };
}

export function computeStepPath(from: number, to: number): number[] {
  if (from === -1 && to === 0) return [0];
  const steps: number[] = [];
  for (let p = from + 1; p <= to; p++) {
    steps.push(p);
  }
  return steps;
}

export function computeRankings(state: GameState): RankingRow[] {
  const enriched = state.players.map((p, idx) => {
    const finished = p.pawns.filter((pos) => pos === FINISH_PROGRESS).length;
    const totalProgress = p.pawns.reduce((acc, pos) => acc + (pos < 0 ? 0 : pos), 0);
    return {
      playerId: p.playerId,
      color: p.color,
      name: p.name,
      avatar: p.avatar,
      finished,
      totalProgress,
      captures: p.captures,
      isWinner: p.color === state.winnerColor,
      origIdx: idx,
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
  return enriched.map((row, idx) => ({
    playerId: row.playerId,
    color: row.color,
    name: row.name,
    avatar: row.avatar,
    finished: row.finished,
    totalProgress: row.totalProgress,
    captures: row.captures,
    isWinner: row.isWinner,
    rank: idx + 1,
    points: basePts[idx] ?? 20,
  }));
}

export function applyMoveAuthoritative(
  state: GameState,
  pawnIdx: number,
  rules: GameRules
): MoveOutcome | null {
  if (state.phase !== 'MOVING' || state.status !== 'ACTIVE' || !state.dice) {
    return null;
  }
  if (!Number.isInteger(pawnIdx) || pawnIdx < 0 || pawnIdx > 3) {
    return null;
  }
  const player = getCurrentPlayer(state);
  const roll = state.dice;
  const legal = getLegalMoves(player, roll);
  const move = legal.find((m) => m.pawnIdx === pawnIdx);
  if (!move) return null;

  const captured = getCapturablePawns(state, player.color, move.to, rules);
  player.pawns[pawnIdx] = move.to;

  for (const cap of captured) {
    const opp = state.players.find((p) => p.playerId === cap.playerId);
    if (opp) {
      opp.pawns[cap.pawnIdx] = -1;
      player.captures += 1;
    }
  }

  const finishedCount = player.pawns.filter((p) => p === FINISH_PROGRESS).length;
  const won = finishedCount === 4;

  if (won) {
    state.status = 'FINISHED';
    state.phase = 'FINISHED';
    state.winnerColor = player.color;
    state.winnerId = player.playerId;
    state.rankings = computeRankings(state);
    return {
      move,
      byPlayerId: player.playerId,
      byColor: player.color,
      playerName: player.name,
      captured,
      reachedHome: move.isFinish,
      bonusTurn: false,
      won: true,
      roll,
      path: computeStepPath(move.from, move.to),
    };
  }

  const captureBonus = captured.length > 0 && rules.captureBonusTurn;
  const bonusTurn = roll === 6 || captureBonus || move.isFinish;

  if (bonusTurn) {
    if (roll !== 6) {
      state.consecutiveSixes = 0;
    }
    state.phase = 'ROLLING';
  } else {
    advanceTurn(state);
  }

  return {
    move,
    byPlayerId: player.playerId,
    byColor: player.color,
    playerName: player.name,
    captured,
    reachedHome: move.isFinish,
    bonusTurn,
    won: false,
    roll,
    path: computeStepPath(move.from, move.to),
  };
}
