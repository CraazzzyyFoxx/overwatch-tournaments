"""A delete waits for whoever writes the statistics it is about to take, before its cascade starts."""

from __future__ import annotations

import sqlalchemy as sa

from shared import models
from shared.services.stats_owner_delete import lock_owner_delete
from shared.tests.encounter_writer_case import EncounterWriterCase


class OwnerDeleteLockTests(EncounterWriterCase):
    async def test_every_root_locks_the_statistics_under_it(self) -> None:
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
            game = models.EncounterGame(encounter_id=ids["e"], position=1)
            seat = models.EncounterTeam(
                encounter_id=ids["e"], tournament_id=ids["t"], team_id=ids["team0"], slot=1, name="T0"
            )
            job = models.IngestJob(
                workspace_id=ids["ws"],
                discipline="overwatch",
                source_kind="manual",
                content_hash="a" * 64,
                raw_ref="raw",
                status=models.IngestJobStatus.DONE,
                uploader_user_id=self.users[0],
                hint_encounter_id=ids["e"],
            )
            match = models.StatsMatch(
                workspace_id=ids["ws"], discipline="overwatch", encounter_id=ids["e"], map_entity_id=catalog_map
            )
            s.add_all([game, seat, job, match])
            await s.flush()
            s.add(
                models.StatsMatchTeam(
                    match_id=match.id, encounter_id=ids["e"], encounter_team_id=seat.id, source_position=1
                )
            )
            await s.flush()
            s.add(
                models.StatsMatchPlayer(
                    match_id=match.id,
                    encounter_team_id=seat.id,
                    workspace_member_id=ids["m0"],
                    handle_snapshot="p0",
                )
            )
            await s.commit()
            rows = {
                models.Encounter: ids["e"],
                models.EncounterGame: game.id,
                models.IngestJob: job.id,
                models.StatsMatch: match.id,
                models.WorkspaceMember: ids["m0"],
            }
        parents = {models.Encounter, models.EncounterGame}
        for root, expected in (
            ({"encounter_id": ids["e"]}, {*parents, models.IngestJob, models.StatsMatch}),
            ({"tournament_id": ids["t"]}, {*parents, models.IngestJob, models.StatsMatch}),
            ({"workspace_id": ids["ws"]}, {*parents, models.IngestJob, models.StatsMatch, models.WorkspaceMember}),
            ({"team_id": ids["team0"]}, {models.StatsMatch}),
            ({"user_id": self.users[0]}, {models.IngestJob, models.StatsMatch, models.WorkspaceMember}),
        ):
            with self.subTest(root):
                async with self.Session() as deleting, self.Session() as writing:
                    await lock_owner_delete(deleting, **root)
                    locked = {
                        model
                        for model, row_id in rows.items()
                        if await writing.scalar(
                            sa.select(model.id).where(model.id == row_id).with_for_update(skip_locked=True)
                        )
                        is None
                    }
                self.assertEqual(expected, locked)
