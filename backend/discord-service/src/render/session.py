"""Select and localize the facts drawn on a player's session card, without I/O."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import date
from zoneinfo import ZoneInfo

from shared.schemas.rank_collection import PlayDay, PlayDaysResponse, PlayHighlight
from src.discipline_look import DisciplineLook
from src.interactions.copy import Locale

_MONTHS = {
    "ru": "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(),
    "en": "January February March April May June July August September October November December".split(),
}


def day_label(day: date, locale: Locale, *, year: bool = False) -> str:
    month = _MONTHS[locale][day.month - 1]
    if locale == "ru":
        return f"{day.day} {month}" + (f" {day.year}" if year else "")
    return f"{month} {day.day}" + (f", {day.year}" if year else "")


def number(value: float, locale: Locale, digits: int = 0) -> str:
    formatted = f"{value:,.{digits}f}"
    return formatted.replace(",", " ").replace(".", ",") if locale == "ru" else formatted


def _count(n: int, locale: Locale, ru: tuple[str, str, str], en: tuple[str, str]) -> str:
    if locale == "en":
        return f"{number(n, locale)} {en[n != 1]}"
    form = 2 if 11 <= n % 100 <= 14 else 0 if n % 10 == 1 else 1 if 2 <= n % 10 <= 4 else 2
    return f"{number(n, locale)} {ru[form]}"


def _time(seconds: int, locale: Locale) -> str:
    hours, minutes = divmod(seconds // 60, 60)
    if locale == "ru":
        return (f"{hours} ч " if hours else "") + f"{minutes} мин"
    return (f"{hours}h " if hours else "") + f"{minutes}m"


def _win_rate(won: int, lost: int, locale: Locale) -> str:
    if not won + lost:
        return ""
    return f"{int(100 * won / (won + lost) + 0.5)}% " + ("побед" if locale == "ru" else "win rate")


@dataclass(frozen=True, slots=True)
class Highlight:
    title: str
    detail: str
    image: str | None = None
    trophy: bool = False


@dataclass(frozen=True, slots=True)
class Hero:
    name: str
    score: str
    detail: str
    image: str | None


@dataclass(frozen=True, slots=True)
class SessionPicture:
    locale: Locale
    game: str
    name: str
    date: str
    period: str
    wins: str
    losses: str
    result: str
    queues: tuple[str, ...]
    matches: str
    good: tuple[Highlight, ...]
    bad: tuple[Highlight, ...]
    quiet: str
    heroes: tuple[Hero, ...]
    hidden: str

    @property
    def filename(self) -> str:
        digest = hashlib.sha1(repr(self).encode(), usedforsecurity=False).hexdigest()[:12]
        return f"session-{digest}.jpg"

    @property
    def image_urls(self) -> set[str]:
        return {row.image for rows in (self.good, self.bad, self.heroes) for row in rows if row.image}

    @property
    def alt(self) -> str:
        period = f" · {self.period}" if self.period else ""
        if not self.wins:
            unseen = "Игр не видно" if self.locale == "ru" else "No games were seen"
            return f"{self.date}{period} · {unseen}. {self.hidden}"
        label = "Победы и поражения" if self.locale == "ru" else "Wins and losses"
        return f"{self.date}{period} · {label}: {self.wins}–{self.losses}" + (
            f" · {self.result}" if self.result else ""
        )


def _highlight(item: PlayHighlight, day: PlayDay, look: DisciplineLook, locale: Locale, site: str) -> Highlight:
    en = locale == "en"
    words = look.spec.play_words
    queue = words[item.queue][locale] if item.queue in words else ""
    if item.kind == "rank":
        role = look.role_name(locale, item.role)
        before, after = item.rank_from.name, item.rank_to.name
        return Highlight(
            f"{role} rank" if en else f"Ранг: {role.lower()}",
            f"{before} to {after}" if en else f"С {before} до {after}",
            site + item.rank_to.icon_url,
        )
    if item.kind == "record":
        title = (
            ("Рекорды сезона", "Season records") if item.queue == "competitive" else ("Личный рекорд", "Personal best")
        )
        detail = ", ".join(f"{words[key][locale]}: {number(value, locale)}" for key, value in item.records.items())
        return Highlight(title[en], detail, trophy=True)
    if item.kind == "balance":
        return Highlight(
            f"{queue}: {number(item.won, locale)}–{number(item.lost, locale)}", _win_rate(item.won, item.lost, locale)
        )
    hero = next(hero for hero in day.characters if hero.character == item.character and hero.queue == item.queue)
    if item.kind == "character":
        return Highlight(f"{hero.name}: {number(item.won, locale)}–{number(item.lost, locale)}", queue, hero.image_path)
    rate = hero.rates[item.stat]
    stat, more = words[item.stat][locale], rate.change > 0
    pct = int(abs(rate.change) * 100 + 0.5)
    if en:
        title = f"{hero.name}: {stat} {pct}% {'higher' if more else 'lower'}"
    else:
        title = f"{hero.name}: {stat} на {pct}% {'больше' if more else 'меньше'}"
    # Thousands of damage read as whole numbers, five deaths with a decimal.
    digits = 0 if rate.usual >= 100 else 1
    phrase = " per 10 minutes, usually " if en else " за 10 минут, обычно "
    return Highlight(
        title, number(rate.value, locale, digits) + phrase + number(rate.usual, locale, digits), hero.image_path
    )


def day_picture(answer: PlayDaysResponse, locale: Locale, site: str) -> SessionPicture | None:
    day = answer.selected
    if day is None:
        return None
    en = locale == "en"
    look = DisciplineLook.of(answer.discipline)
    queue_names = {key: words[locale] for key, words in look.spec.play_words.items()}
    period = ""
    if day.spread:
        period = "across several days" if en else "за несколько дней"
        since = min((s.since for s in day.sessions if s.spread and s.since), default=None)
        if since:
            start = since.astimezone(ZoneInfo(answer.timezone)).date()
            period += (" since " if en else " с ") + day_label(start, locale, year=start.year != day.day.year)
    result = [_win_rate(day.won, day.lost, locale)]
    if day.tied:
        result.append(_count(day.tied, locale, ("ничья", "ничьи", "ничьих"), ("draw", "draws")))
    by_queue: dict[str, tuple[int, int]] = {}
    for q in day.queues:
        name = queue_names.get(q.queue, "")
        if name and q.games:
            won, lost = by_queue.get(name, (0, 0))
            by_queue[name] = won + q.won, lost + q.lost
    queues = ()
    matches = ""
    if day.games:
        games = _count(day.games, locale, ("игра", "игры", "игр"), ("game", "games"))
        matches = f"{_time(day.seconds, locale)} · {games}"
        if len(by_queue) == 1:
            matches += f" · {next(iter(by_queue))}"
        elif by_queue:
            queues = tuple(
                f"{name}: {number(won, locale)}–{number(lost, locale)}" for name, (won, lost) in by_queue.items()
            )
    quiet = ""
    if day.games and not day.good and not day.bad:
        if day.games < 3:
            quiet = "Too few games to judge the day." if en else "Слишком мало игр, чтобы оценить день."
        elif not day.spread:
            quiet = "An ordinary day: nothing stood out." if en else "Ровный день: ничего не выбилось из обычного."
    hidden = ""
    if day.ranked_hidden:
        if day.ruleset:
            hidden = (
                f"Blizzard shows only ranked {day.ruleset} on this profile."
                if en
                else f"Blizzard показывает в профиле только рейтинг {day.ruleset}."
            )
        else:
            hidden = (
                "The rank changed, but no competitive games are visible."
                if en
                else "Ранг изменился, но рейтинговых игр в профиле не видно."
            )
    return SessionPicture(
        locale,
        look.name,
        answer.user_name,
        day_label(day.day, locale, year=True),
        period,
        number(day.won, locale) if day.games else "",
        number(day.lost, locale) if day.games else "",
        " · ".join(filter(None, result)),
        queues,
        matches,
        tuple(_highlight(item, day, look, locale, site) for item in day.good),
        tuple(_highlight(item, day, look, locale, site) for item in day.bad),
        quiet,
        tuple(
            Hero(
                h.name,
                f"{number(h.won, locale)}–{number(h.lost, locale)}",
                " · ".join(filter(None, (queue_names.get(h.queue), _time(h.seconds, locale)))),
                h.image_path,
            )
            for h in day.characters[:6]
        ),
        hidden,
    )
