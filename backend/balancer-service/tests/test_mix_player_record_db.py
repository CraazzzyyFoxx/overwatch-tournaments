"""One player's mix record, read across communities (``MixRatingRepository``)."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
for candidate in (str(REPO_BACKEND_ROOT), str(REPO_BACKEND_ROOT / "balancer-service")):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

import sqlalchemy as sa  # noqa: E402

from shared import models  # noqa: E402
from shared.disciplines import DISCIPLINES  # noqa: E402
from shared.domain.encounter_scoring import WINS_END_FORMULA  # noqa: E402
from shared.repository.mix_rating import MixRatingRepository  # noqa: E402
from shared.repository.roles import CatalogRoleRepository  # noqa: E402
from shared.tests.encounter_writer_case import EncounterWriterCase  # noqa: E402
from src.services.custom_game import CustomGameService  # noqa: E402
from src.services.mix_rounds import (  # noqa: E402
    MixMatchDraft,
    MixMatchSeat,
    MixResultDraft,
    record_mix_result,
    start_mix_match,
)


class MixPlayerRecordTests(EncounterWriterCase):
    """The player is ``users[0]``; they win against ``users[1]`` unless a round says otherwise."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.rating = MixRatingRepository()
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Workspace)
                .where(models.Workspace.id == self.ids["ws"])
                .values(verification_status="verified", disciplines_enabled=["overwatch", "lol"])
            )
            await s.commit()
        self.home = await self._mix(self.ids["ws"], [self.ids["m0"], self.ids["m1"]])

    async def _mix(self, workspace_id: int, members: list[int], discipline: str = "overwatch") -> dict:
        async with self.Session() as s:
            if discipline != "overwatch":
                await CatalogRoleRepository().project_module(s, DISCIPLINES[discipline])
            rule = models.ScoringRule(
                workspace_id=workspace_id, preset="wins", game_formula="win", end_formula=WINS_END_FORMULA
            )
            s.add(rule)
            await s.flush()
            game = models.CustomGame(
                workspace_id=workspace_id, discipline=discipline, name=f"Mix {discipline}", scoring_rule_id=rule.id
            )
            s.add(game)
            await s.commit()
            return {"game": game, "members": members}

    async def _elsewhere(self, **workspace: object) -> dict:
        """A mix of another community the same two players are members of."""
        async with self.Session() as s:
            tag = f"rating-{self.ids['ws']}-{len(self.workspaces)}"
            other = models.Workspace(slug=tag, name=tag, disciplines_enabled=["overwatch"], **workspace)
            s.add(other)
            await s.flush()
            self.workspaces.append(other.id)
            members = [models.WorkspaceMember(workspace_id=other.id, player_id=user) for user in self.users[:2]]
            s.add_all(members)
            await s.commit()
            ids = [member.id for member in members]
        return await self._mix(other.id, ids)

    async def _start(self, mix: dict) -> int:
        game, (first, second) = mix["game"], mix["members"]
        async with self.Session() as s:
            encounter = await start_mix_match(
                s,
                MixMatchDraft(
                    custom_game_id=game.id,
                    workspace_id=game.workspace_id,
                    discipline=game.discipline,
                    scoring_rule_id=game.scoring_rule_id,
                    map_id=None,
                    names=("A", "B"),
                    seats=((MixMatchSeat(first, "A", None, 0),), (MixMatchSeat(second, "B", None, 0),)),
                ),
            )
            await s.commit()
            return encounter.id

    async def _record(self, mix: dict, *, winner: int | None = 1, encounter_id: int | None = None) -> int:
        encounter_id = encounter_id or await self._start(mix)
        async with self.Session() as s:
            await record_mix_result(
                s,
                MixResultDraft(
                    encounter_id=encounter_id,
                    lobby_index=0,
                    names=("A", "B"),
                    lineup_first_team=frozenset(mix["members"][:1]),
                    winner=winner,
                    points_per_win_applied=None,
                    rank_deltas={},
                    ranks_before={},
                    busy=frozenset(),
                    recorder_player_id=None,
                ),
            )
            await s.commit()
        return encounter_id

    async def _tally(self, *, player: int = 0, workspace_id: int | None = None) -> tuple[int, int] | None:
        """``(games, wins)`` of the player: the database is shared, so other people's rows are not asserted."""
        async with self.Session() as s:
            rows = await self.rating.win_tallies(s, discipline="overwatch", workspace_id=workspace_id)
        return {row.player_id: (row.games, row.wins) for row in rows}.get(self.users[player])

    async def _last(self, *, workspace_id: int | None = None, limit: int = 5) -> list[tuple]:
        async with self.Session() as s:
            rows = await self.rating.last_matches(
                s, player_id=self.users[0], discipline="overwatch", workspace_id=workspace_id, limit=limit
            )
        return [(row.custom_game_id, row.own_score, row.other_score) for row in rows]

    async def test_a_record_counts_recorded_rounds_of_its_game_only(self) -> None:
        await self._record(self.home)
        await self._record(self.home, winner=2)
        await self._record(self.home, winner=None)
        await self._start(self.home)
        await self._record(await self._mix(self.ids["ws"], self.home["members"], "lol"))

        self.assertEqual((3, 1), await self._tally())
        self.assertEqual((3, 1), await self._tally(player=1))
        self.assertIsNone(await self._tally(player=2))
        self.assertEqual(3, len(await self._last()))

    async def test_hidden_and_unverified_communities_are_left_out_of_all(self) -> None:
        """And so is one that turned this game off: the rating page does not show its board either."""
        await self._record(self.home)
        trusted = await self._elsewhere(verification_status="trusted")
        hidden = await self._elsewhere(verification_status="verified", is_hidden=True)
        unverified = await self._elsewhere()
        game_off = await self._elsewhere(verification_status="verified")
        for mix in (trusted, hidden, unverified, game_off):
            await self._record(mix)
        async with self.Session() as s:
            await s.execute(
                sa.update(models.Workspace)
                .where(models.Workspace.id == game_off["game"].workspace_id)
                .values(disciplines_enabled=["lol"])
            )
            await s.commit()

        self.assertEqual((2, 2), await self._tally())
        self.assertEqual([trusted["game"].id, self.home["game"].id], [mix_id for mix_id, *_ in await self._last()])

    async def test_a_community_asked_for_by_id_counts_its_own_mixes(self) -> None:
        await self._record(self.home)
        hidden = await self._elsewhere(verification_status="unverified", is_hidden=True)
        await self._record(hidden, winner=2)
        await self._record(hidden)

        workspace_id = hidden["game"].workspace_id
        self.assertEqual((2, 1), await self._tally(workspace_id=workspace_id))
        self.assertEqual(
            [(hidden["game"].id, 1.0, 0.0), (hidden["game"].id, 0.0, 1.0)], await self._last(workspace_id=workspace_id)
        )
        self.assertEqual((1, 1), await self._tally(workspace_id=self.ids["ws"]))

    async def test_the_last_five_come_newest_recorded_first(self) -> None:
        """Two lobbies' matches are recorded in any order, so the first one started may be the last result."""
        first = await self._start(self.home)
        other = await self._mix(self.ids["ws"], self.home["members"])
        for _ in range(5):
            await self._record(other, winner=2)
        await self._record(self.home, encounter_id=first)

        mine = self.users[0]
        async with self.Session() as s:
            record = await CustomGameService().player_record(
                s, player_id=mine, discipline="overwatch", workspace_id=self.ids["ws"]
            )

        self.assertEqual(
            (6, 1, 2, 2, 3), tuple(record[key] for key in ("games", "wins", "place", "ranked", "min_games"))
        )
        self.assertEqual(
            [("win", self.home["game"].id), *[("loss", other["game"].id)] * 4],
            [(match["outcome"], match["custom_game_id"]) for match in record["last"]],
        )
        self.assertEqual({"outcome", "custom_game_id", "mix_name", "played_at"}, set(record["last"][0]))
        self.assertEqual("Mix overwatch", record["last"][0]["mix_name"])

        async with self.Session() as s:
            nobody = await CustomGameService().player_record(
                s, player_id=self.users[3], discipline="overwatch", workspace_id=self.ids["ws"]
            )
        self.assertEqual({"games": 0, "wins": 0, "place": None, "ranked": 2, "min_games": 3, "last": []}, nobody)
