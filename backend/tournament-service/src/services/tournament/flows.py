import typing

import sqlalchemy as sa
from cashews import cache
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.core import enums, errors, pagination
from shared.core.enums import FlowNodeKind
from shared.core.flow_state import LIFECYCLE_KINDS
from shared.division_grid import DivisionGrid
from shared.models.identity.auth_user import AuthUser
from shared.repository.stats_queries import ranked_tournament_ids
from shared.services.cache_generations import versioned
from shared.services.challonge_refs import ChallongeRef, resolve_stage_challonge, resolve_tournament_challonge
from shared.services.division_grid.normalization import DivisionGridNormalizationError, DivisionGridNormalizer
from shared.services.flow_queries import upstream_registration_node_ids
from shared.services.search import match_tournaments
from shared.services.team_format import tournament_shape_reads
from shared.services.tournament.in_play import TOURNAMENT_IN_PLAY
from shared.services.tournament.visibility import visible_tournaments_predicate
from src import schemas
from src.core import config
from src.schemas import flow as flow_schemas
from src.services.admin.tournament_link import tournament_link_service
from src.services.admin.tournament_sponsor import tournament_sponsor_service
from src.services.draft_guards import has_unfinished_draft_session, unfinished_draft_tournament_ids
from src.services.registration.service import registration_service
from src.services.registration_team_guards import has_registered_teams, registered_team_tournament_ids
from src.services.team.service import team_service

from .cache_resources import DETAIL, tournament_generations
from .service import TournamentService, registering_tournament, tournament_service, underway_tournament

#: The entities ``to_pydantic`` honours: all a cached read's key keeps of the client's list (``canonical_entities``).
READ_ENTITIES = frozenset(
    {
        "stages",
        "participants_count",
        "registrations_count",
        "teams_count",
        "division_grid_version",
        "roster_shape",
        "links",
        "sponsors",
        "flow_nodes",
        "rules",
        "prize_pool",
    }
)

#: The flow nodes ``TournamentRead.flow_nodes`` lists: the lifecycle ones plus ``leaderboard`` (the section nav asks
#: "is there a table" without fetching the flow).
TOURNAMENT_READ_NODE_KINDS: tuple[FlowNodeKind, ...] = (*LIFECYCLE_KINDS, FlowNodeKind.LEADERBOARD)


def _entity_requested(entities: list[str], entity: str) -> bool:
    return entity in entities or any(item.startswith(f"{entity}.") for item in entities)


def _loaded_relationship(model: typing.Any, name: str) -> typing.Any | None:
    if name in sa.inspect(model).unloaded:
        return None
    return getattr(model, name)


_StageReadT = typing.TypeVar("_StageReadT", schemas.StageSummaryRead, schemas.StageRead)


def _apply_stage_challonge(
    stage_read: _StageReadT,
    stage_id: int,
    stage_challonge_refs: typing.Mapping[int, ChallongeRef] | None,
) -> _StageReadT:
    """Set ``challonge_id``/``challonge_slug`` from ``challonge_source``-derived refs, not the ``stage`` columns."""
    challonge_id, challonge_slug = (
        stage_challonge_refs.get(stage_id, (None, None)) if stage_challonge_refs is not None else (None, None)
    )
    return stage_read.model_copy(update={"challonge_id": challonge_id, "challonge_slug": challonge_slug})


class TournamentFlowsService:
    def __init__(self, *, tournaments: TournamentService = tournament_service) -> None:
        self.tournaments = tournaments

    async def to_pydantic(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        entities: list[str],
        *,
        participants_counts: typing.Mapping[int, int] | None = None,
        registrations_counts: typing.Mapping[int, int] | None = None,
        teams_counts: typing.Mapping[int, int] | None = None,
        challonge_ref: ChallongeRef | None = None,
        stage_challonge_refs: typing.Mapping[int, ChallongeRef] | None = None,
        shapes: typing.Mapping[int, schemas.RosterShapeRead] | None = None,
        draft_locked_ids: set[int] | None = None,
        teams_locked_ids: set[int] | None = None,
        links_by_tournament: typing.Mapping[int, list[schemas.TournamentLinkRead]] | None = None,
        sponsors_by_tournament: typing.Mapping[int, list[models.TournamentSponsor]] | None = None,
        with_player_stats: set[int] | None = None,
    ) -> schemas.TournamentRead:
        """Convert a tournament to ``TournamentRead`` with the requested ``entities``.

        ``challonge_ref`` / ``stage_challonge_refs`` are prefetched ``(challonge_id, slug)``
        values derived from ``challonge_source`` (``resolve_tournament_challonge`` /
        ``resolve_stage_challonge``). When omitted the fields serialize as ``None``: the
        serializer never reads the deprecated ``tournament`` columns nor issues a per-row query.
        """
        stages: list[schemas.StageSummaryRead] = []
        participants_count: int | None = None
        registrations_count: int | None = None
        teams_count: int | None = None
        if "stages" in entities:
            stage_models = _loaded_relationship(tournament, "stages") or []
            stages = [
                _apply_stage_challonge(
                    schemas.StageSummaryRead.model_validate(stage, from_attributes=True),
                    stage.id,
                    stage_challonge_refs,
                )
                for stage in sorted(stage_models, key=lambda item: item.order)
            ]
        if "participants_count" in entities:
            if participants_counts is not None:
                participants_count = participants_counts.get(tournament.id, 0)
            else:
                participants_count = await registration_service.get_participants_count_by_tournament(
                    session, tournament.id
                )
        if "registrations_count" in entities:
            if registrations_counts is not None:
                registrations_count = registrations_counts.get(tournament.id, 0)
            else:
                registrations_count = await registration_service.get_registration_count_by_tournament(
                    session, tournament.id
                )
        if "teams_count" in entities:
            if teams_counts is not None:
                teams_count = teams_counts.get(tournament.id, 0)
            else:
                teams_count = await team_service.get_team_count_by_tournament(session, tournament.id)
        division_grid_version = None
        if _entity_requested(entities, "division_grid_version"):
            division_grid_version_model = _loaded_relationship(tournament, "division_grid_version")
            if division_grid_version_model is not None:
                division_grid_version = schemas.DivisionGridVersionRead.model_validate(
                    division_grid_version_model,
                    from_attributes=True,
                )
        roster_shape = None
        roster_locked_by_draft = None
        roster_locked_by_teams = None
        if _entity_requested(entities, "roster_shape"):
            if shapes is None:
                shapes = await tournament_shape_reads(session, [tournament])
            roster_shape = shapes[tournament.id]
            # Same opt-in gate, same reason: these DO cost a query, so nested
            # reads must not pay for it. The write-path guards use the same
            # predicates, so the form disables exactly what a save would reject.
            if draft_locked_ids is not None:
                roster_locked_by_draft = tournament.id in draft_locked_ids
            else:
                roster_locked_by_draft = await has_unfinished_draft_session(session, tournament.id)
            # The other half of the same lock: a registered team's members hold slots
            # assigned from the current shape, so changing it would invalidate them.
            if teams_locked_ids is not None:
                roster_locked_by_teams = tournament.id in teams_locked_ids
            else:
                roster_locked_by_teams = await has_registered_teams(session, tournament.id)
        links: list[schemas.TournamentLinkRead] = []
        if _entity_requested(entities, "links"):
            # Explicit query, not a relationship: `Tournament` declares no `links`
            # relationship, so nothing here can lazy-load outside the greenlet
            # (MissingGreenlet) when a cached/detached TournamentRead is rebuilt.
            # Opt-in like `roster_shape`: it costs a query nested reads must not pay.
            if links_by_tournament is not None:
                links = list(links_by_tournament.get(tournament.id, []))
            else:
                links = [
                    schemas.TournamentLinkRead.model_validate(row, from_attributes=True)
                    for row in await tournament_link_service.list_links(session, tournament.id, active_only=True)
                ]
        sponsors: list[schemas.TournamentSponsorRead] = []
        if _entity_requested(entities, "sponsors"):
            if sponsors_by_tournament is None:
                sponsors_by_tournament = await tournament_sponsor_service.list_sponsors_bulk(session, [tournament.id])
            sponsors = [
                schemas.TournamentSponsorRead.model_validate(row, from_attributes=True)
                for row in sponsors_by_tournament[tournament.id]
            ]
        flow_nodes: list[flow_schemas.TournamentFlowNodeRead] = []
        if _entity_requested(entities, "flow_nodes"):
            nodes = (
                await session.scalars(
                    sa.select(models.FlowNode)
                    .where(
                        models.FlowNode.tournament_id == tournament.id,
                        models.FlowNode.kind.in_([kind.value for kind in TOURNAMENT_READ_NODE_KINDS]),
                    )
                    .order_by(models.FlowNode.id)
                )
            ).all()
            schedules: dict[int, list[flow_schemas.FlowNodeScheduleEntry]] = {node.id: [] for node in nodes}
            for row in await session.scalars(
                sa.select(models.FlowNodeSchedule)
                .where(models.FlowNodeSchedule.node_id.in_(schedules))
                .order_by(models.FlowNodeSchedule.starts_at, models.FlowNodeSchedule.id)
            ):
                schedules[row.node_id].append(
                    flow_schemas.FlowNodeScheduleEntry.model_validate(row, from_attributes=True)
                )
            pools = {
                node.id: await upstream_registration_node_ids(session, node.id)
                for node in nodes
                if node.kind == FlowNodeKind.FORMATION
            }
            flow_nodes = [
                flow_schemas.TournamentFlowNodeRead(
                    id=node.id,
                    kind=node.kind,
                    name=node.name,
                    status=node.status,
                    stage_id=node.stage_id,
                    config=node.config,
                    pool_registration_node_ids=pools.get(node.id, []),
                    schedule=schedules[node.id],
                )
                for node in nodes
            ]
        tournament_challonge_id, tournament_challonge_slug = (
            challonge_ref if challonge_ref is not None else (None, None)
        )
        return schemas.TournamentRead(
            id=tournament.id,
            workspace_id=tournament.workspace_id,
            slug=tournament.slug,
            start_date=tournament.start_date,
            end_date=tournament.end_date,
            is_finished=tournament.is_finished,
            is_hidden=tournament.is_hidden,
            cover_image_url=tournament.cover_image_url,
            logo_url=tournament.logo_url,
            status=tournament.status,
            name=tournament.name,
            description=tournament.description,
            # Opt-in, not free: the column is already loaded, but the document is
            # the largest field on the row, so nested reads (an encounter list
            # carries one TournamentRead per row) must not pay for it.
            rules=tournament.rules if _entity_requested(entities, "rules") else None,
            challonge_id=tournament_challonge_id,
            challonge_slug=tournament_challonge_slug,
            auto_transitions_enabled=tournament.auto_transitions_enabled,
            discord_broadcasts_enabled=tournament.discord_broadcasts_enabled,
            discord_dms_enabled=tournament.discord_dms_enabled,
            logs_official=tournament.logs_official,
            pov_stream_delay_s=tournament.pov_stream_delay_s,
            division_grid_version_id=tournament.division_grid_version_id,
            division_grid_version=division_grid_version,
            discipline=tournament.discipline,
            roster_shape=roster_shape,
            roster_locked_by_draft=roster_locked_by_draft,
            roster_locked_by_teams=roster_locked_by_teams,
            stages=stages,
            participants_count=participants_count,
            registrations_count=registrations_count,
            teams_count=teams_count,
            links=links,
            sponsors=sponsors,
            prize_pool=tournament.prize_pool if _entity_requested(entities, "prize_pool") else None,
            flow_nodes=flow_nodes,
            has_player_stats=None if with_player_stats is None else tournament.id in with_player_stats,
        )

    async def get(self, session: AsyncSession, id: int, entities: list[str]) -> models.Tournament:
        """Return the tournament by id with ``entities`` loaded; 404 when missing."""
        tournament = await self.tournaments.get(session, id, entities)
        if tournament is None:
            raise errors.ApiHTTPException(
                status_code=404,
                detail=[
                    errors.ApiExc(
                        code="tournament_not_found",
                        msg="Tournament with this id not found",
                    )
                ],
            )
        return tournament

    # Values are the dumped wire dict (``v2``), not a pickled ``TournamentRead``: a hit is then a plain unpickle,
    # and since cashews hands a value back unvalidated, a wire change bumps the version.
    @versioned(
        generations=tournament_generations("{id}", DETAIL),
        ttl=config.settings.tournaments_cache_ttl,
        key="tournaments:v3/{id}:{entities}",
        prefix="fastapi:",
    )
    async def get_read(self, session: AsyncSession, id: int, entities: list[str]) -> dict[str, typing.Any]:
        """The tournament by id as ``TournamentRead``'s wire dict (``exclude_none``); 404 when missing.

        ``entities`` is the key's too: pass them through ``canonical_entities(..., READ_ENTITIES)``.
        """
        tournament = await self.get(session, id, entities)
        challonge_ref = (await resolve_tournament_challonge(session, [tournament.id])).get(tournament.id)
        stage_challonge_refs: typing.Mapping[int, ChallongeRef] | None = None
        if "stages" in entities:
            stage_models = _loaded_relationship(tournament, "stages") or []
            stage_challonge_refs = await resolve_stage_challonge(session, [stage.id for stage in stage_models])
        read = await self.to_pydantic(
            session,
            tournament,
            entities,
            challonge_ref=challonge_ref,
            stage_challonge_refs=stage_challonge_refs,
        )
        return read.model_dump(mode="json", exclude_none=True)

    async def tournament_read(
        self, session: AsyncSession, tournament: models.Tournament, entities: list[str]
    ) -> schemas.TournamentRead:
        """Serialize a tournament ALREADY in hand, with its Challonge refs resolved.

        The write paths need exactly what ``get_read`` produces but must not touch
        its cache: they serialize the instance they just mutated, and ``get_read``
        both re-fetches by id and is keyed without regard to that write. Resolving
        the refs here rather than at each call site is what keeps the fields from
        silently serializing as ``None`` -- ``to_pydantic`` has no way to tell a
        caller that forgot them from one whose tournament really is unlinked.
        """
        stage_models = _loaded_relationship(tournament, "stages") or [] if "stages" in entities else []
        return await self.to_pydantic(
            session,
            tournament,
            entities,
            challonge_ref=(await resolve_tournament_challonge(session, [tournament.id])).get(tournament.id),
            stage_challonge_refs=await resolve_stage_challonge(session, [stage.id for stage in stage_models]),
        )

    async def stage_read(self, session: AsyncSession, stage: models.Stage) -> schemas.StageRead:
        """Serialize one stage ALREADY in hand, with its Challonge refs resolved.

        Single-stage counterpart of ``get_stages_read``; same reason it exists as a
        method rather than a `model_validate` at each call site.
        """
        return _apply_stage_challonge(
            schemas.StageRead.model_validate(stage, from_attributes=True),
            stage.id,
            await resolve_stage_challonge(session, [stage.id]),
        )

    async def lookup(
        self,
        session: AsyncSession,
        *,
        workspace_id: int | None = None,
        discipline: str | None = None,
        limit: int = 500,
    ) -> list[schemas.LookupItem]:
        """Lightweight id/name lookup for pickers (rpc.tournament.lookup_tournaments), optionally of one game."""
        query = (
            sa.select(models.Tournament.id, models.Tournament.name)
            # Hidden tournaments, and every tournament of a hidden workspace, never appear in public pickers.
            .where(visible_tournaments_predicate(None))
            .order_by(models.Tournament.id.desc())
            .limit(limit)
        )
        if workspace_id is not None:
            query = query.where(models.Tournament.workspace_id == workspace_id)
        if discipline is not None:
            query = query.where(models.Tournament.discipline == discipline)
        result = await session.execute(query)
        return [schemas.LookupItem(id=row.id, name=row.name) for row in result.all()]

    async def get_facets(
        self,
        session: AsyncSession,
        *,
        viewer: AuthUser | None = None,
        workspace_id: int | None = None,
        status: enums.TournamentStatus | None = None,
        discipline: str | None = None,
        query: str = "",
    ) -> schemas.TournamentFacets:
        """Chip counters for the public tournaments page (rpc.tournament.tournaments_facets).

        **Each axis is counted without its own filter.** ``by_status`` applies the search but not ``status``.
        Counting an axis *with* its own filter would zero every sibling chip the moment one is picked — the UI would
        show "registration 5, everything else 0" and offer no click that leads back out of the filter.

        ``total`` and ``live`` are deliberately unconditional (visibility and
        workspace only): the page hero states a platform-wide fact ("42
        tournaments, 3 live right now"), not a property of the visitor's current
        filter selection, which would make the headline flicker on every chip.

        Search is the list's own (``match_tournaments``). Any divergence here shows
        up as counters that disagree with the rows underneath them.
        """
        base = visible_tournaments_predicate(viewer)
        scope = [base] if workspace_id is None else [base, models.Tournament.workspace_id == workspace_id]
        if discipline is not None:
            scope.append(models.Tournament.discipline == discipline)
        search = [match_tournaments(query).found] if query.strip() else []

        status_rows = await session.execute(
            sa.select(models.Tournament.status, sa.func.count(models.Tournament.id))
            .where(*scope, *search)
            .group_by(models.Tournament.status)
        )
        # Every member present, always: an absent key would force each client to
        # re-derive "this status exists but has none" from the enum itself.
        by_status = dict.fromkeys(enums.TournamentStatus, 0)
        for row_status, count in status_rows.all():
            by_status[enums.TournamentStatus(row_status)] = int(count)

        totals = (
            await session.execute(
                sa.select(
                    sa.func.count(models.Tournament.id),
                    sa.func.count(models.Tournament.id).filter(TOURNAMENT_IN_PLAY),
                ).where(*scope)
            )
        ).one()
        registration_open, underway = (
            await session.execute(
                sa.select(
                    sa.func.count(models.Tournament.id).filter(registering_tournament()),
                    sa.func.count(models.Tournament.id).filter(underway_tournament()),
                ).where(*scope, *search)
            )
        ).one()

        return schemas.TournamentFacets(
            total=int(totals[0]),
            live=int(totals[1]),
            by_status=by_status,
            registration_open=int(registration_open),
            underway=int(underway),
        )

    async def get_stages_read(self, session: AsyncSession, tournament_id: int) -> list[schemas.StageRead]:
        """Ordered stages (with items/inputs) for a tournament (rpc.tournament.get_stages)."""
        result = await session.execute(
            sa.select(models.Stage)
            .where(models.Stage.tournament_id == tournament_id)
            .options(selectinload(models.Stage.items).selectinload(models.StageItem.inputs))
            .order_by(models.Stage.order)
        )
        stages = list(result.scalars().all())
        stage_challonge_refs = await resolve_stage_challonge(session, [stage.id for stage in stages])
        return [
            _apply_stage_challonge(
                schemas.StageRead.model_validate(stage, from_attributes=True), stage.id, stage_challonge_refs
            )
            for stage in stages
        ]

    async def get_all(
        self,
        session: AsyncSession,
        params: schemas.TournamentPaginationSortSearchParams,
        *,
        viewer: AuthUser | None = None,
    ) -> pagination.Paginated[schemas.TournamentRead]:
        """Return one page of tournaments visible to ``viewer`` as ``TournamentRead``."""
        results, total = await self.tournaments.get_all(
            session, params, visibility=visible_tournaments_predicate(viewer)
        )
        tournament_ids = [result.id for result in results]
        participants_counts = (
            await registration_service.get_participants_count_by_tournament_bulk(session, tournament_ids)
            if "participants_count" in params.entities
            else None
        )
        registrations_counts = (
            await registration_service.get_registration_count_by_tournament_bulk(session, tournament_ids)
            if "registrations_count" in params.entities
            else None
        )
        teams_counts = (
            await team_service.get_team_count_by_tournament_bulk(session, tournament_ids)
            if "teams_count" in params.entities
            else None
        )
        # Batched Challonge-ref derivation (no N+1): one query for every tournament id
        # on the page, plus one for every loaded stage id when stages are requested.
        challonge_refs = await resolve_tournament_challonge(session, tournament_ids)
        stage_challonge_refs: typing.Mapping[int, ChallongeRef] | None = None
        if "stages" in params.entities:
            stage_ids = [stage.id for result in results for stage in (_loaded_relationship(result, "stages") or [])]
            stage_challonge_refs = await resolve_stage_challonge(session, stage_ids)
        shapes: dict[int, schemas.RosterShapeRead] | None = None
        draft_locked_ids: set[int] | None = None
        teams_locked_ids: set[int] | None = None
        if _entity_requested(params.entities, "roster_shape"):
            shapes = await tournament_shape_reads(session, results)
            draft_locked_ids = await unfinished_draft_tournament_ids(session, tournament_ids)
            teams_locked_ids = await registered_team_tournament_ids(session, tournament_ids)
        links_by_tournament: dict[int, list[schemas.TournamentLinkRead]] | None = None
        if _entity_requested(params.entities, "links"):
            raw_links = await tournament_link_service.list_links_bulk(session, tournament_ids, active_only=True)
            links_by_tournament = {
                tournament_id: [schemas.TournamentLinkRead.model_validate(row, from_attributes=True) for row in rows]
                for tournament_id, rows in raw_links.items()
            }
        sponsors_by_tournament = (
            await tournament_sponsor_service.list_sponsors_bulk(session, tournament_ids)
            if _entity_requested(params.entities, "sponsors")
            else None
        )
        with_player_stats = (
            set(await session.scalars(ranked_tournament_ids(tournament_ids)))
            if "player_stats" in params.entities
            else None
        )
        return pagination.Paginated(
            results=[
                await self.to_pydantic(
                    session,
                    result,
                    params.entities,
                    participants_counts=participants_counts,
                    registrations_counts=registrations_counts,
                    teams_counts=teams_counts,
                    challonge_ref=challonge_refs.get(result.id),
                    stage_challonge_refs=stage_challonge_refs,
                    shapes=shapes,
                    draft_locked_ids=draft_locked_ids,
                    teams_locked_ids=teams_locked_ids,
                    links_by_tournament=links_by_tournament,
                    sponsors_by_tournament=sponsors_by_tournament,
                    with_player_stats=with_player_stats,
                )
                for result in results
            ],
            total=total,
            per_page=params.per_page,
            page=params.page,
        )

    @cache(
        ttl=config.settings.tournaments_cache_ttl,
        # No tournament_id in the args, so this key can't carry a tournament's
        # cache generations — staleness is bounded by the short TTL.
        key="tournaments_statistics_history:{workspace_id}",
        prefix="fastapi:",
    )
    async def get_history_tournaments(
        self,
        session: AsyncSession,
        workspace_id: int | None = None,
    ) -> list[schemas.TournamentStatistics]:
        """Return per-tournament historical statistics, optionally scoped to one workspace."""
        output: list[schemas.TournamentStatistics] = []
        stats = await self.tournaments.get_history_tournaments(session, workspace_id=workspace_id)
        for stat in stats:
            if stat[2] is None:
                continue
            output.append(
                schemas.TournamentStatistics(
                    id=stat[0].id,
                    name=stat[0].name,
                    players_count=stat[1],
                    avg_sr=round(stat[2], 2),
                    avg_closeness=stat[3],
                )
            )
        return output

    async def get_avg_divisions_tournaments(
        self,
        session: AsyncSession,
        discipline: str,
        workspace_id: int | None = None,
        *,
        normalizer: DivisionGridNormalizer | None = None,
        fallback_grid: DivisionGrid,
    ) -> list[schemas.DivisionStatistics]:
        """
        Retrieves one game's average division per tournament and per top-level role of its rated
        dimension, normalizing each tournament's player ranks through the tournament's own
        division_grid_version before averaging.

        When a normalizer is provided, divisions are converted to the target grid so
        values are comparable across tournaments that used different grid versions.
        Falls back to fallback_grid for tournaments that have no grid version set.
        """
        # Values are (division_number, players_count) pairs: the service layer
        # aggregates players to a per-(tournament, role, rank) histogram, so the
        # average is weighted by the count instead of iterating every player row.
        #
        # Open slots have no role, and are excluded from the per-role averages.
        raw_rank_cache: dict[int, dict[str, list[tuple[float, int]]]] = {}
        tournament_names: dict[int, str] = {}

        rows = await self.tournaments.get_avg_div_tournaments(session, discipline, workspace_id=workspace_id)
        for tournament, role, rank, players_count in rows:
            if tournament.id not in raw_rank_cache:
                raw_rank_cache[tournament.id] = {}
                tournament_names[tournament.id] = tournament.name
            if role is None:
                continue

            source_version_id: int | None = tournament.division_grid_version_id

            if normalizer is not None and source_version_id is not None:
                try:
                    div_number = normalizer.normalize_division_number(source_version_id, rank)
                except DivisionGridNormalizationError:
                    # Mapping incomplete — use tournament's own grid without normalizing
                    source_grid = normalizer.source_grids_by_version_id.get(source_version_id, fallback_grid)
                    div_number = source_grid.resolve_division_number(rank)
            elif normalizer is not None:
                # Tournament has no grid; use the normalizer's target grid
                div_number = normalizer.target_grid.resolve_division_number(rank)
            else:
                # No normalizer — use fallback (workspace/global default) grid
                div_number = fallback_grid.resolve_division_number(rank)

            raw_rank_cache[tournament.id].setdefault(role, []).append((float(div_number), int(players_count)))

        def avg_or_none(values: list[tuple[float, int]]) -> float | None:
            total_players = sum(count for _, count in values)
            if not total_players:
                return None
            return round(sum(division * count for division, count in values) / total_players, 2)

        # Keyed by the game's own role codes; a role nobody played in a tournament is absent, not zero.
        return [
            schemas.DivisionStatistics(
                id=tournament_id,
                name=tournament_names[tournament_id],
                role_avg_divs={
                    role: average for role, values in roles.items() if (average := avg_or_none(values)) is not None
                },
            )
            for tournament_id, roles in raw_rank_cache.items()
        ]

    async def get_tournaments_overall(
        self, session: AsyncSession, workspace_id: int | None = None
    ) -> schemas.OverallStatistics:
        """Return platform-wide (or one workspace's) counts and played volume."""
        return await self.tournaments.get_tournaments_overall(session, workspace_id=workspace_id)


flows_service = TournamentFlowsService()
