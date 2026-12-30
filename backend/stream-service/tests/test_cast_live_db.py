"""The game's log on the broadcast, on real PostgreSQL: who may report it, which map it marks, plates and moments."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch

import sqlalchemy as sa
from pydantic import ValidationError
from redis.asyncio.client import Pipeline

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.identity.auth_user import AuthUser
from shared.models.stream.cast import CastMoment, CastState
from src.rpc import cast as rpc
from src.rpc import reads
from src.schemas.cast import LiveMatchState
from src.services import cast as cast_module
from src.services import cast_live as live_module
from src.services.cast import REPORT_LIMIT
from src.services.live_match import LIVE_KEEP_S, live_match_service
from tests.test_cast_db import DISCIPLINE, CastDbCase


class CastLiveDbTest(CastDbCase):
    async def _seed(self) -> None:
        await super()._seed()
        self.first.best_of = 3
        for user_id, name in (
            await self.session.execute(
                sa.select(models.User.id, models.User.name).where(models.User.name.like(f"%-{self.tag}"))
            )
        ).all():
            await self._add(models.SocialAccount(user_id=user_id, provider="battlenet", username=f"{name}#1"))
        self.maps = [await self._entity("map", f"Map {n}", alias=f"Карта {n}") for n in (1, 2, 3)]
        self.hero = await self._entity("character", "Hero", alias="Герой")
        self.now = datetime.now(UTC)
        for module in (cast_module, live_module, reads):
            patcher = patch.object(module, "datetime", wraps=datetime)
            patcher.start().now.side_effect = lambda _zone: self.now
            self.addCleanup(patcher.stop)

    async def _entity(self, kind: str, name: str, *, alias: str) -> models.CatalogEntity:
        entity = models.CatalogEntity(
            discipline=DISCIPLINE,
            kind=kind,
            slug=f"{name}-{self.tag}".lower().replace(" ", "-"),
            name=f"{name} {self.tag}",
            aliases=[f"{alias} {self.tag}"],
        )
        await self._add(entity)
        return entity

    async def _game(self, position: int, map_: models.CatalogEntity | None, *, confirmed: bool = False) -> None:
        result = {
            "state": enums.EncounterGameState.CONFIRMED,
            "result_source": enums.EncounterGameResultSource.ADMIN,
            "confirmed_at": self.now,
        }
        await self._add(
            models.EncounterGame(
                encounter_id=self.first.id,
                position=position,
                map_id=map_ and map_.id,
                **(result if confirmed else {}),
            )
        )

    async def _on_air(self) -> None:
        await self._patch(tournament_id=self.cup.id, encounter_id=self.first.id)
        self.emitted.clear()

    def _names(self, team: models.Team) -> list[str]:
        """How the log writes the two players of ``team``: by their BattleTags without the number."""
        return [f"{team.name}-{key}-{self.tag}".upper() for key in ("in", "out")]

    async def _tell(
        self,
        team: models.Team | list[str],
        *,
        opponents: list[str] | None = None,
        log: str = "1.txt",
        map_: str | None = None,
        kills: dict[str, Any] | None = None,
        state: dict[str, Any] | None = None,
        encounter: models.Encounter | None = None,
        workspace_id: int | None = None,
        identity: dict[str, Any] | None = None,
    ) -> None:
        request = self._request(
            log=log,
            map=map_,
            team=team if isinstance(team, list) else self._names(team),
            opponents=opponents or self._names(self.alpha if team is self.bravo else self.bravo),
            **({"kills": kills} if kills else {"state": state} if state else {"won": True}),
        )
        request["encounter_id"] = str((encounter or self.first).id)
        if workspace_id is not None:
            request["workspace_id"] = str(workspace_id)
        if identity is not None:
            request["identity"] = identity
        await rpc.cast_live(self.session, self.redis, request)

    async def _marks(self) -> dict[int, int]:
        return {mark.position: mark.team_id for mark in (await self._public()).marks}

    async def _moments(self) -> list[sa.Row]:
        rows = await self.session.execute(
            sa.select(CastMoment.kind, CastMoment.player, CastMoment.kills, CastMoment.at)
            .where(CastMoment.workspace_id == self.ws.id)
            .order_by(CastMoment.id)
        )
        return list(rows)

    def _streak(
        self, player: str, count: int = 3, seconds: float = 4, *, hero: str | None = None, at: float = 100
    ) -> dict[str, Any]:
        return {"player": player, "hero": hero, "at": at, "count": count, "seconds": seconds}

    def _state(self, **changes: Any) -> dict[str, Any]:
        return {
            "time": 100,
            "round": 1,
            "finished": False,
            "score": [1, 0],
            "kills": [3, 2],
            "ready": [],
            "feed": [],
            **changes,
        }

    async def _live(self, encounter: models.Encounter | None = None, *, identity: dict[str, Any] | None = None) -> Any:
        """What the match page is told."""
        data: dict[str, Any] = {"encounter_id": str((encounter or self.first).id)}
        if identity is not None:
            data["identity"] = identity
        return await reads.encounter_live(self.session, self.redis, data)

    async def _captain(self) -> dict[str, Any]:
        """The identity of the one player of Alpha who has an account, now its captain."""
        captain = await self.session.scalar(sa.select(models.User).where(models.User.name == f"Alpha-in-{self.tag}"))
        self.alpha.captain_id = captain.id
        await self.session.flush()
        return {"user_id": captain.auth_user_id}

    async def test_who_may_report(self) -> None:
        await self._on_air()
        players = list(
            await self.session.scalars(
                sa.select(models.User)
                .join(models.WorkspaceMember, models.WorkspaceMember.player_id == models.User.id)
                .join(models.Player, models.Player.workspace_member_id == models.WorkspaceMember.id)
                .where(models.Player.team_id.in_([self.alpha.id, self.bravo.id]), models.User.auth_user_id.is_not(None))
                .order_by(models.Player.id)
            )
        )
        captain, player = players
        self.alpha.captain_id = captain.id
        stranger = AuthUser(email=f"s-{self.tag}@example.com", username=f"s-{self.tag}")
        await self._add(stranger)

        for auth_user_id in (player.auth_user_id, stranger.id):
            for encounter in (self.first, self.second):  # nor is he told what is on air
                with self.assertRaises(HTTPException) as ctx:
                    await self._tell(self.alpha, encounter=encounter, identity={"user_id": auth_user_id})
                self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(await self._marks(), {})

        await self._tell(self.alpha, identity={"user_id": captain.auth_user_id})
        await self._tell(self.alpha, log="2.txt")
        await self._tell(self.bravo, log="3.txt", identity=self._request(permissions=("log.create",))["identity"])
        self.assertEqual(await self._marks(), {1: self.alpha.id, 2: self.alpha.id, 3: self.bravo.id})

    async def test_a_match_not_on_air_is_409(self) -> None:
        for prepare in (None, self._on_air):
            if prepare:
                await prepare()
            with self.assertRaises(HTTPException) as ctx:
                await self._tell(self.alpha, encounter=self.second)
            self.assertEqual((ctx.exception.status_code, ctx.exception.detail[0]["code"]), (409, "cast_match_changed"))

    async def test_the_same_win_twice_is_one_mark(self) -> None:
        await self._on_air()
        await self._tell(self.alpha)
        revision = (await self._public()).revision
        await self._tell(self.alpha)
        self.assertEqual(await self._marks(), {1: self.alpha.id})
        self.assertEqual(((await self._public()).revision, len(self.emitted)), (revision, 1))

    async def test_a_log_is_the_map_it_names_whatever_the_order(self) -> None:
        for position, map_ in enumerate(self.maps, 1):
            await self._game(position, map_)
        await self._on_air()
        await self._tell(self.bravo, log="b.txt", map_=self.maps[2].aliases[0])
        await self._tell(self.alpha, log="a.txt", map_=self.maps[0].name)
        await self._tell(self.alpha, log="c.txt", map_="a map nobody knows")
        self.assertEqual(await self._marks(), {1: self.alpha.id, 2: self.alpha.id, 3: self.bravo.id})
        # Another match on air has maps of its own.
        await self._patch(encounter_id=self.second.id)
        self.assertEqual(
            await self.session.scalar(sa.select(CastState.live_logs).where(CastState.workspace_id == self.ws.id)), {}
        )

    async def test_a_warm_up_on_another_map_is_no_news(self) -> None:
        for position, map_ in enumerate(self.maps[:2], 1):
            await self._game(position, map_)
        await self._on_air()
        name, played = self._names(self.alpha)[0], self.maps[2].name
        await self._tell(self.alpha, map_=played, kills=self._streak(name))
        await self._tell(self.alpha, map_=played)
        self.assertEqual((await self._marks(), await self._moments(), self.emitted), ({}, [], []))

    async def test_the_mark_of_the_caster_stays_and_the_log_after_it_is_the_next_map(self) -> None:
        await self._on_air()
        await self._patch(mark={"encounter_id": self.first.id, "position": 1, "team_id": self.bravo.id})
        await self._tell(self.alpha, log="1.txt")
        self.assertEqual(await self._marks(), {1: self.bravo.id})
        await self._tell(self.alpha, log="2.txt")
        self.assertEqual(await self._marks(), {1: self.bravo.id, 2: self.alpha.id})

    async def test_an_official_result_is_never_marked(self) -> None:
        await self._game(1, self.maps[0], confirmed=True)
        await self._on_air()
        await self._tell(self.alpha, log="1.txt", map_=self.maps[0].name)
        self.assertEqual(await self._marks(), {})
        await self._tell(self.alpha, log="2.txt")
        self.assertEqual(await self._marks(), {2: self.alpha.id})

    async def test_a_report_about_neither_team_changes_nothing(self) -> None:
        await self._on_air()
        alpha = self._names(self.alpha)
        one_each = [alpha[0], self._names(self.bravo)[0]]
        # Strangers, both teams mixed, a scrim against strangers, a team that warms up against itself.
        for team, opponents in ((["Nobody"], alpha), (one_each, alpha), (alpha, ["Nobody"]), (alpha[:1], alpha[1:])):
            await self._tell(team, opponents=opponents)
            await self._tell(team, opponents=opponents, kills=self._streak(team[0]))
        # The right teams, and a player nobody knows: his name comes from a client and is never shown.
        await self._tell(self.alpha, kills=self._streak("Nobody"))
        self.assertEqual((await self._marks(), await self._moments(), self.emitted), ({}, [], []))
        # Nor does it take the place of the first map.
        await self._tell(self.alpha, log="late.txt")
        self.assertEqual(await self._marks(), {1: self.alpha.id})

    async def test_a_streak_is_a_plate_and_a_moment_and_grows(self) -> None:
        await self._on_air()
        name = self._names(self.alpha)[0]
        start = self.now - timedelta(seconds=4)
        await self._tell(self.alpha, kills=self._streak(name, hero=self.hero.aliases[0]))
        plate = (await self._public()).banner
        self.assertEqual(
            (plate.title, plate.kills, plate.seconds, plate.team_id, plate.character_id, plate.until),
            ("in", 3, 4, self.alpha.id, self.hero.id, self.now + timedelta(seconds=8)),
        )

        self.now += timedelta(seconds=2)
        await self._tell(self.alpha, kills=self._streak(name))  # the same report again
        self.assertEqual((await self._public()).banner, plate)
        self.now += timedelta(seconds=3)
        await self._tell(self.alpha, kills=self._streak(name, 4, 9, hero="?"))
        grown = (await self._public()).banner
        self.assertEqual((grown.kills, grown.character_id, grown.id != plate.id), (4, None, True))
        self.assertEqual(await self._moments(), [("kills", "in", 4, start)])

        # Another triple ten seconds later is another moment, however quickly it is told.
        await self._tell(self.alpha, kills=self._streak(name, at=110))
        self.assertEqual([m.kills for m in await self._moments()], [4, 3])
        self.now += timedelta(seconds=11)
        await self._tell(self.alpha, kills=self._streak(name, 4, 9))  # a page that was opened again
        self.assertIsNone((await self._public()).banner)
        self.assertEqual([m.kills for m in await self._moments()], [4, 3])
        self.assertEqual((await self._public()).replay_command, 0)

    async def test_namesakes_have_streaks_of_their_own(self) -> None:
        """The harness enters the players of both teams as "in" and "out"."""
        await self._on_air()
        for team in (self.alpha, self.bravo):
            opponents = self._names(self.alpha if team is self.bravo else self.bravo)
            await self._tell([*self._names(team), "in"], opponents=opponents, kills=self._streak("in"))
        self.assertEqual([m.kills for m in await self._moments()], [3, 3])
        self.assertEqual((await self._public()).banner.team_id, self.bravo.id)

    async def test_a_plate_of_the_caster_stays_while_it_is_on_screen(self) -> None:
        await self._on_air()
        own = (await self._patch(banner={"title": "own"})).banner
        name = self._names(self.alpha)[0]
        await self._tell(self.alpha, kills=self._streak(name))
        self.now += timedelta(seconds=4)
        await self._tell(self.alpha, kills=self._streak(name, 4, 8))
        self.assertEqual((await self._public()).banner, own)
        self.assertEqual([m.kills for m in await self._moments()], [4])
        self.now += timedelta(seconds=6)
        await self._tell(self.alpha, kills=self._streak(name, 5, 14))
        self.assertEqual((await self._public()).banner.kills, 5)

    async def test_a_hidden_tournament_shows_no_plate(self) -> None:
        await self._on_air()
        self.cup.is_hidden = True
        await self.session.flush()
        await self._tell(self.alpha, kills=self._streak(self._names(self.alpha)[0]))
        self.assertIsNone(self.emitted[-1][1].payload["banner"])
        self.assertIsNone((await self._public()).banner)

    async def test_a_flood_of_reports_is_cut_off(self) -> None:
        await self._on_air()
        # Another match has a count of its own: its captains cannot use up this one's.
        for _ in range(REPORT_LIMIT + 1):
            try:
                await self._tell(self.alpha, encounter=self.second)
            except HTTPException as refused:
                self.assertEqual(refused.status_code, 409)
        await self._tell(self.alpha, log="0.txt")
        self.assertEqual(await self._marks(), {1: self.alpha.id})
        self.now += timedelta(seconds=10)
        for _ in range(REPORT_LIMIT):
            await self._tell(["Nobody"])
        await self._tell(self.alpha)
        self.assertEqual(await self._marks(), {1: self.alpha.id})
        self.now += timedelta(seconds=10)
        await self._tell(self.alpha)
        self.assertEqual(await self._marks(), {1: self.alpha.id, 2: self.alpha.id})

    async def test_a_state_is_shown_once_it_is_two_minutes_old(self) -> None:
        captain = await self._captain()
        (one, two), (foe, _) = self._names(self.alpha), self._names(self.bravo)
        feed = [
            {"at": 40, "player": one, "victim": foe},
            {"at": 90, "player": foe, "victim": two},
            {"at": 95, "player": "Nobody", "victim": foe},
        ]
        await self._tell(
            self.alpha,
            map_=self.maps[1].aliases[0],
            state=self._state(ready=[two, foe, "Nobody"], feed=feed),
            identity=captain,
        )

        self.now += timedelta(seconds=119)
        organizer = self._request(permissions=("log.create", "cast.control"))["identity"]
        # A captain is a player, and an organizer may be one.
        for identity in (None, captain, organizer):
            read = await self._live(identity=identity)
            self.assertEqual(read.model_dump(), {"delay_s": 120, "silent_s": None, "state": None})

        self.now += timedelta(seconds=1)
        self.assertEqual(
            (await self._live()).model_dump(),
            {
                "delay_s": 120,
                "silent_s": 0,
                "state": {
                    "map": self.maps[1].name,
                    "time": 100,
                    "round": 1,
                    "finished": False,
                    "sides": [
                        {"team_id": self.alpha.id, "score": 1, "kills": 3, "ready": ["out"]},
                        {"team_id": self.bravo.id, "score": 0, "kills": 2, "ready": ["in"]},
                    ],
                    # A name nobody on the rosters answers to comes from a client and is never shown.
                    "feed": [
                        {"at": 40, "team_id": self.alpha.id, "player": "in", "victim": "in"},
                        {"at": 90, "team_id": self.bravo.id, "player": "in", "victim": "out"},
                    ],
                },
            },
        )
        # Neither the scenes nor their events hear of a match that is not on air.
        self.assertEqual((self.emitted, (await self._public()).revision), ([], 0))

    async def test_the_newest_state_past_the_delay_is_the_one_shown(self) -> None:
        for time in (100, 160, 220):
            await self._tell(self.alpha, map_="a map nobody knows", state=self._state(time=time))
            self.now += timedelta(seconds=60)
        # 180 s after the first, 60 s after the last.
        read = await self._live()
        self.assertEqual((read.state.time, read.state.map, read.silent_s), (160, None, 0))
        self.now += timedelta(seconds=100)
        read = await self._live()
        self.assertEqual((read.state.time, read.silent_s), (220, 40))
        # Sixteen minutes after the last word there is nothing more to show.
        self.assertEqual(await self.redis.ttl(f"cast:match:{self.first.id}"), LIVE_KEEP_S)

    async def test_the_same_state_told_again_does_not_hide_the_first(self) -> None:
        await self._tell(self.alpha, state=self._state())
        self.now += timedelta(seconds=60)
        await self._tell(self.alpha, state=self._state())
        self.now += timedelta(seconds=60)
        self.assertEqual((await self._live()).silent_s, 0)

    async def test_a_report_older_than_the_longest_delay_is_forgotten(self) -> None:
        await self._tell(self.alpha, state=self._state())
        self.now += timedelta(seconds=LIVE_KEEP_S)
        await self._tell(self.alpha, state=self._state())
        self.assertEqual(await self.redis.zcard(f"cast:match:{self.first.id}"), 1)

    async def test_a_fresh_report_does_not_bring_an_expired_one_back(self) -> None:
        """Else the page would tell that the lobby has just spoken."""
        await self._tell(self.alpha, state=self._state(time=100))
        self.now += timedelta(seconds=LIVE_KEEP_S - 10)
        await self._tell(self.alpha, state=self._state(time=1000))
        self.assertEqual((await self._live()).state.time, 100)
        self.now += timedelta(seconds=10)
        self.assertIsNone((await self._live()).state)

    async def _shown(self) -> tuple[Any, ...]:
        """The report told last, once it may be seen: map, time, finished, score."""
        self.now += timedelta(seconds=120)
        state = (await self._live()).state
        self.now -= timedelta(seconds=120)
        return state.map, state.time, state.finished, [side.score for side in state.sides]

    async def test_a_late_report_neither_reopens_a_map_nor_takes_a_score_back(self) -> None:
        one, two = self.maps[0].name, self.maps[1].name
        await self._tell(self.alpha, map_=one, state=self._state(time=500, score=[1, 0]))
        self.now += timedelta(seconds=1)
        # Match time stands still between rounds.
        await self._tell(self.alpha, map_=one, state=self._state(time=500, score=[2, 0]))
        self.now += timedelta(seconds=1)
        await self._tell(self.alpha, map_=one, state=self._state(time=500, score=[1, 0]))
        self.assertEqual(await self._shown(), (one, 500, False, [2, 0]))

        await self._tell(self.alpha, map_=one, state=self._state(time=500, score=[2, 0], finished=True))
        for late in ({"time": 495}, {"time": 500, "score": [2, 0]}):
            self.now += timedelta(seconds=1)
            # The other captain made a log of the same map: his players come first in it.
            await self._tell(self.bravo, log="other.txt", map_=one, state=self._state(**late))
        self.assertEqual(await self._shown(), (one, 500, True, [2, 0]))

        # The next map is no late report.
        await self._tell(self.alpha, log="2.txt", map_=two, state=self._state(time=3, score=[0, 0]))
        self.assertEqual(await self._shown(), (two, 3, False, [0, 0]))

    async def test_a_map_played_again_starts_a_minute_after_the_last_word_of_the_first_time(self) -> None:
        name = self.maps[0].name
        await self._tell(self.alpha, map_=name, state=self._state(time=500, finished=True))
        self.now += timedelta(seconds=59)
        await self._tell(self.alpha, log="2.txt", map_=name, state=self._state(time=3))
        self.assertEqual((await self._shown())[1:3], (500, True))
        self.now += timedelta(seconds=1)
        await self._tell(self.alpha, log="2.txt", map_=name, state=self._state(time=5))
        self.assertEqual((await self._shown())[1:3], (5, False))

    async def test_the_late_end_of_a_map_does_not_replace_the_next_one(self) -> None:
        """Its host tells it up to three times, and another host may have begun the next map meanwhile."""
        one, two = self.maps[0].name, self.maps[1].name
        end = self._state(time=500, finished=True)
        await self._tell(self.alpha, map_=one, state=self._state(time=495))
        self.now += timedelta(seconds=30)
        await self._tell(self.bravo, log="2.txt", map_=two, state=self._state(time=3))
        self.now += timedelta(seconds=59)
        await self._tell(self.alpha, map_=one, state=end)
        self.assertEqual((await self._shown())[:3], (two, 3, False))

        # Nobody has told of anything for a minute: the end of another map is news.
        self.now += timedelta(seconds=1)
        await self._tell(self.alpha, map_=one, state=end)
        self.assertEqual((await self._shown())[:3], (one, 500, True))

    async def test_two_reports_at_once_leave_the_further_one(self) -> None:
        def told(time: int) -> LiveMatchState:
            return LiveMatchState(map=None, time=time, round=1, finished=False, sides=[], feed=[])

        look, further = Pipeline.zrange, [told(100)]

        async def overtaken(pipe: Pipeline, *args: Any, **kwargs: Any) -> Any:
            found = await look(pipe, *args, **kwargs)
            if further:  # between the look of the first report and its write
                await live_match_service.keep(self.redis, self.first.id, further.pop(), self.now)
            return found

        with patch.object(Pipeline, "zrange", overtaken):
            await live_match_service.keep(self.redis, self.first.id, told(90), self.now + timedelta(seconds=1))
        self.now += timedelta(seconds=121)
        self.assertEqual((await self._live()).state.time, 100)

    async def test_the_delay_of_the_players_streams_holds_the_state_too(self) -> None:
        self.cup.pov_stream_delay_s = 300
        await self.session.flush()
        await self._tell(self.alpha, state=self._state())
        self.now += timedelta(seconds=299)
        read = await self._live()
        self.assertEqual((read.delay_s, read.silent_s, read.state), (300, None, None))
        self.now += timedelta(seconds=1)
        self.assertEqual((await self._live()).state.time, 100)

        # A shorter one does not: the page tells who has an ultimate.
        self.cup.pov_stream_delay_s = 30
        await self.session.flush()
        self.assertEqual((await self._live()).delay_s, 120)

    async def test_nobody_reports_a_match_he_may_not_upload_a_log_for(self) -> None:
        await self._captain()
        other = models.Workspace(slug=f"other-{self.tag}", name="other", disciplines_enabled=[DISCIPLINE])
        await self._add(other)
        account = AuthUser(email=f"o-{self.tag}@example.com", username=f"o-{self.tag}")
        await self._add(account)
        player = await self.session.scalar(
            sa.select(models.User.auth_user_id).where(models.User.name == f"Bravo-in-{self.tag}")
        )
        organizer = self._request(permissions=("log.create", "cast.control"))["identity"]
        organizer["workspaces"][0]["workspace_id"] = other.id
        for identity, workspace_id, status in (
            (organizer, self.ws.id, 403),
            # Through his own community, where he may do it.
            (organizer, other.id, 404),
            ({"user_id": player}, self.ws.id, 403),
            ({"user_id": account.id}, self.ws.id, 403),
        ):
            with self.subTest(identity=identity, workspace_id=workspace_id):
                with self.assertRaises(HTTPException) as ctx:
                    await self._tell(self.alpha, state=self._state(), workspace_id=workspace_id, identity=identity)
                self.assertEqual(ctx.exception.status_code, status)
        self.assertEqual(await self.redis.keys("cast:match:*"), [])

    async def test_a_state_of_other_teams_changes_nothing(self) -> None:
        alpha = self._names(self.alpha)
        for team, opponents in ((["Nobody"], alpha), (alpha, ["Nobody"]), (alpha[:1], alpha[1:])):
            await self._tell(team, opponents=opponents, state=self._state())
        self.assertEqual(await self.redis.keys("cast:match:*"), [])

    async def test_on_air_a_state_touches_nothing_of_the_broadcast(self) -> None:
        await self._on_air()
        before = await self._public()
        await self._tell(self.alpha, state=self._state(finished=True))
        after = await self._public()
        self.assertEqual(before.model_dump(exclude={"server_time"}), after.model_dump(exclude={"server_time"}))
        self.assertEqual((self.emitted, await self._moments()), ([], []))
        self.now += timedelta(seconds=120)
        self.assertTrue((await self._live()).state.finished)

    async def test_the_match_of_a_hidden_tournament_is_404(self) -> None:
        await self._tell(self.alpha, state=self._state())
        self.cup.is_hidden = True
        await self.session.flush()
        self.now += timedelta(seconds=120)
        with self.assertRaises(HTTPException) as ctx:
            await self._live()
        self.assertEqual(ctx.exception.status_code, 404)

    async def test_a_report_tells_one_thing(self) -> None:
        streak = self._streak(self._names(self.alpha)[0])
        for told in ({}, {"won": True, "state": self._state()}, {"kills": streak, "state": self._state()}):
            with self.assertRaises(ValidationError):
                await rpc.cast_live(
                    self.session,
                    self.redis,
                    {
                        **self._request(log="1.txt", map=None, team=["a"], opponents=["b"], **told),
                        "encounter_id": str(self.first.id),
                    },
                )
