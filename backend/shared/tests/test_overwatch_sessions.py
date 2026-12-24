"""Play sessions: what a poll stores of the play since the last one, which day it counts to, what stands out in a day,
and who may read it."""

from __future__ import annotations

import asyncio
import hashlib
import itertools
import os
import sys
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from shared import models
from shared.core.errors import BaseAPIException
from shared.disciplines.overwatch.collector import career, handlers, sessions, tasks
from shared.disciplines.overwatch.collector.domain import (
    CareerSeries,
    ParsedProfile,
    Played,
    StoredFigures,
    played_between,
    season_label,
)
from shared.schemas import rank_collection as schemas
from shared.schemas.settings import RankCollectionConfig
from shared.testing import create_test_async_engine
from shared.testing.db import ensure_test_postgres

MSK = ZoneInfo("Europe/Moscow")
#: Seven in the evening in Moscow.
EVENING = datetime(2026, 11, 20, 16, tzinfo=UTC)
_TAG = itertools.count(1)


def _figures(won: int, lost: int, *, tied: int = 0, hours: float = 10, **combat: float) -> dict:
    game = {"games_played": won + lost + tied, "games_won": won, "games_lost": lost, "time_played": hours * 3600}
    return {"game": game, "combat": combat}


def _series(character: str, figures: dict, *, queue: str = "quickplay", season: int | None = None) -> CareerSeries:
    digest = hashlib.md5(repr(figures).encode(), usedforsecurity=False).hexdigest()
    return CareerSeries("pc", queue, season, character, figures, digest)


def _stored(*series: CareerSeries, at: datetime = EVENING) -> dict:
    return {(s.platform, s.queue, s.character, s.season): StoredFigures(s.stats, at) for s in series}


class SeasonLabelTests(TestCase):
    def test_a_limited_time_ruleset_is_told_from_its_season(self) -> None:
        self.assertEqual(season_label(26), (26, None))
        self.assertEqual(season_label(2666), (26, "6v6"))
        self.assertEqual(season_label(None), (None, None))


class PlayedBetweenTests(TestCase):
    def _played(self, before: dict, *after: CareerSeries, later: timedelta = timedelta(hours=2)) -> list[Played]:
        return played_between(before, after, EVENING + later)

    def test_the_growth_of_the_counters_is_the_play(self) -> None:
        before = _stored(_series("all-heroes", _figures(100, 90)), _series("genji", _figures(40, 30, eliminations=900)))
        (played,) = self._played(
            before,
            _series("all-heroes", _figures(103, 91, tied=1, hours=11)),
            _series("genji", _figures(42, 31, hours=10.5, eliminations=950)),
        )
        self.assertEqual((played.games, played.won, played.lost, played.seconds), (5, 3, 1, 3600))
        self.assertEqual(
            played.characters,
            {"genji": {"games_won": 2, "games_lost": 1, "time_played": 1800, "eliminations": 50}},
        )

    def test_a_first_read_is_a_starting_point_not_play(self) -> None:
        self.assertEqual(self._played({}, _series("all-heroes", _figures(1, 0, hours=0.2))), [])

    def test_a_new_season_starts_from_zero(self) -> None:
        before = _stored(_series("all-heroes", _figures(60, 50), queue="competitive", season=25))
        (played,) = self._played(
            before, _series("all-heroes", _figures(2, 1, hours=0.6), queue="competitive", season=26)
        )
        self.assertEqual((played.season, played.won, played.lost), (26, 2, 1))

    def test_counters_corrected_down_are_no_play(self) -> None:
        before = _stored(_series("all-heroes", _figures(100, 90)))
        self.assertEqual(self._played(before, _series("all-heroes", _figures(99, 90, hours=11))), [])

    def test_more_than_the_time_since_the_last_change_holds_is_another_persons_history(self) -> None:
        before = _stored(_series("all-heroes", _figures(100, 90)))
        after = _series("all-heroes", _figures(700, 650, hours=210))
        self.assertEqual(self._played(before, after), [])
        # The same growth after a month without a change is play that was published late.
        self.assertEqual(len(self._played(before, after, later=timedelta(days=30))), 1)

    def test_a_record_needs_games_behind_it_and_the_same_season(self) -> None:
        def total(won: int, best: float, *, season: int, hours: float = 10) -> CareerSeries:
            figures = _figures(won, 0, hours=hours) | {"best": {"eliminations_most_in_game": best}}
            return _series("all-heroes", figures, queue="competitive", season=season)

        beaten = self._played(_stored(total(30, 40, season=25)), total(31, 56, season=25, hours=10.3))
        self.assertEqual(beaten[0].records, {"eliminations_most_in_game": 56})
        early = self._played(_stored(total(5, 20, season=25)), total(6, 30, season=25, hours=10.3))
        self.assertEqual(early[0].records, {})
        new_season = self._played(_stored(total(30, 40, season=25)), total(2, 45, season=26, hours=0.4))
        self.assertEqual(new_season[0].records, {})


def _row(
    ended_at: datetime,
    *,
    queue: str = "quickplay",
    won: int = 0,
    lost: int = 0,
    minutes: float = 60,
    previous_at: datetime | None = None,
    records: dict | None = None,
) -> models.PlaySession:
    return models.PlaySession(
        discipline="overwatch",
        social_account_id=1,
        platform="pc",
        queue=queue,
        previous_at=previous_at or ended_at - timedelta(hours=2),
        ended_at=ended_at,
        captured_at=ended_at,
        games=won + lost,
        won=won,
        lost=lost,
        seconds=int(minutes * 60),
        characters={},
        records=records or {},
    )


def _moscow(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 11, day, hour, minute, tzinfo=MSK).astimezone(UTC)


class SessionDayTests(TestCase):
    def test_a_day_runs_from_six_to_six_on_the_players_clock(self) -> None:
        self.assertEqual(sessions.gaming_day(_moscow(21, 5, 59), MSK), date(2026, 11, 20))
        self.assertEqual(sessions.gaming_day(_moscow(21, 6), MSK), date(2026, 11, 21))
        self.assertEqual(sessions.gaming_day(_moscow(21, 6), ZoneInfo("Asia/Novosibirsk")), date(2026, 11, 21))
        self.assertEqual(sessions.gaming_day(_moscow(21, 6), ZoneInfo("Europe/London")), date(2026, 11, 20))

    def test_a_night_that_ended_in_the_morning_is_the_evening_before(self) -> None:
        self.assertEqual(sessions.session_day([_row(_moscow(21, 7), minutes=90)], MSK), date(2026, 11, 20))

    def test_a_session_in_two_queues_has_one_day(self) -> None:
        ended_at = _moscow(21, 7, 30)
        rows = [_row(ended_at, queue="competitive", minutes=80), _row(ended_at, minutes=30)]
        (played,) = sessions.sessions_of(rows)
        self.assertEqual(sessions.session_day(played, MSK), date(2026, 11, 20))

    def test_games_of_several_days_are_told_apart_and_count_to_the_day_they_were_seen(self) -> None:
        unread = [_row(_moscow(21, 7), minutes=90, previous_at=_moscow(17, 12))]
        endless = [_row(_moscow(21, 7), minutes=13 * 60)]
        for played in (unread, endless):
            self.assertTrue(sessions.is_spread(played))
            self.assertEqual(sessions.session_day(played, MSK), date(2026, 11, 21))
        self.assertFalse(sessions.is_spread([_row(_moscow(21, 7), minutes=90)]))


def _hero(won: int, lost: int, *, minutes: float = 60, usual_hours: float = 0, **per_ten: tuple[float, float]):
    """A hero with ``stat=(on the day, usual)`` figures per 10 minutes."""
    played = {"games_won": won, "games_lost": lost, "time_played": minutes * 60}
    usual = {"time_played": usual_hours * 3600}
    for stat, (value, before) in per_ten.items():
        played[stat] = value * minutes / 10
        usual[stat] = before * usual_hours * 6
    return sessions.Hero(played, usual)


def _told(side: list[schemas.PlayHighlight]) -> list[tuple]:
    return [(item.kind, item.character or item.role or item.queue, item.stat) for item in side]


class HighlightTests(TestCase):
    def test_an_ordinary_day_has_nothing_to_tell(self) -> None:
        heroes = {("quickplay", "genji"): _hero(3, 2, usual_hours=20, deaths=(8, 7.5), eliminations=(16, 15))}
        self.assertEqual(sessions.highlights([_row(EVENING, won=4, lost=4)], heroes, []), ([], []))

    def test_fewer_deaths_are_good_and_less_damage_is_bad(self) -> None:
        genji = _hero(3, 2, usual_hours=20, deaths=(5, 7.5), hero_damage_done=(5000, 7500))
        good, bad = sessions.highlights([_row(EVENING, won=3, lost=2)], {("competitive", "genji"): genji}, [])
        self.assertEqual(_told(good), [("rate", "genji", "deaths")])
        self.assertEqual(_told(bad), [("rate", "genji", "hero_damage_done")])
        self.assertEqual(genji.rate("deaths").change, round(5 / 7.5 - 1, 4))

    def test_little_play_or_a_by_product_is_not_compared(self) -> None:
        for hero in (
            _hero(1, 1, minutes=24, usual_hours=20, deaths=(2, 7.5)),
            _hero(1, 1, minutes=60, usual_hours=1.9, deaths=(2, 7.5)),
            _hero(1, 1, minutes=60, usual_hours=20, healing_done=(900, 300)),
        ):
            good, bad = sessions.highlights([_row(EVENING, won=1, lost=1)], {("quickplay", "genji"): hero}, [])
            self.assertEqual((good, bad), ([], []))

    def test_one_hero_with_the_whole_score_takes_the_queues_line(self) -> None:
        rows = [_row(EVENING, won=0, lost=4)]
        alone = {("quickplay", "echo"): _hero(0, 4)}
        self.assertEqual(_told(sessions.highlights(rows, alone, [])[1]), [("character", "echo", None)])
        shared = {("quickplay", "echo"): _hero(0, 3), ("quickplay", "ana"): _hero(0, 1)}
        self.assertEqual(
            _told(sessions.highlights(rows, shared, [])[1]),
            [("balance", "quickplay", None), ("character", "echo", None)],
        )

    def test_the_most_telling_three_come_first(self) -> None:
        tier = {value: schemas.PlayTier(name=str(value), icon_url="", rank_value=value) for value in (2700, 2800)}
        heroes = {("competitive", name): _hero(4, 0) for name in ("genji", "echo", "ana")}
        rows = [_row(EVENING, queue="competitive", won=9, lost=1, records={"multikill_best": 5})]
        move = sessions.RankMove(1, "pc", "damage", 25, tier[2700], tier[2800])
        good, bad = sessions.highlights(rows, heroes, [move])
        self.assertEqual([item.kind for item in good], ["rank", "record", "balance"])
        self.assertEqual(bad, [])

    def test_records_come_the_most_telling_first_whatever_the_databases_order(self) -> None:
        # Shorter keys first is how a jsonb object comes back.
        records = {"multikill_best": 5, "eliminations_most_in_game": 40, "hero_damage_done_most_in_game": 20000}
        (told,), _ = sessions.highlights([_row(EVENING, won=2, lost=2, records=records)], {}, [])
        self.assertEqual(
            list(told.records), ["eliminations_most_in_game", "hero_damage_done_most_in_game", "multikill_best"]
        )


class RankMoveTests(TestCase):
    TIERS = {
        value: schemas.PlayTier(name=str(value), icon_url="", rank_value=value) for value in (2600, 2700, 2800, 2900)
    }

    @staticmethod
    def _seen(day: int, value: int | None, *, season: int = 25, ranked: bool = True):
        snap = models.UserRankSnapshot(
            social_account_id=1, platform="pc", role="damage", season=season, rank_value=value, is_ranked=ranked
        )
        return date(2026, 11, day), snap

    def test_a_day_moved_from_the_last_close_to_its_own(self) -> None:
        dated = [self._seen(18, 2700), self._seen(20, 2800), self._seen(20, 2900), self._seen(21, 2900)]
        moves = sessions.rank_moves(dated, self.TIERS)
        self.assertEqual(list(moves), [date(2026, 11, 20)])
        (move,) = moves[date(2026, 11, 20)]
        self.assertEqual((move.before.rank_value, move.after.rank_value), (2700, 2900))

    def test_there_and_back_a_new_season_and_a_lost_rank_are_no_move(self) -> None:
        for dated in (
            [self._seen(18, 2700), self._seen(20, 2800), self._seen(20, 2700)],
            [self._seen(18, 2700, season=25), self._seen(20, 2900, season=26)],
            [self._seen(18, 2700), self._seen(20, None, ranked=False), self._seen(21, 2700)],
            [self._seen(20, 2700)],
        ):
            self.assertEqual(sessions.rank_moves(dated, self.TIERS), {})


class _Database(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    async def asyncSetUp(self) -> None:
        ensure_test_postgres()
        self.engine = create_test_async_engine()
        self.Session = async_sessionmaker(self.engine, expire_on_commit=False)
        self.tag = f"owsess{os.getpid()}x{next(_TAG)}"
        async with self.Session() as s:
            login = models.AuthUser(email=f"{self.tag}@example.test", username=self.tag)
            s.add(login)
            await s.flush()
            user = models.User(name=self.tag, auth_user_id=login.id)
            s.add(user)
            await s.flush()
            shown, hidden = (
                models.SocialAccount(
                    user_id=user.id,
                    provider="battlenet",
                    username=f"{self.tag}{n}#1234",
                    username_normalized=f"{self.tag}{n}#1234",
                )
                for n in ("a", "b")
            )
            s.add_all([shown, hidden])
            await s.flush()
            s.add(models.SocialAccountVisibility(account_id=shown.id, workspace_id=None))
            await s.commit()
            self.login_id, self.user_id, self.shown, self.hidden = login.id, user.id, shown.id, hidden.id

    async def asyncTearDown(self) -> None:
        async with self.Session() as s:
            await s.execute(sa.delete(models.User).where(models.User.id == self.user_id))
            await s.execute(sa.delete(models.AuthUser).where(models.AuthUser.id == self.login_id))
            await s.commit()
        await self.engine.dispose()

    async def _hide(self) -> None:
        async with self.Session() as s:
            await s.execute(sa.update(models.User).where(models.User.id == self.user_id).values(sessions_visible=False))
            await s.commit()

    async def _poll(
        self,
        now: datetime,
        *series: CareerSeries,
        account_id: int | None = None,
        changed_at: datetime | None = None,
        is_public: bool = True,
        readable: bool = True,
    ) -> None:
        async with self.Session() as s:
            await career.record(
                s,
                social_account_id=account_id or self.shown,
                profile=ParsedProfile(None, None, {}, changed_at, is_public=is_public),
                career=list(series) if readable else None,
                now=now,
            )
            await s.commit()

    async def _stored_sessions(self) -> list[models.PlaySession]:
        row = models.PlaySession
        async with self.Session() as s:
            query = sa.select(row).where(row.social_account_id.in_([self.shown, self.hidden]))
            return list(await s.scalars(query.order_by(row.ended_at, row.queue)))


class RecordSessionsTests(_Database):
    async def test_a_poll_stores_the_play_since_the_last_one_dated_by_blizzard(self) -> None:
        await self._poll(EVENING, _series("all-heroes", _figures(10, 10)), changed_at=EVENING - timedelta(days=1))
        self.assertEqual(await self._stored_sessions(), [])
        await self._poll(
            EVENING + timedelta(hours=2),
            _series("all-heroes", _figures(12, 11, hours=10.5)),
            changed_at=EVENING + timedelta(hours=1),
        )
        (played,) = await self._stored_sessions()
        self.assertEqual((played.won, played.lost, played.seconds), (2, 1, 1800))
        self.assertEqual((played.previous_at, played.ended_at), (EVENING, EVENING + timedelta(hours=1)))
        self.assertEqual(played.captured_at, EVENING + timedelta(hours=2))

    async def test_without_a_newer_date_from_blizzard_the_poll_dates_it(self) -> None:
        for changed_at in (None, EVENING - timedelta(days=9), EVENING + timedelta(days=9)):
            with self.subTest(changed_at=changed_at):
                start = EVENING + timedelta(days=next(_TAG))
                await self._poll(start, _series("all-heroes", _figures(10, 10)), changed_at=changed_at)
                won = 11 + next(_TAG)
                now = start + timedelta(hours=2)
                await self._poll(now, _series("all-heroes", _figures(won, 10, hours=11)), changed_at=changed_at)
                self.assertEqual((await self._stored_sessions())[-1].ended_at, now)

    async def test_what_a_reopened_profile_shows_is_a_starting_point(self) -> None:
        await self._poll(EVENING, _series("all-heroes", _figures(10, 10)))
        await self._poll(EVENING + timedelta(hours=2), is_public=False)
        await self._poll(EVENING + timedelta(hours=4), _series("all-heroes", _figures(12, 11, hours=10.5)))
        self.assertEqual(await self._stored_sessions(), [])
        await self._poll(EVENING + timedelta(hours=6), _series("all-heroes", _figures(13, 11, hours=10.7)))
        self.assertEqual([row.won for row in await self._stored_sessions()], [1])

    async def test_an_unreadable_career_loses_neither_games_nor_the_read_before_it(self) -> None:
        changed_at = EVENING + timedelta(hours=1)
        await self._poll(EVENING, _series("all-heroes", _figures(10, 10)))
        await self._poll(EVENING + timedelta(hours=2), readable=False, changed_at=changed_at)
        now = EVENING + timedelta(hours=4)
        await self._poll(now, _series("all-heroes", _figures(12, 11, hours=10.5)), changed_at=changed_at)
        (played,) = await self._stored_sessions()
        self.assertEqual((played.games, played.previous_at, played.ended_at), (3, EVENING, changed_at))

    async def test_a_reopened_profile_is_a_starting_point_even_if_first_unreadable(self) -> None:
        await self._poll(EVENING, _series("all-heroes", _figures(10, 10)))
        await self._poll(EVENING + timedelta(hours=2), is_public=False)
        await self._poll(EVENING + timedelta(hours=4), readable=False)
        await self._poll(EVENING + timedelta(hours=6), _series("all-heroes", _figures(12, 11, hours=10.5)))
        self.assertEqual(await self._stored_sessions(), [])

    async def test_a_profile_closed_by_a_release_that_kept_no_starting_point_is_one_too(self) -> None:
        await self._poll(EVENING, _series("all-heroes", _figures(10, 10)))
        async with self.Session() as s:
            await s.execute(
                sa.update(models.GameAccountProfile)
                .where(models.GameAccountProfile.social_account_id == self.shown)
                .values(is_public=False)
            )
            await s.commit()
        await self._poll(EVENING + timedelta(hours=4), _series("all-heroes", _figures(12, 11, hours=10.5)))
        self.assertEqual(await self._stored_sessions(), [])

    async def test_an_older_copy_of_the_profile_is_not_counted_again_on_the_way_up(self) -> None:
        for hours, won, changed in ((0, 10, 0), (2, 12, 1), (4, 11, 0.5), (6, 13, 5)):
            await self._poll(
                EVENING + timedelta(hours=hours),
                _series("all-heroes", _figures(won, 10, hours=won)),
                changed_at=EVENING + timedelta(hours=changed),
            )
        self.assertEqual([row.won for row in await self._stored_sessions()], [2, 1])

    async def test_two_seasons_seen_to_end_at_once_are_both_kept(self) -> None:
        part = Played("pc", "competitive", 26, 2, 1, 1, 1200, {}, {})
        async with self.Session() as s:
            rows = [
                career.session_values(
                    self.shown, replace(part, season=season), previous_at=None, ended_at=EVENING, captured_at=EVENING
                )
                for season in (26, 2666, 26)
            ]
            self.assertEqual(len(await career.session_repo.add_new(s, rows)), 2)
            await s.rollback()

    async def test_a_poll_that_ends_after_a_later_one_changes_nothing(self) -> None:
        await self._poll(EVENING, _series("all-heroes", _figures(10, 10)))
        await self._poll(EVENING + timedelta(hours=2), _series("all-heroes", _figures(12, 11, hours=10.5)))
        await self._poll(EVENING + timedelta(hours=1), _series("all-heroes", _figures(11, 10, hours=10.2)))
        await self._poll(EVENING + timedelta(hours=4), _series("all-heroes", _figures(13, 11, hours=10.7)))
        self.assertEqual([row.games for row in await self._stored_sessions()], [3, 1])


class PlayDaysTests(_Database):
    NOW = EVENING + timedelta(days=1)

    async def _read(
        self, *, own: bool = True, day: date | None = None, zone: ZoneInfo = MSK, now: datetime = NOW
    ) -> schemas.PlayDaysResponse:
        async with self.Session() as s:
            return await sessions.play_days(s, self.user_id, own=own, day=day, zone=zone, now=now)

    async def _rank(self, at: datetime, value: int, *, season: int = 25, platform: str = "pc") -> None:
        async with self.Session() as s:
            s.add(
                models.UserRankSnapshot(
                    discipline="overwatch",
                    user_id=self.user_id,
                    social_account_id=self.shown,
                    handle="x",
                    platform=platform,
                    role="damage",
                    rank_value=value,
                    is_ranked=True,
                    season=season,
                    captured_at=at,
                )
            )
            await s.commit()

    async def test_a_day_adds_up_the_accounts_and_measures_a_hero_against_the_time_before_it(self) -> None:
        start = EVENING - timedelta(hours=2)
        genji = _series("genji", _figures(40, 30, hours=20, deaths=20 * 6 * 7))
        await self._poll(start, _series("all-heroes", _figures(100, 90, hours=50)), genji)
        await self._poll(start, _series("all-heroes", _figures(5, 5)), account_id=self.hidden)
        await self._poll(
            EVENING,
            _series("all-heroes", _figures(103, 90, hours=51)),
            _series("genji", _figures(43, 30, hours=21, deaths=20 * 6 * 7 + 6 * 4)),
        )
        await self._poll(EVENING, _series("all-heroes", _figures(5, 7, hours=10.4)), account_id=self.hidden)
        # A later day: not a part of what was usual before this one.
        await self._poll(
            EVENING + timedelta(hours=20),
            _series("all-heroes", _figures(103, 91, hours=52)),
            _series("genji", _figures(43, 31, hours=22, deaths=5000)),
        )

        read = await self._read(day=date(2026, 11, 20))
        self.assertEqual([(m.day.day, m.won, m.lost) for m in read.days], [(20, 3, 2), (21, 0, 1)])
        self.assertEqual((read.selected.won, read.selected.lost, len(read.selected.sessions)), (3, 2, 2))
        (genji,) = read.selected.characters
        self.assertEqual((genji.rates["deaths"].value, genji.rates["deaths"].usual), (4.0, 7.0))
        self.assertEqual([item.kind for item in read.selected.good], ["character"])
        # Without a day asked for: the last one with play.
        self.assertEqual((await self._read()).day, date(2026, 11, 21))

    async def test_everybody_reads_a_players_days_until_the_player_hides_them(self) -> None:
        for account_id in (self.shown, self.hidden):
            await self._poll(EVENING - timedelta(hours=2), _series("all-heroes", _figures(5, 5)), account_id=account_id)
            await self._poll(EVENING, _series("all-heroes", _figures(6, 5, hours=10.2)), account_id=account_id)
        self.assertEqual((await self._read()).selected.won, 2)
        shown = await self._read(own=False)
        # The account hidden from the public profile stays out of the score as well as out of the list.
        self.assertEqual([account.social_account_id for account in shown.accounts], [self.shown])
        self.assertEqual(shown.selected.won, 1)

        await self._poll(EVENING + timedelta(hours=2), is_public=False)
        closed = await self._read(own=False)
        self.assertEqual((closed.days, closed.accounts), ([], []))

        await self._hide()
        with self.assertRaises(BaseAPIException) as refused:
            await self._read(own=False)
        self.assertEqual((refused.exception.status_code, refused.exception.detail), (403, "sessions_private"))
        self.assertEqual((await self._read()).selected.won, 2)

    async def test_the_readers_clock_moves_a_session_to_another_day(self) -> None:
        await self._poll(_moscow(21, 4), _series("all-heroes", _figures(5, 5)))
        await self._poll(_moscow(21, 6, 40), _series("all-heroes", _figures(6, 5, hours=10.25)))
        self.assertEqual([m.day.day for m in (await self._read()).days], [21])
        self.assertEqual([m.day.day for m in (await self._read(zone=ZoneInfo("Europe/London"))).days], [20])

    async def test_a_day_without_games_seen_is_no_day_at_all(self) -> None:
        await self._poll(EVENING - timedelta(days=5), _series("all-heroes", _figures(5, 5)))
        await self._poll(EVENING - timedelta(hours=2))
        await self._poll(EVENING, _series("all-heroes", _figures(6, 5, hours=10.2)))
        read = await self._read(day=date(2026, 11, 18))
        self.assertEqual((read.day, read.selected), (date(2026, 11, 18), None))
        self.assertEqual([mark.day for mark in read.days], [date(2026, 11, 20)])

    async def test_the_calendar_pages_by_five_weeks_to_the_nearest_day_with_play(self) -> None:
        await self._poll(EVENING - timedelta(hours=2), _series("all-heroes", _figures(5, 5)))
        await self._poll(EVENING, _series("all-heroes", _figures(6, 5, hours=10.2)))
        now = EVENING + timedelta(days=60)
        current = await self._read(now=now)
        self.assertEqual((current.days, current.day, current.selected), ([], None, None))
        self.assertEqual((current.earlier, current.later), (date(2026, 11, 20), None))
        before = await self._read(day=current.earlier, now=now)
        self.assertEqual([mark.day for mark in before.days], [date(2026, 11, 20)])
        self.assertEqual((before.date_to - before.date_from).days, 34)
        self.assertEqual((before.earlier, before.later), (None, before.today))

    async def test_a_rank_that_moved_in_games_not_shown_is_a_day_of_its_own(self) -> None:
        await self._rank(EVENING - timedelta(days=9), 2700)  # before anybody read the career: nothing was hidden
        await self._rank(EVENING - timedelta(days=8), 2800)
        six = _series("all-heroes", _figures(3, 2), queue="competitive", season=2666)
        await self._poll(EVENING - timedelta(days=1), six)
        await self._rank(EVENING - timedelta(days=1), 2800, season=26)
        await self._rank(EVENING, 2700, season=26)
        read = await self._read(day=date(2026, 11, 20))
        self.assertEqual([(m.day.day, m.won, m.lost, m.ranked_hidden) for m in read.days], [(20, 0, 0, True)])
        day = read.selected
        self.assertEqual((day.games, day.sessions, day.ranked_hidden, day.ruleset), (0, [], True, "6v6"))
        self.assertEqual([(item.kind, item.rank_to.rank_value) for item in day.bad], [("rank", 2700)])
        # Weeks later it is still found by paging back, and from there the way forward.
        now = EVENING + timedelta(days=60)
        self.assertEqual((await self._read(now=now)).earlier, date(2026, 11, 20))
        await self._rank(EVENING + timedelta(days=50), 2800, season=26)
        self.assertEqual((await self._read(day=date(2026, 11, 20), now=now)).later, date(2027, 1, 9))

    async def test_one_accounts_ranked_games_do_not_speak_for_another(self) -> None:
        def total(won: int, hours: float) -> CareerSeries:
            return _series("all-heroes", _figures(won, 5, hours=hours), queue="competitive", season=25)

        start = EVENING - timedelta(hours=2)
        await self._poll(start, _series("all-heroes", _figures(5, 5)))
        await self._poll(start, total(5, 10), account_id=self.hidden)
        await self._rank(EVENING - timedelta(days=1), 2700)
        await self._rank(EVENING, 2800)
        await self._poll(EVENING, total(7, 10.5), account_id=self.hidden)
        read = await self._read(day=date(2026, 11, 20))
        self.assertEqual((read.selected.won, read.selected.ranked_hidden, read.selected.ruleset), (2, True, None))

    async def test_a_ruleset_shown_on_one_platform_does_not_explain_the_other(self) -> None:
        await self._poll(
            EVENING - timedelta(days=1), _series("all-heroes", _figures(3, 2), queue="competitive", season=2666)
        )
        for at, value in ((EVENING - timedelta(days=1), 2800), (EVENING, 2700)):
            await self._rank(at, value, season=26, platform="console")
        read = await self._read(day=date(2026, 11, 20))
        self.assertEqual((read.selected.ranked_hidden, read.selected.ruleset), (True, None))

    async def test_play_that_began_before_the_first_read_can_be_opened(self) -> None:
        await self._poll(_moscow(21, 6, 5), _series("all-heroes", _figures(5, 5)))
        await self._poll(_moscow(21, 6, 35), _series("all-heroes", _figures(8, 5, hours=11)))
        (mark,) = (await self._read()).days
        read = await self._read(day=mark.day)
        self.assertEqual((read.day, read.selected.won), (date(2026, 11, 20), 3))

    async def test_a_day_before_anything_was_read_is_the_first_one(self) -> None:
        await self._poll(EVENING, _series("all-heroes", _figures(5, 5)))
        for asked in (date.min, date(2025, 1, 1)):
            read = await self._read(day=asked)
            self.assertEqual((read.day, read.selected), (date(2026, 11, 20), None))
        self.assertEqual((await self._read(day=date.max)).day, date(2026, 11, 21))

    async def test_a_night_over_the_first_morning_shown_is_of_the_weeks_before(self) -> None:
        def total(won: int, hours: float) -> CareerSeries:
            return _series("all-heroes", _figures(won, 5, hours=hours), queue="competitive", season=25)

        await self._poll(_moscow(21, 4), total(5, 10))
        await self._rank(_moscow(19, 22), 2700)
        await self._poll(_moscow(21, 7), total(9, 11.5))
        await self._rank(_moscow(21, 7, 1), 2800)
        # The weeks shown begin on the 21st or later: the night and its rank are of the 20th, on the page before.
        for days in (34, 38):
            with self.subTest(days=days):
                now = _moscow(21, 12) + timedelta(days=days)
                current = await self._read(now=now)
                self.assertEqual((current.days, current.earlier), ([], date(2026, 11, 20)))
                before = await self._read(day=current.earlier, now=now)
                self.assertEqual([item.kind for item in before.selected.good], ["rank", "balance"])

    async def test_a_rank_seen_with_a_night_session_counts_to_its_evening(self) -> None:
        def total(won: int, hours: float) -> CareerSeries:
            return _series("all-heroes", _figures(won, 5, hours=hours), queue="competitive", season=25)

        await self._poll(_moscow(21, 4), total(5, 10))
        await self._rank(_moscow(19, 22), 2700)
        await self._poll(_moscow(21, 6, 40), total(9, 11))
        await self._rank(_moscow(21, 6, 41), 2800)
        read = await self._read(day=date(2026, 11, 20))
        self.assertEqual([item.kind for item in read.selected.good], ["rank", "balance"])
        self.assertFalse(read.selected.ranked_hidden)


class HandlerTests(_Database):
    async def _login(self, session: object, *, user_id: int | None = None) -> models.AuthUser:
        return SimpleNamespace(id=user_id or self.login_id, is_active=True)

    async def test_without_an_id_the_caller_reads_their_own_player(self) -> None:
        async with self.Session() as s:
            read = await handlers.play_days(s, await self._login(s), {"query": {"tz": ["Asia/Tokyo"]}})
            self.assertEqual((read.user_id, read.timezone), (self.user_id, "Asia/Tokyo"))
            by_id = await handlers.play_days(s, await self._login(s), {"id": self.user_id})
            self.assertEqual((by_id.user_id, by_id.timezone), (self.user_id, "Europe/Moscow"))

    async def test_a_guest_reads_a_player_by_id_until_the_player_hides_their_sessions(self) -> None:
        async with self.Session() as s:
            self.assertEqual((await handlers.play_days(s, None, {"id": self.user_id})).user_id, self.user_id)
        await self._hide()
        async with self.Session() as s:
            for user, data, expected in (
                (None, {"id": self.user_id}, (403, "sessions_private")),
                (await self._login(s, user_id=2_000_000_000), {"id": self.user_id}, (403, "sessions_private")),
                (await self._login(s, user_id=2_000_000_000), {}, (404, "player_not_linked")),
                (None, {}, (404, "player_not_linked")),
            ):
                with self.subTest(expected=expected), self.assertRaises(BaseAPIException) as refused:
                    await handlers.play_days(s, user, data)
                self.assertEqual((refused.exception.status_code, refused.exception.detail), expected)

    async def test_an_api_key_is_not_the_player_who_made_it(self) -> None:
        await self._hide()
        async with self.Session() as s:
            key = await self._login(s)
            key._credential_type = "api_key"
            with self.assertRaises(BaseAPIException) as refused:
                await handlers.play_days(s, key, {"id": self.user_id})
            self.assertEqual(refused.exception.detail, "sessions_private")
            with self.assertRaises(BaseAPIException):
                await handlers.play_refresh(s, key, {"id": self.user_id})

    async def test_a_bad_day_or_timezone_is_refused_not_ignored(self) -> None:
        async with self.Session() as s:
            for query in ({"day": ["yesterday"]}, {"tz": ["Mars/Olympus"]}, {"tz": ["../etc/passwd"]}, {"tz": [""]}):
                with self.subTest(query=query), self.assertRaises(BaseAPIException) as refused:
                    await handlers.play_days(s, await self._login(s), {"query": query})
                self.assertEqual(refused.exception.status_code, 422)

    async def test_only_the_player_has_their_accounts_read_again(self) -> None:
        refresh = AsyncMock(return_value=2)
        async with self.Session() as s:
            with patch.object(tasks, "refresh_player", refresh):
                answer = await handlers.play_refresh(s, await self._login(s), {"id": self.user_id})
                self.assertEqual(answer.enqueued, 2)
                with self.assertRaises(BaseAPIException) as refused:
                    await handlers.play_refresh(s, await self._login(s), {"id": self.user_id + 1})
        self.assertEqual(refused.exception.status_code, 403)
        self.assertEqual(refresh.await_args.args[1], self.user_id)
        refresh.assert_awaited_once()


class RefreshTests(_Database):
    async def _refresh(self, now: datetime, *, enabled: bool = True) -> list[int]:
        sent: list[int] = []

        async def enqueue(event, **kwargs) -> bool:
            self.assertTrue(kwargs["priority"])
            sent.append(event.social_account_id)
            return True

        config = AsyncMock(return_value=RankCollectionConfig(enabled=enabled))
        async with self.Session() as s:
            with (
                patch.object(tasks, "enqueue_fetch", enqueue),
                patch.object(tasks.settings_provider, "get_rank_collection_config", config),
            ):
                self.assertEqual(await tasks.refresh_player(s, self.user_id, now=now), len(sent))
        return sorted(sent)

    async def test_accounts_read_within_ten_minutes_are_left_alone(self) -> None:
        self.assertEqual(await self._refresh(EVENING), [self.shown, self.hidden])
        async with self.Session() as s:
            for account_id, minutes in ((self.shown, 9), (self.hidden, 11)):
                state = await tasks.service.ensure_state(s, account_id, f"{account_id}#1")
                state.last_checked_at = EVENING - timedelta(minutes=minutes)
            await s.commit()
        self.assertEqual(await self._refresh(EVENING), [self.hidden])

    async def test_nothing_is_read_while_the_collection_is_off(self) -> None:
        self.assertEqual(await self._refresh(EVENING, enabled=False), [])


del _Database
