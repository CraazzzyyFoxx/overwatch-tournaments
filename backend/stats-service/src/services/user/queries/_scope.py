"""Shared SQL scope predicates and load-option helpers for the user queries.

Pure stateless builders, reused by :mod:`.overview`, :mod:`.compare`,
:mod:`.profile` and :mod:`.encounters`.
"""

import typing

import sqlalchemy as sa
from sqlalchemy.orm import aliased, joinedload, selectinload
from sqlalchemy.orm.strategy_options import _AbstractLoad

from shared import models
from shared.core import enums, utils
from shared.core.errors import BaseAPIException as HTTPException
from shared.division_grid import DivisionGrid, division_filter_predicates, ladder_grid
from shared.models.catalog.role import CatalogRole, RoleDimension
from shared.models.tournament.player_role import PlayerRole
from shared.repository.stats_queries import player_facts, stat_value
from shared.schemas.role import RoleRef
from shared.services.division_grid.access import canonical_division_expr, tournament_grid_versions
from shared.services.search import matching_players
from shared.services.tournament.visibility import community_history_scope, community_scope, visible_facts_scope


def team_has_played_encounter(team_id_column: typing.Any = models.Team.id) -> sa.ColumnElement[bool]:
    """Indexable EXISTS (``ix_team_team_id``): the team holds a live seat in some encounter."""
    return sa.exists(
        sa.select(1)
        .select_from(models.EncounterTeam)
        .where(models.EncounterTeam.team_id == team_id_column, models.EncounterTeam.active.is_(True))
    )


def _team_load_options(entities: list[str]) -> list[_AbstractLoad]:
    """Load options for selecting Team with optional related entities."""
    opts: list[_AbstractLoad] = []
    if "tournament" in entities:
        opts.append(joinedload(models.Team.tournament))
    if "placement" in entities:
        opts.append(selectinload(models.Team.standings))
    return opts


def user_entities(in_entities: list[str], child: typing.Any | None = None) -> list[_AbstractLoad]:
    """SQLAlchemy load options for the related entities named in ``in_entities``.

    ``child`` is an existing relationship/join entity to chain the options onto
    instead of loading straight off ``User``.
    """
    entities = []
    # Unified identity source consumed by ``UserService.to_read``, loaded when ``social_accounts`` is requested.
    if "social_accounts" in in_entities:
        # Eager-load each account's visibility rows alongside it so ``to_read`` can
        # compute ``visible_global`` and (on public reads) drop hidden accounts
        # without a lazy load outside the async greenlet.
        social_load = utils.join_entity(child, models.User.social_accounts)
        entities.append(social_load.selectinload(models.SocialAccount.visibilities))
    return entities


def _hero_direction_score(value_column: sa.ColumnElement[typing.Any], name_column: sa.ColumnElement[typing.Any]):
    ascending_stats = [stat for stat, direction in enums.LOG_STATS_DEFAULT_DIRECTION.items() if direction == "asc"]
    direction_multiplier = sa.case(
        (name_column.in_(ascending_stats), -1.0),
        else_=1.0,
    )
    return value_column * direction_multiplier


def _build_eligible_hero_stats_cte(
    *,
    discipline: str,
    user_id: int,
    stats: list[enums.LogStatsName] | None,
    cte_name: str,
    tournament_id: int | None = None,
    workspace_id: int | None = None,
) -> sa.CTE:
    facts = player_facts(discipline=discipline)
    where = [
        facts.c.player_id == user_id,
        facts.c.entity_id.is_not(None),
        # A character counts once its playtime in the match passes 60 s.
        stat_value(facts.c["values"], enums.LogStatsName.HeroTimePlayed, discipline=discipline) > 60,
        # Mix stats live only inside the mix (mix encounters have no tournament).
        facts.c.tournament_id.is_not(None),
        community_history_scope(facts.c.workspace_id, facts.c.tournament_id, workspace_id, tournament_id),
    ]
    if tournament_id is not None:
        where.append(facts.c.tournament_id == tournament_id)
    if stats:
        where.append(facts.c.stat_code.in_([stat.value for stat in stats]))
    return (
        sa.select(
            facts.c.match_id,
            facts.c.workspace_member_id,
            facts.c.player_id,
            facts.c.entity_id,
            facts.c.stat_code,
            facts.c.value,
        )
        .where(*where)
        .cte(cte_name)
    )


def canonical_division_predicates(
    rank_column: sa.ColumnElement[int],
    tournament_id_column: sa.ColumnElement[int],
    discipline: str,
    *,
    divisions: typing.Sequence[int] = (),
    div_min: int | None = None,
    div_max: int | None = None,
) -> list[typing.Any]:
    """The all-workspaces division filter, on each row's canonical (native-ladder) number.

    The rank resolves on its own tournament's effective grid version, semi-joined from
    :func:`tournament_grid_versions` (one resolution per tournament), and the matched tier's stored
    ``canonical_number`` is compared. A game without a native ladder has no canonical number: 422.
    """
    wanted = sorted(set(divisions))
    if not wanted and div_min is None and div_max is None:
        return []
    ladder = ladder_grid(discipline)
    if ladder is None:
        raise HTTPException(
            status_code=422,
            detail=f"division_grid_required: {discipline!r} has no native ladder for cross-workspace divisions",
        )
    versions = tournament_grid_versions(discipline)
    division = canonical_division_expr(rank_column, versions.c.version_id, ladder)
    conditions: list[typing.Any] = []
    if wanted:
        conditions.append(division.in_(wanted))
    if div_min is not None and div_max is not None:
        conditions.append(division.between(div_min, div_max))
    elif div_min is not None:
        conditions.append(division >= div_min)
    elif div_max is not None:
        conditions.append(division <= div_max)
    return [
        sa.exists(
            sa.select(1)
            .select_from(versions)
            .where(versions.c.tournament_id == tournament_id_column, *conditions)
            .correlate_except(versions)
        )
    ]


def division_set_predicates(
    rank_column: sa.ColumnElement[int],
    tournament_id_column: sa.ColumnElement[int],
    divisions: typing.Sequence[int],
    grid: DivisionGrid,
    workspace_id: int | None,
    discipline: str,
) -> list[typing.Any]:
    """``division(rank) IN divisions`` for the scope's division numbers.

    Scoped reads keep the indexable rank ranges of
    :func:`division_filter_predicates` — one OR'd range per selected division,
    so a contiguous pick stays a plain ``rank`` comparison. The all-workspaces
    read matches canonical ladder numbers (:func:`canonical_division_predicates`).
    """
    wanted = sorted(set(divisions))
    if not wanted:
        return []
    if workspace_id is None:
        return canonical_division_predicates(rank_column, tournament_id_column, discipline, divisions=wanted)
    return [
        sa.or_(
            *[sa.and_(*division_filter_predicates(rank_column, number, number, grid)) for number in wanted],
        )
    ]


def player_role_filter(player_model: type[models.Player], ref: RoleRef | None) -> sa.ColumnElement[bool]:
    """Match a submitted leaf or top-level role without trusting its output-only parent."""
    role = CatalogRole
    if ref is None:
        return ~player_model.assignments.any(PlayerRole.role.has(role.dimension.has(RoleDimension.rated.is_(True))))
    return player_model.assignments.any(
        PlayerRole.role.has(
            sa.and_(
                role.dimension.has(RoleDimension.code == ref.dimension),
                sa.or_(role.code == ref.role, role.parent.has(role.code == ref.role)),
            )
        )
    )


def _apply_overview_role_filters(
    query: sa.Select,
    *,
    discipline: str,
    role: RoleRef | None,
    has_role_filter: bool = False,
    divisions: typing.Sequence[int] = (),
    grid: DivisionGrid,
    workspace_id: int | None = None,
) -> sa.Select:
    """Keep users who have a player row matching the role/division chips.

    Workspace-scoped reads resolve the selected divisions against the one
    workspace grid. The all-workspaces read (``workspace_id is None``) cannot:
    the same rank is a different division in different grids, so each player
    row is matched by its canonical number on the game's native ladder.
    """
    role_filters: list[typing.Any] = [
        models.Player.workspace_member.has(models.WorkspaceMember.player_id == models.User.id),
        models.Player.is_substitution.is_(False),
        models.Player.tournament.has(
            sa.and_(
                models.Tournament.discipline == discipline,
                visible_facts_scope(models.Tournament.workspace_id, models.Tournament.id, workspace_id),
            )
        ),
    ]

    if has_role_filter or role is not None:
        role_filters.append(player_role_filter(models.Player, role))
    role_filters.extend(
        division_set_predicates(
            models.Player.rank,
            models.Player.tournament_id,
            divisions,
            grid,
            workspace_id,
            discipline,
        )
    )

    role_exists = sa.exists(sa.select(1).select_from(models.Player).where(*role_filters).correlate(models.User))
    return query.where(role_exists)


def user_has_logs(user_id: typing.Any, *, discipline: str | None, workspace_id: int | None = None) -> sa.Exists:
    """The user owns a parsed player-total line of the game (``None``: of any game) in ``visible_facts_scope``.

    Walks the user's observed seats (``match_player``) and probes each seat's total line by
    ``(match_id, workspace_member_id)``: joining the totals directly lets the planner hash every total of the game for
    a whole candidate set. The probe stays: some seats have no total line, and ``match_player`` alone would count
    those users as having logs.
    """
    line, mp, m, wm, e = (
        models.StatsMatchLine,
        models.StatsMatchPlayer,
        models.StatsMatch,
        models.WorkspaceMember,
        models.Encounter,
    )
    total_line = sa.exists().where(
        line.match_id == mp.match_id,
        line.workspace_member_id == mp.workspace_member_id,
        line.entity_id.is_(None),
    )
    return sa.exists().where(
        wm.player_id == user_id,
        mp.workspace_member_id == wm.id,
        m.id == mp.match_id,
        m.workspace_id == wm.workspace_id,
        # Mix stats live only inside the mix (mix encounters have no tournament).
        e.id == m.encounter_id,
        e.tournament_id.is_not(None),
        *([m.discipline == discipline] if discipline is not None else []),
        visible_facts_scope(m.workspace_id, e.tournament_id, workspace_id),
        total_line,
    )


def apply_has_logs_filter(query: sa.Select, *, discipline: str | None, workspace_id: int | None) -> sa.Select:
    """Keep users with observed facts of the selected game (``None``: of any game)."""
    return query.where(user_has_logs(models.User.id, discipline=discipline, workspace_id=workspace_id))


def _hidden_only_players() -> sa.Select[tuple[int]]:
    """Ids of the players who belong to hidden workspaces alone."""
    member, other = models.WorkspaceMember, aliased(models.WorkspaceMember)
    return sa.select(member.player_id).where(
        sa.not_(community_scope(member.workspace_id, None)),
        ~sa.exists().where(other.player_id == member.player_id, community_scope(other.workspace_id, None)),
    )


def _apply_workspace_member_filter(query: sa.Select, workspace_id: int | None) -> sa.Select:
    """Scope a ``User``-selecting query to members of the given workspace.

    Workspace membership is anchored on
    ``workspace_member.player_id -> players.user.id``. The all-workspaces list
    (``None``) leaves out whoever belongs to hidden workspaces alone; a user who
    belongs to none stays.
    """
    if workspace_id is None:
        # The few hidden-only players are one small hash, cheaper than a probe of every user's memberships.
        return query.where(models.User.id.not_in(_hidden_only_players()))
    member = models.WorkspaceMember
    member_exists = sa.exists(
        sa.select(1).select_from(member).where(member.player_id == models.User.id, member.workspace_id == workspace_id)
    )
    return query.where(member_exists)


def apply_player_search(query: sa.Select, typed: str | None, workspace_id: int | None) -> sa.Select:
    """Keep the players the site search finds by ``typed``: its "all 26 players" opens this list with the same query.

    The search itself leaves out who the list does: an exact match nobody sees must not hold back the similar ones."""
    if not typed or not typed.strip():
        return query
    leave_out = _hidden_only_players() if workspace_id is None else None
    found = matching_players(typed, workspace_id=workspace_id, leave_out=leave_out)
    return query.where(models.User.id.in_(sa.select(found.c.user_id)))


def _compare_player_scope_filters(
    player_model: type[models.Player],
    user_id_column: sa.ColumnElement[typing.Any] | int,
    *,
    discipline: str | None,
    role: RoleRef | None,
    div_min: int | None,
    div_max: int | None,
    tournament_id: int | None = None,
    grid: DivisionGrid,
    workspace_id: int | None,
) -> list[typing.Any]:
    filters: list[typing.Any] = [
        player_model.workspace_member.has(models.WorkspaceMember.player_id == user_id_column),
        player_model.is_substitution.is_(False),
    ]
    # ``None`` is the cross-game read: every game's rows count.
    if discipline is not None:
        filters.append(player_model.tournament.has(models.Tournament.discipline == discipline))

    if role is not None:
        filters.append(player_role_filter(player_model, role))
    # All-workspaces bounds are canonical ladder numbers; a no-game read carries no division filter.
    if workspace_id is None and discipline is not None:
        filters.extend(
            canonical_division_predicates(
                player_model.rank, player_model.tournament_id, discipline, div_min=div_min, div_max=div_max
            )
        )
    else:
        filters.extend(division_filter_predicates(player_model.rank, div_min, div_max, grid))
    if tournament_id is not None:
        filters.append(player_model.tournament_id == tournament_id)

    return filters


def _compare_tournament_scope_exists(
    user_id_column: sa.ColumnElement[typing.Any] | int,
    tournament_id_column: sa.ColumnElement[typing.Any],
    *,
    discipline: str,
    role: RoleRef | None,
    div_min: int | None,
    div_max: int | None,
    tournament_id: int | None = None,
    grid: DivisionGrid,
    workspace_id: int | None,
) -> sa.ColumnElement[bool]:
    """``workspace_id`` only picks the division numbering (``None``: canonical); the caller scopes rows itself."""
    scoped_player = aliased(models.Player)
    scoped_tournament = aliased(models.Tournament)
    filters = _compare_player_scope_filters(
        scoped_player,
        user_id_column,
        discipline=discipline,
        role=role,
        div_min=div_min,
        div_max=div_max,
        tournament_id=tournament_id,
        grid=grid,
        workspace_id=workspace_id,
    )
    filters.append(scoped_player.tournament_id == tournament_id_column)
    filters.extend(
        [
            scoped_tournament.id == scoped_player.tournament_id,
            scoped_tournament.is_finished.is_(True),
        ]
    )
    return sa.exists(sa.select(1).select_from(scoped_player).select_from(scoped_tournament).where(*filters))


def _compare_user_scope_exists(
    user_id_column: sa.ColumnElement[typing.Any] | int,
    *,
    discipline: str,
    role: RoleRef | None,
    div_min: int | None,
    div_max: int | None,
    tournament_id: int | None = None,
    workspace_id: int | None = None,
    grid: DivisionGrid,
) -> sa.ColumnElement[bool]:
    scoped_player = aliased(models.Player)
    scoped_tournament = aliased(models.Tournament)
    filters = _compare_player_scope_filters(
        scoped_player,
        user_id_column,
        discipline=discipline,
        role=role,
        div_min=div_min,
        div_max=div_max,
        tournament_id=tournament_id,
        grid=grid,
        workspace_id=workspace_id,
    )
    filters.extend(
        [
            scoped_tournament.id == scoped_player.tournament_id,
            scoped_tournament.is_finished.is_(True),
            community_history_scope(scoped_tournament.workspace_id, scoped_tournament.id, workspace_id, tournament_id),
        ]
    )
    return sa.exists(sa.select(1).select_from(scoped_player).select_from(scoped_tournament).where(*filters))
