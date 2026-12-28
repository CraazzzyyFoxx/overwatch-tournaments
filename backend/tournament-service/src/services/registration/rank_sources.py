"""Rank-signal sources for the registration rank autofill.

Loads and normalizes the candidate rank values the autofill chain picks from:
weekly OW rank-snapshot composites, past balancer-registration ranks
("division_history") and past tournament-participation ranks ("analytics"),
plus the grid normalization that maps historical ranks into the target
tournament's division grid. The stage resolution and orchestration live in
``rank_autofill``.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from shared import models
from shared.core import enums
from shared.core.chrono import chrono_sort_key, tournament_chrono_key
from shared.core.social import SocialProvider
from shared.disciplines import discipline
from shared.division_grid import DivisionGrid, normalize_native_ranks_to_grid
from shared.repository import (
    RegistrationRepository,
    SocialAccountRepository,
    TournamentRepository,
)
from shared.schemas.role import RoleRef
from shared.services import rank_snapshots
from shared.services.division_grid.access import (
    build_workspace_division_grid_normalizer,
    load_division_grids,
    tournament_effective_version_id_expr,
)
from shared.services.division_grid.normalization import (
    DivisionGridNormalizationError,
    DivisionGridNormalizer,
)
from shared.services.roster import registration_load_options
from shared.services.tournament.visibility import visible_tournaments_predicate
from src.domain.registration.ow_rank_selection import select_main_account_ow_ranks

__all__ = ("native_ranks_by_registration", "primary_identity_key", "rank_sources_service")


async def native_ranks_by_registration(
    session: AsyncSession,
    registrations: Sequence[Any],
    *,
    discipline_code: str,
    grid: DivisionGrid,
    since: datetime | None = None,
) -> dict[int, dict[str, int]]:
    """Each registration's native ranks placed on ``grid``: OverFast main accounts for a Battle.net game, the module's
    ``native_ranks`` otherwise.

    A discipline whose module declares no native layer gets nothing, and a game whose identity provider is not
    Battle.net never reads the OverFast tables, so a LoL registrant's linked BattleTag never reads as a LoL rank.

    ``since`` asks for the best rank held at any moment since then instead of the one held now.
    """
    spec = discipline(discipline_code)
    if spec.native_ranks is None:
        return {}
    members = [registration for registration in registrations if registration.workspace_member is not None]
    if spec.identity_provider != SocialProvider.BATTLENET:
        # A module's own native layer (not the OverFast tables): the best rank across the player's accounts.
        by_user = await spec.native_ranks(session, [r.workspace_member.player_id for r in members], since=since)
        return normalize_native_ranks_to_grid(
            {r.id: by_user.get(r.workspace_member.player_id, {}) for r in members}, grid
        )
    accounts_by_user = await rank_snapshots.fetch_latest_ow_ranks_by_account(
        session,
        [registration.workspace_member.player_id for registration in members],
        discipline=discipline_code,
        since=since,
    )
    return normalize_native_ranks_to_grid(
        {
            registration.id: select_main_account_ow_ranks(
                accounts_by_user.get(registration.workspace_member.player_id, {}),
                # Extras of the battlenet identity ARE the declared smurfs.
                registration.handles(SocialProvider.BATTLENET)[1:],
            )
            for registration in members
        },
        grid,
    )


def primary_identity_key(registration: models.Registration, *, provider: str | None) -> str | None:
    """The normalized position-zero handle of the owner's provider, never another game's."""
    return next(
        (row.handle_normalized for row in registration.identities if row.provider == provider and row.position == 0),
        None,
    )


def _primary_battlenet_order() -> sa.ScalarSelect[str]:
    """The primary battlenet handle as a correlated scalar, for ORDER BY.

    A scalar subquery rather than a join: a registrant with smurfs owns several
    battlenet identity rows, and joining them would multiply the result.
    """
    return (
        sa.select(models.RegistrationIdentity.handle_normalized)
        .where(
            models.RegistrationIdentity.registration_id == models.Registration.id,
            models.RegistrationIdentity.provider == SocialProvider.BATTLENET,
            models.RegistrationIdentity.position == 0,
        )
        .limit(1)
        .correlate(models.Registration)
        .scalar_subquery()
    )


@dataclass
class _RankData:
    """Resolved rank value for autofill, abstracting over snapshot and balancer history.

    ``rank_value`` is the *chosen* (suggested) value. The ``*_rank_value`` breakdown fields
    carry every candidate signal that was considered so the UI can surface why a value was
    picked, and ``used_source`` names the candidate that won.
    """

    rank_value: int | None
    platform: str | None = None
    division: str | None = None
    tier: int | None = None
    season: int | None = None
    captured_at: datetime | None = None
    source: str = "analytics"
    division_history_rank_value: int | None = None
    ow_rank_value: int | None = None
    ow_current_rank_value: int | None = None
    ow_peak_rank_value: int | None = None
    analytics_rank_value: int | None = None
    used_source: str | None = None


@dataclass
class _OwRankSignals:
    """Weekly OW rank signal for a single (battle_tag, role).

    ``composite_rank_value`` is ``round((max + mean) / 2)`` over the chosen weekly window of
    the OW ``rank_value``, the mean weighted by how long each rank held, and
    ``peak_rank_value`` that window's max (see ``_compute_ow_week_ranks``). ``latest_snapshot``
    is the newest ranked row, kept for display metadata (platform/division/season/captured_at)
    and the "OW current" value.
    """

    composite_rank_value: int | None = None
    peak_rank_value: int | None = None
    latest_snapshot: models.UserRankSnapshot | Any | None = None


@dataclass(frozen=True)
class _NativeSnapshot:
    """A module's native rank standing in for the ``ow`` stage's "current" reading (no OverFast row behind it)."""

    rank_value: int


# Window for the OW rank source: the rank a player held over one week.
OW_RANK_WEEK_WINDOW = timedelta(days=7)

# How far back the "best rank" suggestion looks.
BEST_NATIVE_RANK_WINDOW = timedelta(days=120)


def _normalize_history_rank(
    normalizer: DivisionGridNormalizer | None,
    source_version_id: int | None,
    rank: int | None,
    target_grid: DivisionGrid,
) -> int | None:
    """Map a historical rank from its source tournament's grid version into the target grid.

    Returns the target tier's ``rank_min``. A rank already on the target version, or one with no
    normalizer/source version, is returned unchanged: a grid only labels ranks, so a rank above its
    top tier keeps its number. When a primary mapping is missing it falls back to matching the
    division *number* (stable across grids), mirroring the frontend ``safeNormalize``.
    """
    if rank is None:
        return None
    if normalizer is None or source_version_id is None or source_version_id == normalizer.target_version_id:
        return rank
    try:
        return normalizer.normalize_division(source_version_id, rank).rank_min
    except DivisionGridNormalizationError:
        source_grid = normalizer.source_grids_by_version_id.get(source_version_id, target_grid)
        number = source_grid.resolve_division_number(rank)
        mapped = target_grid.resolve_rank_from_division(number)
        return mapped if mapped is not None else rank


def _group_ow_rank_signals(
    snapshots: Iterable[models.UserRankSnapshot | Any],
    now: datetime,
    known_until_by_tag_id: Mapping[int, datetime | None],
    week_window: timedelta = OW_RANK_WEEK_WINDOW,
) -> dict[int, dict[str, _OwRankSignals]]:
    """Group snapshots into per (social_account_id, role) weekly OW signals.

    Pure (no DB) so the windowing logic can be unit-tested. ``known_until_by_tag_id`` is each
    account's last successful poll (see ``_compute_ow_week_ranks``).
    """
    grouped: dict[int, dict[str, list[Any]]] = {}
    for snapshot in snapshots:
        grouped.setdefault(snapshot.social_account_id, {}).setdefault(snapshot.role, []).append(snapshot)

    signals_by_tag_id: dict[int, dict[str, _OwRankSignals]] = {}
    for tag_id, role_map in grouped.items():
        out = signals_by_tag_id.setdefault(tag_id, {})
        for role, snaps in role_map.items():
            # The rank now, per platform whose newest row is ranked; the higher one, as the
            # registration sheet's OW line reads it (``fetch_latest_ow_ranks_by_account``).
            current = [rows[-1] for rows in _live_platform_series(snaps)]
            composite, peak = _compute_ow_week_ranks(snaps, now, known_until_by_tag_id.get(tag_id), week_window)
            out[role] = _OwRankSignals(
                composite_rank_value=composite,
                peak_rank_value=peak,
                latest_snapshot=max(current, key=lambda s: s.rank_value, default=None),
            )
    return signals_by_tag_id


def _is_ranked(snapshot: models.UserRankSnapshot | Any) -> bool:
    return snapshot.rank_value is not None and getattr(snapshot, "is_ranked", True)


def _live_platform_series(snapshots: Iterable[models.UserRankSnapshot | Any]) -> list[list[Any]]:
    """One (account, role)'s rows per platform, oldest first, for the platforms ranked NOW.

    A platform whose newest row is unranked -- a season reset the player has not placed in
    yet -- has no rank, however high the last season's was, so it offers nothing: the same
    rule the registration sheet's OW line applies (``fetch_latest_ow_ranks_by_account``).
    """
    by_platform: dict[str | None, list[Any]] = {}
    for snapshot in snapshots:
        by_platform.setdefault(getattr(snapshot, "platform", None), []).append(snapshot)
    live: list[list[Any]] = []
    for rows in by_platform.values():
        rows.sort(key=lambda s: s.captured_at)
        if _is_ranked(rows[-1]):
            live.append(rows)
    return live


def _ow_ranked_stretches(
    snapshots: Iterable[models.UserRankSnapshot | Any], known_until: datetime | None
) -> list[tuple[datetime, datetime, int]]:
    """``(start, end, rank_value)`` for every ranked stretch of one (account, role).

    ``rank_snapshot`` rows are changes, not polls: each holds until the next row of its
    platform, and the newest holds until ``known_until`` -- the account's last successful
    poll -- or, without one, only at its own instant. Only platforms ranked now count
    (see ``_live_platform_series``).
    """
    stretches: list[tuple[datetime, datetime, int]] = []
    for rows in _live_platform_series(snapshots):
        last = rows[-1].captured_at
        ends = [row.captured_at for row in rows[1:]] + [max(last, known_until or last)]
        stretches += [
            (row.captured_at, end, row.rank_value) for row, end in zip(rows, ends, strict=True) if _is_ranked(row)
        ]
    return stretches


def _compute_ow_week_ranks(
    snapshots: Iterable[models.UserRankSnapshot | Any],
    now: datetime,
    known_until: datetime | None = None,
    week_window: timedelta = OW_RANK_WEEK_WINDOW,
) -> tuple[int | None, int | None]:
    """``(composite, peak)`` OW rank_value over a weekly window.

    ``composite`` is ``round((max + mean) / 2)``, the mean weighted by how long each rank held
    inside the window. ``peak`` is that ``max``: the highest rank a poll saw, a lower bound on
    the real one.

    ``snapshots`` are one (account, role)'s changes (any platform, unranked ones included, the
    row each platform entered the window in among them); ``known_until`` is the account's last
    successful poll. A platform whose newest row is unranked contributes nothing, so both are
    ``None`` when the role is unranked everywhere now. Window: the last ``week_window`` from
    ``now`` while a ranked value held inside it, else the ``week_window`` before the last poll.
    """
    stretches = _ow_ranked_stretches(snapshots, known_until)
    if not stretches:
        return None, None

    last_end = max(end for _, end, _ in stretches)
    hi = max(now, last_end) if last_end > now - week_window else last_end
    lo = hi - week_window
    values: list[int] = []
    weighted = held = 0.0
    for start, end, value in stretches:
        a, b = max(start, lo), min(end, hi)
        # A rank held inside the window, or one observed there at the very moment it was polled.
        if a < b or a == b == start:
            seconds = (b - a).total_seconds()
            values.append(value)
            weighted += value * seconds
            held += seconds
    mean = weighted / held if held else sum(values) / len(values)
    peak = max(values)
    return round((peak + mean) / 2), peak


def _build_priority_rank_data(
    order: Sequence[str],
    signals: _OwRankSignals | None,
    division_history_rank: int | None,
    analytics_rank: int | None,
    grid: DivisionGrid,
    ow_value: str = "composite",
) -> _RankData | None:
    """Pick a rank by strict priority fallback over the given (enabled, ordered) source chain.

    ``order`` lists the enabled sources in priority order (subset of ``ow`` / ``division_history`` /
    ``analytics``). The first source carrying a value wins (no max blending). ``ow_value`` picks
    which OW number stands for the ``ow`` source: the weekly ``composite``, the ``current`` (latest
    ranked) rank, or the week's ``peak``. Returns ``None`` when no source in ``order`` carries a
    value (the role is then treated as missing).
    """
    latest_snapshot = signals.latest_snapshot if signals else None
    ow_ranks = {
        "composite": _map_ow_rank_value(signals.composite_rank_value, grid) if signals else None,
        "current": _map_ow_snapshot_rank(latest_snapshot, grid),
        "peak": _map_ow_rank_value(signals.peak_rank_value, grid) if signals else None,
    }

    candidates: dict[str, int | None] = {
        "ow": ow_ranks[ow_value],
        "division_history": division_history_rank,
        "analytics": analytics_rank,
    }

    used_source = next((source for source in order if candidates.get(source) is not None), None)
    if used_source is None:
        return None
    chosen = candidates[used_source]

    source = "balancer" if used_source == "division_history" else "analytics"
    return _RankData(
        rank_value=chosen,
        platform=getattr(latest_snapshot, "platform", None),
        division=getattr(latest_snapshot, "division", None),
        tier=getattr(latest_snapshot, "tier", None),
        season=getattr(latest_snapshot, "season", None),
        captured_at=getattr(latest_snapshot, "captured_at", None),
        source=source,
        division_history_rank_value=division_history_rank,
        ow_rank_value=ow_ranks["composite"],
        ow_current_rank_value=ow_ranks["current"],
        ow_peak_rank_value=ow_ranks["peak"],
        analytics_rank_value=analytics_rank,
        used_source=used_source,
    )


def _map_ow_rank_value(ow_rank_value: int | None, grid: DivisionGrid) -> int | None:
    """Map an OW ``rank_value`` to a tournament division rank via the grid, or None if unmapped."""
    if ow_rank_value is None:
        return None
    tier = grid.resolve_division_from_native_rank(ow_rank_value)
    return tier.rank_min if tier is not None else None


def _map_ow_snapshot_rank(snapshot: models.UserRankSnapshot | Any | None, grid: DivisionGrid) -> int | None:
    """Map a single OW snapshot to a tournament division rank via the grid, or None if unmapped."""
    if snapshot is None:
        return None
    return _map_ow_rank_value(getattr(snapshot, "rank_value", None), grid)


class RankSourcesService:
    def __init__(
        self,
        *,
        tournament_repo: TournamentRepository = TournamentRepository(),
        registration_repo: RegistrationRepository = RegistrationRepository(),
        social_repo: SocialAccountRepository = SocialAccountRepository(),
    ) -> None:
        self.tournament_repo = tournament_repo
        self.registration_repo = registration_repo
        self.social_repo = social_repo

    async def _load_tournament_for_autofill(
        self,
        session: AsyncSession,
        tournament_id: int,
    ) -> models.Tournament | None:
        return await self.tournament_repo.get(
            session,
            tournament_id,
            options=[
                selectinload(models.Tournament.division_grid_version).selectinload(models.DivisionGridVersion.tiers)
            ],
        )

    async def _build_autofill_rank_normalizer(
        self,
        session: AsyncSession,
        tournament: models.Tournament | Any,
    ) -> DivisionGridNormalizer | None:
        """Build a normalizer targeting the tournament's grid version, or None if unavailable.

        ``require_complete=False`` so a workspace with partially-mapped grids still builds; per-rank
        misses are handled by ``_normalize_history_rank``'s division-number fallback.
        """
        target_version_id = getattr(tournament, "division_grid_version_id", None)
        if target_version_id is None:
            return None
        try:
            return await build_workspace_division_grid_normalizer(
                session,
                tournament.workspace_id,
                target_version_id=target_version_id,
                require_complete=False,
                discipline=tournament.discipline,
            )
        except DivisionGridNormalizationError:
            return None

    async def load_rank_suggestions(
        self,
        session: AsyncSession,
        tournament: models.Tournament,
        registrations: Sequence[models.Registration],
        player_ids: Mapping[int, int],
        normalizer: DivisionGridNormalizer | None,
        grid: DivisionGrid,
        now: datetime,
        viewer: models.AuthUser | None,
    ) -> dict[int, dict[str, dict[str, Any]]]:
        """What the ranks table offers beside the field, per registration id and role code: the native rank now, the best
        one of ``BEST_NATIVE_RANK_WINDOW`` and the previous tournament's, all on ``grid``.

        Independent of the source chain, so a stage switched off there takes no suggestion away. ``player_ids`` maps a
        registration to its player; one without a player has no suggestions.
        """
        code = tournament.discipline
        native = await native_ranks_by_registration(session, registrations, discipline_code=code, grid=grid)
        best = await native_ranks_by_registration(
            session, registrations, discipline_code=code, grid=grid, since=now - BEST_NATIVE_RANK_WINDOW
        )
        previous = await self._load_previous_tournament_ranks(
            session, sorted(set(player_ids.values())), tournament, normalizer, grid, viewer
        )
        suggestions: dict[int, dict[str, dict[str, Any]]] = {}
        for registration in registrations:
            past = previous.get(player_ids.get(registration.id, -1), {})
            for role in {entry.role for entry in registration.roles}:
                previous_rank, previous_name = past.get(role, (None, None))
                suggestions.setdefault(registration.id, {})[role] = {
                    "native_rank_value": native.get(registration.id, {}).get(role),
                    "best_rank_value": best.get(registration.id, {}).get(role),
                    "previous_rank_value": previous_rank,
                    "previous_tournament_name": previous_name,
                }
        return suggestions

    async def _load_previous_tournament_ranks(
        self,
        session: AsyncSession,
        user_ids: list[int],
        tournament: models.Tournament,
        normalizer: DivisionGridNormalizer | None,
        grid: DivisionGrid,
        viewer: models.AuthUser | None,
    ) -> dict[int, dict[str, tuple[int, str]]]:
        """``{user_id: {role code: (rank on ``grid``, tournament name)}}`` from the last tournament before this one.

        This community's own tournaments first: the registration's rank there, else the roster's. A role with none
        there takes the last finished public tournament of the game elsewhere, from its rosters only: a roster is
        public, another community's registrations are not. The name is shown, so ``viewer`` gets only the tournaments
        of this community they may see.
        """
        if not user_ids:
            return {}
        before = sa.tuple_(*tournament_chrono_key()) < sa.tuple_(*chrono_sort_key(tournament))
        here = models.Tournament.workspace_id == tournament.workspace_id
        own_visible = (here, before, visible_tournaments_predicate(viewer))
        version_id = tournament_effective_version_id_expr(models.Tournament.id).label("version_id")
        registered = self._balancer_history_query(user_ids, tournament.id, version_id).where(*own_visible)
        played = self._tournament_history_query(user_ids, tournament.id, version_id)
        elsewhere = (sa.not_(here), models.Tournament.is_finished.is_(True), visible_tournaments_predicate(None))

        own = [row for stmt in (registered, played.where(*own_visible)) for row in await session.execute(stmt)]
        # Stable: in one tournament the registration's rank stays ahead of the roster's.
        own.sort(key=chrono_sort_key, reverse=True)
        latest: dict[tuple[int, str], Any] = {}
        for row in [*own, *await session.execute(played.where(before, *elsewhere))]:
            latest.setdefault((row.user_id, row.role), row)

        if normalizer is None:
            # No pinned version, so no mappings to it: ranks map by division number.
            normalizer = DivisionGridNormalizer(grid.version_id or 0, grid, {}, {})
        # The workspace's normalizer knows its own versions only; another community's grid is read from its tiers.
        grids = await load_division_grids(session, {row.version_id for row in latest.values() if row.version_id})
        normalizer = replace(normalizer, source_grids_by_version_id={**grids, **normalizer.source_grids_by_version_id})
        ranks: dict[int, dict[str, tuple[int, str]]] = {}
        for (user_id, role), row in latest.items():
            rank = _normalize_history_rank(normalizer, row.version_id, row.rank, grid)
            if rank is not None:
                ranks.setdefault(user_id, {})[role] = (rank, row.name)
        return ranks

    @staticmethod
    def _same_game(current_tournament_id: int) -> sa.ColumnElement[bool]:
        """Every other tournament of the current one's game."""
        return sa.and_(
            models.Tournament.id != current_tournament_id,
            models.Tournament.discipline
            == sa.select(models.Tournament.discipline)
            .where(models.Tournament.id == current_tournament_id)
            .correlate(None)
            .scalar_subquery(),
        )

    def _balancer_history_query(
        self, user_ids: list[int], current_tournament_id: int, version_id: sa.ColumnElement[int]
    ) -> sa.Select:
        """Ranks of past registrations, per player and role newest tournament first.

        Registrations are anchored on workspace_member; the domain player id is the member's player_id. Inner join:
        member-less registrations have no player identity and never match.
        """
        return (
            sa.select(
                models.WorkspaceMember.player_id.label("user_id"),
                models.RegistrationRole.role,
                models.RegistrationRole.rank_value.label("rank"),
                version_id,
                models.Tournament.id,
                models.Tournament.name,
                models.Tournament.start_date,
                models.Tournament.end_date,
                models.Tournament.created_at,
            )
            .select_from(models.Registration)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Registration.workspace_member_id)
            .join(models.RegistrationRole, models.RegistrationRole.registration_id == models.Registration.id)
            .join(models.Tournament, models.Tournament.id == models.Registration.tournament_id)
            .where(
                models.WorkspaceMember.player_id.in_(user_ids),
                self._same_game(current_tournament_id),
                models.Registration.deleted_at.is_(None),
                models.RegistrationRole.is_active.is_(True),
                models.RegistrationRole.rank_value.is_not(None),
            )
            .order_by(
                models.WorkspaceMember.player_id,
                models.RegistrationRole.role,
                *(c.desc() for c in tournament_chrono_key()),
            )
        )

    def _tournament_history_query(
        self, user_ids: list[int], current_tournament_id: int, version_id: sa.ColumnElement[int]
    ) -> sa.Select:
        """Ranks actually played (``tournament.player``, substitutions left out), ordered like
        ``_balancer_history_query``. ``Player.role`` is already the top-level code."""
        return (
            sa.select(
                models.WorkspaceMember.player_id.label("user_id"),
                models.Player.role,
                models.Player.rank,
                version_id,
                models.Tournament.id,
                models.Tournament.name,
                models.Tournament.start_date,
                models.Tournament.end_date,
                models.Tournament.created_at,
            )
            .select_from(models.Player)
            .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
            .where(
                models.WorkspaceMember.player_id.in_(user_ids),
                self._same_game(current_tournament_id),
                models.Player.role.is_not(None),
                models.Player.is_substitution.is_(False),
                models.Player.rank > 0,
            )
            .order_by(
                models.WorkspaceMember.player_id,
                models.Player.role,
                *(c.desc() for c in tournament_chrono_key()),
            )
        )

    async def _load_latest_ranks_from_balancer_history(
        self,
        session: AsyncSession,
        user_ids: list[int],
        current_tournament_id: int,
        workspace_id: int,
        normalizer: DivisionGridNormalizer | None,
        target_grid: DivisionGrid,
        allowed_tournament_ids: set[int] | None = None,
    ) -> dict[int, dict[str, int]]:
        """Return dict[user_id][role_code] → rank_value from past registration records.

        Searches the workspace's previous tournaments (excluding the current one), ordered
        by tournament recency (start date, then id, descending) so the most recent entry wins.
        Ranks are normalized from each source tournament's grid version into the target grid.
        When ``allowed_tournament_ids`` is set, only registrations from those tournaments are
        considered (recency window).
        """
        if not user_ids:
            return {}

        stmt = self._balancer_history_query(
            user_ids, current_tournament_id, models.Tournament.division_grid_version_id.label("version_id")
        ).where(models.Tournament.workspace_id == workspace_id)
        if allowed_tournament_ids is not None:
            stmt = stmt.where(models.Registration.tournament_id.in_(allowed_tournament_ids))

        rows = (await session.execute(stmt)).all()

        latest: dict[int, dict[str, int]] = {}
        for row in rows:
            user_map = latest.setdefault(row.user_id, {})
            if row.role not in user_map:
                normalized = _normalize_history_rank(normalizer, row.version_id, row.rank, target_grid)
                if normalized is not None:
                    user_map[row.role] = normalized
        return latest

    async def _load_latest_ranks_from_tournament_history(
        self,
        session: AsyncSession,
        user_ids: list[int],
        current_tournament_id: int,
        workspace_id: int,
        normalizer: DivisionGridNormalizer | None,
        target_grid: DivisionGrid,
        allowed_tournament_ids: set[int] | None = None,
    ) -> dict[int, dict[str, int]]:
        """Return dict[user_id][registration_role_code] → rank from past tournament participation.

        This is the "analytics" source: actual ranks played in the workspace's previous tournaments
        (``tournament.player``), distinct from the balancer-registration history. Excludes the current
        tournament and substitution rows; the most recent tournament wins per role. Player.role
        is already the top-level code. Ranks are normalized from each source tournament's grid version into the target grid. When
        ``allowed_tournament_ids`` is set, only players from those tournaments are considered
        (recency window).
        """
        if not user_ids:
            return {}

        stmt = self._tournament_history_query(
            user_ids, current_tournament_id, models.Tournament.division_grid_version_id.label("version_id")
        ).where(models.Tournament.workspace_id == workspace_id)
        if allowed_tournament_ids is not None:
            stmt = stmt.where(models.Player.tournament_id.in_(allowed_tournament_ids))

        rows = (await session.execute(stmt)).all()

        latest: dict[int, dict[str, int]] = {}
        for row in rows:
            role_code = row.role
            if role_code is None:
                continue
            user_map = latest.setdefault(row.user_id, {})
            if role_code not in user_map:
                normalized = _normalize_history_rank(normalizer, row.version_id, row.rank, target_grid)
                if normalized is not None:
                    user_map[role_code] = normalized
        return latest

    async def load_user_balancer_rank_history(
        self,
        session: AsyncSession,
        *,
        user_id: int,
        workspace_id: int,
        discipline_code: str,
    ) -> list[dict[str, Any]]:
        """Per (tournament, role) ranks from a user's past balancer registrations of one game in a workspace.

        Newest tournament first; only active, ranked roles of tournaments of ``discipline_code`` -- a rank earned in
        another game of the same workspace is never this game's rank, even under an identical role code. Powers the
        balancer step of the PlayerEditSheet "Load from history" preview (source = "balancer").
        """
        rows = (
            await session.execute(
                sa.select(
                    models.Tournament.id.label("tournament_id"),
                    models.Tournament.name.label("tournament_name"),
                    models.RegistrationRole.role,
                    models.RegistrationRole.subrole,
                    models.Tournament.discipline,
                    models.RegistrationRole.rank_value,
                )
                .select_from(models.RegistrationRole)
                .join(
                    models.Registration,
                    models.Registration.id == models.RegistrationRole.registration_id,
                )
                .join(
                    models.Tournament,
                    models.Tournament.id == models.Registration.tournament_id,
                )
                .join(
                    models.WorkspaceMember,
                    models.WorkspaceMember.id == models.Registration.workspace_member_id,
                )
                .where(
                    models.WorkspaceMember.player_id == user_id,
                    models.Tournament.workspace_id == workspace_id,
                    models.Tournament.discipline == discipline_code,
                    models.Registration.deleted_at.is_(None),
                    models.RegistrationRole.is_active.is_(True),
                    models.RegistrationRole.rank_value.is_not(None),
                )
                .order_by(
                    *(c.desc() for c in tournament_chrono_key()),
                )
            )
        ).all()

        return [
            {
                "tournament_id": row.tournament_id,
                "tournament_name": row.tournament_name,
                "role": RoleRef.of(discipline(row.discipline).rated_dimension.code, row.role, row.subrole).model_dump(),
                "rank_value": row.rank_value,
            }
            for row in rows
        ]

    async def _load_rank_autofill_registrations(
        self,
        session: AsyncSession,
        tournament_id: int,
        registration_node_id: int,
        registration_ids: list[int] | None,
    ) -> list[models.Registration]:
        """The registrations with a live entry in the node."""
        query = (
            self.registration_repo.select()
            .where(
                models.Registration.tournament_id == tournament_id,
                models.Registration.deleted_at.is_(None),
                models.Registration.entries.any(
                    sa.and_(
                        models.RegistrationEntry.registration_node_id == registration_node_id,
                        models.RegistrationEntry.deleted_at.is_(None),
                    )
                ),
            )
            # These rows go to the roster engine for their role set and ranks; it
            # reads roles, their heroes and the member anchor, none of which may
            # lazy-load on an async session.
            .options(*registration_load_options())
            .order_by(
                _primary_battlenet_order().asc().nullslast(),
                models.Registration.id.asc(),
            )
        )
        if registration_ids is not None:
            if not registration_ids:
                return []
            query = query.where(models.Registration.id.in_(registration_ids))
        result = await session.execute(query)
        return list(result.scalars().all())

    async def _load_primary_accounts_by_key(
        self,
        session: AsyncSession,
        registrations: list[models.Registration],
        *,
        provider: str | None,
    ) -> dict[str, models.SocialAccount]:
        """Map the owner's normalized primary handle to its provider-scoped social account."""
        tag_keys = {
            key for registration in registrations if (key := primary_identity_key(registration, provider=provider))
        }
        if not tag_keys:
            return {}

        acc = models.SocialAccount
        result = await session.execute(
            self.social_repo.select().where(
                acc.provider == provider,
                acc.username_normalized.in_(tag_keys),
            )
        )
        return {
            account.username_normalized: account for account in result.scalars().all() if account.username_normalized
        }

    async def _load_ow_rank_signals_by_social_account_id(
        self,
        session: AsyncSession,
        social_account_ids: list[int],
        now: datetime,
        week_window: timedelta = OW_RANK_WEEK_WINDOW,
    ) -> dict[int, dict[str, _OwRankSignals]]:
        """Return per (social_account_id, rank_role) the weekly OW rank composite + latest snapshot.

        ``rank_snapshot`` holds changes, so the window ``_compute_ow_week_ranks`` weighs needs
        every row from ``threshold`` on -- unranked ones too, as that is where a ranked stretch
        ends and what says a platform is unranked now -- plus, per platform, the row the series
        entered it in (so each platform's newest row is always read), and the account's last
        successful poll. ``threshold`` is the week cutoff while the newest ranked row is inside
        the week, else the week before that row; either way it precedes the window Python
        picks, so the read is bounded by the pair's recent changes, not its history.
        """
        if not social_account_ids:
            return {}
        snap = models.UserRankSnapshot
        accounts = sa.values(sa.column("id", sa.BigInteger), name="accounts").data(
            [(account_id,) for account_id in sorted(set(social_account_ids))]
        )
        roles = sa.values(sa.column("role", sa.String), name="roles").data(
            [(role.name,) for role in enums.HERO_TYPE_CLASSES]
        )
        pair = (snap.social_account_id == accounts.c.id, snap.role == roles.c.role)
        # One index descent per (account, role) on ``ix_rank_snapshot_latest_ranked``.
        newest = (
            sa.select(sa.func.max(snap.captured_at).label("captured_at"))
            .where(*pair, snap.rank_value.is_not(None), snap.is_ranked.is_(True))
            .lateral("newest")
        )
        cutoff = now - week_window
        threshold = sa.case((newest.c.captured_at >= cutoff, cutoff), else_=newest.c.captured_at - week_window)
        since = sa.select(snap).where(*pair, snap.captured_at >= threshold).lateral("since")
        opening = (
            sa.select(snap)
            .where(*pair, snap.captured_at < threshold)
            .ext(distinct_on(snap.platform))
            .order_by(snap.platform, snap.captured_at.desc())
            .lateral("opening")
        )
        rows: list[models.UserRankSnapshot] = []
        for sub in (since, opening):
            row = aliased(snap, sub)
            result = await session.execute(
                sa.select(row).select_from(accounts).join(roles, sa.true()).join(newest, sa.true()).join(sub, sa.true())
            )
            rows += result.scalars().all()
        if not rows:
            return {}

        state = models.RankAccountState
        polled = await session.execute(
            sa.select(state.social_account_id, state.last_success_at).where(
                state.social_account_id.in_({row.social_account_id for row in rows})
            )
        )
        return _group_ow_rank_signals(rows, now, dict(polled.all()), week_window)

    async def _load_native_rank_signals_by_user_id(
        self, session: AsyncSession, discipline_code: str, user_ids: Iterable[int]
    ) -> dict[int, dict[str, _OwRankSignals]]:
        """The ``ow`` stage for a game whose native layer is its module's: one value per role, keyed by player (the
        registration's member, whatever handle it was submitted with), standing for composite, current and peak
        alike."""
        ids = sorted(set(user_ids))
        by_user = await discipline(discipline_code).native_ranks(session, ids) if ids else {}
        return {
            user_id: {role: _OwRankSignals(value, value, _NativeSnapshot(value)) for role, value in by_role.items()}
            for user_id, by_role in by_user.items()
        }


rank_sources_service = RankSourcesService()
