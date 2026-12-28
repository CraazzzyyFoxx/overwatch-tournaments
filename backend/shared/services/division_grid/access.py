from __future__ import annotations

import functools
from collections.abc import Iterable
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from shared.disciplines import discipline as discipline_spec
from shared.division_grid import DEFAULT_GRID, DivisionGrid, DivisionTier, division_case_expr, ladder_grid
from shared.models.division_grid import DivisionGrid as DivisionGridModel
from shared.models.division_grid import (
    DivisionGridMapping,
    DivisionGridTier,
    DivisionGridVersion,
    WorkspaceDivisionGridDefault,
)
from shared.models.identity.auth_user import AuthUser
from shared.models.tenancy.workspace import Workspace
from shared.models.tournament import Tournament
from shared.services.division_grid import cache as division_grid_cache
from shared.services.division_grid.cache import (
    DivisionGridMappingSnapshot,
    DivisionGridVersionSnapshot,
)
from shared.services.division_grid.normalization import DivisionGridNormalizationError, DivisionGridNormalizer


def _system_default_version_id_expr(discipline: sa.ColumnElement[str] | None = None) -> sa.ScalarSelect[int]:
    """SQL twin of :func:`get_default_division_grid_version_id`."""
    version = aliased(DivisionGridVersion)
    grid = aliased(DivisionGridModel)
    query = sa.select(version.id).join(grid, grid.id == version.grid_id).where(grid.workspace_id.is_(None))
    if discipline is not None:
        query = query.where(grid.discipline == discipline)
    return query.order_by(version.id.asc()).limit(1).correlate_except(version, grid).scalar_subquery()


def tournament_effective_version_id_expr(tournament_id: sa.ColumnElement[int]) -> sa.ScalarSelect[int]:
    """Tournament pin → workspace default → system default, always of the owner's discipline."""
    tournament = aliased(Tournament)
    default = aliased(WorkspaceDivisionGridDefault)

    def scoped_version(version_id: sa.ColumnElement[int]) -> sa.ScalarSelect[int]:
        version = aliased(DivisionGridVersion)
        grid = aliased(DivisionGridModel)
        return (
            sa.select(version.id)
            .join(grid, grid.id == version.grid_id)
            .where(
                version.id == version_id,
                grid.discipline == tournament.discipline,
                sa.or_(grid.workspace_id.is_(None), grid.workspace_id == tournament.workspace_id),
            )
            .correlate_except(version, grid)
            .scalar_subquery()
        )

    return (
        sa.select(
            sa.func.coalesce(
                scoped_version(tournament.division_grid_version_id),
                scoped_version(default.version_id),
                _system_default_version_id_expr(tournament.discipline),
            )
        )
        .select_from(tournament)
        .outerjoin(
            default,
            sa.and_(
                default.workspace_id == tournament.workspace_id,
                default.discipline == tournament.discipline,
            ),
        )
        .where(tournament.id == tournament_id)
        .correlate_except(tournament, default)
        .scalar_subquery()
    )


@functools.cache
def tournament_grid_versions(discipline: str) -> sa.CTE:
    """Every tournament of ``discipline`` with its effective grid version (``tournament_id``, ``version_id``).

    MATERIALIZED so a caller joining it on ``tournament_id`` resolves each tournament's version once, not once per
    player row. Cached per game: one statement may reference it from several subqueries, and SQLAlchemy only
    renders a CTE once when every reference is the same object.
    """
    return (
        sa.select(
            Tournament.id.label("tournament_id"),
            tournament_effective_version_id_expr(Tournament.id).label("version_id"),
        )
        .where(Tournament.discipline == discipline)
        .cte("tournament_grid_versions")
        .prefix_with("MATERIALIZED")
    )


def canonical_division_expr(
    rank_column: sa.ColumnElement[int],
    version_id_column: sa.ColumnElement[int],
    ladder: DivisionGrid,
) -> sa.ColumnElement[int]:
    """The canonical (native-ladder) division of ``rank`` played on grid version ``version_id``.

    The rank resolves on that version the way :func:`shared.domain.division_rank.resolve_tier_for_rank` does
    (the containing ``[rank_min, rank_max]`` band, highest floor first on overlap; outside every band the nearest
    tier below the rank, so the top tier above a closed top band; the floor tier for a rank below every band), and
    that tier's stored ``canonical_number`` is the division. No version at all: the raw rank resolved on
    ``ladder``. A NULL rank has no division.
    """
    tier = aliased(DivisionGridTier)
    below = tier.rank_min <= rank_column
    matched = sa.and_(below, sa.or_(tier.rank_max.is_(None), rank_column <= tier.rank_max))
    stored = (
        sa.select(tier.canonical_number)
        .where(tier.version_id == version_id_column)
        .order_by(
            sa.case((matched, 0), (below, 1), else_=2),
            sa.case((below, -tier.rank_min), else_=tier.rank_min),
        )
        .limit(1)
        .correlate_except(tier)
        .scalar_subquery()
    )
    return sa.case(
        (rank_column.is_(None), sa.null()),
        (version_id_column.is_(None), division_case_expr(rank_column, ladder)),
        else_=stored,
    )


def require_grid_version_read_access(
    user: AuthUser, workspace_id: int | None, detail: str = "Division grid version not found"
) -> None:
    """System grids (workspace_id IS NULL) are readable by any authenticated user.

    A workspace-owned grid is readable by the workspace's members (superuser is a member of every workspace) and by
    whoever holds ``division_grid.read`` there. Anyone else gets the 404 a missing id gets: a 403 would confirm the
    row exists, so ids could be enumerated cross-workspace.
    """
    if workspace_id is not None and not (
        user.is_workspace_member(workspace_id) or user.has_workspace_permission(workspace_id, "division_grid", "read")
    ):
        raise HTTPException(status_code=404, detail=detail)


def require_marketplace_source_access(
    user: AuthUser,
    *,
    source_workspace_id: int,
    source_is_hidden: bool,
) -> None:
    """Hidden source workspaces stay members/superuser-only on the marketplace: to anyone else they do not exist."""
    if source_is_hidden and not user.is_superuser and source_workspace_id not in user.get_workspace_ids():
        raise HTTPException(status_code=404, detail="Workspace not found")


def runtime_fallback_grid(discipline: str | None) -> DivisionGrid:
    """An unscoped read gets ``DEFAULT_GRID``; scoped reads never borrow another game's ladder."""
    grid = DEFAULT_GRID if discipline is None else ladder_grid(discipline)
    if grid is None:
        raise HTTPException(
            status_code=422,
            detail=Refusal(
                "division_grid_required",
                f"division_grid_required: {discipline!r} needs a division grid of its own with tiers",
            ),
        )
    return grid


async def grid_version_discipline(session: AsyncSession, version_id: int) -> str | None:
    return await session.scalar(
        sa.select(DivisionGridModel.discipline)
        .join(DivisionGridVersion, DivisionGridVersion.grid_id == DivisionGridModel.id)
        .where(DivisionGridVersion.id == version_id)
    )


async def require_event_grid(session: AsyncSession, *, version_id: int | None, discipline: str) -> None:
    """Validate explicit pins even for games with ladders; ladder-less events need nonempty tiers."""
    if version_id is not None and await grid_version_discipline(session, version_id) != discipline:
        raise HTTPException(
            status_code=422,
            detail=Refusal(
                "division_grid_discipline_mismatch", "division_grid_discipline_mismatch: grid and owner differ"
            ),
        )
    if discipline_spec(discipline).native_ladder:
        return
    has_tiers = version_id is not None and await session.scalar(
        sa.select(sa.exists().where(DivisionGridTier.version_id == version_id))
    )
    if not has_tiers:
        raise HTTPException(
            status_code=422,
            detail=Refusal(
                "division_grid_required",
                f"division_grid_required: a {discipline!r} event needs a division grid of its own with tiers",
            ),
        )


async def get_effective_division_grid_version(
    session: AsyncSession,
    workspace_id: int | None,
    tournament_id: int | None = None,
    *,
    discipline: str | None = None,
) -> DivisionGridVersion | None:
    version_id = await get_effective_division_grid_version_id(
        session, workspace_id, tournament_id=tournament_id, discipline=discipline
    )
    return await load_division_grid_version(session, version_id)


async def _workspace_grid_scope(session: AsyncSession, workspace_id: int, discipline: str | None) -> str | None:
    if discipline is not None:
        return discipline
    enabled = await session.scalar(sa.select(Workspace.disciplines_enabled).where(Workspace.id == workspace_id))
    return enabled[0] if enabled else None


async def get_effective_division_grid(
    session: AsyncSession,
    workspace_id: int | None,
    tournament_id: int | None = None,
    *,
    discipline: str | None = None,
) -> DivisionGrid:
    if tournament_id is not None:
        discipline = await session.scalar(sa.select(Tournament.discipline).where(Tournament.id == tournament_id))
    elif workspace_id is not None:
        discipline = await _workspace_grid_scope(session, workspace_id, discipline)
    snapshot = await get_effective_division_grid_snapshot(
        session, workspace_id, tournament_id=tournament_id, discipline=discipline
    )
    if snapshot is None or not snapshot.tiers:
        return runtime_fallback_grid(discipline)
    return snapshot.to_runtime_grid()


async def get_workspace_division_grid_version_id(
    session: AsyncSession,
    workspace_id: int | None,
    discipline: str | None = None,
) -> int | None:
    if workspace_id is None:
        return await get_default_division_grid_version_id(session, discipline)
    discipline = await _workspace_grid_scope(session, workspace_id, discipline)
    if discipline is None:
        return None
    cached = await division_grid_cache.get_workspace_default_version_id(workspace_id, discipline)
    if cached is not None:
        return cached
    assignment = (
        await session.execute(
            sa.select(
                WorkspaceDivisionGridDefault.version_id,
                DivisionGridModel.discipline,
                DivisionGridModel.workspace_id,
            )
            .select_from(WorkspaceDivisionGridDefault)
            .outerjoin(DivisionGridVersion, DivisionGridVersion.id == WorkspaceDivisionGridDefault.version_id)
            .outerjoin(DivisionGridModel, DivisionGridModel.id == DivisionGridVersion.grid_id)
            .where(
                WorkspaceDivisionGridDefault.workspace_id == workspace_id,
                WorkspaceDivisionGridDefault.discipline == discipline,
            )
        )
    ).one_or_none()
    if assignment is not None:
        version_id, grid_discipline, grid_workspace_id = assignment
        if grid_discipline != discipline or grid_workspace_id not in (None, workspace_id):
            raise HTTPException(
                status_code=422,
                detail=Refusal(
                    "division_grid_discipline_mismatch", "division_grid_discipline_mismatch: invalid workspace default"
                ),
            )
    else:
        version_id = await get_default_division_grid_version_id(session, discipline)
    await division_grid_cache.set_workspace_default_version_id(workspace_id, version_id, discipline)
    return version_id


async def get_tournament_division_grid_version_id(
    session: AsyncSession,
    tournament_id: int | None,
) -> int | None:
    if tournament_id is None:
        return None
    return (await get_effective_division_grid_version_ids(session, [tournament_id]))[tournament_id]


async def get_effective_division_grid_version_id(
    session: AsyncSession,
    workspace_id: int | None,
    tournament_id: int | None = None,
    *,
    discipline: str | None = None,
) -> int | None:
    # A tournament is the owner: never fall back through a different caller's workspace or discipline.
    if tournament_id is not None:
        return await get_tournament_division_grid_version_id(session, tournament_id)
    return await get_workspace_division_grid_version_id(session, workspace_id, discipline=discipline)


async def get_effective_division_grid_snapshot(
    session: AsyncSession,
    workspace_id: int | None,
    tournament_id: int | None = None,
    *,
    discipline: str | None = None,
) -> DivisionGridVersionSnapshot | None:
    version_id = await get_effective_division_grid_version_id(
        session, workspace_id, tournament_id=tournament_id, discipline=discipline
    )
    return await load_division_grid_snapshot(session, version_id)


async def load_division_grid_snapshot(
    session: AsyncSession,
    version_id: int | None,
) -> DivisionGridVersionSnapshot | None:
    if version_id is None:
        return None

    cached = await division_grid_cache.get_grid_version_snapshot(version_id)
    if cached is not None:
        return cached

    version = await _load_division_grid_version_from_db(session, version_id)
    if version is None:
        return None

    snapshot = DivisionGridVersionSnapshot.from_model(version)
    await division_grid_cache.set_grid_version_snapshot(snapshot)
    return snapshot


async def get_effective_division_grid_version_ids(
    session: AsyncSession,
    tournament_ids: Iterable[int],
) -> dict[int, int | None]:
    """Batch equivalent of calling ``get_effective_division_grid_version_id`` once per id.

    Resolves the whole set in a constant number of round trips: one Redis MGET,
    at most one DB query for the misses, and one round trip per distinct owning
    workspace whose default is still needed. Gathering the per-id calls is not an
    option: they share one ``AsyncSession`` and a single asyncpg connection cannot
    run concurrent queries. Every resolved value is written back to cache like the
    single-item path.

    The fallback default is each tournament's *own* workspace default -- the
    effective version is a property of the tournament alone, never of the
    reader's scope.
    """
    ids = list(dict.fromkeys(tournament_ids))
    if not ids:
        return {}

    resolved = await division_grid_cache.get_tournament_effective_version_ids(ids)
    missing = [tournament_id for tournament_id in ids if tournament_id not in resolved]
    if not missing:
        return resolved

    rows = (
        await session.execute(
            sa.select(
                Tournament.id,
                Tournament.division_grid_version_id,
                Tournament.workspace_id,
                Tournament.discipline,
                DivisionGridModel.discipline,
                DivisionGridModel.workspace_id,
            )
            .outerjoin(DivisionGridVersion, DivisionGridVersion.id == Tournament.division_grid_version_id)
            .outerjoin(DivisionGridModel, DivisionGridModel.id == DivisionGridVersion.grid_id)
            .where(Tournament.id.in_(missing))
        )
    ).all()
    row_by_tournament = {int(row[0]): row for row in rows}

    defaults: dict[tuple[int, str], int | None] = {}
    to_cache: dict[int, int | None] = {}
    for tournament_id in missing:
        row = row_by_tournament.get(tournament_id)
        if row is None:
            version_id = None
        elif row[1] is not None:
            if row[4] != row[3] or row[5] not in (None, row[2]):
                raise HTTPException(
                    status_code=422,
                    detail=Refusal(
                        "division_grid_discipline_mismatch", "division_grid_discipline_mismatch: invalid tournament pin"
                    ),
                )
            version_id = int(row[1])
        else:
            scope = (int(row[2]), row[3])
            if scope not in defaults:
                defaults[scope] = await get_workspace_division_grid_version_id(session, scope[0], discipline=scope[1])
            version_id = defaults[scope]
        resolved[tournament_id] = version_id
        to_cache[tournament_id] = version_id
    await division_grid_cache.set_tournament_effective_version_ids(to_cache)
    return resolved


async def load_division_grid_snapshots(
    session: AsyncSession,
    version_ids: Iterable[int],
) -> dict[int, DivisionGridVersionSnapshot]:
    """Batch equivalent of calling ``load_division_grid_snapshot`` once per id.

    Same shape as ``get_effective_division_grid_version_ids``: one Redis MGET
    for the already-cached snapshots, at most one DB query (with
    ``selectinload(tiers)``) for the ones that missed, one cache write-back.
    A version id absent from the result was not found in the database either
    (deleted grid version) -- callers fall back the same way the single-item
    path does (``load_runtime_grid(None)``).
    """
    ids = {int(version_id) for version_id in version_ids}
    if not ids:
        return {}

    snapshot_by_version = await division_grid_cache.get_grid_version_snapshots(list(ids))
    missing = ids - snapshot_by_version.keys()
    if missing:
        versions = (
            await session.scalars(
                sa.select(DivisionGridVersion)
                .options(selectinload(DivisionGridVersion.tiers))
                .where(DivisionGridVersion.id.in_(missing))
            )
        ).all()
        fresh = {int(version.id): DivisionGridVersionSnapshot.from_model(version) for version in versions}
        snapshot_by_version.update(fresh)
        await division_grid_cache.set_grid_version_snapshots(fresh)

    return snapshot_by_version


async def load_division_grids(
    session: AsyncSession,
    version_ids: Iterable[int],
) -> dict[int, DivisionGrid]:
    """Runtime grids for many versions at once (cached, one query for the misses).

    A version id missing from the result was not found in the database; callers
    fall back to their request-level grid.
    """
    snapshots = await load_division_grid_snapshots(session, version_ids)
    return {version_id: snapshot.to_runtime_grid() for version_id, snapshot in snapshots.items()}


def _division_grid_version_read_payload(version: DivisionGridVersion) -> dict[str, Any]:
    """JSON-shaped payload matching every service's own ``DivisionGridVersionRead``.

    Each service defines an identical copy of that pydantic schema; this
    module cannot import any of them (services depend on ``shared``, never the
    reverse), so it hands back a plain, ``Read.model_validate``-ready dict
    instead.
    """
    return {
        "id": int(version.id),
        "grid_id": int(version.grid_id),
        "version": int(version.version),
        "label": version.label,
        "status": version.status,
        "created_from_version_id": (
            int(version.created_from_version_id) if version.created_from_version_id is not None else None
        ),
        "published_at": version.published_at.isoformat() if version.published_at is not None else None,
        "tiers": [
            {
                "id": tier.id,
                "version_id": int(version.id),
                "slug": tier.slug,
                "number": int(tier.number),
                "name": tier.name,
                "sort_order": int(tier.sort_order),
                "rank_min": int(tier.rank_min),
                "rank_max": int(tier.rank_max) if tier.rank_max is not None else None,
                "icon_url": tier.icon_url,
            }
            for tier in version.tiers
        ],
    }


async def load_division_grid_version_read_payloads(
    session: AsyncSession,
    version_ids: Iterable[int],
) -> dict[int, dict[str, Any]]:
    """Batch, cached full read-model payloads for grid versions.

    One Redis MGET for the cache, at most one DB query for the misses. The
    payload shape mirrors ``DivisionGridVersionRead`` 1:1, so each caller builds
    its own via ``Read.model_validate(payload)``.
    """
    ids = {int(version_id) for version_id in version_ids}
    if not ids:
        return {}

    payloads = await division_grid_cache.get_grid_version_read_payloads(list(ids))
    missing = ids - payloads.keys()
    if missing:
        versions = (
            await session.scalars(
                sa.select(DivisionGridVersion)
                .options(selectinload(DivisionGridVersion.tiers))
                .where(DivisionGridVersion.id.in_(missing))
            )
        ).all()
        fresh = {int(version.id): _division_grid_version_read_payload(version) for version in versions}
        payloads.update(fresh)
        await division_grid_cache.set_grid_version_read_payloads(fresh)

    return payloads


async def _load_division_grid_version_from_db(
    session: AsyncSession,
    version_id: int,
) -> DivisionGridVersion | None:
    return await session.scalar(
        sa.select(DivisionGridVersion)
        .options(selectinload(DivisionGridVersion.tiers))
        .where(DivisionGridVersion.id == version_id)
    )


async def load_division_grid_version(
    session: AsyncSession,
    version_id: int | None,
) -> DivisionGridVersion | None:
    if version_id is None:
        return None

    return await _load_division_grid_version_from_db(session, version_id)


async def get_default_division_grid_version_id(session: AsyncSession, discipline: str | None = None) -> int | None:
    query = (
        sa.select(DivisionGridVersion.id)
        .join(DivisionGridModel, DivisionGridModel.id == DivisionGridVersion.grid_id)
        .where(DivisionGridModel.workspace_id.is_(None))
    )
    if discipline is not None:
        query = query.where(DivisionGridModel.discipline == discipline)
    return await session.scalar(query.order_by(DivisionGridVersion.id.asc()).limit(1))


async def load_mapping_snapshot(
    session: AsyncSession,
    source_version_id: int,
    target_version_id: int,
) -> DivisionGridMappingSnapshot | None:
    cached = await division_grid_cache.get_mapping_snapshot(source_version_id, target_version_id)
    if cached is not None:
        return cached

    mapping = await session.scalar(
        sa.select(DivisionGridMapping)
        .options(selectinload(DivisionGridMapping.rules))
        .where(
            DivisionGridMapping.source_version_id == source_version_id,
            DivisionGridMapping.target_version_id == target_version_id,
        )
    )
    if mapping is None:
        return None

    snapshot = DivisionGridMappingSnapshot.from_model(mapping)
    await division_grid_cache.set_mapping_snapshot(snapshot)
    return snapshot


async def get_workspace_source_version_ids(
    session: AsyncSession,
    workspace_id: int,
    discipline: str | None = None,
) -> set[int]:
    discipline = await _workspace_grid_scope(session, workspace_id, discipline)
    if discipline is None:
        return set()
    cached = await division_grid_cache.get_workspace_source_version_ids(workspace_id, discipline)
    if cached is not None:
        return cached
    query = sa.select(Tournament.division_grid_version_id.distinct()).where(
        Tournament.workspace_id == workspace_id,
        Tournament.division_grid_version_id.is_not(None),
    )
    if discipline is not None:
        query = query.where(Tournament.discipline == discipline)
    result = await session.execute(query)
    version_ids = {int(version_id) for version_id in result.scalars().all() if version_id is not None}
    await division_grid_cache.set_workspace_source_version_ids(workspace_id, version_ids, discipline)
    return version_ids


async def build_workspace_division_grid_normalizer(
    session: AsyncSession,
    workspace_id: int,
    *,
    target_version_id: int | None = None,
    source_version_ids: Iterable[int] | None = None,
    require_complete: bool = True,
    discipline: str | None = None,
) -> DivisionGridNormalizer:
    resolved_target_version_id = target_version_id or await get_workspace_division_grid_version_id(
        session,
        workspace_id,
        discipline=discipline,
    )
    if resolved_target_version_id is None:
        raise DivisionGridNormalizationError(f"Workspace {workspace_id} does not have a default division grid version")
    target_discipline = await grid_version_discipline(session, resolved_target_version_id)
    if discipline is not None and target_discipline != discipline:
        raise DivisionGridNormalizationError("Target grid belongs to another discipline")
    target_owner = await session.scalar(
        sa.select(sa.func.coalesce(DivisionGridModel.workspace_id, -1))
        .join(DivisionGridVersion, DivisionGridVersion.grid_id == DivisionGridModel.id)
        .where(DivisionGridVersion.id == resolved_target_version_id)
    )
    if target_owner not in (-1, workspace_id):
        raise DivisionGridNormalizationError("Target grid does not belong to the workspace")

    target_snapshot = await load_division_grid_snapshot(session, resolved_target_version_id)
    if target_snapshot is None:
        raise DivisionGridNormalizationError(f"Target division grid version {resolved_target_version_id} was not found")

    target_grid = target_snapshot.to_runtime_grid()
    target_tiers_by_id = {tier.id: tier for tier in target_grid.tiers if tier.id is not None}

    resolved_source_version_ids = set(source_version_ids or [])
    if not resolved_source_version_ids:
        resolved_source_version_ids = await get_workspace_source_version_ids(session, workspace_id, target_discipline)
    resolved_source_version_ids.add(resolved_target_version_id)

    source_grids_by_version_id: dict[int, DivisionGrid] = {}
    for source_version_id in resolved_source_version_ids:
        if await grid_version_discipline(session, source_version_id) != target_discipline:
            raise DivisionGridNormalizationError("Cannot normalize division grids of different disciplines")
        source_owner = await session.scalar(
            sa.select(sa.func.coalesce(DivisionGridModel.workspace_id, -1))
            .join(DivisionGridVersion, DivisionGridVersion.grid_id == DivisionGridModel.id)
            .where(DivisionGridVersion.id == source_version_id)
        )
        if source_owner not in (-1, workspace_id):
            raise DivisionGridNormalizationError("Source grid does not belong to the workspace")
        snapshot = await load_division_grid_snapshot(session, source_version_id)
        if snapshot is None:
            raise DivisionGridNormalizationError(f"Division grid versions are missing: {[source_version_id]}")
        source_grids_by_version_id[source_version_id] = snapshot.to_runtime_grid()

    foreign_source_version_ids = [
        version_id for version_id in resolved_source_version_ids if version_id != resolved_target_version_id
    ]

    primary_target_by_source_tier_id = {}

    for source_version_id in foreign_source_version_ids:
        mapping = await load_mapping_snapshot(
            session,
            source_version_id,
            resolved_target_version_id,
        )
        if mapping is None:
            if require_complete:
                raise DivisionGridNormalizationError(
                    "Missing division grid mappings to normalized base version "
                    f"{resolved_target_version_id}: {[source_version_id]}"
                )
            continue

        if require_complete and not mapping.is_complete:
            raise DivisionGridNormalizationError(
                f"Division grid mapping {mapping.id} from version {source_version_id} "
                f"to {resolved_target_version_id} is incomplete"
            )

        targets_by_source_tier_id: dict[int, list[DivisionTier]] = {}
        primary_rule_target_by_source_tier_id = {}

        for rule in mapping.rules:
            target_tier = target_tiers_by_id.get(rule.target_tier_id)
            if target_tier is None:
                raise DivisionGridNormalizationError(
                    f"Target tier {rule.target_tier_id} is outside normalized version {resolved_target_version_id}"
                )
            targets_by_source_tier_id.setdefault(rule.source_tier_id, []).append(target_tier)
            if rule.is_primary:
                primary_rule_target_by_source_tier_id[rule.source_tier_id] = target_tier

        source_grid = source_grids_by_version_id[source_version_id]
        for source_tier in source_grid.tiers:
            if source_tier.id is None:
                raise DivisionGridNormalizationError(f"Source tier id is missing for version {source_version_id}")
            targets = targets_by_source_tier_id.get(source_tier.id, [])
            if require_complete and not targets:
                raise DivisionGridNormalizationError(
                    f"Source tier {source_tier.id} in version {source_version_id} "
                    f"is not covered by mapping to {resolved_target_version_id}"
                )
            if not targets:
                continue

            if len(targets) == 1:
                primary_target_by_source_tier_id[source_tier.id] = targets[0]
                continue

            primary_target = primary_rule_target_by_source_tier_id.get(source_tier.id)
            if primary_target is None and require_complete:
                raise DivisionGridNormalizationError(
                    f"Primary mapping is missing for split source tier {source_tier.id}"
                )
            if primary_target is not None:
                primary_target_by_source_tier_id[source_tier.id] = primary_target

    return DivisionGridNormalizer(
        target_version_id=resolved_target_version_id,
        target_grid=target_grid,
        source_grids_by_version_id=source_grids_by_version_id,
        primary_target_by_source_tier_id=primary_target_by_source_tier_id,
    )
