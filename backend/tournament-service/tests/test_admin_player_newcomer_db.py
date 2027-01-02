"""A player added by hand gets the newcomer flags the balancer's export would give, unless the client sends its own."""

from __future__ import annotations

from datetime import UTC, datetime

from shared.models import User
from shared.models.tournament.team import Team
from shared.models.tournament.tournament import Tournament
from shared.schemas.role import RoleRef
from src import schemas
from src.services.admin.team import team_service
from tests._encounter_layer import EncounterLayerCase

TANK, SUPPORT = (RoleRef(dimension="player_role", role=role) for role in ("tank", "support"))


class AdminPlayerNewcomerTests(EncounterLayerCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        async with self.Session() as s:
            users = [User(name=f"newcomer-{self.workspace_id}-{index}") for index in range(2)]
            earlier = Tournament(
                workspace_id=self.workspace_id,
                name="Earlier",
                slug=f"earlier-{self.workspace_id}",
                start_date=datetime(2020, 1, 1, tzinfo=UTC),
            )
            s.add_all([*users, earlier])
            await s.flush()
            team = Team(tournament_id=earlier.id, name="old", balancer_name="old")
            s.add(team)
            await s.commit()
            self.veteran, self.rookie = (user.id for user in users)
            self.earlier, self.earlier_team = earlier.id, team.id
        await self._add(self.veteran, role=TANK, tournament_id=self.earlier, team_id=self.earlier_team)

    async def _add(self, user_id: int, **fields) -> tuple[bool, bool]:
        data = {"name": "p", "tournament_id": self.tournament_id, "team_id": self.teams[0], **fields}
        async with self.Session() as s:
            player = await team_service.create_player(s, schemas.PlayerCreate(user_id=user_id, **data))
            return player.is_newcomer, player.is_newcomer_role

    async def test_omitted_flags_follow_the_history(self) -> None:
        self.assertEqual((True, True), await self._add(self.rookie, role=TANK, is_substitution=True))
        self.assertEqual((False, False), await self._add(self.veteran, role=TANK))
        self.assertEqual((False, True), await self._add(self.veteran, role=SUPPORT, team_id=self.teams[1]))

    async def test_a_sent_flag_wins_and_the_other_is_still_worked_out(self) -> None:
        self.assertEqual((False, True), await self._add(self.rookie, role=TANK, is_newcomer=False))
        self.assertEqual((True, False), await self._add(self.veteran, role=TANK, is_newcomer=True))
