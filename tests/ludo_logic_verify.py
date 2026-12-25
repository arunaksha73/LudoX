#!/usr/bin/env python3
"""Standalone verification suite mirroring engine.js rules and running 100 Monte Carlo matches."""
import random

COLORS = ["red", "green", "yellow", "blue"]
START_INDEX = {"red": 0, "green": 13, "yellow": 26, "blue": 39}
START_INDICES = {0, 13, 26, 39}
STAR_INDICES = {8, 21, 34, 47}
FINISH = 56

TRACK = [
    (6,1),(6,2),(6,3),(6,4),(6,5),
    (5,6),(4,6),(3,6),(2,6),(1,6),(0,6),
    (0,7),(0,8),
    (1,8),(2,8),(3,8),(4,8),(5,8),
    (6,9),(6,10),(6,11),(6,12),(6,13),(6,14),
    (7,14),(8,14),
    (8,13),(8,12),(8,11),(8,10),(8,9),
    (9,8),(10,8),(11,8),(12,8),(13,8),(14,8),
    (14,7),(14,6),
    (13,6),(12,6),(11,6),(10,6),(9,6),
    (8,5),(8,4),(8,3),(8,2),(8,1),(8,0),
    (7,0),(6,0),
]

HOME_STRETCH = {
    "red": [(7,1),(7,2),(7,3),(7,4),(7,5)],
    "green": [(1,7),(2,7),(3,7),(4,7),(5,7)],
    "yellow": [(7,13),(7,12),(7,11),(7,10),(7,9)],
    "blue": [(13,7),(12,7),(11,7),(10,7),(9,7)],
}

def track_idx(color, prog):
    return (START_INDEX[color] + prog) % 52 if 0 <= prog <= 50 else -1

def is_safe(tidx, safe_stars=True):
    return tidx < 0 or tidx in START_INDICES or (safe_stars and tidx in STAR_INDICES)

def make_match(colors, quick=False):
    return {
        "players": [{"color": c, "pawns": [0,-1,-1,-1] if quick else [-1,-1,-1,-1], "captures": 0} for c in colors],
        "currentIdx": 0, "turnNumber": 1, "dice": None, "sixes": 0, "status": "ACTIVE", "winner": None
    }

def legal_moves(player, roll):
    out = []
    for i, pos in enumerate(player["pawns"]):
        if pos == FINISH: continue
        if pos == -1:
            if roll == 6: out.append((i, -1, 0))
        elif pos + roll <= FINISH:
            out.append((i, pos, pos + roll))
    return out

def capturable(state, mover_color, dest_prog, safe_stars=True):
    if not (0 <= dest_prog <= 50): return []
    ti = track_idx(mover_color, dest_prog)
    if is_safe(ti, safe_stars): return []
    opp_map = {}
    for p in state["players"]:
        if p["color"] == mover_color: continue
        for idx, pos in enumerate(p["pawns"]):
            if 0 <= pos <= 50 and track_idx(p["color"], pos) == ti:
                opp_map.setdefault(p["color"], []).append((p, idx))
    return [lst[0] for lst in opp_map.values() if len(lst) == 1]

def step_roll(state, roll, penalty_on=True):
    state["dice"] = roll
    if roll == 6:
        state["sixes"] += 1
        if penalty_on and state["sixes"] >= 3:
            state["currentIdx"] = (state["currentIdx"] + 1) % len(state["players"])
            state["turnNumber"] += 1
            state["sixes"] = 0
            return "FORFEIT"
    moves = legal_moves(state["players"][state["currentIdx"]], roll)
    if not moves:
        state["currentIdx"] = (state["currentIdx"] + 1) % len(state["players"])
        state["turnNumber"] += 1
        state["sixes"] = 0
        return "NOMOVE"
    return moves

def step_move(state, pawn_idx, safe_stars=True, cap_bonus=True):
    p = state["players"][state["currentIdx"]]
    roll = state["dice"]
    mv = [m for m in legal_moves(p, roll) if m[0] == pawn_idx][0]
    caps = capturable(state, p["color"], mv[2], safe_stars)
    p["pawns"][pawn_idx] = mv[2]
    for opp, oidx in caps:
        opp["pawns"][oidx] = -1
        p["captures"] += 1
    if all(x == FINISH for x in p["pawns"]):
        state["status"] = "FINISHED"
        state["winner"] = p["color"]
        return "WIN"
    bonus = (roll == 6) or (len(caps) > 0 and cap_bonus) or (mv[2] == FINISH)
    if bonus:
        if roll != 6: state["sixes"] = 0
    else:
        state["currentIdx"] = (state["currentIdx"] + 1) % len(state["players"])
        state["turnNumber"] += 1
        state["sixes"] = 0
    return "BONUS" if bonus else "NEXT"

def run_tests():
    # 1. Board geometry & 225-cell partition
    assert len(TRACK) == 52 and len(set(TRACK)) == 52
    all_home = {c for v in HOME_STRETCH.values() for c in v}
    assert len(all_home) == 20 and all_home.isdisjoint(TRACK)
    for r in range(15):
        for c in range(15):
            in_yard = (r < 6 and c < 6) or (r < 6 and c >= 9) or (r >= 9 and c < 6) or (r >= 9 and c >= 9)
            in_center = (6 <= r < 9 and 6 <= c < 9)
            assert sum([in_yard, in_center, (r, c) in TRACK, (r, c) in all_home]) == 1
    for c in COLORS:
        entry = TRACK[(START_INDEX[c] + 50) % 52]
        fh = HOME_STRETCH[c][0]
        assert abs(entry[0]-fh[0]) + abs(entry[1]-fh[1]) == 1

    # 2. Yard exit only on 6
    s = make_match(["red", "yellow"])
    assert step_roll(s, 5) == "NOMOVE"
    s = make_match(["red", "yellow"])
    moves = step_roll(s, 6)
    assert len(moves) == 4 and moves[0] == (0, -1, 0)
    assert step_move(s, 0) == "BONUS"

    # 3. Triple-6 forfeit ON vs OFF
    s = make_match(["red", "yellow"])
    step_roll(s, 6, penalty_on=True); step_move(s, 0)
    step_roll(s, 6, penalty_on=True); step_move(s, 1)
    assert step_roll(s, 6, penalty_on=True) == "FORFEIT"
    assert s["currentIdx"] == 1 and s["sixes"] == 0

    s2 = make_match(["red", "yellow"])
    step_roll(s2, 6, penalty_on=False); step_move(s2, 0)
    step_roll(s2, 6, penalty_on=False); step_move(s2, 1)
    assert isinstance(step_roll(s2, 6, penalty_on=False), list)

    # 4. Safe Star protection ON vs OFF
    s = make_match(["red", "blue"])
    s["players"][1]["pawns"][0] = 21  # track (39+21)%52 = 8 (Safe Star)
    s["players"][0]["pawns"][0] = 5   # +3 -> track 8
    step_roll(s, 3); step_move(s, 0, safe_stars=True)
    assert s["players"][1]["pawns"][0] == 21

    s = make_match(["red", "blue"])
    s["players"][1]["pawns"][0] = 21
    s["players"][0]["pawns"][0] = 5
    step_roll(s, 3); res = step_move(s, 0, safe_stars=False)
    assert s["players"][1]["pawns"][0] == -1 and res == "BONUS"

    # 5. Defensive 2-pawn same-color blockade prevents capture
    s = make_match(["red", "green"])
    s["players"][1]["pawns"] = [2, 2, -1, -1]   # track 15
    s["players"][0]["pawns"] = [12, -1, -1, -1] # +3 -> track 15
    step_roll(s, 3); res = step_move(s, 0)
    assert s["players"][1]["pawns"][:2] == [2, 2] and res == "NEXT"

    # 6. Exact finish & overshoot blocked
    s = make_match(["red", "green"])
    s["players"][0]["pawns"] = [54, 56, 56, 56]
    assert step_roll(s, 3) == "NOMOVE"
    s = make_match(["red", "green"])
    s["players"][0]["pawns"] = [54, 56, 56, 56]
    step_roll(s, 2); assert step_move(s, 0) == "WIN" and s["winner"] == "red"

    # 7. Quick Table starts 1 pawn out per player
    sq = make_match(COLORS, quick=True)
    assert all(p["pawns"] == [0, -1, -1, -1] for p in sq["players"])

    # 8. Capture bonus toggle OFF ends turn
    sc = make_match(["red", "green"])
    sc["players"][1]["pawns"][0] = 2  # track 15
    sc["players"][0]["pawns"][0] = 12 # +3 -> track 15
    step_roll(sc, 3); res = step_move(sc, 0, safe_stars=True, cap_bonus=False)
    assert sc["players"][1]["pawns"][0] == -1 and res == "NEXT" and sc["currentIdx"] == 1

    # 9. Monte Carlo: 100 full random matches (2P, 3P, 4P, Quick & Classic)
    rng = random.Random(2026)
    max_turns = 0
    total_caps = 0
    for i in range(100):
        n = [2, 3, 4][i % 3]
        st = make_match(COLORS[:n], quick=(i % 4 == 0))
        steps = 0
        while st["status"] == "ACTIVE" and steps < 5000:
            res = step_roll(st, rng.randint(1, 6), penalty_on=(i % 2 == 0))
            if isinstance(res, list):
                pick = rng.choice(res)[0]
                step_move(st, pick, safe_stars=True, cap_bonus=True)
            steps += 1
        assert st["status"] == "FINISHED", f"Match {i} did not finish!"
        max_turns = max(max_turns, st["turnNumber"])
        total_caps += sum(p["captures"] for p in st["players"])

    print(f"ALL UNIT TESTS + 100 MONTE CARLO MATCHES PASSED! Max turns: {max_turns}, Total captures: {total_caps}")

if __name__ == "__main__":
    run_tests()
