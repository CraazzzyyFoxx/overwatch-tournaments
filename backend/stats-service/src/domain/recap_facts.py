"""Per-role peer windows and story evidence. Only the localized copy is rendered here."""

import math
from collections import defaultdict
from statistics import median
from typing import Any

from .recap_awards import _pl
from .recap_stats import Row, scopes

_LABEL = {
    "damage_blocked": "Заблокированный урон",
    "objective_kills": "Убийства у цели",
    "hero_damage_dealt": "Урон героям",
    "healing_dealt": "Лечение",
    "defensive_assists": "Защитные ассисты",
    "assists": "Ассисты",
    "final_blows": "Добивания",
    "solo_kills": "Соло-убийства",
    "eliminations": "Устранения",
}
_ROLE = {"tank": "танки", "support": "поддержка", "damage": "урон", "flex": "флекс"}
# How a per-map amount reads in a sentence: countable metrics decline, the rest take a genitive phrase.
_AMOUNT: dict[str, tuple[str, str, str] | str] = {
    "damage_blocked": "заблокированного урона",
    "hero_damage_dealt": "урона по героям",
    "healing_dealt": "лечения",
    "objective_kills": ("убийство у цели", "убийства у цели", "убийств у цели"),
    "defensive_assists": ("защитный ассист", "защитных ассиста", "защитных ассистов"),
    "assists": ("ассист", "ассиста", "ассистов"),
    "final_blows": ("добивание", "добивания", "добиваний"),
    "solo_kills": ("соло-убийство", "соло-убийства", "соло-убийств"),
    "eliminations": ("устранение", "устранения", "устранений"),
}


def _amount(key: str, value: float) -> str:
    forms = _AMOUNT[key]
    return f"{fmt(value)} {forms}" if isinstance(forms, str) else _pl(value, *forms)


_METRICS = {
    "tank": ("damage_blocked", "objective_kills", "hero_damage_dealt"),
    "support": ("healing_dealt", "defensive_assists", "assists"),
    "damage": ("final_blows", "hero_damage_dealt", "solo_kills"),
    "flex": ("eliminations", "assists", "final_blows"),
}
_NO_COMPARISON = ("", 0.0, 0.0, 0)
_NO_BEST_MATCH = ("", 0, "", 0.0, 0.0, 0.0)


def _per_10(history: list[tuple]) -> float:
    return sum(x[3] for x in history) * 600 / sum(x[4] for x in history)


def _first_max(values: list[float]) -> int:
    return values.index(max(values))


def _lanes(history: list[tuple]) -> list[float]:
    """Seconds on tank, damage and support over these maps."""
    sums = [0.0, 0.0, 0.0]
    for x in history:
        for i, seconds in enumerate(x[6]):
            sums[i] += seconds
    return sums


def _sample(history: list[tuple]) -> Row:
    """One metric of one player: the year's rate, the first/last 20 maps, the record map and the strongest map."""
    history.sort(key=lambda x: (x[0], x[1]))
    n = len(history)
    first20, last20 = history[:20], history[-20:]
    amounts = [x[3] for x in history]
    peak = max(amounts)
    # Growth only counts on the same main role: a switch to another role changes the rate by itself.
    same_lane = _first_max(_lanes(first20)) == _first_max(_lanes(last20))
    complete = [(x[3] * 600 / x[4], x[1], x[2], x[3]) for x in history if x[4] >= 300 and x[3] > 0]
    strongest = max(complete, key=lambda c: c[0]) if complete else (0.0, 0, "", 0.0)
    eligible = n >= 20 and all(x[5] for x in history)
    early = _per_10(first20) if n >= 40 and all(x[5] for x in first20) else 0.0
    late = _per_10(last20) if n >= 40 and all(x[5] for x in last20) else 0.0
    return {
        "n": n,
        "peak": peak,
        "record_map": next(x[2] for x in history if x[3] == peak),
        "strongest": strongest,
        "eligible": eligible,
        "rate": _per_10(history) if eligible else 0.0,
        "early": early,
        "late": late,
        "gain": float(round(100 * (late / early - 1))) if same_lane and early >= 1 and late >= 1.15 * early else 0.0,
        "per_map_avg": sum(amounts) / n,
    }


def peers(people: list[Row], logs: list[Row]) -> dict[tuple[int, int], tuple[tuple, tuple, list[tuple]]]:
    """Per player: the best peer comparison, the best single map and the ranked evidence, against the same role.

    A missing metric or a nonpositive duration invalidates that sample, not the player's other metrics.
    """
    roles = {(p["sid"], p["pid"]): p["role"] for p in people if p["role"] != "none"}
    histories: dict[tuple, list[tuple]] = defaultdict(list)
    for log in logs:
        stats = log["stats"]
        duration = stats.get("hero_time_played", 0.0)
        lanes = [sum(t[2] for t in log["times"] if t[1] == lane) for lane in ("tank", "damage", "support")]
        for sid in scopes(log):
            role = roles.get((sid, log["pid"]))
            if role is None:
                continue
            for priority, metric in enumerate(_METRICS[role], 1):
                valid = metric in stats and duration > 0
                histories[sid, log["pid"], role, priority, metric].append(
                    (log["played"], log["mid"], log["arena"], stats.get(metric, 0.0), duration, valid, lanes)
                )

    samples = {key: _sample(history) for key, history in histories.items()}
    cohorts: dict[tuple, list[Row]] = defaultdict(list)
    for (sid, _, role, _, metric), sample in samples.items():
        cohorts[sid, role, metric].append(sample)
    for cohort in cohorts.values():
        rates = sorted(s["rate"] for s in cohort if s["eligible"])
        pool, combined = len(rates), sum(rates)
        typical = median(rates) if rates else 0.0
        for s in cohort:
            ranked = s["eligible"] and pool >= 10
            at_least = sum(r >= s["rate"] for r in rates)
            s["pool"] = pool
            s["top_pct"] = float(math.ceil(100 * at_least / pool)) if ranked else 101.0
            s["others_avg"] = (combined - s["rate"]) / (pool - 1) if ranked else 0.0
            s["multiple"] = s["strongest"][0] / typical if s["n"] >= 5 and pool >= 10 and typical > 0 else 0.0

    by_player: dict[tuple, list[tuple[int, str, Row]]] = defaultdict(list)
    for (sid, pid, _, priority, metric), sample in samples.items():
        by_player[sid, pid].append((priority, metric, sample))
    result = {}
    for key, items in by_player.items():
        items.sort(key=lambda x: x[0])
        compared = [x for x in items if x[2]["others_avg"] > 0 and x[2]["rate"] >= 1.15 * x[2]["others_avg"]]
        best = max(compared, key=lambda x: (x[2]["rate"] / x[2]["others_avg"], -x[0]), default=None)
        strong = [x for x in items if x[2]["multiple"] >= 1.5]
        top = max(strong, key=lambda x: (x[2]["multiple"], -x[0]), default=None)
        evidence = []
        for priority, metric, s in items:
            rank = 109 - s["top_pct"] if s["rate"] != 0 and s["top_pct"] <= 20 else 0.0
            progress = 86 + min(20, s["gain"] / 3) if s["gain"] > 0 else 0.0
            record = 64 + min(15, 5 * s["peak"] / s["per_map_avg"]) - 6 * (priority - 1) if s["peak"] > 0 else 0.0
            evidence += [
                ("rank", rank, metric, s["top_pct"], s["rate"], float(s["pool"]), ""),
                ("progress", progress, metric, s["gain"], s["early"], s["late"], ""),
                ("record", record, metric, s["peak"], 0.0, 0.0, s["record_map"]),
            ]
        result[key] = (
            (best[1], best[2]["rate"], best[2]["others_avg"], best[2]["pool"] - 1) if best else _NO_COMPARISON,
            (
                top[1],
                top[2]["strongest"][1],
                top[2]["strongest"][2],
                top[2]["strongest"][3],
                top[2]["strongest"][0],
                top[2]["multiple"],
            )
            if top
            else _NO_BEST_MATCH,
            evidence,
        )
    return result


def facts(person: Row, used: list[str], evidence: list[tuple]) -> list[tuple]:
    """Up to five highlights, the strongest offer of each group.

    Each candidate is (group, score, detail key, value, auxiliary value, cohort size, label). A group keeps the
    position of its first offer when a stronger example of it comes later.
    """
    s: Any = defaultdict(float, person["s"])
    both, duo_name = person["both"], person["duo_name"]
    candidates = [
        *evidence,
        ("comeback", 99.0 if s["comebacks"] and "comebacks" not in used else 0.0, "", s["comebacks"], 0.0, 0.0, ""),
        (
            "combo",
            81 + s["best_multikill"] if s["best_multikill"] >= 4 and "multikill" not in used else 0.0,
            "",
            s["best_multikill"],
            0.0,
            0.0,
            "",
        ),
        (
            "edge",
            79.0 if s["environmental_kills"] >= 2 and "environment" not in used else 0.0,
            "",
            s["environmental_kills"],
            0.0,
            0.0,
            "",
        ),
        (
            "social",
            80.0 + min(12, both[1], both[2]) if both[1] + both[2] >= 3 else 0.0,
            "both",
            float(both[1]),
            float(both[2]),
            0.0,
            both[0],
        ),
        (
            "social",
            55 + min(25, s["duo"]) if s["duo"] >= 5 and "duo" not in used else 0.0,
            "duo",
            s["duo"],
            0.0,
            0.0,
            duo_name,
        ),
        ("mix_day", 81.0 if s["mix_day"] >= 2 and "mix_day" not in used else 0.0, "", s["mix_day"], 0.0, 0.0, ""),
        (
            "run",
            74 + min(15, s["streak"]) if s["streak"] >= 3 and "streak" not in used else 0.0,
            "streak",
            s["streak"],
            0.0,
            0.0,
            "",
        ),
        (
            "run",
            74 + min(15, s["mix_streak"]) if s["mix_streak"] >= 3 and "mix_streak" not in used else 0.0,
            "mix_streak",
            s["mix_streak"],
            0.0,
            0.0,
            "",
        ),
        ("medal", 83.0 if s["gold"] and "gold" not in used else 0.0, "gold", s["gold"], 0.0, 0.0, ""),
        (
            "medal",
            70.0 if s["podiums"] and not {"gold", "podium"} & set(used) else 0.0,
            "podium",
            s["podiums"],
            0.0,
            0.0,
            "",
        ),
    ]
    offers = [x for x in candidates if x[1] > 0]
    if not offers:
        return (
            [("social", 1.0, "people", s["teammates"], s["opponents"], 0.0, "")]
            if s["series"] + s["rounds"] > 0
            else []
        )
    strongest: dict[str, tuple] = {}
    for offer in offers:
        if offer[0] not in strongest or offer[1] > strongest[offer[0]][1]:
            strongest[offer[0]] = offer
    order = list(strongest)
    return sorted(strongest.values(), key=lambda x: (-x[1], order.index(x[0])))[:5]


def fmt(value: float) -> str:
    if 0 < value < 100 and not value.is_integer():
        return f"{value:.2f}".rstrip("0").replace(".", ",")
    return f"{round(value):,}".replace(",", "\N{NO-BREAK SPACE}")


def highlight(item: list, role: str) -> dict:
    group, _, key, value, extra, size, label = item
    match group:
        case "rank":
            name = _LABEL[key]
            shown = f"Топ {int(value)}%"
            detail = (
                f"{fmt(extra)} за 10 минут. В группе «{_ROLE[role]}»: "
                f"{_pl(size, 'игрок', 'игрока', 'игроков')} с 20+ картами."
            )
        case "progress":
            name = f"{_LABEL[key]}: прогресс"
            shown = f"+{int(value)}%"
            detail = f"Первые и последние 20 карт: с {fmt(extra)} до {fmt(size)} за 10 минут."
        case "record":
            punchline = {
                "damage_blocked": "Щит явно работал сверхурочно.",
                "healing_dealt": "Аптечки на карте могли взять выходной.",
                "final_blows": "Последнее слово часто было за вами.",
            }.get(key, "")
            name, shown = f"{_LABEL[key]}: рекорд", fmt(value)
            where = f" — {label}" if label else ""
            detail = f"{_amount(key, value)} за одну карту{where}. {punchline}".strip()
        case "comeback":
            name, shown = "Рано сдаваться", fmt(value)
            detail = "Столько серий ваша команда выиграла после поражения на первой карте. Считаем её разминкой."
        case "combo":
            name, shown = "Вся лента ваша", fmt(value)
            detail = "Столько соперников попало в ваш лучший мультикилл за год."
        case "edge":
            name, shown = "Карта подыграла", fmt(value)
            detail = "Столько убийств засчитано с помощью окружения. У обрыва тоже есть ассист."
        case "social" if key == "both":
            name, shown = "По обе стороны", f"{int(value)} : {int(extra)}"
            detail = f"В одной команде с {label} — {int(value)}, друг против друга — {int(extra)}."
        case "social" if key == "duo":
            name, shown = "Проверенная связка", fmt(value)
            detail = f"Столько раз вы с {label} играли за одну команду. Уже пора придумать ей название?"
        case "social":
            name, shown = "Люди вашего года", fmt(value)
            detail = f"Разных тиммейтов в подтверждённых играх. Соперников — {int(extra)}."
        case "mix_day":
            name, shown = "Ещё один микс?", fmt(value)
            detail = "Столько разных миксов уместилось в один день. «Последняя» оказалась не последней."
        case "run" if key == "streak":
            name, shown = "Победная серия", fmt(value)
            detail = "Столько серий на одном турнире вы выиграли подряд."
        case "run":
            name, shown = "Микс на одном дыхании", fmt(value)
            detail = "Столько раундов в одном миксе вы выиграли подряд."
        case "medal" if key == "gold":
            name, shown = "На вершине", fmt(value)
            detail = "Столько раз ваша команда заняла первое место на турнире."
        case "medal":
            name, shown = "На пьедестале", fmt(value)
            detail = "Столько раз ваша команда попала в тройку лучших."
        case _:
            raise ValueError(f"Unknown Recap highlight: {group}")
    return {"name": name, "value": shown, "detail": detail, **({"map": label} if group == "record" and label else {})}


def best_match(item: list, role: str) -> dict | None:
    key, mid, arena, value, rate, score = item
    if not key:
        return None
    return {
        "id": str(mid),
        "arena": arena,
        "metric": _LABEL[key],
        "value": fmt(value),
        "detail": f"{fmt(rate)} за 10 минут, это {fmt(round(score, 1))}× от медианы группы «{_ROLE[role]}».",
    }


def comparison(item: list, role: str) -> dict | None:
    key, rate, average, peers = item
    if not key:
        return None
    return {
        "metric": _LABEL[key],
        "role": _ROLE[role],
        "player": round(rate, 2),
        "average": round(average, 2),
        "peers": peers,
    }
