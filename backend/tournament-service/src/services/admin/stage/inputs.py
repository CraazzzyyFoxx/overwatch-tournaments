"""Stage item inputs, one row at a time: create, edit, move between items and slots, delete."""

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from src import schemas
from src.services.admin.stage.base import StageServiceBase
from src.services.tournament.events import enqueue_tournament_recalculation


class StageInputsMixin(StageServiceBase):
    async def _assert_input_assignable(
        self,
        session: AsyncSession,
        *,
        stage_id: int,
        stage_item_id: int,
        tournament_id: int,
        team_id: int | None,
        slot: int | None,
        exclude_input_id: int | None = None,
    ) -> models.StageItemInput | None:
        """The invariants every seed slot has to satisfy, whoever writes it.

        Creation and editing both go through here, so neither can write a second
        input on one slot, or a team from a different tournament (the FK only
        proves the team exists).

        Returns the OTHER input of this stage that already holds ``team_id``, if
        there is one -- editing swaps the two teams, creating has nothing to swap
        with and refuses.
        """
        if slot is not None:
            slot_filters = [
                models.StageItemInput.stage_item_id == stage_item_id,
                models.StageItemInput.slot == slot,
            ]
            if exclude_input_id is not None:
                slot_filters.append(models.StageItemInput.id != exclude_input_id)
            taken = await session.scalar(self.stage_item_input_repo.select().where(*slot_filters).limit(1))
            if taken is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=Refusal("seed_slot_taken", f"Slot {slot} is already used in this stage item", slot=slot),
                )

        if team_id is None:
            return None

        team = await self.team_repo.get(session, team_id)
        if team is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Team not found")
        if team.tournament_id != tournament_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=Refusal("team_wrong_tournament", "Team does not belong to this tournament"),
            )

        # Analytical: joins StageItem to scope the duplicate-team check to the
        # whole stage rather than the one item the input belongs to.
        duplicate_filters = [
            models.StageItem.stage_id == stage_id,
            models.StageItemInput.team_id == team_id,
        ]
        if exclude_input_id is not None:
            duplicate_filters.append(models.StageItemInput.id != exclude_input_id)
        return await session.scalar(
            self.stage_item_input_repo.select()
            .join(models.StageItem, models.StageItemInput.stage_item_id == models.StageItem.id)
            .where(*duplicate_filters)
            .limit(1)
        )

    async def create_stage_item_input(
        self,
        session: AsyncSession,
        stage_item_id: int,
        data: schemas.StageItemInputCreate,
    ) -> models.StageItemInput:
        await self._lock_stage(session, (await self.get_stage_item(session, stage_item_id)).stage_id)
        # Re-read under the lock: a format change may have replaced the item meanwhile.
        stage_item = await self.stage_item_repo.get(
            session, stage_item_id, options=[selectinload(models.StageItem.stage)], populate_existing=True
        )
        if not stage_item:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage item not found")
        tournament_id = stage_item.stage.tournament_id
        duplicate = await self._assert_input_assignable(
            session,
            stage_id=stage_item.stage_id,
            stage_item_id=stage_item_id,
            tournament_id=tournament_id,
            team_id=data.team_id,
            slot=data.slot,
        )
        if duplicate is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=Refusal(
                    "team_already_in_stage",
                    "Selected team is already assigned in this stage; replace a populated slot to swap teams",
                ),
            )
        inp = models.StageItemInput(stage_item_id=stage_item_id, seat_source="manual", **data.model_dump())
        await self.stage_item_input_repo.create(session, inp)
        await enqueue_tournament_recalculation(session, tournament_id)
        await self._seats_changed(session, tournament_id)
        await self._publish_structure_changed(session, tournament_id)
        await session.commit()
        await session.refresh(inp)
        return inp

    async def update_stage_item_input(
        self,
        session: AsyncSession,
        input_id: int,
        data: schemas.StageItemInputUpdate,
    ) -> models.StageItemInput:
        inp = await self.stage_item_input_repo.get(
            session,
            input_id,
            options=[selectinload(models.StageItemInput.stage_item).selectinload(models.StageItem.stage)],
        )
        if not inp:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage item input not found")

        tournament_id = inp.stage_item.stage.tournament_id
        stage_id = inp.stage_item.stage_id
        update_data = data.model_dump(exclude_unset=True)
        if not update_data:
            return inp

        if update_data.get("stage_item_id") is not None or update_data.get("slot") is not None:
            await self._move_input(session, inp, update_data.get("stage_item_id"), update_data.get("slot"))

        next_input_type = update_data.get("input_type", inp.input_type)
        next_team_id = update_data.get("team_id", inp.team_id)

        if "team_id" in update_data and next_team_id is not None:
            existing_input = await self._assert_input_assignable(
                session,
                stage_id=stage_id,
                stage_item_id=inp.stage_item_id,
                tournament_id=tournament_id,
                team_id=next_team_id,
                slot=None,
                exclude_input_id=input_id,
            )
            if existing_input is not None:
                if inp.team_id is None:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=Refusal(
                            "team_already_in_stage",
                            "Selected team is already assigned in this stage; replace a populated slot to swap teams",
                        ),
                    )
                existing_input.team_id = inp.team_id
                existing_input.source_result_id = None
                existing_input.seat_source = "manual"

            next_input_type = enums.StageItemInputType.FINAL
            inp.source_result_id = None
            inp.seat_source = "manual"

        if next_input_type == enums.StageItemInputType.FINAL:
            if next_team_id is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="FINAL inputs require team_id",
                )
        elif next_input_type == enums.StageItemInputType.EMPTY:
            next_team_id = None
            inp.source_result_id = None
            inp.seat_source = "flow"

        inp.input_type = next_input_type
        inp.team_id = next_team_id

        await enqueue_tournament_recalculation(session, tournament_id)
        await self._seats_changed(session, tournament_id)
        await self._publish_structure_changed(session, tournament_id)
        await session.commit()
        await session.refresh(inp)
        return inp

    async def delete_stage_item_input(self, session: AsyncSession, input_id: int) -> None:
        """Remove one seed slot. Inverse of create_stage_item_input.

        Encounters that already name the team stay; recalculation follows.
        """
        inp = await self.stage_item_input_repo.get(
            session,
            input_id,
            options=[selectinload(models.StageItemInput.stage_item).selectinload(models.StageItem.stage)],
        )
        if not inp:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage item input not found")
        tournament_id = inp.stage_item.stage.tournament_id
        await self._lock_stage(session, inp.stage_item.stage_id)
        await session.refresh(inp, ["stage_item_id"])  # a move may have committed before the lock
        stage_item_id = inp.stage_item_id
        await self.stage_item_input_repo.delete(session, inp)
        # The seeds below the removed one move up: a group is seeded 1..N, not 1..N with a hole.
        await self._reseat_slots(session, await self._item_inputs(session, [stage_item_id]))
        await enqueue_tournament_recalculation(session, tournament_id)
        await self._seats_changed(session, tournament_id)
        await self._publish_structure_changed(session, tournament_id)
        await session.commit()

    async def _item_inputs(self, session: AsyncSession, stage_item_ids: list[int]) -> list[models.StageItemInput]:
        """These items' inputs in seed order."""
        return list(
            await session.scalars(
                self.stage_item_input_repo.select()
                .where(models.StageItemInput.stage_item_id.in_(stage_item_ids))
                .order_by(models.StageItemInput.slot, models.StageItemInput.id)
            )
        )

    async def _move_input(
        self,
        session: AsyncSession,
        inp: models.StageItemInput,
        stage_item_id: int | None,
        slot: int | None,
    ) -> None:
        """Re-seat ``inp`` at seed ``slot`` of ``stage_item_id`` (default: its own item, at the end).

        An insert, not a swap: the inputs between the old and the new seat shift
        by one, and the item it leaves closes the gap.
        """
        stage_id = inp.stage_item.stage_id
        await self._lock_stage(session, stage_id)
        await session.refresh(inp, ["stage_item_id"])  # a move may have committed before the lock
        source_item_id = inp.stage_item_id
        target_item_id = source_item_id if stage_item_id is None else stage_item_id
        if target_item_id != source_item_id:
            target_item = await self.stage_item_repo.get(session, target_item_id)
            if target_item is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage item not found")
            if target_item.stage_id != stage_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=Refusal("team_move_other_stage", "A team can only move between the groups of its own stage"),
                )

        rows = await self._item_inputs(session, [source_item_id, target_item_id])
        source = [row for row in rows if row.stage_item_id == source_item_id and row.id != inp.id]
        target = (
            source if target_item_id == source_item_id else [row for row in rows if row.stage_item_id == target_item_id]
        )
        target.insert(len(target) if slot is None else min(slot - 1, len(target)), inp)
        inp.stage_item_id = target_item_id
        inp.seat_source = "manual"
        await self._reseat_slots(session, *([target] if target is source else [source, target]))
