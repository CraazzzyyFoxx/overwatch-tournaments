from __future__ import annotations

import typing
from collections.abc import Iterable

import sqlalchemy as sa
from sqlalchemy.sql.elements import ClauseElement

from shared.models.achievements.achievement import (
    AchievementEvaluationResult,
    AchievementOverride,
    AchievementOverrideAction,
    AchievementRule,
)
from shared.models.encounter.encounter import Encounter
from shared.models.stats.match import StatsMatch
from shared.models.tenancy.workspace import WorkspaceMember
from shared.services.tournament.visibility import outside_hidden_tournaments


def override_applies_to_scope_sql(
    override_tournament_id: sa.ColumnElement,
    override_match_id: sa.ColumnElement,
    candidate_tournament_id: sa.ColumnElement,
    candidate_match_id: sa.ColumnElement,
) -> sa.ColumnElement[bool]:
    """Whether an override reaches a candidate result: a match override that match only, a tournament override
    that tournament (its match rows included), a global override everything."""
    return sa.or_(
        sa.and_(
            override_match_id.is_not(None),
            override_match_id == candidate_match_id,
        ),
        sa.and_(
            override_match_id.is_(None),
            override_tournament_id.is_not(None),
            override_tournament_id == candidate_tournament_id,
        ),
        sa.and_(
            override_match_id.is_(None),
            override_tournament_id.is_(None),
        ),
    )


def earned_in_sight(rows: sa.Subquery) -> sa.ColumnElement[bool]:
    """The effective row was not earned in a hidden tournament. A grant may name only its match, whose tournament then
    decides; an award of no tournament stays."""
    match_tournament = (
        sa.select(Encounter.tournament_id)
        .join(StatsMatch, StatsMatch.encounter_id == Encounter.id)
        .where(StatsMatch.id == rows.c.match_id)
        .correlate(rows)
        .scalar_subquery()
    )
    return outside_hidden_tournaments(sa.func.coalesce(rows.c.tournament_id, match_tournament))


def build_effective_achievement_rows_subquery(
    *,
    workspace_id: int | None = None,
    discipline: str | None = None,
    achievement_rule_ids: Iterable[int] | None = None,
    user_ids: Iterable[int] | sa.Select | sa.ScalarSelect | None = None,
    name: str = "effective_achievement_rows",
) -> sa.Subquery:
    """Build a reusable subquery for effective achievement rows.

    Effective rows are:
      evaluation_result
      UNION grant overrides
      MINUS revoke overrides scoped by global/tournament/match precedence

    ``user_ids`` may be a SELECTABLE, not just a list. Unrestricted, this scans
    every evaluation result and grant in the database and evaluates the
    correlated revoke ``NOT EXISTS`` against each one before grouping; a caller
    that inner-joins its own cohort afterwards gets the same rows but pays for
    the whole table first. Pass the cohort as a subquery so the restriction
    happens before the scan, and NEVER resolve it to a list first: a
    several-hundred-element ``IN`` list is its own pathology.
    """
    achievement_rule_ids = list(achievement_rule_ids or [])
    user_scope: typing.Any
    if user_ids is None:
        user_scope = None
    elif isinstance(user_ids, ClauseElement):
        user_scope = user_ids
    else:
        user_scope = list(user_ids) or None

    # ``AchievementEvaluationResult``/``AchievementOverride`` are anchored on
    # ``workspace_member_id``, but every consumer of this subquery expects a
    # player id under ``user_id`` (revoke matching, rarity counts, per-user
    # pagination), so both branches join their own ``WorkspaceMember`` row and
    # expose ``WorkspaceMember.player_id AS user_id``.
    eval_member = sa.orm.aliased(WorkspaceMember, name="eval_member")
    grant_member = sa.orm.aliased(WorkspaceMember, name="grant_member")

    evaluation_rows = (
        sa.select(
            AchievementEvaluationResult.achievement_rule_id.label("achievement_rule_id"),
            eval_member.player_id.label("user_id"),
            AchievementEvaluationResult.tournament_id.label("tournament_id"),
            AchievementEvaluationResult.match_id.label("match_id"),
            AchievementEvaluationResult.qualified_at.label("qualified_at"),
        )
        .select_from(AchievementEvaluationResult)
        .join(eval_member, eval_member.id == AchievementEvaluationResult.workspace_member_id)
    )

    grant_rows = (
        sa.select(
            AchievementOverride.achievement_rule_id.label("achievement_rule_id"),
            grant_member.player_id.label("user_id"),
            AchievementOverride.tournament_id.label("tournament_id"),
            AchievementOverride.match_id.label("match_id"),
            AchievementOverride.created_at.label("qualified_at"),
        )
        .select_from(AchievementOverride)
        .join(grant_member, grant_member.id == AchievementOverride.workspace_member_id)
        .where(AchievementOverride.action == AchievementOverrideAction.grant)
    )

    rule_filters = [
        *([AchievementRule.workspace_id == workspace_id] if workspace_id is not None else []),
        *([AchievementRule.discipline == discipline] if discipline is not None else []),
    ]
    if rule_filters:
        evaluation_rows = evaluation_rows.join(
            AchievementRule,
            AchievementRule.id == AchievementEvaluationResult.achievement_rule_id,
        ).where(*rule_filters)
        grant_rows = grant_rows.join(
            AchievementRule,
            AchievementRule.id == AchievementOverride.achievement_rule_id,
        ).where(*rule_filters)

    if achievement_rule_ids:
        evaluation_rows = evaluation_rows.where(
            AchievementEvaluationResult.achievement_rule_id.in_(achievement_rule_ids)
        )
        grant_rows = grant_rows.where(AchievementOverride.achievement_rule_id.in_(achievement_rule_ids))

    if user_scope is not None:
        evaluation_rows = evaluation_rows.where(eval_member.player_id.in_(user_scope))
        grant_rows = grant_rows.where(grant_member.player_id.in_(user_scope))

    candidates = evaluation_rows.union_all(grant_rows).subquery(f"{name}_candidates")

    revoke_override = sa.orm.aliased(AchievementOverride, name="revoke_override")
    revoke_member = sa.orm.aliased(WorkspaceMember, name="revoke_member")
    revoke_match = sa.exists(
        sa.select(1)
        .select_from(revoke_override)
        .join(revoke_member, revoke_member.id == revoke_override.workspace_member_id)
        .where(
            revoke_override.action == AchievementOverrideAction.revoke,
            revoke_override.achievement_rule_id == candidates.c.achievement_rule_id,
            revoke_member.player_id == candidates.c.user_id,
            override_applies_to_scope_sql(
                revoke_override.tournament_id,
                revoke_override.match_id,
                candidates.c.tournament_id,
                candidates.c.match_id,
            ),
        )
    )

    effective_rows = (
        sa.select(
            candidates.c.achievement_rule_id,
            candidates.c.user_id,
            candidates.c.tournament_id,
            candidates.c.match_id,
            sa.func.max(candidates.c.qualified_at).label("qualified_at"),
        )
        .where(~revoke_match)
        .group_by(
            candidates.c.achievement_rule_id,
            candidates.c.user_id,
            candidates.c.tournament_id,
            candidates.c.match_id,
        )
    )

    return effective_rows.subquery(name)
