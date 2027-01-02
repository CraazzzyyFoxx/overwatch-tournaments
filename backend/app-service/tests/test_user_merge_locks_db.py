"""A merge and whoever else writes the source's tournaments, logs and matches never wait for each other in a circle."""

from __future__ import annotations

import asyncio

import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.core.errors import ApiHTTPException
from shared.repository import get_or_create_workspace_member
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

    async def _request(self) -> schemas.UserMergeExecuteRequest:
        source_id, target_id = self.users[:2]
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
        async with self.Session() as s:
            result = models.ParticipantResult
            self.assertEqual(
                [(self.ids["m1"], self.ids["team0"])],
                [
                    tuple(row)
                    for row in await s.execute(
                        sa.select(result.workspace_member_id, result.final_team_id).where(
                            result.tournament_id == self.ids["t"]
                        )
                    )
                ],
            )

    async def test_a_tournament_delete_gets_the_source_players_logs(self) -> None:
        await self._merge_during_a_delete(models.Tournament, tournament_id=self.ids["t"])

    async def test_a_team_delete_gets_the_source_players_matches(self) -> None:
        await self._merge_during_a_delete(models.Team, team_id=self.ids["team0"])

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
