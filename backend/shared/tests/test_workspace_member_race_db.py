"""Two transactions that add one player to one community at once get one membership."""

from __future__ import annotations

import asyncio

import sqlalchemy as sa

from shared import models
from shared.repository import get_or_create_workspace_member
from shared.tests.encounter_writer_case import EncounterWriterCase


class WorkspaceMemberRaceTests(EncounterWriterCase):
    async def test_the_second_waits_for_the_first_and_returns_its_row(self) -> None:
        member = models.WorkspaceMember
        workspace_id, player_id = self.ids["ws"], self.users[0]
        async with self.Session() as s:
            await s.execute(sa.delete(member).where(member.id == self.ids["m0"]))
            await s.commit()

        async def second() -> int:
            async with self.Session() as s, s.begin():
                return (await get_or_create_workspace_member(s, workspace_id=workspace_id, player_id=player_id)).id

        async with self.Session() as s, s.begin():
            first = (await get_or_create_workspace_member(s, workspace_id=workspace_id, player_id=player_id)).id
            racing = asyncio.create_task(second())
            done, _ = await asyncio.wait({racing}, timeout=0.5)
            self.assertFalse(done, "the second insert must wait for the uncommitted first")
        self.assertEqual(first, await asyncio.wait_for(racing, 10))
