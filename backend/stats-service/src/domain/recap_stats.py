"""One global and one local population, both computed from the original entries."""

import math
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from typing import Any

Row = dict[str, Any]

# Fields of each export record after its kind; ``seq`` (the record's position) keeps first-seen tie breaks.
FIELDS = {
    "placement": ("wid", "pid", "nick", "tid", "place"),
    "game": ("wid", "eid", "tid", "mix", "played", "arena", "sides", "image"),
    "log": ("wid", "pid", "nick", "tid", "mid", "played", "arena", "stats", "times", "image", "result"),
    "mvp": ("wid", "pid"),
    "final": ("wid", "eid", "tid", "tournament", "played", "sides", "stage_order", "round_no"),
}


def _float(value: Any) -> float | None:
    return None if value is None else float(value)


def record(kind: str, seq: int, values: list[Any]) -> Row:
    """One export record as a row; numbers that the formulas divide or compare as decimals become floats."""
    row = {"seq": seq, **dict(zip(FIELDS[kind], values, strict=True))}
    if kind == "game":
        row["sides"] = [
            (float(score), [_float(x) for x in first], [(pid, nick) for pid, nick in roster])
            for score, first, roster in row["sides"]
        ]
    elif kind == "log":
        row["stats"] = {key: float(value) for key, value in row["stats"].items()}
        row["times"] = [(hero, lane, float(seconds), image) for hero, lane, seconds, image in row["times"]]
    elif kind == "final":
        row["sides"] = [(name, _float(score)) for name, score in row["sides"]]
    return row


def scopes(row: Row) -> tuple[int, int]:
    """The all-communities scope (0) and the record's own community."""
    return 0, row["wid"]


def label(name: str, pid: int) -> str:
    return name or f"Игрок {pid}"


def valid_games(games: Iterable[Row]) -> Iterator[tuple[Row, list[tuple[float, list[float | None], list]]]]:
    """A missing or empty roster never turns a confirmed encounter into a played series."""
    for game in games:
        teams = [side for side in game["sides"] if side[2]]
        if len(teams) == 2:
            yield game, teams


def _sides(games: list[Row]) -> list[Row]:
    """One row per scope, player and side of every valid game."""
    out = []
    for game, teams in valid_games(games):
        for side in (0, 1):
            us, them = teams[side], teams[1 - side]
            first_map = [x for x in us[1] if x is not None]
            opposing_first = [x for x in them[1] if x is not None]
            won = us[0] > them[0]
            facts = {
                "seq": game["seq"],
                "eid": game["eid"],
                "tid": game["tid"],
                "mix": game["mix"],
                "played": game["played"],
                "arena": game["arena"],
                "image": game["image"],
                "allies": us[2],
                "rivals": them[2],
                "won": won,
                "drawn": us[0] == them[0],
                "sweep": us[0] >= 2 and them[0] == 0,
                "comeback": won and bool(first_map) and bool(opposing_first) and max(first_map) < max(opposing_first),
            }
            for sid in scopes(game):
                for pid, nick in us[2]:
                    out.append({**facts, "sid": sid, "pid": pid, "nick": nick})
    return out


def _runs(games: list[Row]) -> None:
    """``gap`` counts the losses up to each game (ties in time and encounter included), ``run`` the wins after it."""
    partitions: dict[tuple, list[Row]] = defaultdict(list)
    days: dict[tuple, set] = defaultdict(set)
    for row in games:
        partitions[row["sid"], row["pid"], row["mix"], row["tid"]].append(row)
        if row["mix"] is not None:
            days[row["sid"], row["pid"], row["played"][:10]].add(row["mix"])
    for rows in partitions.values():
        rows.sort(key=lambda r: (r["played"], r["eid"]))
        losses, i = 0, 0
        while i < len(rows):
            j = i
            while j < len(rows) and (rows[j]["played"], rows[j]["eid"]) == (rows[i]["played"], rows[i]["eid"]):
                losses += not rows[j]["won"]
                j += 1
            for row in rows[i:j]:
                row["gap"] = losses
            i = j
        wins = Counter(row["gap"] for row in rows if row["won"])
        for row in rows:
            row["run"] = wins[row["gap"]]
    for row in games:
        row["in_day"] = len(days[row["sid"], row["pid"], row["played"][:10]])


def _appearances(rows: list[Row]) -> Row:
    tournament = [r for r in rows if r["mix"] is None]
    mix = [r for r in rows if r["mix"] is not None]
    return {
        "mixes": len({r["mix"] for r in mix}),
        "mix_day": max(r["in_day"] for r in rows),
        "months": len({r["played"][:7] for r in rows}),
        "days": len({r["played"][:10] for r in rows}),
        "streak": max((r["run"] for r in tournament), default=0),
        "mix_streak": max((r["run"] for r in mix), default=0),
        "series": len(tournament),
        "rounds": len(mix),
        "wins": sum(r["won"] for r in tournament),
        "draws": sum(r["drawn"] for r in tournament),
        "mix_wins": sum(r["won"] for r in mix),
        "mix_draws": sum(r["drawn"] for r in mix),
        "sweeps": sum(r["sweep"] for r in tournament),
        "comebacks": sum(r["comeback"] for r in tournament),
    }


def _social(rows: list[Row]) -> Row:
    pairs: dict[int, Row] = {}
    for row in rows:
        for same_side, peers in ((False, row["rivals"]), (True, row["allies"])):
            for uid, nick in peers:
                if uid == row["pid"]:
                    continue
                pair = pairs.setdefault(
                    uid,
                    {
                        "seq": row["seq"],
                        "label": label(nick, uid),
                        "together": 0,
                        "against": 0,
                        "ally_wins": 0,
                        "rival_wins": 0,
                    },
                )
                if row["seq"] < pair["seq"]:
                    pair["seq"], pair["label"] = row["seq"], label(nick, uid)
                pair["together" if same_side else "against"] += 1
                pair["ally_wins" if same_side else "rival_wins"] += row["won"]
    if not pairs:
        return {
            "teammates": 0,
            "opponents": 0,
            "crossed": 0,
            "partner": (0, "", 0, 0),
            "rival": ("", 0, 0),
            "both": ("", 0, 0),
            "duo_name": "",
        }
    items = pairs.items()
    uid, p = max(items, key=lambda x: (x[1]["together"], x[1]["ally_wins"], -x[0]))
    _, r = max(items, key=lambda x: (x[1]["against"], x[1]["rival_wins"], -x[0]))
    crossed = [x for x in items if x[1]["together"] and x[1]["against"]]
    both = max(crossed, key=lambda x: (min(x[1]["together"], x[1]["against"]), -x[0]), default=None)
    return {
        "teammates": sum(p["together"] > 0 for p in pairs.values()),
        "opponents": sum(p["against"] > 0 for p in pairs.values()),
        "crossed": len(crossed),
        "partner": (uid, p["label"], p["together"], p["ally_wins"]),
        "rival": (r["label"], r["against"], r["rival_wins"]),
        "both": (both[1]["label"], both[1]["together"], both[1]["against"]) if both else ("", 0, 0),
        "duo_name": max(items, key=lambda x: (x[1]["together"], -x[0]))[1]["label"],
    }


def _combat(logs: list[Row]) -> Row:
    values: dict[str, list[float]] = defaultdict(list)
    for log in logs:
        for key, value in log["stats"].items():
            values[key].append(value)
    return {
        "maps": len(logs),
        "feed": sum("first_picks" in log["stats"] for log in logs),
        # Exact sums: a year of decimals must not round differently with the order of the maps.
        "totals": {key: math.fsum(v) for key, v in values.items()},
        "peaks": {key: max(v) for key, v in values.items()},
    }


def _roles(logs: list[Row]) -> Row:
    heroes: dict[str, Row] = {}
    for log in logs:
        for idx, (hero, lane, seconds, image) in enumerate(log["times"], 1):
            ms = int(round(seconds * 1000))
            if ms <= 0:
                continue
            h = heroes.setdefault(
                hero,
                {
                    "art": "",
                    "art_seq": -1,
                    "seen": (log["seq"], idx),
                    "duration": 0,
                    "tank": 0,
                    "support": 0,
                    "damage": 0,
                },
            )
            if image and log["seq"] > h["art_seq"]:
                h["art"], h["art_seq"] = image, log["seq"]
            h["seen"] = min(h["seen"], (log["seq"], idx))
            h["duration"] += ms
            if lane in ("tank", "support", "damage"):
                h[lane] += ms
    ordered = sorted(heroes.items(), key=lambda x: (-x[1]["duration"], x[1]["seen"]))
    return {
        "total_ms": sum(h["duration"] for h in heroes.values()),
        "main_ms": max((h["duration"] for h in heroes.values()), default=0),
        **{f"{lane}_ms": sum(h[lane] for h in heroes.values()) for lane in ("tank", "support", "damage")},
        "heroes": [(hero, h["duration"] / 1000, h["art"]) for hero, h in ordered],
    }


def _arenas(entries: list[tuple[str, int, str | None, int | None]]) -> Row:
    counts: dict[str, Row] = {}
    for arena, seq, image, result in entries:
        a = counts.setdefault(arena, {"n": 0, "seen": seq, "art": "", "art_seq": -1, "played": 0, "victories": 0})
        a["n"] += 1
        a["seen"] = min(a["seen"], seq)
        if image and seq > a["art_seq"]:
            a["art"], a["art_seq"] = image, seq
        if result is not None:
            a["played"] += 1
            a["victories"] += result > 0
    ordered = sorted(counts.items(), key=lambda x: (-x[1]["n"], x[1]["seen"]))
    leaders = sorted(
        (
            (arena, a["victories"], a["played"])
            for arena, a in counts.items()
            if a["played"] >= 3 and 2 * a["victories"] > a["played"]
        ),
        key=lambda x: (x[1] / x[2], x[1]),
        reverse=True,
    )
    tied = len(leaders) > 1 and leaders[0][1:] == leaders[1][1:]
    return {
        "arenas": [(arena, a["n"], a["art"]) for arena, a in ordered],
        "best_arena": leaders[0] if leaders and not tied else ("", 0, 0),
    }


def _role(total: int, tank: int, support: int, damage: int) -> str:
    if total == 0:
        return "none"
    for role, ms in (("tank", tank), ("support", support), ("damage", damage)):
        if 5 * ms > 3 * total:
            return role
    return "flex"


def players(rows: dict[str, list[Row]]) -> list[Row]:
    """Every player of every scope with the stats map ``s`` the award predicates read (a missing key reads 0)."""
    games = _sides(rows["game"])
    _runs(games)
    logs = [{**log, "sid": sid} for log in rows["log"] for sid in scopes(log)]
    placements = [{**p, "sid": sid} for p in rows["placement"] for sid in scopes(p)]

    names: dict[tuple, tuple[int, str]] = {}
    tournaments: dict[tuple, set] = defaultdict(set)
    for row in (*placements, *games, *logs):
        key = row["sid"], row["pid"]
        if key not in names or row["seq"] < names[key][0]:
            names[key] = row["seq"], label(row["nick"], row["pid"])
        if row["tid"] is not None:
            tournaments[key].add(row["tid"])

    by_player: dict[str, dict[tuple, list[Row]]] = {
        "placement": defaultdict(list),
        "game": defaultdict(list),
        "log": defaultdict(list),
    }
    for kind, items in (("placement", placements), ("game", games), ("log", logs)):
        for row in items:
            by_player[kind][row["sid"], row["pid"]].append(row)
    mvps = Counter((sid, m["pid"]) for m in rows["mvp"] for sid in scopes(m))
    with_logs = set(by_player["log"])

    people = []
    for key in sorted(names):
        sid, pid = key
        places = [p["place"] for p in by_player["placement"].get(key, [])]
        played = by_player["game"].get(key, [])
        logged = by_player["log"].get(key, [])
        appearances = (
            _appearances(played)
            if played
            else dict.fromkeys(
                (
                    "mixes",
                    "mix_day",
                    "months",
                    "days",
                    "streak",
                    "mix_streak",
                    "series",
                    "rounds",
                    "wins",
                    "draws",
                    "mix_wins",
                    "mix_draws",
                    "sweeps",
                    "comebacks",
                ),
                0,
            )
        )
        social = _social(played)
        combat = _combat(logged)
        roles = _roles(logged)
        arena_entries = [(log["arena"], log["seq"], log["image"], log["result"]) for log in logged]
        if key not in with_logs:
            arena_entries += [
                (g["arena"], g["seq"], g["image"], None) for g in played if g["mix"] is not None and g["arena"]
            ]
        arenas = _arenas(arena_entries)
        a, totals, peaks = appearances, combat["totals"], combat["peaks"]
        total_ms = roles["total_ms"]
        deaths = totals.get("deaths", 0.0)
        counts = {
            "tournaments": len(tournaments[key]),
            "top5": sum(p is not None and 1 <= p <= 5 for p in places),
            "podiums": sum(p is not None and 1 <= p <= 3 for p in places),
            "gold": places.count(1),
            "silver": places.count(2),
            "bronze": places.count(3),
            "mvp": mvps[key],
            "series": a["series"],
            "wins": a["wins"],
            "draws": a["draws"],
            "losses": a["series"] - a["wins"] - a["draws"],
            "sweeps": a["sweeps"],
            "comebacks": a["comebacks"],
            "streak": a["streak"],
            "mix_streak": a["mix_streak"],
            "months": a["months"],
            "days": a["days"],
            "mix_day": a["mix_day"],
            "mixes": a["mixes"],
            "rounds": a["rounds"],
            "mix_wins": a["mix_wins"],
            "mix_draws": a["mix_draws"],
            "teammates": social["teammates"],
            "opponents": social["opponents"],
            "both": social["crossed"],
            "duo": social["partner"][2],
            "rival": social["rival"][1] if social["rival"][1] >= 3 else 0,
            "arenas": len(arenas["arenas"]),
            "heroes": len(roles["heroes"]),
            "maps": combat["maps"],
            "feed": combat["feed"],
        }
        s = {**totals, **{k: float(v) for k, v in counts.items()}}
        s.update(
            seconds=totals.get("hero_time_played", 0.0),
            best_multikill=peaks.get("multikill_best", 0.0),
            best_eliminations=peaks.get("eliminations", 0.0),
            best_final_blows=peaks.get("final_blows", 0.0),
            best_hero_damage_dealt=peaks.get("hero_damage_dealt", 0.0),
            best_damage_blocked=peaks.get("damage_blocked", 0.0),
            best_healing_dealt=peaks.get("healing_dealt", 0.0),
            main_seconds=roles["main_ms"] / 1000,
            main_pct=100 * roles["main_ms"] / max(1, total_ms),
            tank_pct=100 * roles["tank_ms"] / max(1, total_ms),
            support_pct=100 * roles["support_ms"] / max(1, total_ms),
            damage_pct=100 * roles["damage_ms"] / max(1, total_ms),
            win_pct=a["wins"] * 100 / max(1, a["series"]),
            mix_win_pct=a["mix_wins"] * 100 / max(1, a["rounds"]),
            kd=totals.get("eliminations", 0.0) / deaths if deaths else 0.0,
        )
        partner, rival = social["partner"], social["rival"]
        people.append(
            {
                "sid": sid,
                "pid": pid,
                "nickname": names[key][1],
                "role": _role(total_ms, roles["tank_ms"], roles["support_ms"], roles["damage_ms"]),
                "s": s,
                "heroes": roles["heroes"],
                "arenas": arenas["arenas"],
                "best_arena": arenas["best_arena"],
                "partner": partner if partner[2] else (0, "", 0, 0),
                "rival": rival if rival[1] >= 3 else ("", 0, 0),
                "both": social["both"],
                "duo_name": social["duo_name"],
            }
        )
    return people
