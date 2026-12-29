"""Who an earlier stage's table sends into an elimination stage right now, before anybody is seated. Read-only."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.flow_state import FINAL_STATUSES
from shared.domain.flow.config import FilterNodeConfig, parse_node_config
from src.domain.flow.compute import ResultRow, compute_filter
from src.domain.stage.seeds import bracket_seeds, collect_item_team_ids
from src.domain.stage.seeds import lower_bracket_item as _lower_bracket_item
from src.services.admin.stage.base import StageServiceBase, _elimination_layout, _seat_sources
from src.services.admin.stage.bracket import _seed_counts
from src.services.admin.stage_common import BRACKET_STAGE_TYPES

#: No bracket is larger (``BracketTemplate.upper_seeds``): a mistyped rule must not list a million free places.
_MAX_PER_GROUP = 512


@dataclass(frozen=True, slots=True)
class _Branch:
    """A stage item as a seating would leave it; one it has yet to create has a negative id."""

    id: int
    type: enums.StageItemType
    order: int
    inputs: list[models.StageItemInput]


class StageFeedSeatsMixin(StageServiceBase):
    async def get_feed_seats(self, session: AsyncSession, stage_id: int) -> dict[str, Any]:
        """The seats of an elimination stage fed by an earlier stage, straight or through one filter; writes nothing.

        ``seats``, in seed order, are what ``seat_inputs`` and then generation would give off the source's current
        table: the same plan, the same ranking. ``team_id`` is ``None`` where nobody holds the place yet: a table
        without results lists its teams too, in no meaningful order. Once this stage left ``draft`` they are its real
        seats. ``count`` is how many teams the rule lets through and ``places`` how many the stage already has room
        for; ``None`` while either is not certain, never an estimate: a warning is made of the two. ``status``:
        ``tentative``, ``tied`` (the source ended, a tie straddles the cut), ``final``, or ``None`` for a stage fed any
        other way.
        """
        stage = await self.get_stage(session, stage_id)
        node, rows = await self._stage_input_rows(session, stage)
        gate = source = None
        if node is not None and stage.stage_type in BRACKET_STAGE_TYPES:
            gate = source = await self._sole_source(session, node.id, port="participants")
        if gate is not None and gate.kind == enums.FlowNodeKind.FILTER:
            source = await self._sole_source(session, gate.id)
        if node is None or gate is None or source is None or source.stage_id is None:
            return {"status": None, "count": None, "places": None, "seats": []}

        counts = await self._feed_counts(session, stage, gate, source, rows)
        count = sum(counts) if counts is not None else None
        source_ended = source.status == enums.FlowNodeStatus.COMPLETED

        vacant: set[int | None] = set()
        items: Sequence[Any] = stage.items
        if node.status == enums.FlowNodeStatus.DRAFT:
            items = await self._branches_to_seat(session, stage)
            seated = await self._planned_team_ids(session, stage, items, rows)
            if not source_ended:
                vacant = await self._teams_without_results(session, source.stage_id, rows)
        else:
            seated = {item.id: collect_item_team_ids(item) for item in items}
        items = sorted(items, key=lambda item: (item.order, item.id))
        upper, lower = [
            [None if team_id in vacant else team_id for team_id in await self._rank_seed_ids(session, stage, team_ids)]
            for team_ids in bracket_seeds(
                items, _lower_bracket_item(stage, items), collect=lambda item: seated.get(item.id, [])
            )
        ]
        if counts is None:
            # How many free places there are is as unknown as the number itself.
            upper, lower = [[team_id for team_id in half if team_id is not None] for half in (upper, lower)]
        elif node.status == enums.FlowNodeStatus.DRAFT:
            # Only the places no team is planned for yet: a team seated by hand may start in the other bracket.
            missing = max(0, sum(counts) - len(upper) - len(lower))
            below = min(missing, max(0, counts[1] - len(lower)))
            upper += [None] * (missing - below)
            lower += [None] * below

        names = await self._load_team_names(session, [team_id for team_id in upper + lower if team_id is not None])
        if gate.status in FINAL_STATUSES:
            status = "final"
        else:
            status = "tied" if source_ended and gate.status == enums.FlowNodeStatus.TENTATIVE else "tentative"
        return {
            "status": status,
            "count": count,
            "places": None if count is None else await self._fixed_places(session, stage, count),
            "seats": [
                {"team_id": team_id, "name": None if team_id is None else names.get(team_id), "lower": is_lower}
                for half, is_lower in ((upper, False), (lower, True))
                for team_id in half
            ],
        }

    async def _branches_to_seat(self, session: AsyncSession, stage: models.Stage) -> list[_Branch]:
        """The branches ``seat_inputs`` would seat: the stage's items as ``_repair_branches`` would leave them, in
        memory. Empty for a legacy bracket it would refuse."""
        lower_type = enums.StageItemType.BRACKET_LOWER
        if await self._count_stage_encounters(session, stage.id) and (
            stage.items or not await self._is_untouched_preview(session, stage.id)
        ):
            branches = [_Branch(item.id, item.type, item.order, list(item.inputs)) for item in stage.items]
            # A preview older than the fixed layouts gets its lower branch when somebody is to start there.
            if branches and not any(one.type == lower_type for one in branches):
                branches.append(_Branch(-1, lower_type, max(one.order for one in branches) + 1, []))
            return branches
        layout, merge = _elimination_layout(stage.stage_type, stage.items)
        return [
            _Branch(
                item.id if item is not None else -1 - order,
                item_type,
                order,
                [inp for one in merge for inp in one.inputs] if order == 0 else list(item.inputs if item else ()),
            )
            for order, (item, item_type) in enumerate(layout)
        ]

    async def _planned_team_ids(
        self,
        session: AsyncSession,
        stage: models.Stage,
        branches: Sequence[_Branch],
        rows: Sequence[models.FlowNodeResult],
    ) -> dict[int, list[int]]:
        """Branch id -> its teams in slot order, as ``seat_inputs`` would seat ``rows`` now."""
        if not rows or not branches:
            return {}
        manual = self._manual_seats(branches)
        by_hand = {inp.team_id for inp in manual}
        if manual and by_hand <= {row.team_id for row in rows}:
            left = _seat_sources([row for row in rows if row.team_id not in by_hand])
            plan = await self._plan_over(session, stage, left, branches)
            assignments, missing = self._plan_around_manual(plan, branches, manual)
            if not missing:
                team_of = {inp: inp.team_id for inp in manual} | {inp: one.team_id for inp, one in assignments}
                return {one.id: [team_of[inp] for inp in one.inputs if inp in team_of] for one in branches}
        # No seats by hand, or ones ``seat_inputs`` would refuse: whom the table alone sends.
        plan = await self._plan_over(session, stage, _seat_sources(rows), branches)
        return {branch_id: [one.team_id for one in seats] for branch_id, seats in plan.items()}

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
        gate: models.FlowNode,
        source: models.FlowNode,
        rows: Sequence[models.FlowNodeResult],
    ) -> tuple[int, int] | None:
        """How many teams the rule sends into the upper and the lower bracket; ``None`` while that is not certain."""
        if source.status == enums.FlowNodeStatus.COMPLETED:
            return _seed_counts(stage, (row.breakdown for row in rows)) if rows else None
        fed_by = await self.get_stage(session, source.stage_id)
        config = None
        if gate is not source:
            config = parse_node_config(enums.FlowNodeKind.FILTER, gate.config)
            assert isinstance(config, FilterNodeConfig)
            # Decided by the matches still to play. So is a cut by place in a bracket: until it ends, teams share places.
            if config.mode == "swiss_status" or (
                config.mode == "per_item_top" and fed_by.stage_type in BRACKET_STAGE_TYPES
            ):
                return None
        tables = [None] if fed_by.stage_type in BRACKET_STAGE_TYPES else [item.id for item in fed_by.items]
        if rows and source.status != enums.FlowNodeStatus.DRAFT:
            standing = models.Standing
            ranked = set(
                await session.scalars(
                    select(standing.stage_item_id).where(standing.stage_id == source.stage_id).distinct()
                )
            )
            # A group added to a running stage has no teams yet: the table will send more.
            return _seed_counts(stage, (row.breakdown for row in rows)) if ranked >= set(tables) else None

        # Nobody is ranked yet, or the stage is still being filled: only a rule that names the number tells it.
        if config is None or config.mode == "manual":
            return None
        asked = (config.to if config.mode == "range" else config.n) or 0
        sizes = [len(collect_item_team_ids(item)) for item in fed_by.items]
        if config.mode == "per_item_top":
            wanted = [
                (size, config.per_item.get(item.id, asked)) for item, size in zip(fed_by.items, sizes, strict=True)
            ]
        else:
            wanted = [(sum(sizes), asked)]
        # A field with fewer teams than the rule asks for so far: it may still grow, or stay that small.
        if any(0 < size < most for size, most in wanted):
            return None
        # The filter itself, over tables as long as it can ask for.
        longest = min(max((most for _, most in wanted), default=0), _MAX_PER_GROUP)
        full = [ResultRow(None, place, table, place) for place in range(1, longest + 1) for table in tables]
        passed = compute_filter(config, full, item_order={}).ports["passed"]
        return _seed_counts(stage, (row.breakdown for row in passed)) if passed else None

    async def _fixed_places(self, session: AsyncSession, stage: models.Stage, count: int) -> int | None:
        """How many starters the stage already has room for: its matches' seats no other match feeds, else its
        template's seeds, else the slots an admin laid out. ``None`` when nothing fixes it: the bracket follows the
        rule, ``count`` teams."""
        position, link = models.BracketEncounter, models.EncounterLink
        fed = select(func.count()).where(link.target_encounter_id == position.encounter_id).scalar_subquery()
        linked = (
            select(1)
            .where(
                or_(
                    link.target_encounter_id == position.encounter_id, link.source_encounter_id == position.encounter_id
                )
            )
            .exists()
        )
        matches, loose, open_seats = (
            await session.execute(
                select(func.count(), func.count().filter(~linked), func.sum(models.Encounter.slot_count - fed))
                .select_from(position)
                .join(models.Encounter, models.Encounter.id == position.encounter_id)
                .where(position.stage_id == stage.id)
            )
        ).one()
        if matches:
            # A match nothing leads to or from (an old import, one added by hand) does not tell where teams start.
            return int(open_seats) if matches == 1 or not loose else None
        if stage.bracket_template is not None:
            return stage.bracket_template["upper_seeds"] + stage.bracket_template["lower_seeds"]
        inputs = [inp for item in stage.items for inp in item.inputs]
        by_hand = sum(inp.seat_source == "manual" or inp.input_type == enums.StageItemInputType.EMPTY for inp in inputs)
        # The rule's own seats of an earlier seating go when it sends fewer teams.
        return min(len(inputs), max(by_hand, count)) if by_hand else None
