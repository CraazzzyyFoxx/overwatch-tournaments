"""A player's gaming days: what they won and lost, on which heroes, and what stood out.

A day is the sum of the play sessions the collector stored (``career.record``). A player is measured against
themselves: a hero's figure on the day against the same hero's figure before it. Blizzard publishes totals when it sees
fit, often only after the game is closed, so a session is told by the moment the totals moved: which day that is, is an
estimate, and a day without sessions says "nothing seen", never "nothing played".
"""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from itertools import pairwise
from operator import itemgetter
from typing import Any
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from shared import models
from shared.core.errors import BaseAPIException as HTTPException
from shared.disciplines import discipline
from shared.repository.identity import UserRepository
from shared.schemas import rank_collection as schemas

from .domain import ACCOUNT_TOTAL, PLAYED_STATS, RECORD_STATS, season_label
from .portrait import COMPETITIVE, linked_accounts
from .service import DISCIPLINE

#: A gaming day starts at six in the morning: a third of the play ends between midnight and then.
DAY_STARTS_AT = 6
#: Days one calendar shows.
CALENDAR_DAYS = 35

#: More play than one day holds (time in matches alone), or a gap this long between two reads: the games of several
#: days are in one session.
SPREAD_SECONDS = 12 * 3600
SPREAD_GAP = timedelta(hours=24)

#: The figures a hero is shown and compared by, per 10 minutes, and whether more of it is better.
RATES = {"eliminations": True, "deaths": False, "hero_damage_done": True, "healing_done": True}
#: A comparison needs this much play on the hero in the day and before it, and tells a difference from this share on.
RATE_MIN_SECONDS = 25 * 60
RATE_MIN_USUAL_SECONDS = 2 * 3600
RATE_CHANGE = 0.2
#: Damage or healing below this per 10 minutes is a by-product of the hero's kit, not its job.
OUTPUT_FLOOR = 2500
_OUTPUT = ("hero_damage_done", "healing_done")

#: A score is told from this difference on.
BALANCE = 3
#: Highlights shown per side.
MAX_HIGHLIGHTS = 3

#: A rank and a session written this close together are of one poll.
SAME_POLL = timedelta(minutes=5)

_players = UserRepository()


def gaming_day(moment: datetime, zone: tzinfo) -> date:
    """The day ``moment`` counts to on the player's clock."""
    return (moment.astimezone(zone).replace(tzinfo=None) - timedelta(hours=DAY_STARTS_AT)).date()


def day_start(day: date, zone: tzinfo) -> datetime:
    return datetime.combine(day, time(DAY_STARTS_AT), zone).astimezone(UTC)


#: One session: what one account played between two changes of its profile, a row per queue.
Session = Sequence[models.PlaySession]


def sessions_of(rows: Iterable[models.PlaySession]) -> list[Session]:
    """The rows put together into sessions, in time order."""
    grouped: dict[tuple[datetime, int], list[models.PlaySession]] = {}
    for row in rows:
        grouped.setdefault((row.ended_at, row.social_account_id), []).append(row)
    return [grouped[key] for key in sorted(grouped)]


def _in_matches(played: Session) -> int:
    return sum(row.seconds for row in played)


def is_spread(played: Session) -> bool:
    """Whether the session's games may be of several days."""
    previous_at, ended_at = played[0].previous_at, played[0].ended_at
    unread = previous_at is not None and ended_at - previous_at > SPREAD_GAP
    return unread or _in_matches(played) > SPREAD_SECONDS


def session_day(played: Session, zone: tzinfo) -> date:
    """The day a session counts to: the one it began on at the latest, its time in matches before its end.

    A night that ended at seven in the morning is still the evening before. A spread session counts to the day it was
    seen on: there is no telling when it began.
    """
    ended_at = played[0].ended_at
    return gaming_day(ended_at if is_spread(played) else ended_at - timedelta(seconds=_in_matches(played)), zone)


@dataclass(slots=True)
class _Tally:
    games: int = 0
    won: int = 0
    lost: int = 0
    seconds: int = 0

    @classmethod
    def of(cls, rows: Iterable[models.PlaySession]) -> _Tally:
        tally = cls()
        for row in rows:
            tally.games += row.games
            tally.won += row.won
            tally.lost += row.lost
            tally.seconds += row.seconds
        return tally

    def dump(self) -> dict[str, int]:
        return {
            "games": self.games,
            "won": self.won,
            "lost": self.lost,
            "tied": self.games - self.won - self.lost,
            "seconds": self.seconds,
        }


def _merge(into: dict[str, float], counters: Mapping[str, float], sign: int = 1) -> None:
    for key, value in counters.items():
        into[key] = into.get(key, 0) + sign * value


def _per_ten(counters: Mapping[str, float], stat: str) -> float:
    seconds = counters.get("time_played", 0)
    return counters.get(stat, 0) * 600 / seconds if seconds > 0 else 0.0


@dataclass(slots=True)
class Hero:
    """One hero in one queue: the day's counters and the player's own before the day."""

    played: dict[str, float] = field(default_factory=dict)
    usual: dict[str, float] = field(default_factory=dict)

    @property
    def score(self) -> tuple[int, int]:
        return int(self.played.get("games_won", 0)), int(self.played.get("games_lost", 0))

    def rate(self, stat: str) -> schemas.PlayRate:
        value, usual = _per_ten(self.played, stat), _per_ten(self.usual, stat)
        comparable = (
            self.played.get("time_played", 0) >= RATE_MIN_SECONDS
            and self.usual.get("time_played", 0) >= RATE_MIN_USUAL_SECONDS
            and usual > (OUTPUT_FLOOR if stat in _OUTPUT else 0)
        )
        if not comparable:
            return schemas.PlayRate(value=round(value, 2))
        return schemas.PlayRate(value=round(value, 2), usual=round(usual, 2), change=round(value / usual - 1, 4))


#: A day's heroes by ``(queue, character)``.
Heroes = Mapping[tuple[str | None, str], Hero]


@dataclass(frozen=True, slots=True)
class RankMove:
    account_id: int
    platform: str | None
    role: str
    season: int | None
    before: schemas.PlayTier
    after: schemas.PlayTier


def rank_moves(
    dated: Iterable[tuple[date, models.UserRankSnapshot]], tiers: Mapping[int, schemas.PlayTier]
) -> dict[date, list[RankMove]]:
    """By day, the roles whose rank ended it elsewhere than it began it. ``dated`` are the ranks seen, in time order.

    Within one season only: a new one places everybody anew, which is no rise and no fall.
    """
    closing: dict[tuple[int, str | None, str], dict[date, tuple[int | None, int]]] = {}
    for seen_on, snap in dated:
        if snap.role is not None and snap.is_ranked and snap.rank_value is not None and snap.rank_value in tiers:
            series = (snap.social_account_id, snap.platform, snap.role)
            closing.setdefault(series, {})[seen_on] = (snap.season, snap.rank_value)
    moves: dict[date, list[RankMove]] = {}
    for series, days in closing.items():
        for (_, (last_season, before)), (day, (season, after)) in pairwise(sorted(days.items())):
            if season == last_season and after != before:
                moves.setdefault(day, []).append(RankMove(*series, season, tiers[before], tiers[after]))
    return moves


def highlights(
    rows: Sequence[models.PlaySession], heroes: Heroes, moves: Iterable[RankMove]
) -> tuple[list[schemas.PlayHighlight], list[schemas.PlayHighlight]]:
    """What went well in a day and what did not, the most telling first."""
    sides: dict[bool, list[tuple[float, schemas.PlayHighlight]]] = {True: [], False: []}

    def tell(is_good: bool, weight: float, **fields: Any) -> None:
        sides[is_good].append((weight, schemas.PlayHighlight(**fields)))

    for move in moves:
        climb = move.after.rank_value - move.before.rank_value
        weight = 100 + abs(climb) / 100
        tell(climb > 0, weight, kind="rank", role=move.role, rank_from=move.before, rank_to=move.after)

    totals: dict[str | None, tuple[int, int]] = {}
    for queue in {row.queue for row in rows}:
        group = [row for row in rows if row.queue == queue]
        beaten: dict[str, float] = {}
        for row in group:
            for stat, value in row.records.items():
                beaten[stat] = max(value, beaten.get(stat, value))
        if beaten:
            # The database keeps an object's keys in an order of its own.
            records = {stat: beaten[stat] for stat in RECORD_STATS if stat in beaten}
            tell(True, 80 if queue == COMPETITIVE else 75, kind="record", queue=queue, records=records)
        total = _Tally.of(group)
        totals[queue] = (total.won, total.lost)
        margin = total.won - total.lost
        # One hero with the whole queue's score says it below.
        if abs(margin) >= BALANCE and not any(q == queue and h.score == totals[queue] for (q, _), h in heroes.items()):
            tell(margin > 0, 60 + abs(margin), kind="balance", queue=queue, won=total.won, lost=total.lost)

    for (queue, character), hero in heroes.items():
        # One line per hero and side: the score, else the figure furthest from the usual.
        lines: dict[bool, tuple[float, dict[str, Any]]] = {}
        for stat, more_is_better in RATES.items():
            change = hero.rate(stat).change
            if change is None or abs(change) < RATE_CHANGE:
                continue
            is_good = (change > 0) == more_is_better
            weight = 30 + min(19.0, abs(change) * 20)
            if is_good not in lines or weight > lines[is_good][0]:
                lines[is_good] = (weight, {"kind": "rate", "stat": stat})
        won, lost = hero.score
        if abs(won - lost) >= BALANCE:
            weight = (60 if hero.score == totals.get(queue) else 50) + abs(won - lost)
            lines[won > lost] = (weight, {"kind": "character", "won": won, "lost": lost})
        for is_good, (weight, fields) in lines.items():
            tell(is_good, weight, character=character, queue=queue, **fields)

    def top(side: list[tuple[float, schemas.PlayHighlight]]) -> list[schemas.PlayHighlight]:
        return [item for _, item in sorted(side, key=lambda entry: -entry[0])[:MAX_HIGHLIGHTS]]

    return top(sides[True]), top(sides[False])


def _queues(rows: Iterable[models.PlaySession]) -> list[schemas.PlayQueue]:
    """The rows added up per queue and season, competitive first."""
    grouped: dict[tuple[str | None, int | None], list[models.PlaySession]] = {}
    for row in rows:
        grouped.setdefault((row.queue, row.season), []).append(row)
    queues: list[schemas.PlayQueue] = []
    for queue, label in sorted(grouped, key=lambda key: (key[0] != COMPETITIVE, key[1] or 0)):
        season, ruleset = season_label(label)
        tally = _Tally.of(grouped[(queue, label)])
        queues.append(schemas.PlayQueue(queue=queue, season=season, ruleset=ruleset, **tally.dump()))
    return queues


def _session(played: Session, handles: Mapping[int, str]) -> schemas.PlaySession:
    first, spread = played[0], is_spread(played)
    return schemas.PlaySession(
        ended_at=first.ended_at,
        seconds=_in_matches(played),
        handle=handles[first.social_account_id],
        queues=_queues(played),
        spread=spread,
        since=first.previous_at if spread else None,
    )


def _mark(day: date, sessions: Sequence[Session], moves: Sequence[RankMove]) -> schemas.PlayDayMark:
    tally = _Tally.of(_rows(sessions)).dump()
    return schemas.PlayDayMark(
        day=day,
        won=tally["won"],
        lost=tally["lost"],
        tied=tally["tied"],
        spread=any(map(is_spread, sessions)),
        ranked_hidden=bool(_hidden_moves(sessions, moves)),
    )


# ── queries ───────────────────────────────────────────────────────────────────


async def _stored(session: AsyncSession, account_ids: Sequence[int]) -> list[models.PlaySession]:
    """Every session of the accounts in time order, less the two wide columns: ``_day`` loads those it needs."""
    row = models.PlaySession
    query = (
        sa.select(row)
        .where(row.discipline == DISCIPLINE, row.social_account_id.in_(account_ids))
        .options(defer(row.characters), defer(row.records))
        .order_by(row.ended_at, row.id)
    )
    return list(await session.scalars(query))


async def _heroes(
    session: AsyncSession, day_rows: Sequence[models.PlaySession], later_rows: Sequence[models.PlaySession]
) -> dict[tuple[str | None, str], Hero]:
    """The day's heroes with the player's own figures before it.

    The career keeps the present totals of every season, so what stood before the day is the total less every session
    from the day on.
    """
    heroes: dict[tuple[str | None, str], Hero] = {}
    series: set[tuple[int, str | None, str | None, int | None, str]] = set()
    for row in day_rows:
        for character, counters in row.characters.items():
            _merge(heroes.setdefault((row.queue, character), Hero()).played, counters)
            series.add((row.social_account_id, row.platform, row.queue, row.season, character))
    if not series:
        return heroes

    snap = models.CareerSnapshot
    totals = await session.execute(
        sa.select(snap.social_account_id, snap.platform, snap.queue, snap.season, snap.character, snap.stats).where(
            snap.discipline == DISCIPLINE,
            snap.social_account_id.in_({key[0] for key in series}),
            snap.character.in_({key[4] for key in series}),
        )
    )
    for account_id, platform, queue, season, character, stats in totals:
        if (account_id, platform, queue, season, character) in series:
            counters = {key: (stats.get(category) or {}).get(key) or 0 for category, key in PLAYED_STATS}
            _merge(heroes[(queue, character)].usual, counters)
    for row in (*day_rows, *later_rows):
        for character, counters in row.characters.items():
            if (row.social_account_id, row.platform, row.queue, row.season, character) in series:
                _merge(heroes[(row.queue, character)].usual, counters, -1)
    return heroes


async def _characters(session: AsyncSession, heroes: Heroes) -> list[schemas.PlayCharacter]:
    entity = models.CatalogEntity
    faces = {
        slug: (name, image_path, role)
        for slug, name, image_path, role in await session.execute(
            sa.select(entity.slug, entity.name, entity.image_path, entity.attrs["class"].astext).where(
                entity.discipline == DISCIPLINE,
                entity.kind == "character",
                entity.slug.in_({character for _, character in heroes}),
            )
        )
    }
    characters: list[schemas.PlayCharacter] = []
    for (queue, character), hero in heroes.items():
        name, image_path, role = faces.get(character, (character, None, None))
        won, lost = hero.score
        characters.append(
            schemas.PlayCharacter(
                character=character,
                name=name,
                image_path=image_path,
                role=role,
                queue=queue,
                won=won,
                lost=lost,
                seconds=int(hero.played.get("time_played", 0)),
                rates={stat: hero.rate(stat) for stat in RATES},
            )
        )
    return sorted(characters, key=lambda item: -item.seconds)


async def _moves(
    session: AsyncSession,
    account_ids: Sequence[int],
    days: Mapping[date, Sequence[Session]],
    zone: tzinfo,
) -> dict[date, list[RankMove]]:
    """The rank moves by day. A rank is dated by the poll that saw it, which may be hours after the games were over, so
    one seen together with a session counts to that session's day."""
    polls: dict[int, list[tuple[datetime, date]]] = {}
    for day, sessions in days.items():
        for played in sessions:
            polls.setdefault(played[0].social_account_id, []).append((played[0].captured_at, day))
    for history in polls.values():
        history.sort()

    def seen_on(snap: models.UserRankSnapshot) -> date:
        history = polls.get(snap.social_account_id, [])
        at = bisect_left(history, snap.captured_at - SAME_POLL, key=itemgetter(0))
        if at < len(history) and history[at][0] <= snap.captured_at + SAME_POLL:
            return history[at][1]
        return gaming_day(snap.captured_at, zone)

    snap = models.UserRankSnapshot
    snapshots = await session.scalars(
        sa.select(snap)
        .where(
            snap.discipline == DISCIPLINE,
            snap.social_account_id.in_(account_ids),
        )
        .order_by(snap.captured_at, snap.id)
    )
    tiers = {
        tier.rank_min: schemas.PlayTier(name=tier.name, icon_url=tier.icon_url, rank_value=tier.rank_min)
        for tier in discipline(DISCIPLINE).native_ladder
    }
    return rank_moves(((seen_on(row), row) for row in snapshots), tiers)


async def _shown_ruleset(session: AsyncSession, hidden: Sequence[RankMove]) -> str | None:
    """The limited-time ruleset a profile shows in place of the regular competitive games the ``hidden`` moves are of."""
    places = {(move.account_id, move.platform, move.season) for move in hidden}
    snap = models.CareerSnapshot
    shown = await session.execute(
        sa.select(snap.social_account_id, snap.platform, snap.season).where(
            snap.discipline == DISCIPLINE,
            snap.social_account_id.in_({move.account_id for move in hidden}),
            snap.queue == COMPETITIVE,
            snap.character == ACCOUNT_TOTAL,
        )
    )
    for account_id, platform, label in shown:
        season, ruleset = season_label(label)
        if ruleset is not None and (account_id, platform, season) in places:
            return ruleset
    return None


def _rows(sessions: Iterable[Session]) -> list[models.PlaySession]:
    return [row for played in sessions for row in played]


def _hidden_moves(sessions: Sequence[Session], moves: Sequence[RankMove]) -> list[RankMove]:
    """The moves made in games the profile does not show: their account has no ranked game that day."""
    seen = {(row.social_account_id, row.platform) for row in _rows(sessions) if row.queue == COMPETITIVE}
    return [move for move in moves if (move.account_id, move.platform) not in seen]


async def _day(
    session: AsyncSession,
    day: date,
    sessions: Sequence[Session],
    after: Sequence[Session],
    moves: Sequence[RankMove],
    handles: Mapping[int, str],
) -> schemas.PlayDay:
    rows, later = _rows(sessions), _rows(after)
    stored = models.PlaySession
    wide = sa.select(stored).where(stored.id.in_([row.id for row in (*rows, *later)]))
    (await session.scalars(wide, execution_options={"populate_existing": True})).all()
    heroes = await _heroes(session, rows, later)
    good, bad = highlights(rows, heroes, moves)
    hidden = _hidden_moves(sessions, moves)
    return schemas.PlayDay(
        day=day,
        **_Tally.of(rows).dump(),
        spread=any(map(is_spread, sessions)),
        queues=_queues(rows),
        good=good,
        bad=bad,
        sessions=[_session(played, handles) for played in sessions],
        characters=await _characters(session, heroes),
        ranked_hidden=bool(hidden),
        ruleset=await _shown_ruleset(session, hidden) if hidden else None,
    )


async def play_days(
    session: AsyncSession, user_id: int, *, own: bool, day: date | None, zone: ZoneInfo, now: datetime
) -> schemas.PlayDaysResponse:
    """Five weeks of a player's days and one of them in full: ``day``, else the last one with play.

    ``own`` is the player reading themselves. Anybody else reads nothing once the player hid their sessions, and before
    that only the accounts on their public profile whose career is open now: the same rule as the career's.
    """
    user = await _players.get(session, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    if not own and not user.sessions_visible:
        raise HTTPException(status_code=403, detail="sessions_private")

    linked = [
        (account_id, handle, status, profile)
        for _, account_id, handle, _, status, _, profile in await linked_accounts(
            session, [user_id], None, visible_only=not own
        )
        if own or (profile is not None and profile.is_public)
    ]
    handles = {account_id: handle for account_id, handle, _, _ in linked}

    days: dict[date, list[Session]] = {}
    for played in sessions_of(await _stored(session, list(handles))):
        days.setdefault(session_day(played, zone), []).append(played)
    moves = await _moves(session, list(handles), days, zone)
    # Before the first read of a career nothing is known: neither games, nor that a rank moved without any.
    first_read = min((profile.created_at for *_, profile in linked if profile is not None), default=now)
    traced = sorted(days.keys() | {seen for seen in moves if day_start(seen, zone) >= first_read})

    today = gaming_day(now, zone)
    first = min([gaming_day(first_read, zone), *traced[:1]])
    asked = today if day is None else min(max(day, first), today)
    date_to = today - timedelta(days=(today - asked).days // CALENDAR_DAYS * CALENDAR_DAYS)
    date_from = date_to - timedelta(days=CALENDAR_DAYS - 1)
    shown = [seen for seen in traced if date_from <= seen <= date_to]
    picked = asked if day is not None else (shown[-1] if shown else None)
    selected = None
    if picked is not None and picked in shown:
        after = [played for seen, sessions in days.items() if seen > picked for played in sessions]
        selected = await _day(session, picked, days.get(picked, []), after, moves.get(picked, []), handles)

    return schemas.PlayDaysResponse(
        discipline=DISCIPLINE,
        user_id=user_id,
        user_name=user.name,
        is_visible=user.sessions_visible,
        timezone=zone.key,
        day_starts_at=DAY_STARTS_AT,
        today=today,
        date_from=date_from,
        date_to=date_to,
        earlier=max((seen for seen in traced if seen < date_from), default=None),
        later=None if date_to == today else min((seen for seen in traced if seen > date_to), default=today),
        days=[_mark(seen, days.get(seen, []), moves.get(seen, [])) for seen in shown],
        day=picked,
        selected=selected,
        accounts=[
            schemas.PlayAccount(
                social_account_id=account_id,
                handle=handle,
                status=status,
                is_public=None if profile is None else profile.is_public,
                fetched_at=None if profile is None else profile.fetched_at,
            )
            for account_id, handle, status, profile in linked
        ],
        generated_at=now,
    )
