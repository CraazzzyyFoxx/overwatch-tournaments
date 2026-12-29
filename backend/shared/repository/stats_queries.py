"""Pushdown-capable native observations; authorization/visibility belongs to each reader.

A line (``stats.match_line``, ``stats.round_line``) holds every stat of one player in one match, in total or on one
character, as an array. :func:`player_lines` reads whole matches line by line and :func:`stat_value` picks a stat out of
``values``: one row then answers "how long did they play it" and "what did they do" together. :func:`player_facts` and
:func:`round_facts` are the same rows once per observed stat, for reads that group by stat.
"""

import typing

import sqlalchemy as sa

from shared import models
from shared.core import enums

__all__ = (
    "match_context",
    "player_facts",
    "player_lines",
    "ranked_tournament_ids",
    "round_facts",
    "stat_slot",
    "stat_value",
    "team_scores",
)


def stat_slot(code: str, *, discipline: str) -> sa.ScalarSelect[int]:
    """The place of a game's stat in ``values``: an uncorrelated subquery, so one index probe per statement."""
    d = models.StatDef
    # ``correlate(None)``: a reader may join ``stat_def`` itself, and must not lend this lookup its own row.
    return sa.select(d.slot).where(d.discipline == discipline, d.code == code).correlate(None).scalar_subquery()


def stat_value(values: typing.Any, code: str, *, discipline: str) -> sa.ColumnElement[float]:
    """One stat of a line's ``values`` column; NULL when nobody observed it, which is not zero."""
    return values[stat_slot(code, discipline=discipline)]


def _lines(line: type[models.StatsMatchLine] | type[models.StatsRoundLine], discipline: str | None) -> sa.Subquery:
    m, wm = models.StatsMatch, models.WorkspaceMember
    e, et, mt = models.Encounter, models.EncounterTeam, models.StatsMatchTeam
    return (
        sa.select(
            *(column for column in line.__table__.c if column.name != "entity_kind"),
            m.workspace_id,
            m.discipline,
            wm.player_id,
            et.team_id.label("tournament_team_id"),
            m.encounter_id,
            e.tournament_id,
            m.duration_s,
            m.map_entity_id,
            m.mode_entity_id,
            mt.source_position,
        )
        .select_from(line)
        .join(m, m.id == line.match_id)
        # Drops a team's own per-character lines as well: they have no member.
        .join(wm, sa.and_(wm.id == line.workspace_member_id, wm.workspace_id == m.workspace_id))
        # The match/encounter owner of match_team and encounter.team is already pinned by the composite FKs
        # (fk_match_line_team, fk_match_team_match, fk_match_team_encounter_team). Restating it as join predicates makes
        # the planner multiply their selectivities as independent, estimate one row and nest-loop millions.
        # Those FKs (on NOT NULL keys) also guarantee exactly one match_team/encounter.team row per line, so the outer
        # joins return the same rows. Outer, PostgreSQL drops them when a reader projects neither ``source_position``
        # nor ``tournament_team_id``, and never estimates the still-correlated two-column match_team join below the
        # lines; inner, it read as one row per match team instead of hundreds, and a one-player hero compare
        # probed every match team of the game past the 30s statement timeout.
        .outerjoin(mt, sa.and_(mt.match_id == line.match_id, mt.encounter_team_id == line.encounter_team_id))
        .join(e, sa.and_(e.id == m.encounter_id, e.workspace_id == m.workspace_id, e.discipline == m.discipline))
        .outerjoin(et, et.id == line.encounter_team_id)
        .where(*([m.discipline == discipline] if discipline is not None else []))
        .subquery()
    )


def _per_stat(lines: sa.Subquery) -> sa.Subquery:
    d = models.StatDef
    value = lines.c["values"][d.slot]
    return (
        sa.select(
            *lines.c,
            d.id.label("stat_id"),
            d.code.label("stat_code"),
            value.label("value"),
        )
        .select_from(lines)
        .join(d, d.discipline == lines.c.discipline)
        .where(value.is_not(None))
        .subquery()
    )


def player_lines(*, discipline: str | None) -> sa.Subquery:
    """One row per player and match, in total (``entity_id IS NULL``) and per character, including historical members;
    ``None`` spans every game. ``c["values"]`` (``c.values`` is a method) goes to :func:`stat_value`."""
    return _lines(models.StatsMatchLine, discipline)


def player_facts(*, discipline: str | None) -> sa.Subquery:
    """:func:`player_lines` once per observed stat (``stat_id``, ``stat_code``, ``value``). ``c["values"]`` is still the
    whole line, for a condition on another stat of it."""
    return _per_stat(player_lines(discipline=discipline))


def round_facts(*, discipline: str) -> sa.Subquery:
    """:func:`player_facts` of single rounds, with their ``segment``."""
    return _per_stat(_lines(models.StatsRoundLine, discipline))


def team_scores(*, discipline: str, stat_code: str) -> sa.Subquery:
    """Observed whole-match team values, never the game's official result."""
    m, mt = models.StatsMatch, models.StatsMatchTeam
    e, et = models.Encounter, models.EncounterTeam
    value = stat_value(mt.values, stat_code, discipline=discipline)
    return (
        sa.select(
            mt.match_id,
            mt.encounter_team_id,
            mt.source_position,
            et.slot,
            et.team_id.label("tournament_team_id"),
            value.label("value"),
        )
        .select_from(mt)
        .join(m, m.id == mt.match_id)
        # FK-implied owner predicates omitted for the planner, as in ``_lines``.
        .join(e, sa.and_(e.id == m.encounter_id, e.workspace_id == m.workspace_id, e.discipline == m.discipline))
        .join(et, et.id == mt.encounter_team_id)
        .where(m.discipline == discipline, value.is_not(None))
        .subquery()
    )


def match_context(*, discipline: str | None = None) -> sa.Subquery:
    """Match headers with their real game position and encounter owner; ``None`` spans every discipline."""
    m, g, e = models.StatsMatch, models.EncounterGame, models.Encounter
    query = (
        sa.select(*m.__table__.c, g.position, e.tournament_id, e.custom_game_id)
        .select_from(m)
        .join(e, sa.and_(e.id == m.encounter_id, e.workspace_id == m.workspace_id, e.discipline == m.discipline))
        .outerjoin(
            g,
            # A hinted match may sit on a game whose map is still empty until its result applies.
            sa.and_(
                g.id == m.encounter_game_id,
                g.encounter_id == m.encounter_id,
                sa.or_(g.map_id.is_(None), g.map_id == m.map_entity_id),
            ),
        )
        .where(sa.or_(m.encounter_game_id.is_(None), g.id.is_not(None)))
    )
    if discipline is not None:
        query = query.where(m.discipline == discipline)
    return query.subquery()


def ranked_tournament_ids(tournament_ids: typing.Collection[int]) -> sa.Select[tuple[int]]:
    """Which of these tournaments, of any game, rank anybody by MVP placement, i.e. have a list of MVPs to open.

    ``OFFSET 0`` and the ``LIMIT 1`` subplan keep it a probe per tournament that stops at the first such line: left to
    flatten the joins, PostgreSQL reads every line of the site for a long list (a second instead of milliseconds).
    """
    line, stat, member = models.StatsMatchLine, models.StatDef, models.WorkspaceMember
    # The list's own rule for which matches count: not one bound to a game of another map.
    context = match_context()
    matches = (
        sa.select(context.c.id, context.c.workspace_id)
        .where(
            context.c.tournament_id == models.Tournament.id,
            context.c.discipline == models.Tournament.discipline,
        )
        .correlate(models.Tournament)
        .offset(sa.literal_column("0"))
        .subquery("tournament_matches")
    )
    placed_line = (
        sa.select(sa.literal_column("1"))
        .where(
            line.match_id == matches.c.id,
            # A subplan too: joined, it starts from every member of the workspace.
            sa.select(member.workspace_id).where(member.id == line.workspace_member_id).scalar_subquery()
            == matches.c.workspace_id,
            line.entity_id.is_(None),
            line.values[stat.slot].is_not(None),
        )
        .correlate(matches, stat)
        .limit(1)
        .scalar_subquery()
    )
    return (
        sa.select(models.Tournament.id)
        .join(
            stat,
            sa.and_(stat.discipline == models.Tournament.discipline, stat.code == enums.LogStatsName.ImpactRank),
        )
        .where(
            models.Tournament.id.in_(tournament_ids),
            sa.exists().select_from(matches).where(placed_line.is_not(None)).correlate(models.Tournament, stat),
        )
    )
