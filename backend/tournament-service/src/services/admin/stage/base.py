"""Shared state and primitives of the stage admin service: repositories, loads, locks, the write epilogue."""

from collections.abc import Sequence
from typing import Any, cast

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from shared.domain.stage.seeds import SeatSource, SeedRanking, plan_seats
from shared.repository import (
    EncounterGameTeamRepository,
    EncounterRepository,
    PickBanConfigRepository,
    StageItemInputRepository,
    StageItemRepository,
    StageRepository,
    StandingRepository,
    TeamRepository,
    TournamentRepository,
)
from src.services.admin.stage_common import BRACKET_STAGE_TYPES, GROUPED_GENERATION_STAGE_TYPES
from src.services.notifications.lifecycle import lifecycle_notifier
from src.services.tournament.events import (
    STRUCTURE_RESOURCES,
    enqueue_tournament_recalculation,
    publish_tournament_invalidation,
)

_DEFAULT_NAMES = {
    enums.StageItemType.SINGLE_BRACKET: "Bracket",
    enums.StageItemType.BRACKET_UPPER: "Upper bracket",
    enums.StageItemType.BRACKET_LOWER: "Lower bracket",
    enums.StageItemType.GROUP: "Group A",
}


def _upper_first(items: Sequence[models.StageItem]) -> list[models.StageItem]:
    return sorted(items, key=lambda it: (it.type == enums.StageItemType.BRACKET_LOWER, it.order, it.id))


def _elimination_layout(
    kind: enums.StageType, items: Sequence[models.StageItem]
) -> tuple[list[tuple[models.StageItem | None, enums.StageItemType]], list[models.StageItem]]:
    """An elimination stage's fixed branches in order, each with the item that becomes it (``None``: a new one), and
    the items whose seats go into the first branch: all but the lower starters a double elimination already has."""
    lower_type = enums.StageItemType.BRACKET_LOWER
    items = _upper_first(items)
    primary = next((it for it in items if it.type != lower_type), None)
    if kind != enums.StageType.DOUBLE_ELIMINATION:
        return [(primary, enums.StageItemType.SINGLE_BRACKET)], items
    lower = next((it for it in items if it.type == lower_type), None)
    return [(primary, enums.StageItemType.BRACKET_UPPER), (lower, lower_type)], [it for it in items if it is not lower]


def _seat_sources(rows: Sequence[models.FlowNodeResult]) -> list[SeatSource]:
    return [
        SeatSource(
            row.id,
            cast(int, row.team_id),
            row.stage_item_id,
            row.item_rank,
            lower=(row.breakdown or {}).get("bracket") == "lower",
        )
        for row in rows
    ]


class StageServiceBase:
    def __init__(
        self,
        *,
        stage_repo: StageRepository = StageRepository(),
        stage_item_repo: StageItemRepository = StageItemRepository(),
        stage_item_input_repo: StageItemInputRepository = StageItemInputRepository(),
        encounter_repo: EncounterRepository = EncounterRepository(),
        standing_repo: StandingRepository = StandingRepository(),
        team_repo: TeamRepository = TeamRepository(),
        tournament_repo: TournamentRepository = TournamentRepository(),
        pick_ban_config_repo: PickBanConfigRepository = PickBanConfigRepository(),
        result_repo: EncounterGameTeamRepository = EncounterGameTeamRepository(),
    ) -> None:
        self.stage_repo = stage_repo
        self.stage_item_repo = stage_item_repo
        self.stage_item_input_repo = stage_item_input_repo
        self.encounter_repo = encounter_repo
        self.standing_repo = standing_repo
        self.team_repo = team_repo
        self.tournament_repo = tournament_repo
        self.pick_ban_config_repo = pick_ban_config_repo
        self.result_repo = result_repo

    async def _seats_changed(self, session: AsyncSession, tournament_id: int) -> None:
        """A seat or the bracket may be the last thing the second prediction waited for; the job this write requests
        may run after the first match."""
        await session.flush()
        await lifecycle_notifier.on_playoff_known(session, await session.get_one(models.Tournament, tournament_id))

    async def _publish_structure_changed(self, session: AsyncSession, tournament_id: int) -> None:
        """Announce that this tournament's set of page sections moved.

        Every stage write reaches here, and every one of them creates, removes or
        re-shapes a stage — which is exactly ``tournament.structure``: the
        overview (and the section rail derived from it) goes stale along with the
        bracket reads.
        """
        await publish_tournament_invalidation(session, tournament_id, STRUCTURE_RESOURCES)

    async def get_stage(self, session: AsyncSession, stage_id: int, *, populate_existing: bool = False) -> models.Stage:
        stage = await self.stage_repo.get(
            session,
            stage_id,
            options=[selectinload(models.Stage.items).selectinload(models.StageItem.inputs)],
            populate_existing=populate_existing,
        )
        if not stage:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage not found")
        return stage

    async def get_tournament_id(self, session: AsyncSession, stage_id: int) -> int:
        tournament_id = await self.stage_repo.get_tournament_id(session, stage_id)
        if tournament_id is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage not found")
        return tournament_id

    async def _stage_input_rows(
        self, session: AsyncSession, stage: models.Stage
    ) -> tuple[models.FlowNode | None, list[models.FlowNodeResult]]:
        """The stage's node and the team rows wired into its ``participants`` port, in rank order (spec §5.3).

        A stage without a node (a scrim stage) or without an input edge has no rows.
        """
        node = await session.scalar(select(models.FlowNode).where(models.FlowNode.stage_id == stage.id))
        if node is None:
            return None, []
        rows = await session.scalars(
            select(models.FlowNodeResult)
            .join(
                models.FlowEdge,
                and_(
                    models.FlowEdge.source_node_id == models.FlowNodeResult.node_id,
                    models.FlowEdge.source_port == models.FlowNodeResult.port,
                ),
            )
            .where(
                models.FlowEdge.target_node_id == node.id,
                models.FlowEdge.target_port == "participants",
                models.FlowNodeResult.team_id.is_not(None),
            )
            .order_by(models.FlowNodeResult.rank, models.FlowNodeResult.id)
            # The engine rewrites result rows with core statements, so a loaded copy may be stale.
            .execution_options(populate_existing=True)
        )
        return node, list(rows)

    async def _shape_branches(
        self, session: AsyncSession, stage: models.Stage, *, previous: enums.StageType | None = None
    ) -> None:
        """Create, repair or convert the branches of an ungenerated stage."""
        kind = stage.stage_type
        if kind not in BRACKET_STAGE_TYPES and previous not in BRACKET_STAGE_TYPES:
            return
        if previous is not None and ({previous, kind} - BRACKET_STAGE_TYPES - GROUPED_GENERATION_STAGE_TYPES):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=Refusal(
                    "stage_type_incompatible",
                    "Cannot convert between a team bracket and an individual or FFA stage",
                ),
            )

        # A repair keeps existing lower starters. A format change packs every old seat into the first branch, in the
        # order the items have now: the loop below renumbers them.
        layout, merge = _elimination_layout(kind, stage.items)
        if previous is not None:
            merge = _upper_first(stage.items)
        if kind not in BRACKET_STAGE_TYPES:
            layout = [(None, enums.StageItemType.GROUP)]

        if (
            previous is None
            and len(layout) == len(stage.items)
            and all(
                item is not None and item.type == item_type and item.order == order
                for order, (item, item_type) in enumerate(layout)
            )
        ):
            return
        branches = []
        for order, (item, item_type) in enumerate(layout):
            if item is None:
                item = models.StageItem(name=_DEFAULT_NAMES[item_type], inputs=[])
            elif item.name == _DEFAULT_NAMES.get(item.type):
                item.name = _DEFAULT_NAMES[item_type]
            item.type = item_type
            item.order = order
            branches.append(item)

        seats = [seat for it in merge for seat in it.inputs]
        for seat in seats:
            seat.stage_item = branches[0]
        stage.items = branches
        if seats:
            await self._reseat_slots(session, seats)
        elif stage.id is not None and previous is None:
            # Legacy repairs need generated item ids immediately for seating and match creation.
            await session.flush()

    async def _is_untouched_preview(self, session: AsyncSession, stage_id: int) -> bool:
        """Whether the stage's matches are an all-TBD layout nobody has played.

        ANY participation counts, retired ones included: a seat that changed hands is a bracket somebody played.
        """
        encounter = models.Encounter
        seated = select(1).where(models.EncounterTeam.encounter_id == encounter.id).exists()
        total, touched = (
            await session.execute(
                select(func.count(), func.count().filter(or_(encounter.status != enums.EncounterStatus.OPEN, seated)))
                .select_from(encounter)
                .join(models.BracketEncounter, models.BracketEncounter.encounter_id == encounter.id)
                .where(models.BracketEncounter.stage_id == stage_id)
            )
        ).one()
        return total > 0 and not touched

    async def _repair_branches(self, session: AsyncSession, stage: models.Stage) -> bool:
        """Give an elimination stage its fixed branches before its seats are written. Needs the stage lock.

        Returns whether it adopted a legacy preview: matches generated while the stage had no branches keep their ids
        and move into the new ones. Any other stage that has matches keeps the layout they were generated in.
        """
        if stage.stage_type not in BRACKET_STAGE_TYPES:
            return False
        if not await self._count_stage_encounters(session, stage.id):
            await self._shape_branches(session, stage)
            return False
        if stage.items or not await self._is_untouched_preview(session, stage.id):
            return False
        await self._shape_branches(session, stage)
        upper, lower = stage.items[0], stage.items[-1]
        positions = await session.scalars(
            select(models.BracketEncounter).where(models.BracketEncounter.stage_id == stage.id)
        )
        for position in positions:
            position.stage_item_id = lower.id if position.round < 0 else upper.id
        await session.flush()
        return True

    async def _reseat_slots(self, session: AsyncSession, *items: list[models.StageItemInput]) -> None:
        """Number each list's inputs 1..N in list order.

        Through negative slots first: ``uq_stage_item_input_item_slot`` is checked
        row by row, so renumbering in place can hand a row the slot a neighbour
        has not given up yet.
        """
        for temporary, row in enumerate((row for rows in items for row in rows), 1):
            row.slot = -temporary
        await session.flush()
        for rows in items:
            for slot, row in enumerate(rows, 1):
                row.slot = slot
        await session.flush()

    async def _plan_for(
        self, session: AsyncSession, stage: models.Stage, rows: Sequence[models.FlowNodeResult]
    ) -> dict[int, list[SeatSource]]:
        """Stage item id -> the input rows seated in it, in slot order (spec §5.3, plan Decisions 1-3)."""
        double = stage.stage_type == enums.StageType.DOUBLE_ELIMINATION
        sources = _seat_sources(rows)
        # Only previews generated before fixed layouts can still have matches but no lower item.
        lower = enums.StageItemType.BRACKET_LOWER
        if double and any(one.lower for one in sources) and not any(item.type == lower for item in stage.items):
            stage.items.append(
                models.StageItem(
                    name=_DEFAULT_NAMES[lower],
                    type=lower,
                    order=max((item.order for item in stage.items), default=-1) + 1,
                    inputs=[],
                )
            )
            await session.flush()
        return await self._plan_over(session, stage, sources, stage.items)

    async def _plan_over(
        self, session: AsyncSession, stage: models.Stage, sources: Sequence[SeatSource], target_items: Sequence[Any]
    ) -> dict[int, list[SeatSource]]:
        """``plan_seats`` by the stage's settings over ``target_items``; writes nothing."""
        source_item_ids = {one.stage_item_id for one in sources if one.stage_item_id is not None}
        item_orders = await session.execute(
            select(models.StageItem.id, models.StageItem.order).where(models.StageItem.id.in_(source_item_ids))
        )
        source_item_order = dict(item_orders.all())
        return plan_seats(
            sources,
            ranking=SeedRanking(stage.seed_ranking),
            target_items=target_items,
            double_elimination=stage.stage_type == enums.StageType.DOUBLE_ELIMINATION,
            arrange_groups=stage.bracket_template is None,
            source_item_order=source_item_order,
            rng_seed=stage.id,
        )

    async def _lock_stage(self, session: AsyncSession, stage_id: int) -> None:
        """Serialize the writers that race over one stage's bracket: a template
        swap and a generation job must not interleave around their "does this
        stage have encounters yet" check, nor two seed moves around one item's
        slot numbering. Lock order is stage → encounters
        everywhere (``computation.bracket_worker`` takes tournament → stage first)."""
        await session.execute(select(models.Stage.id).where(models.Stage.id == stage_id).with_for_update())

    async def _count_stage_encounters(self, session: AsyncSession, stage_id: int, **filters: Any) -> int:
        """How many encounters sit in this stage. One count over
        ``tournament.bracket_encounter``, which is where a stage's encounters
        are listed; ``filters`` are extra ``Encounter`` column equals."""
        query = (
            select(func.count())
            .select_from(models.BracketEncounter)
            .where(models.BracketEncounter.stage_id == stage_id)
        )
        if filters:
            query = query.join(models.Encounter, models.Encounter.id == models.BracketEncounter.encounter_id).where(
                *(getattr(models.Encounter, column) == value for column, value in filters.items())
            )
        return int(await session.scalar(query) or 0)

    async def _assert_no_encounters(self, session: AsyncSession, stage_id: int) -> None:
        if await self._count_stage_encounters(session, stage_id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=Refusal(
                    "stage_has_matches",
                    "This stage already has generated matches. Delete them first to edit the bracket.",
                ),
            )

    async def get_stage_item(self, session: AsyncSession, stage_item_id: int) -> models.StageItem:
        item = await self.stage_item_repo.get(session, stage_item_id, options=[selectinload(models.StageItem.inputs)])
        if not item:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Stage item not found",
            )
        return item

    async def get_stages_by_tournament(self, session: AsyncSession, tournament_id: int) -> list[models.Stage]:
        return list(
            await self.stage_repo.list_by_tournament(
                session,
                tournament_id,
                options=[selectinload(models.Stage.items).selectinload(models.StageItem.inputs)],
            )
        )

    async def _finish_structure_write(
        self,
        session: AsyncSession,
        stage: models.Stage,
        *,
        notify: bool,
        commit: bool,
        schedule_standings: bool,
    ) -> None:
        if schedule_standings:
            await enqueue_tournament_recalculation(session, stage.tournament_id)
        if notify:
            await self._publish_structure_changed(session, stage.tournament_id)
        if commit:
            await session.commit()
        else:
            await session.flush()
