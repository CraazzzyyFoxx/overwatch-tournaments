"""Public records of a whole scope. Do not infer them from players' selected cards."""

import math
from collections import Counter, defaultdict
from collections.abc import Iterable

from .recap_facts import fmt
from .recap_stats import Row, scopes, valid_games

_RECORDS = (
    "Устранения за карту",
    "Добивания за карту",
    "Урон героям за карту",
    "Заблокированный урон за карту",
    "Лечение за карту",
    "Лучший мультикилл",
    "Победная серия на турнире",
)

_COMBAT = ("hero_damage_dealt", "healing_dealt", "damage_blocked", "eliminations", "deaths", "ultimates_used")
_BESTS = (
    "best_eliminations",
    "best_final_blows",
    "best_hero_damage_dealt",
    "best_damage_blocked",
    "best_healing_dealt",
    "best_multikill",
    "streak",
)
_NO_DECIDER = (0, "", None, None, None, None)


def _standings(people: list[Row]) -> dict[int, list[tuple]]:
    """Record holders per category: ties share the record; a category needs a big enough field."""
    entries: dict[tuple[int, int], list[tuple[float, str, int]]] = defaultdict(list)
    for p in people:
        for idx, key in enumerate(_BESTS, 1):
            amount = p["s"].get(key, 0.0)
            if amount > 0:
                entries[p["sid"], idx].append((amount, p["nickname"], p["pid"]))
    standings: dict[int, list[tuple]] = defaultdict(list)
    for (sid, idx), rows in sorted(entries.items()):
        peak, pool = max(r[0] for r in rows), len(rows)
        if (peak >= 3) if idx == 7 else (pool >= 5 and peak >= (3 if idx == 6 else 1)):
            holders = sorted(
                ((name, pid) for amount, name, pid in rows if amount == peak), key=lambda x: (x[0].lower(), x[1])
            )
            standings[sid].append((idx, peak, [name for name, _ in holders]))
    return standings


def _deciders(finals: list[Row]) -> dict[int, tuple]:
    """Per scope, the closest and highest-scoring decided tournament final.

    The last card is ranked before its result is checked: an unconfirmed final never promotes a semifinal.
    """
    last: dict[int, Row] = {}
    for f in finals:
        key = (f["stage_order"], f["round_no"], f["eid"])
        if f["tid"] not in last or key > (
            last[f["tid"]]["stage_order"],
            last[f["tid"]]["round_no"],
            last[f["tid"]]["eid"],
        ):
            last[f["tid"]] = f
    best: dict[int, tuple[tuple, tuple]] = {}
    for f in last.values():
        sides = f["sides"]
        if len(sides) != 2 or sides[0][1] is None or sides[1][1] is None or sides[0][1] == sides[1][1]:
            continue
        us, them = sides[0][1], sides[1][1]
        rank = (-abs(us - them), us + them, f["played"] or "", f["eid"])
        decider = (f["eid"], f["tournament"], sides[0][0], sides[1][0], us, them)
        for sid in scopes(f):
            if sid not in best or rank > best[sid][0]:
                best[sid] = rank, decider
    return {sid: decider for sid, (_, decider) in best.items()}


def summaries(
    rows: dict[str, list[Row]], people: list[Row], spaces: list[Row], rare: dict[int, Iterable[tuple]]
) -> list[Row]:
    """One row per scope that has players, a decided final or an MVP, the all-communities scope first."""
    tournaments: dict[int, set] = defaultdict(set)
    mixes: dict[int, set] = defaultdict(set)
    series: dict[int, set] = defaultdict(set)
    rounds: dict[int, set] = defaultdict(set)
    for game, _ in valid_games(rows["game"]):
        for sid in scopes(game):
            if game["tid"] is not None:
                tournaments[sid].add(game["tid"])
            if game["mix"] is None:
                series[sid].add(game["eid"])
            else:
                mixes[sid].add(game["mix"])
                rounds[sid].add(game["eid"])
    for row in (*rows["placement"], *rows["log"]):
        for sid in scopes(row):
            if row["tid"] is not None:
                tournaments[sid].add(row["tid"])
    population = Counter(p["sid"] for p in people)
    mvp = Counter(sid for m in rows["mvp"] for sid in scopes(m))
    combat: dict[int, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
    hero_ms: dict[int, dict[str, float]] = defaultdict(dict)
    hero_art: dict[int, dict[str, str]] = defaultdict(dict)
    for p in people:
        for key in _COMBAT:
            if key in p["s"]:
                combat[p["sid"]][key].append(p["s"][key])
        for hero, seconds, image in p["heroes"]:
            ms = hero_ms[p["sid"]]
            ms[hero] = ms.get(hero, 0.0) + round(seconds * 1000)
            hero_art[p["sid"]][hero] = max(hero_art[p["sid"]].get(hero, ""), image)
    arena_maps: dict[tuple[int, str], set] = defaultdict(set)
    arena_art: dict[tuple[int, str], str] = {}
    for log in rows["log"]:
        for sid in scopes(log):
            arena_maps[sid, log["arena"]].add(log["mid"])
            arena_art[sid, log["arena"]] = max(arena_art.get((sid, log["arena"]), ""), log["image"] or "")
    most_seen: dict[int, list[tuple]] = defaultdict(list)
    for (sid, arena), maps in arena_maps.items():
        most_seen[sid].append((len(maps), arena, arena_art[sid, arena]))
    standings = _standings(people)
    deciders = _deciders(rows["final"])

    out = []
    for space in sorted(spaces, key=lambda x: (x["sid"] != 0, x["sort_key"], x["sid"])):
        sid = space["sid"]
        decider = deciders.get(sid, _NO_DECIDER)
        if not (sid == 0 or population[sid] > 0 or decider[0] != 0 or mvp[sid]):
            continue
        played = sorted(((ms, hero, hero_art[sid][hero]) for hero, ms in hero_ms[sid].items()), reverse=True)
        seen = sorted(most_seen[sid], reverse=True)
        top_hero, next_hero = (played + [(0.0, "", "")] * 2)[:2]
        top_arena, next_arena = (seen + [(0, "", "")] * 2)[:2]
        out.append(
            {
                "sid": sid,
                "name": space["name"],
                "players": population[sid],
                "tournaments": len(tournaments[sid]),
                "mixes": len(mixes[sid]),
                "maps": sum(x[0] for x in seen),
                "series": len(series[sid]),
                "rounds": len(rounds[sid]),
                "mvp": mvp[sid],
                "totals": {key: math.fsum(values) for key, values in combat[sid].items()},
                "standings": standings[sid],
                "decider": decider,
                "rare_awards": sorted(set(rare.get(sid, ())))[:5],
                "most_played": played,
                "most_seen": seen,
                "seconds": sum(x[0] for x in played) / 1000,
                "hero": ("", 0.0, "")
                if top_hero[0] == next_hero[0]
                else (top_hero[1], top_hero[0] / 1000, top_hero[2]),
                "arena": ("", 0, "") if top_arena[0] == next_arena[0] else (top_arena[1], top_arena[0], top_arena[2]),
            }
        )
    return out


def leader(item: list, unit: str) -> dict:
    name, amount, image = item
    return {"name": name, unit: amount, **({"image": image} if image else {})}


def _score(value: float) -> str:
    return str(int(value)) if value.is_integer() else f"{value:g}"


def community(row: dict) -> dict:
    eid, name, home, away, us, them = row["decider"]
    return {
        "players": row["players"],
        "tournaments": row["tournaments"],
        "mixes": row["mixes"],
        "maps": row["maps"],
        "series": row["series"],
        "rounds": row["rounds"],
        "mvp": row["mvp"],
        "seconds": round(row["seconds"]),
        "heroes": len(row["most_played"]),
        "combat": {key: round(value) for key, value in row["totals"].items()},
        "hero": leader(row["hero"], "seconds") if row["hero"][0] else None,
        "arena": leader(row["arena"], "count") if row["arena"][0] else None,
        "topHeroes": [leader([hero, ms / 1000, image], "seconds") for ms, hero, image in row["most_played"]],
        "topArenas": [leader([arena, count, image], "count") for count, arena, image in row["most_seen"]],
        "records": [
            {
                "name": _RECORDS[idx - 1],
                "player": ", ".join(names) if len(names) <= 3 else f"{len(names)} игроков",
                "value": fmt(peak),
            }
            for idx, peak, names in row["standings"]
        ],
        "final": {"id": str(eid), "name": name, "score": f"{_score(us)}:{_score(them)}", "home": home, "away": away}
        if eid
        else None,
        "rare": [{"name": title, "recipients": count, "rarity": label} for count, title, label in row["rare_awards"]],
    }
