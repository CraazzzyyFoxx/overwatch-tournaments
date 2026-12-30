"""A new tournament set up like a past one: its settings are copied, nothing that was entered or played is.

What is copied and what is left out is listed by table and by tournament column in ``tests/test_tournament_copy.py``:
a new one fails there until somebody decides.
"""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from shared import models
from shared.core import http_status as status
from shared.core.enums import FlowNodeKind, FlowNodeStatus
from shared.core.errors import ApiExc, ApiHTTPException
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.flow_state import LIFECYCLE_KINDS
from shared.domain.forms import schema_from_form
from shared.repository import TournamentRepository
from shared.services.division_grid.access import get_workspace_division_grid_version_id
from shared.services.scrim_scope import is_scrim_container
from shared.services.team_format import save_tournament_format, tournament_format
from shared.services.tournament.visibility import ensure_tournament_viewable
from src.services.encounter.pick_ban_config import clone_config, pick_ban_config_service
from src.services.flow.lifecycle import flow_node_service
from src.services.registration.form_service import RegistrationFormService, form_service

__all__ = ("COPIED_COLUMNS", "TournamentCopyService", "tournament_copy_service")

#: The tournament's own columns a copy takes. A creation request can send its own value only for those
#: ``TournamentCreate`` has; the others are edited afterwards.
COPIED_COLUMNS = (
    "description",
    "rules",
    "auto_transitions_enabled",
    "discord_broadcasts_enabled",
    "discord_dms_enabled",
    "logs_official",
    "pov_stream_delay_s",
)

#: Links to the past event itself.
_PAST_EVENT_LINKS = ("vod", "bracket")

#: What a stage collects while it is played, and the ids of its own rows.
_STAGE_LEFT_OUT = (
    "tournament_id",
    "scoring_rule_id",
    "is_published",
    "challonge_group_id",
    "qualification_locked_at",
)


def _values(row: Any, *left_out: str) -> dict[str, Any]:
    """The row's columns for a new row, documents deep-copied. NULLs are omitted: an explicit ``None`` is stored in a
    JSONB column as the JSON ``null``."""
    skip = {"id", "created_at", "updated_at", *left_out}
    return {
        column.key: deepcopy(value)
        for column in row.__table__.columns
        if column.key not in skip and (value := getattr(row, column.key)) is not None
    }


def _node_config(node: models.FlowNode, item_ids: Mapping[int, int]) -> dict[str, Any]:
    """The node's config without what names participants, and with the new stage items' ids."""
    config = deepcopy(node.config)
    if node.kind == FlowNodeKind.LEADERBOARD:
        config.pop("pins", None)
    elif node.kind == FlowNodeKind.FILTER:
        if "manual" in config:
            config["manual"] = []
        for name in ("per_item", "per_item_upper"):
            if name in config:
                config[name] = {str(item_ids[int(k)]): n for k, n in config[name].items() if int(k) in item_ids}
    return config


@dataclass(frozen=True)
class _Shift:
    """Moves a planned moment by whole days on the workspace's wall clock: 18:00 stays 18:00 across a DST change."""

    days: timedelta
    zone: ZoneInfo

    def __call__(self, moment: datetime, after: tuple[datetime, datetime] | None = None) -> datetime:
        """``after`` is an earlier moment and where it moved to. A clock change can swap two close moments; then their
        distance is kept instead."""
        moved = (moment.astimezone(self.zone) + self.days).astimezone(UTC)
        if after is not None and moved <= after[1]:
            return after[1] + (moment - after[0])
        return moved


class TournamentCopyService:
    def __init__(
        self,
        *,
        tournament_repo: TournamentRepository = TournamentRepository(),
        forms: RegistrationFormService = form_service,
    ) -> None:
        self.tournament_repo = tournament_repo
        self.forms = forms

    async def get_source(
        self,
        session: AsyncSession,
        source_id: int,
        *,
        workspace_id: int,
        discipline: str,
        viewer: models.AuthUser | None,
    ) -> models.Tournament:
        """The tournament to copy, its row locked to commit: a graph edit cannot land between the reads of its setup.

        Another workspace's is as missing as one that does not exist, and so are one ``viewer`` may not see and a
        scrim container, whose stages are single rooms.
        """
        owner = await self.tournament_repo.get_owner(session, source_id)
        if owner is None or owner[0] != workspace_id or await is_scrim_container(session, source_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tournament not found")
        # Locked first: a source that is being hidden right now is judged as hidden.
        source = await flow_node_service.lock_tournament(session, source_id)
        await ensure_tournament_viewable(session, viewer, source_id)
        if source.discipline != discipline:
            raise ApiHTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=[
                    ApiExc(
                        code="copy_source_wrong_discipline",
                        msg=f"That tournament plays {source.discipline!r}; the new one plays {discipline!r}",
                    )
                ],
            )
        return source

    async def grid_version_id(self, session: AsyncSession, source: models.Tournament) -> int | None:
        """The source's grid version, or the workspace default when that is a newer version of the same grid."""
        default_id = await get_workspace_division_grid_version_id(
            session, source.workspace_id, discipline=source.discipline
        )
        if source.division_grid_version_id is None:
            return default_id
        own, default = aliased(models.DivisionGridVersion), aliased(models.DivisionGridVersion)
        newer = await session.scalar(
            sa.select(default.id)
            .join(own, own.grid_id == default.grid_id)
            .where(default.id == default_id, own.id == source.division_grid_version_id, default.version > own.version)
        )
        return newer or source.division_grid_version_id

    async def copy_setup(
        self,
        session: AsyncSession,
        source: models.Tournament,
        tournament: models.Tournament,
        *,
        start_date: date,
        timezone: str,
    ) -> None:
        """Everything ``source`` holds outside its own row, for the just created ``tournament``. Flushes, never
        commits."""
        shift = None
        if source.start_date is not None:
            # The process zone, not UTC: the driver stored the organizer's bare date as midnight in it.
            shift = _Shift(start_date - source.start_date.astimezone().date(), ZoneInfo(timezone))
        team_format, _ = await tournament_format(session, source)
        await save_tournament_format(session, tournament, team_format)
        await self._copy_settings(session, source.id, tournament.id)
        await self._copy_form(session, source.id, tournament)
        stage_ids, item_ids = await self._copy_stages(session, source.id, tournament.id, shift)
        for config in await pick_ban_config_service.list_configs(session, tournament_id=source.id):
            session.add(
                clone_config(
                    config,
                    tournament_id=tournament.id,
                    stage_id=None if config.stage_id is None else stage_ids[config.stage_id],
                    round=config.round,
                    third_place=config.third_place,
                )
            )
        await self._copy_flow(session, source.id, tournament.id, stage_ids, item_ids, shift)

    async def _copy_settings(self, session: AsyncSession, source_id: int, tournament_id: int) -> None:
        """The links, the captain report form and the voice channel settings."""
        link, report, voice = models.TournamentLink, models.EncounterReportForm, models.TournamentVoiceSettings
        links = await session.scalars(
            sa.select(link)
            .where(link.tournament_id == source_id, link.is_active.is_(True), link.kind.not_in(_PAST_EVENT_LINKS))
            .order_by(link.id)
        )
        reports = await session.scalars(sa.select(report).where(report.tournament_id == source_id))
        # ``enabled`` alone makes the bot create nothing: the voice plan is empty until a stage is ready.
        voices = await session.scalars(sa.select(voice).where(voice.tournament_id == source_id))
        session.add_all(
            [
                *(link(tournament_id=tournament_id, **_values(row, "tournament_id")) for row in links),
                *(report(tournament_id=tournament_id, **_values(row, "tournament_id")) for row in reports),
                *(
                    voice(
                        tournament_id=tournament_id,
                        **_values(row, "tournament_id", "early_teams", "last_synced_at", "sync_issues"),
                    )
                    for row in voices
                ),
            ]
        )

    async def _copy_form(self, session: AsyncSession, source_id: int, tournament: models.Tournament) -> None:
        """The sign-up form with its current questions as version 1."""
        source = await self.forms.get_form(session, source_id)
        if source is None:
            return
        form = models.RegistrationForm(
            tournament_id=tournament.id, **_values(source, "tournament_id", "current_version_id")
        )
        await self.forms.form_repo.create(session, form)
        schema = schema_from_form(source)
        if schema is not None:
            await self.forms.apply_schema(session, form, schema, actor_user_id=None)

    async def _copy_stages(
        self, session: AsyncSession, source_id: int, tournament_id: int, shift: _Shift | None
    ) -> tuple[dict[int, int], dict[int, int]]:
        """The stages with their empty items; returns the new ids by the old ones, of the stages and of the items."""
        rows = await session.scalars(
            sa.select(models.Stage)
            .where(models.Stage.tournament_id == source_id)
            .options(selectinload(models.Stage.items))
            .order_by(models.Stage.id)
        )
        now = datetime.now(UTC)
        stages: dict[int, models.Stage] = {}
        items: dict[int, models.StageItem] = {}
        for row in rows:
            copied = {
                item.id: models.StageItem(inputs=[], **_values(item, "stage_id"))
                for item in sorted(row.items, key=lambda item: (item.order, item.id))
            }
            planned = {r.round: shift(r.starts_at) for r in row.round_schedule_rows} if shift is not None else {}
            stages[row.id] = models.Stage(
                tournament_id=tournament_id,
                # A row of its own: two stages on one rule would be rescored by an edit of either.
                scoring_rule=models.ScoringRule(**_values(row.scoring_rule)),
                items=list(copied.values()),
                round_best_of=[models.StageRoundBestOf(**_values(r, "stage_id")) for r in row.round_best_of],
                round_schedule_rows=[
                    models.StageRoundSchedule(round=number, starts_at=starts_at)
                    for number, starts_at in planned.items()
                    if starts_at > now
                ],
                **_values(row, *_STAGE_LEFT_OUT),
            )
            items |= copied
        session.add_all(stages.values())
        await session.flush()
        return {old: row.id for old, row in stages.items()}, {old: row.id for old, row in items.items()}

    async def _copy_flow(
        self,
        session: AsyncSession,
        source_id: int,
        tournament_id: int,
        stage_ids: Mapping[int, int],
        item_ids: Mapping[int, int],
        shift: _Shift | None,
    ) -> None:
        """The graph, not started, with the balancer settings and the schedule of its nodes. Rows are inserted in id
        order: an input's unit and the ranking tiebreaks follow the edge ids."""
        node, edge, balancer = models.FlowNode, models.FlowEdge, models.BalancerTournamentConfig
        nodes = {
            row.id: node(
                tournament_id=tournament_id,
                stage_id=None if row.stage_id is None else stage_ids[row.stage_id],
                status=FlowNodeStatus.DRAFT if row.kind in LIFECYCLE_KINDS else FlowNodeStatus.PENDING,
                config=_node_config(row, item_ids),
                **_values(
                    row, "tournament_id", "stage_id", "status", "config", "started_at", "completed_at", "reopened_at"
                ),
            )
            for row in await session.scalars(sa.select(node).where(node.tournament_id == source_id).order_by(node.id))
        }
        session.add_all(nodes.values())
        await session.flush()
        edges = await session.scalars(sa.select(edge).where(edge.tournament_id == source_id).order_by(edge.id))
        session.add_all(
            edge(
                tournament_id=tournament_id,
                source_node_id=nodes[row.source_node_id].id,
                target_node_id=nodes[row.target_node_id].id,
                **_values(row, "tournament_id", "source_node_id", "target_node_id"),
            )
            for row in edges
        )
        # balancer-service's table, written here because the copy is one transaction: the document is its own, validated
        # when it was saved, and names no row.
        configs = await session.scalars(sa.select(balancer).where(balancer.tournament_id == source_id))
        session.add_all(
            balancer(
                tournament_id=tournament_id,
                formation_node_id=nodes[row.formation_node_id].id,
                **_values(row, "tournament_id", "formation_node_id", "updated_by"),
            )
            for row in configs
        )
        if shift is not None:
            await self._copy_schedule(session, nodes, shift)
        await session.flush()

    async def _copy_schedule(self, session: AsyncSession, nodes: Mapping[int, models.FlowNode], shift: _Shift) -> None:
        """The nodes' windows on the new dates. One that would already have started is dropped: the schedule tick would
        open it at once."""
        window = models.FlowNodeSchedule
        now = datetime.now(UTC)
        previous: dict[int, tuple[datetime, datetime]] = {}
        for row in await session.scalars(
            sa.select(window).where(window.node_id.in_(nodes)).order_by(window.starts_at, window.id)
        ):
            starts_at = shift(row.starts_at, after=previous.get(row.node_id))
            previous[row.node_id] = (row.starts_at, starts_at)
            if starts_at <= now:
                continue
            session.add(
                window(
                    node_id=nodes[row.node_id].id,
                    phase=row.phase,
                    starts_at=starts_at,
                    ends_at=None if row.ends_at is None else shift(row.ends_at, after=(row.starts_at, starts_at)),
                )
            )


tournament_copy_service = TournamentCopyService()
