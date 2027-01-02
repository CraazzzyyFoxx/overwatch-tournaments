"""A merge and whoever else writes the source's tournaments, logs and matches never wait for each other in a circle."""

from __future__ import annotations

import asyncio
import contextlib
from unittest.mock import patch

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.errors import ApiHTTPException
from shared.repository import TournamentRepository, get_or_create_workspace_member
from shared.services.participant_result import write_participant_results
from shared.services.stats_owner_delete import lock_owner_delete
from shared.testing import configure_test_cache
from shared.tests.encounter_writer_case import EncounterWriterCase
from src import schemas
from src.services.admin.user_merge import UserMergeService


class UserMergeLockTests(EncounterWriterCase):
    async def asyncSetUp(self) -> None:
        """The source played a finished tournament and uploaded the log of the match observed there."""
        configure_test_cache()
        await super().asyncSetUp()
        ids = self.ids
        async with self.Session() as s:
            catalog_map = await s.scalar(
                sa.select(models.CatalogEntity.id)
                .where(models.CatalogEntity.kind == "map", models.CatalogEntity.discipline == "overwatch")
                .limit(1)
            )
            if catalog_map is None:
                entity = models.CatalogEntity(discipline="overwatch", kind="map", slug="lock-map", name="Lock map")
                s.add(entity)
                await s.flush()
                catalog_map = entity.id
            seat = models.EncounterTeam(
                encounter_id=ids["e"], tournament_id=ids["t"], team_id=ids["team0"], slot=1, name="T0"
            )
            self.job = models.IngestJob(
                workspace_id=ids["ws"],
                discipline="overwatch",
                source_kind="manual",
                content_hash="a" * 64,
                raw_ref="raw",
                status=models.IngestJobStatus.DONE,
                uploader_user_id=self.users[0],
                hint_tournament_id=ids["t"],
            )
            self.match = models.StatsMatch(
                workspace_id=ids["ws"], discipline="overwatch", encounter_id=ids["e"], map_entity_id=catalog_map
            )
            player = models.Player(
                tournament_id=ids["t"], team_id=ids["team0"], workspace_member_id=ids["m0"], name="p0"
            )
            s.add_all([seat, self.job, self.match, player])
            await s.flush()
            s.add(
                models.StatsMatchTeam(
                    match_id=self.match.id, encounter_id=ids["e"], encounter_team_id=seat.id, source_position=1
                )
            )
            await s.flush()
            s.add(
                models.StatsMatchPlayer(
                    match_id=self.match.id,
                    encounter_team_id=seat.id,
                    workspace_member_id=ids["m0"],
                    handle_snapshot="p0",
                )
            )
            await s.execute(
                sa.update(models.Tournament)
                .where(models.Tournament.id == ids["t"])
                .values(status=enums.TournamentStatus.COMPLETED, is_finished=True)
            )
            await write_participant_results(s, ids["t"])
            await s.commit()

    async def _request(self, pair: int = 0) -> schemas.UserMergeExecuteRequest:
        source_id, target_id = self.users[pair * 2 : pair * 2 + 2]
        async with self.Session() as s:
            preview = await UserMergeService().preview_merge(
                s, schemas.UserMergePreviewRequest(source_user_id=source_id, target_user_id=target_id)
            )
        return schemas.UserMergeExecuteRequest(
            source_user_id=source_id,
            target_user_id=target_id,
            preview_fingerprint=preview.preview_fingerprint,
            field_policy={},
            identity_selection={},
        )

    async def _merge(self, request: schemas.UserMergeExecuteRequest) -> schemas.UserMergeExecuteResponse:
        async with self.Session() as s:
            return await UserMergeService().execute_merge(s, request, operator_auth_user_id=None)

    async def _merge_during_a_delete(self, model: type, **root: int) -> None:
        request = await self._request()
        async with self.Session() as deleting:
            await deleting.execute(sa.select(model.id).where(model.id.in_(root.values())).with_for_update())
            merging = asyncio.create_task(self._merge(request))
            done, _ = await asyncio.wait({merging}, timeout=1)
            self.assertFalse(done, "the merge needs the row the delete holds")
            await asyncio.wait_for(lock_owner_delete(deleting, **root), 10)
            await deleting.rollback()
        await asyncio.wait_for(merging, 10)

    async def _results(self) -> list[tuple[int, int]]:
        result = models.ParticipantResult
        async with self.Session() as s:
            rows = await s.execute(
                sa.select(result.workspace_member_id, result.final_team_id)
                .where(result.tournament_id == self.ids["t"])
                .order_by(result.workspace_member_id)
            )
            return [tuple(row) for row in rows]

    async def test_a_tournament_delete_gets_the_source_players_logs(self) -> None:
        await self._merge_during_a_delete(models.Tournament, tournament_id=self.ids["t"])
        self.assertEqual([(self.ids["m1"], self.ids["team0"])], await self._results())

    async def test_a_team_delete_gets_the_source_players_matches(self) -> None:
        await self._merge_during_a_delete(models.Team, team_id=self.ids["team0"])
        self.assertEqual([(self.ids["m1"], self.ids["team0"])], await self._results())

    async def test_a_delete_of_a_team_the_source_only_captains_gets_their_matches(self) -> None:
        team, tournament = models.Team, models.Tournament
        async with self.Session() as s:
            await s.execute(
                sa.update(tournament)
                .where(tournament.id == self.ids["t"])
                .values(status=enums.TournamentStatus.LIVE, is_finished=False)
            )
            await write_participant_results(s, self.ids["t"])
            await s.execute(sa.delete(models.Player).where(models.Player.tournament_id == self.ids["t"]))
            await s.execute(sa.update(team).where(team.id == self.ids["team0"]).values(captain_id=self.users[0]))
            await s.commit()

        await self._merge_during_a_delete(team, team_id=self.ids["team0"])

        async with self.Session() as s:
            self.assertEqual(
                self.users[1], await s.scalar(sa.select(team.captain_id).where(team.id == self.ids["team0"]))
            )

    async def test_two_merges_rewrite_the_results_of_one_tournament_in_turn(self) -> None:
        async with self.Session() as s:
            s.add(
                models.Player(
                    tournament_id=self.ids["t"],
                    team_id=self.ids["team1"],
                    workspace_member_id=self.ids["m2"],
                    name="p2",
                )
            )
            await write_participant_results(s, self.ids["t"])
            await s.commit()
        requests = [await self._request(pair) for pair in (0, 1)]
        rewrite, both = UserMergeService._repoint_player_workspace_members, asyncio.Barrier(2)

        async def together(service, session, **players):
            """Each merge has moved its own result row; the rewrite below deletes the other's."""
            with contextlib.suppress(TimeoutError, asyncio.BrokenBarrierError):
                await asyncio.wait_for(both.wait(), 1)
            return await rewrite(service, session, **players)

        with patch.object(UserMergeService, "_repoint_player_workspace_members", together):
            await asyncio.wait_for(asyncio.gather(*(self._merge(request) for request in requests)), 20)

        self.assertEqual(
            [(self.ids["m1"], self.ids["team0"]), (self.ids["m3"], self.ids["team1"])], await self._results()
        )

    async def test_a_merge_waits_for_a_standings_correction(self) -> None:
        request = await self._request()
        async with self.Session() as correcting:
            await TournamentRepository().lock_for_computation(correcting, self.ids["t"])
            await correcting.execute(
                sa.delete(models.ParticipantResult).where(models.ParticipantResult.tournament_id == self.ids["t"])
            )
            merging = asyncio.create_task(self._merge(request))
            done, _ = await asyncio.wait({merging}, timeout=1)
            self.assertFalse(done, "the merge rewrites what the correction holds")
            await asyncio.wait_for(write_participant_results(correcting, self.ids["t"]), 10)
            await correcting.commit()
        await asyncio.wait_for(merging, 10)
        self.assertEqual([(self.ids["m1"], self.ids["team0"])], await self._results())

    async def test_a_merge_refuses_while_a_log_is_ingested_and_passes_after_it(self) -> None:
        """The ingest holds its log or the match it replaces, and then makes the target a member of the community."""
        async with self.Session() as s:
            await s.execute(sa.delete(models.WorkspaceMember).where(models.WorkspaceMember.id == self.ids["m1"]))
            await s.commit()
        request = await self._request()
        for row in (self.job, self.match):
            with self.subTest(type(row).__name__):
                async with self.Session() as ingesting:
                    await ingesting.execute(sa.select(type(row).id).where(type(row).id == row.id).with_for_update())
                    merging = asyncio.create_task(self._merge(request))
                    await asyncio.wait({merging}, timeout=1)
                    await asyncio.wait_for(
                        get_or_create_workspace_member(ingesting, workspace_id=self.ids["ws"], player_id=self.users[1]),
                        10,
                    )
                    await ingesting.rollback()
                with self.assertRaises(ApiHTTPException) as caught:
                    await merging
                self.assertEqual("merge_logs_busy", caught.exception.detail[0]["code"])

        result = await self._merge(request)

        self.assertEqual(self.users[1], result.surviving_target_user_id)
