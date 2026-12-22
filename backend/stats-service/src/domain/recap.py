"""Assemble localized year-in-review cards from the year's export records."""

from collections import Counter, defaultdict
from collections.abc import Iterable

from .recap_awards import RULES
from .recap_community import community, leader, summaries
from .recap_facts import best_match, comparison, facts, highlight, peers
from .recap_stats import FIELDS, Row, players, record

_PUBLIC_STATS = (
    "tournaments",
    "podiums",
    "gold",
    "silver",
    "bronze",
    "series",
    "wins",
    "draws",
    "losses",
    "mixes",
    "rounds",
    "mix_wins",
    "mix_draws",
    "maps",
    "seconds",
    "teammates",
    "opponents",
    "heroes",
    "mvp",
    "hero_damage_dealt",
    "final_blows",
    "eliminations",
    "healing_dealt",
    "damage_blocked",
    "defensive_assists",
    "deaths",
    "assists",
    "solo_kills",
    "objective_kills",
    "ultimates_used",
    "multikills",
    "first_picks",
    "best_eliminations",
    "best_final_blows",
    "best_hero_damage_dealt",
    "best_damage_blocked",
    "best_healing_dealt",
    "best_multikill",
    "top5",
    "streak",
    "mix_streak",
    "sweeps",
    "comebacks",
    "days",
    "months",
    "mix_day",
)
# Composite achievements consume the same evidence as their component awards.
_EVIDENCE = {
    "gold_and_mvp": ["gold", "mvp"],
    "comeback_and_sweep": ["comebacks", "sweeps"],
    "medal_set": ["gold", "podium", "top5"],
    "medic_with_teeth": ["healing", "hero_damage"],
    "podium_3": ["gold", "top5"],
    "unbeaten": ["winrate"],
}
_EVIDENCE_KEYS = [[rule.group, *_EVIDENCE.get(rule.key, [])] for rule in RULES]
_ENTRY = ("participation", "newcomer")


def _rarity(recipients: int, population: int) -> str:
    for share, name in ((1, "Мифическая"), (5, "Легендарная"), (15, "Эпическая"), (35, "Редкая")):
        if recipients * 100 <= share * population:
            return name
    return "Обычная"


def _stories(people: list[Row], logs: list[Row]) -> list[Row]:
    """Per player: the title, up to five awards whose evidence does not repeat, and the highlights.

    Recipient counts include every qualifier, not just those who have a spare display slot.
    """
    population = Counter(p["sid"] for p in people)
    passed = {}
    for p in people:
        s = defaultdict(float, p["s"])
        passed[p["sid"], p["pid"]] = [idx for idx, rule in enumerate(RULES, 1) if rule.predicate(s)]
    recipients = Counter((sid, idx) for (sid, _), indexes in passed.items() for idx in indexes)
    evidence = peers(people, logs)

    stories = []
    for p in people:
        sid, pid = p["sid"], p["pid"]
        ordered = []
        rare = []
        for idx in passed[sid, pid]:
            rule, count = RULES[idx - 1], recipients[sid, idx]
            rarity = _rarity(count, population[sid])
            ordered.append(
                (
                    rule.group == "participation",
                    rule.group == "newcomer",
                    count,
                    idx,
                    bool(rule.title),
                    _EVIDENCE_KEYS[idx - 1],
                    rarity,
                )
            )
            if population[sid] >= 20 and count * 100 <= 15 * population[sid] and rule.group not in _ENTRY:
                rare.append((count, rule.name, rarity))
        if not ordered:
            continue
        ordered.sort(key=lambda x: x[:4])
        # Participation always qualifies and carries a title.
        winner = next(x for x in ordered if x[4])
        used, awards = [*winner[5], "participation"], []
        for x in ordered:
            if len(awards) >= 5 or set(used) & set(x[5]):
                continue
            used += x[5]
            awards.append((x[3], x[2], x[6]))
        compared, best, ranked = evidence.get((sid, pid), (("", 0.0, 0.0, 0), ("", 0, "", 0.0, 0.0, 0.0), []))
        stories.append(
            {
                **p,
                "winner_idx": winner[3],
                "awards": awards,
                "facts": facts(p, used, ranked),
                "best_match": best,
                "comparison": compared,
                "rare": rare,
            }
        )
    stories.sort(key=lambda x: (x["sid"], x["nickname"].lower(), x["pid"]))
    return stories


def _player(row: dict) -> dict:
    stats, role = row["s"], row["role"]
    winner = RULES[row["winner_idx"] - 1]
    uid, ally, games, wins = row["partner"]
    rival, meetings, victories = row["rival"]
    arena, won, played = row["best_arena"]
    return {
        "id": str(row["pid"]),
        "name": row["nickname"],
        "role": role,
        "title": {"name": winner.title, "detail": (winner.title_line or winner.describe)(stats)},
        "awards": [
            {
                "name": RULES[idx - 1].name,
                "detail": RULES[idx - 1].describe(stats),
                "recipients": count,
                "rarity": rarity,
            }
            for idx, count, rarity in row["awards"]
        ],
        "facts": [highlight(item, role) for item in row["facts"]],
        "partner": {"id": str(uid), "name": ally, "count": games, "wins": wins} if uid else None,
        "rival": {"name": rival, "count": meetings, "wins": victories} if meetings else None,
        "bestMatch": best_match(row["best_match"], role),
        "bestArena": {"name": arena, "wins": won, "played": played} if played else None,
        "comparison": comparison(row["comparison"], role),
        "heroes": [leader(item, "seconds") for item in row["heroes"]],
        "arenas": [leader(item, "count") for item in row["arenas"]],
        "stats": {key: round(stats.get(key, 0)) for key in _PUBLIC_STATS},
    }


def build_recap(year: int, as_of: str, names: dict[int, str], records: Iterable[list]) -> dict:
    rows: dict[str, list[Row]] = {kind: [] for kind in FIELDS}
    for seq, item in enumerate(records):
        kind, wid = item[:2]
        if wid not in names:
            raise ValueError("Player records outside the public workspace list")
        if kind not in rows:
            raise ValueError(f"Unexpected recap record: {kind}")
        rows[kind].append(record(kind, seq, item[1:]))

    people = players(rows)
    stories = _stories(people, rows["log"])
    spaces = [{"sid": 0, "name": "Все сообщества", "sort_key": ""}]
    spaces.extend({"sid": wid, "name": name, "sort_key": name.casefold()} for wid, name in names.items())
    rare: dict[int, list[tuple]] = defaultdict(list)
    for story in stories:
        rare[story["sid"]] += story["rare"]
    scopes: dict[int, dict] = {
        r["sid"]: {"id": str(r["sid"] or "all"), "name": r["name"], "community": community(r), "players": []}
        for r in summaries(rows, people, spaces, rare)
    }
    for row in stories:
        scopes[row["sid"]]["players"].append(_player(row))
    return {"year": year, "asOf": as_of, "scopes": list(scopes.values())}
