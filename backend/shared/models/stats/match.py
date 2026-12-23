"""Native observation tables. A line's identity is natural and nullable, never a physical PK."""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, column_property, mapped_column

from shared.core import db
from shared.models.encounter.encounter import Encounter

__all__ = (
    "StatsMatch",
    "StatsMatchTeam",
    "StatsMatchPlayer",
    "StatsSegment",
    "StatsMatchLine",
    "StatsRoundLine",
    "StatsEvent",
    "StatsBaseline",
    "fact_rows",
    "mv_entity_global_stats",
)

# A selectable, not ORM/DDL metadata: Alembic alone creates this materialized view.
mv_entity_global_stats = sa.table(
    "mv_entity_global_stats",
    sa.column("discipline", sa.String(32)),
    sa.column("stat_id", sa.SmallInteger()),
    sa.column("entity_id", sa.BigInteger()),
    sa.column("best_value", sa.Double()),
    sa.column("avg", sa.Double()),
    sa.column("metadata", JSONB()),
    schema="stats",
)

# The view that unpacks every ``values`` array back into one row per stat (migration ``statline01``): the whole-match,
# round and team grains together, inactive stats included. For people, evidence and reads of single matches; a read
# over many matches takes the arrays themselves (``shared.repository.stats_queries``). Its own MetaData: not a table.
fact_rows = sa.Table(
    "fact_rows",
    sa.MetaData(),
    sa.Column("match_id", sa.BigInteger(), nullable=False),
    sa.Column("segment", sa.SmallInteger(), nullable=False, default=0),
    sa.Column("encounter_team_id", sa.BigInteger(), nullable=False),
    sa.Column("workspace_member_id", sa.BigInteger(), nullable=True),
    sa.Column("entity_id", sa.BigInteger(), nullable=True),
    sa.Column("entity_kind", sa.String(16), nullable=False, default="character"),
    sa.Column("stat_id", sa.SmallInteger(), nullable=False),
    sa.Column("value", sa.Double(), nullable=False),
    schema="stats",
)


class StatsMatch(db.TimeStampIntegerMixin):
    __tablename__ = "match"
    __table_args__ = (
        sa.UniqueConstraint("encounter_game_id", name="uq_stats_match_game"),
        sa.UniqueConstraint("id", "encounter_id", name="uq_stats_match_owner"),
        sa.CheckConstraint("map_kind = 'map'", name="ck_stats_match_map_kind"),
        sa.ForeignKeyConstraint(
            ["map_entity_id", "discipline", "map_kind"],
            ["catalog.entity.id", "catalog.entity.discipline", "catalog.entity.kind"],
            name="fk_match_map",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("mode_kind = 'mode'", name="ck_stats_match_mode_kind"),
        sa.ForeignKeyConstraint(
            ["mode_entity_id", "discipline", "mode_kind"],
            ["catalog.entity.id", "catalog.entity.discipline", "catalog.entity.kind"],
            name="fk_match_mode",
            ondelete="RESTRICT",
        ),
        sa.Index("ix_stats_match_ingest_job", "ingest_job_id"),
        sa.Index("ix_stats_match_workspace", "workspace_id"),
        sa.Index("ix_stats_match_encounter", "encounter_id"),
        {"schema": "stats"},
    )

    workspace_id: Mapped[int] = mapped_column(
        sa.ForeignKey(
            "workspace.id", name="fk_stats_match_workspace", ondelete="CASCADE", deferrable=True, initially="DEFERRED"
        )
    )
    discipline: Mapped[str] = mapped_column(sa.String(32))
    encounter_id: Mapped[int] = mapped_column(
        sa.ForeignKey(
            "encounter.encounter.id",
            name="fk_stats_match_encounter",
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        )
    )
    encounter_game_id: Mapped[int | None] = mapped_column(
        sa.ForeignKey(
            "encounter.game.id", name="fk_stats_match_game", ondelete="SET NULL", deferrable=True, initially="DEFERRED"
        ),
        nullable=True,
    )
    source_map_index: Mapped[int | None] = mapped_column(sa.Integer(), nullable=True)
    ingest_job_id: Mapped[int | None] = mapped_column(
        sa.ForeignKey(
            "stats.ingest_job.id",
            name="fk_stats_match_ingest_job",
            ondelete="SET NULL",
            deferrable=True,
            initially="DEFERRED",
        ),
        nullable=True,
    )
    revision: Mapped[int] = mapped_column(sa.Integer(), default=1, server_default="1")
    played_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
    duration_s: Mapped[float | None] = mapped_column(sa.Double(), nullable=True)
    map_entity_id: Mapped[int] = mapped_column(sa.BigInteger())
    map_kind: Mapped[str] = mapped_column(sa.String(16), default="map", server_default="map")
    #: The game mode played; the map's catalog parent when the document named none. ``None``: the catalog has no mode.
    mode_entity_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    mode_kind: Mapped[str] = mapped_column(sa.String(16), default="mode", server_default="mode")


# Observation ownership survives an unknown or removed official game binding.
Encounter.has_logs = column_property(
    sa.exists(
        sa.select(1)
        .select_from(StatsMatch)
        .where(
            StatsMatch.encounter_id == Encounter.id,
            StatsMatch.workspace_id == Encounter.workspace_id,
            StatsMatch.discipline == Encounter.discipline,
        )
        .correlate_except(StatsMatch)
    )
)


class StatsMatchTeam(db.Base):
    __tablename__ = "match_team"
    __table_args__ = (
        sa.PrimaryKeyConstraint("match_id", "encounter_team_id", name="pk_stats_match_team"),
        sa.CheckConstraint("source_position >= 1", name="ck_match_team_source_position"),
        sa.UniqueConstraint("match_id", "source_position", name="uq_match_team_source_position"),
        sa.ForeignKeyConstraint(
            ["match_id", "encounter_id"],
            ["stats.match.id", "stats.match.encounter_id"],
            name="fk_match_team_match",
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["encounter_team_id", "encounter_id"],
            ["encounter.team.id", "encounter.team.encounter_id"],
            name="fk_match_team_encounter_team",
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.Index("ix_match_team_encounter_team", "encounter_team_id", "encounter_id"),
        {"schema": "stats"},
    )

    match_id: Mapped[int] = mapped_column(sa.BigInteger())
    encounter_id: Mapped[int] = mapped_column(sa.BigInteger())
    encounter_team_id: Mapped[int] = mapped_column(sa.BigInteger())
    source_position: Mapped[int] = mapped_column(sa.Integer())
    #: The team's own whole-match stats by ``stat_def.slot`` (see :class:`StatsMatchLine`); NULL = none observed.
    values: Mapped[list[float | None] | None] = mapped_column(ARRAY(sa.Double()), nullable=True)


class StatsMatchPlayer(db.Base):
    __tablename__ = "match_player"
    __table_args__ = (
        sa.PrimaryKeyConstraint("match_id", "workspace_member_id", name="pk_stats_match_player"),
        sa.ForeignKeyConstraint(
            ["match_id", "encounter_team_id"],
            ["stats.match_team.match_id", "stats.match_team.encounter_team_id"],
            name="fk_match_player_team",
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.Index("ix_match_player_member", "workspace_member_id"),
        sa.Index("ix_match_player_observed_role", "observed_role_id"),
        {"schema": "stats"},
    )

    match_id: Mapped[int] = mapped_column(sa.BigInteger())
    encounter_team_id: Mapped[int] = mapped_column(sa.BigInteger())
    workspace_member_id: Mapped[int] = mapped_column(
        sa.ForeignKey("workspace_member.id", name="fk_match_player_member", deferrable=True, initially="DEFERRED")
    )
    handle_snapshot: Mapped[str] = mapped_column(sa.String(255))
    observed_role_id: Mapped[int | None] = mapped_column(
        sa.ForeignKey("catalog.role.id", name="fk_match_player_role", deferrable=True, initially="DEFERRED"),
        nullable=True,
    )


class StatsSegment(db.Base):
    __tablename__ = "segment"
    __table_args__ = (
        sa.PrimaryKeyConstraint("match_id", "segment", name="pk_stats_segment"),
        sa.CheckConstraint("segment >= 1", name="ck_stats_segment_positive"),
        {"schema": "stats"},
    )

    match_id: Mapped[int] = mapped_column(
        sa.ForeignKey(
            "stats.match.id", name="fk_segment_match", ondelete="CASCADE", deferrable=True, initially="DEFERRED"
        )
    )
    segment: Mapped[int] = mapped_column(sa.SmallInteger())
    kind: Mapped[str] = mapped_column(sa.String(16))
    attrs: Mapped[dict] = mapped_column(JSONB(), default=dict, server_default=sa.text("'{}'::jsonb"))


def _line_keys(table: str) -> tuple[sa.SchemaItem, ...]:
    """What every line table refers to: the observed team, the player in it and the character."""
    return (
        sa.CheckConstraint("entity_kind = 'character'", name=f"ck_{table}_entity_kind"),
        sa.ForeignKeyConstraint(
            ["match_id", "encounter_team_id"],
            ["stats.match_team.match_id", "stats.match_team.encounter_team_id"],
            name=f"fk_{table}_team",
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["match_id", "workspace_member_id"],
            ["stats.match_player.match_id", "stats.match_player.workspace_member_id"],
            name=f"fk_{table}_player",
            ondelete="CASCADE",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["entity_id", "entity_kind"],
            ["catalog.entity.id", "catalog.entity.kind"],
            name=f"fk_{table}_entity",
            ondelete="RESTRICT",
        ),
    )


class StatsMatchLine(db.Base):
    """Everything one player did in one whole match: in total (``entity_id IS NULL``) or on one character.

    ``values[slot]`` is the stat whose ``stat_def.slot`` that is in the match's game, 1-based like every PostgreSQL
    array; NULL, or a slot past the end, is a stat nobody observed, never a zero. A line exists only while it holds a
    value. ``workspace_member_id`` is NULL on a team's own per-character line; a team's totals are
    ``stats.match_team.values``. The rounds are in :class:`StatsRoundLine`, so no read here needs a segment filter.
    """

    __tablename__ = "match_line"
    __table_args__ = (
        *_line_keys("match_line"),
        sa.CheckConstraint(
            "workspace_member_id IS NOT NULL OR entity_id IS NOT NULL", name="ck_match_line_not_team_total"
        ),
        sa.UniqueConstraint(
            "match_id",
            "workspace_member_id",
            "entity_id",
            "encounter_team_id",
            name="uq_match_line",
            postgresql_nulls_not_distinct=True,
        ),
        sa.Index("ix_match_line_member", "workspace_member_id", "entity_id"),
        {"schema": "stats"},
    )
    # SQLAlchemy needs an identity; PostgreSQL has ONLY the null-equal natural unique key. Core writes/read aggregates
    # must not use Session.get or the identity map for this nullable tuple.
    __mapper_args__ = {"primary_key": ["match_id", "workspace_member_id", "entity_id", "encounter_team_id"]}

    match_id: Mapped[int] = mapped_column(sa.BigInteger())
    encounter_team_id: Mapped[int] = mapped_column(sa.BigInteger())
    workspace_member_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    entity_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    entity_kind: Mapped[str] = mapped_column(sa.String(16), default="character", server_default="character")
    values: Mapped[list[float | None]] = mapped_column(ARRAY(sa.Double()))


class StatsRoundLine(db.Base):
    """:class:`StatsMatchLine` for one round (``segment`` >= 1); a team's round totals have neither member nor entity."""

    __tablename__ = "round_line"
    __table_args__ = (
        *_line_keys("round_line"),
        sa.CheckConstraint("segment >= 1", name="ck_round_line_segment"),
        sa.UniqueConstraint(
            "match_id",
            "segment",
            "workspace_member_id",
            "entity_id",
            "encounter_team_id",
            name="uq_round_line",
            postgresql_nulls_not_distinct=True,
        ),
        {"schema": "stats"},
    )
    # As on StatsMatchLine: an identity for SQLAlchemy only.
    __mapper_args__ = {"primary_key": ["match_id", "segment", "workspace_member_id", "entity_id", "encounter_team_id"]}

    match_id: Mapped[int] = mapped_column(sa.BigInteger())
    encounter_team_id: Mapped[int] = mapped_column(sa.BigInteger())
    workspace_member_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    entity_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    segment: Mapped[int] = mapped_column(sa.SmallInteger())
    entity_kind: Mapped[str] = mapped_column(sa.String(16), default="character", server_default="character")
    values: Mapped[list[float | None]] = mapped_column(ARRAY(sa.Double()))


class StatsEvent(db.Base):
    __tablename__ = "event"
    __table_args__ = (
        sa.CheckConstraint("entity_kind = 'character'", name="ck_event_entity_kind"),
        sa.ForeignKeyConstraint(
            ["match_id", "actor_member_id"],
            ["stats.match_player.match_id", "stats.match_player.workspace_member_id"],
            name="fk_event_actor",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["match_id", "target_member_id"],
            ["stats.match_player.match_id", "stats.match_player.workspace_member_id"],
            name="fk_event_target",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["match_id", "actor_team_id"],
            ["stats.match_team.match_id", "stats.match_team.encounter_team_id"],
            name="fk_event_actor_team",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["match_id", "target_team_id"],
            ["stats.match_team.match_id", "stats.match_team.encounter_team_id"],
            name="fk_event_target_team",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["entity_id", "entity_kind"],
            ["catalog.entity.id", "catalog.entity.kind"],
            name="fk_event_entity",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.ForeignKeyConstraint(
            ["related_entity_id", "entity_kind"],
            ["catalog.entity.id", "catalog.entity.kind"],
            name="fk_event_related_entity",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.Index("ix_event_match", "match_id", "t"),
        {"schema": "stats"},
    )

    id: Mapped[int] = mapped_column(sa.BigInteger(), primary_key=True)
    match_id: Mapped[int] = mapped_column(
        sa.ForeignKey(
            "stats.match.id", name="fk_event_match", ondelete="CASCADE", deferrable=True, initially="DEFERRED"
        )
    )
    segment: Mapped[int] = mapped_column(sa.SmallInteger(), default=0, server_default="0")
    t: Mapped[float] = mapped_column(sa.Double())
    type_id: Mapped[int] = mapped_column(sa.SmallInteger(), sa.ForeignKey("stats.event_type.id", name="fk_event_type"))
    actor_member_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    actor_team_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    target_member_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    target_team_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    entity_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    related_entity_id: Mapped[int | None] = mapped_column(sa.BigInteger(), nullable=True)
    entity_kind: Mapped[str] = mapped_column(sa.String(16), default="character", server_default="character")
    data: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True), nullable=True)


class StatsBaseline(db.Base):
    __tablename__ = "stat_baseline"
    __table_args__ = (
        sa.UniqueConstraint(
            "formula_version",
            "role_id",
            "rank_bucket",
            "stat_id",
            "entity_id",
            name="uq_stat_baseline",
            postgresql_nulls_not_distinct=True,
        ),
        sa.Index("ix_stat_baseline_role", "role_id"),
        {"schema": "stats"},
    )

    id: Mapped[int] = mapped_column(sa.BigInteger(), primary_key=True)
    formula_version: Mapped[str] = mapped_column(sa.String(64))
    role_id: Mapped[int] = mapped_column(
        sa.ForeignKey("catalog.role.id", name="fk_stat_baseline_role", deferrable=True, initially="DEFERRED")
    )
    rank_bucket: Mapped[int] = mapped_column(sa.SmallInteger(), default=-1, server_default="-1")
    stat_id: Mapped[int] = mapped_column(
        sa.SmallInteger(), sa.ForeignKey("stats.stat_def.id", name="fk_stat_baseline_stat")
    )
    #: A hero's own baseline row; ``NULL`` = the role's.
    entity_id: Mapped[int | None] = mapped_column(
        sa.ForeignKey("catalog.entity.id", name="fk_stat_baseline_entity", deferrable=True, initially="DEFERRED"),
        nullable=True,
    )
    mean: Mapped[float] = mapped_column(sa.Double())
    std: Mapped[float] = mapped_column(sa.Double())
    meta: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    computed_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), server_default=sa.func.now())
