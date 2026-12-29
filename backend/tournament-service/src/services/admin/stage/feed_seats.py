"""Who an earlier stage's table sends into an elimination stage right now, before anybody is seated. Read-only."""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.flow_state import FINAL_STATUSES
from shared.domain.flow.config import FilterNodeConfig, parse_node_config
from src.domain.flow.compute import ResultRow, compute_filter
from src.domain.stage.seeds import bracket_seeds, collect_item_team_ids
from src.domain.stage.seeds import lower_bracket_item as _lower_bracket_item
from src.services.admin.stage.base import StageServiceBase
from src.services.admin.stage.bracket import _seed_counts
from src.services.admin.stage_common import BRACKET_STAGE_TYPES

#: No bracket is larger (``BracketTemplate.upper_seeds``): a mistyped rule must not list a million free places.
_MAX_PER_GROUP = 512


class StageFeedSeatsMixin(StageServiceBase):
    async def get_feed_seats(self, session: AsyncSession, stage_id: int) -> dict[str, Any]:
        """The seats of an elimination stage fed by an earlier stage, straight or through one filter; commits nothing.

        ``seats``, in seed order, are what ``seat_inputs`` and then generation would give off the source's current
        table: the same plan, the same ranking. ``team_id`` is ``None`` where nobody holds the place yet: a table
        without results lists its teams too, in no meaningful order. Once this stage left ``draft`` they are its real
        seats. ``count`` is how many teams the rule lets through and ``places`` how many the stage already has room
        for; ``None`` while nothing tells. ``status``: ``tentative``, ``tied`` (the source ended, a tie straddles the
        cut) or ``final``.
        """
        stage = await self.get_stage(session, stage_id)
        node, rows = await self._stage_input_rows(session, stage)
        gate = source = None
        if node is not None and stage.stage_type in BRACKET_STAGE_TYPES:
            gate = source = await self._sole_source(session, node.id, port="participants")
        if gate is not None and gate.kind == enums.FlowNodeKind.FILTER:
            source = await self._sole_source(session, gate.id)
        if node is None or gate is None or source is None or source.stage_id is None:
            return {"status": "tentative", "count": None, "places": None, "seats": []}

        upper_count, lower_count = await self._feed_counts(session, stage, node, gate, source, rows)
        places = await self._fixed_places(session, stage)
        source_ended = source.status == enums.FlowNodeStatus.COMPLETED

        vacant: set[int | None] = set()
        if node.status == enums.FlowNodeStatus.DRAFT:
            seated = await self._planned_team_ids(session, stage, rows)
            if not source_ended:
                vacant = await self._teams_without_results(session, source.stage_id, rows)
        else:
            seated = {item.id: collect_item_team_ids(item) for item in stage.items}
        items = sorted(stage.items, key=lambda item: (item.order, item.id))
        seats: list[tuple[int | None, bool]] = []
        for team_ids, count, lower in zip(
            bracket_seeds(items, _lower_bracket_item(stage, items), collect=lambda item: seated.get(item.id, [])),
            (upper_count, lower_count),
            (False, True),
            strict=True,
        ):
            ranked = await self._rank_seed_ids(session, stage, team_ids)
            seats += [(None if team_id in vacant else team_id, lower) for team_id in ranked]
            seats += [(None, lower)] * (count - len(ranked))

        names = await self._load_team_names(session, [team_id for team_id, _ in seats if team_id is not None])
        if gate.status in FINAL_STATUSES:
            status = "final"
        else:
            status = "tied" if source_ended and gate.status == enums.FlowNodeStatus.TENTATIVE else "tentative"
        return {
            "status": status,
            "count": upper_count + lower_count or None,
            "places": places,
            "seats": [
                {"team_id": team_id, "name": None if team_id is None else names.get(team_id), "lower": lower}
                for team_id, lower in seats
            ],
        }

    async def _planned_team_ids(
        self, session: AsyncSession, stage: models.Stage, rows: Sequence[models.FlowNodeResult]
    ) -> dict[int, list[int]]:
        """Stage item id -> its teams in slot order, as ``seat_inputs`` would seat ``rows`` now."""
        if not rows:
            return {}
        # As ``seat_inputs`` does; what it writes for a legacy bracket without branches is dropped with the session.
        await self._repair_branches(session, stage)
        if not stage.items:
            return {}
        manual = self._manual_seats(stage)
        if manual and {inp.team_id for inp in manual} <= {row.team_id for row in rows}:
            assignments, missing = await self._plan_around_manual(session, stage, rows, manual)
            if not missing:
                team_of = {inp: inp.team_id for inp in manual} | {inp: one.team_id for inp, one in assignments}
                return {
                    item.id: [team_of[inp] for inp in sorted(item.inputs, key=lambda inp: inp.slot) if inp in team_of]
                    for item in stage.items
                }
        # No seats by hand, or ones ``seat_inputs`` would refuse: whom the table alone sends.
        plan = await self._plan_for(session, stage, rows)
        return {item_id: [one.team_id for one in seats] for item_id, seats in plan.items()}

    async def _teams_without_results(
        self, session: AsyncSession, source_stage_id: int, rows: Sequence[models.FlowNodeResult]
    ) -> set[int | None]:
        """The teams a running stage ranks only because every seeded team has a row: nothing of their table is played."""
        standing = models.Standing
        played = set(
            await session.scalars(
                select(standing.stage_item_id)
                .where(standing.stage_id == source_stage_id, standing.matches > 0)
                .distinct()
            )
        )
        return {row.team_id for row in rows if not row.item_rank or row.stage_item_id not in played}

    async def _feed_counts(
        self,
        session: AsyncSession,
        stage: models.Stage,
        node: models.FlowNode,
        gate: models.FlowNode,
        source: models.FlowNode,
        rows: Sequence[models.FlowNodeResult],
    ) -> tuple[int, int]:
        """How many teams the rule sends into the upper and the lower bracket; ``(0, 0)`` while nothing tells."""
        if (passing := await self._projected_swiss_status_count(session, node)) is not None:
            return passing, 0
        # A draft source is still being filled: its rows undercount what the rule will let through.
        if rows and source.status != enums.FlowNodeStatus.DRAFT:
            return _seed_counts(stage, (row.breakdown for row in rows))
        fed_by = await self.get_stage(session, source.stage_id)
        if gate is source:
            return sum(len(item.inputs) for item in fed_by.items), 0
        config = parse_node_config(enums.FlowNodeKind.FILTER, gate.config)
        assert isinstance(config, FilterNodeConfig)
        # The filter itself, over tables as long as it can ask for.
        most = min(max([config.n or 0, *config.per_item.values()]), _MAX_PER_GROUP)
        tables = [item.id for item in fed_by.items] or [None]
        full = [ResultRow(None, place, table, place) for place in range(1, most + 1) for table in tables]
        passed = compute_filter(config, full, item_order={}).ports["passed"]
        return _seed_counts(stage, (row.breakdown for row in passed))

    async def _fixed_places(self, session: AsyncSession, stage: models.Stage) -> int | None:
        """How many starters the stage already has room for: its matches' seats no other match feeds, else its
        template's seeds, else the slots an admin laid out. ``None`` when nothing fixes it: the bracket follows the
        rule."""
        position = models.BracketEncounter
        matches, slots = (
            await session.execute(
                select(func.count(), func.sum(models.Encounter.slot_count))
                .select_from(position)
                .join(models.Encounter, models.Encounter.id == position.encounter_id)
                .where(position.stage_id == stage.id)
            )
        ).one()
        if matches:
            link = models.EncounterLink
            fed = await session.scalar(
                select(func.count())
                .select_from(link)
                .join(position, position.encounter_id == link.target_encounter_id)
                .where(position.stage_id == stage.id)
            )
            # An old import without links does not tell where its teams started.
            return slots - fed if fed or matches == 1 else None
        if stage.bracket_template is not None:
            return stage.bracket_template["upper_seeds"] + stage.bracket_template["lower_seeds"]
        inputs = [inp for item in stage.items for inp in item.inputs]
        by_hand = any(inp.seat_source == "manual" or inp.input_type == enums.StageItemInputType.EMPTY for inp in inputs)
        return len(inputs) if by_hand else None
