"""The game's log on the broadcast, on real PostgreSQL: who may report it, which map it marks, plates and moments."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException as HTTPException
from shared.models.identity.auth_user import AuthUser
from shared.models.stream.cast import CastMoment, CastState
from src.rpc import cast as rpc
from src.services import cast as cast_module
from src.services import cast_live as live_module
from src.services.cast import REPORT_LIMIT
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
        for module in (cast_module, live_module):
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
        encounter: models.Encounter | None = None,
        identity: dict[str, Any] | None = None,
    ) -> None:
        request = self._request(
            log=log,
            map=map_,
            team=team if isinstance(team, list) else self._names(team),
            opponents=opponents or self._names(self.alpha if team is self.bravo else self.bravo),
            **({"kills": kills} if kills else {"won": True}),
        )
        request["encounter_id"] = str((encounter or self.first).id)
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
