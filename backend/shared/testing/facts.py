"""Put single observations into the packed stats tables from a test."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

import sqlalchemy as sa
from sqlalchemy.orm import Session

from shared import models
from shared.models.stats.match import fact_rows
from shared.repository.stats import _array, _pack

__all__ = ("put_facts",)


def put_facts(db: Session | sa.Connection, facts: Sequence[Mapping]) -> None:
    """Add or overwrite facts given as ``stats.fact_rows`` rows, keeping what their matches already hold; a ``None``
    value removes the fact. From an ``AsyncSession``: ``await session.run_sync(put_facts, facts)``."""
    optional = {"segment": 0, "workspace_member_id": None, "entity_id": None}
    given = [optional | dict(fact) for fact in facts]
    slots = dict(db.execute(sa.select(models.StatDef.id, models.StatDef.slot)).all())
    for match_id in sorted({fact["match_id"] for fact in given}):
        stored = db.execute(sa.select(fact_rows).where(fact_rows.c.match_id == match_id)).mappings()
        grain = ("segment", "encounter_team_id", "workspace_member_id", "entity_id", "stat_id")
        merged = {
            tuple(fact[column] for column in grain): fact
            for fact in [*stored, *(fact for fact in given if fact["match_id"] == match_id)]
        }
        match_lines, round_lines, teams = _pack([f for f in merged.values() if f["value"] is not None], slots)
        for model, lines in ((models.StatsMatchLine, match_lines), (models.StatsRoundLine, round_lines)):
            table = model.__table__
            db.execute(sa.delete(table).where(table.c.match_id == match_id))
            if lines:
                db.execute(sa.insert(table), lines)
        team = models.StatsMatchTeam.__table__
        for team_id in (
            db.execute(sa.select(team.c.encounter_team_id).where(team.c.match_id == match_id)).scalars().all()
        ):
            db.execute(
                sa.update(team)
                .where(team.c.match_id == match_id, team.c.encounter_team_id == team_id)
                .values({team.c["values"]: _array(teams.get(team_id, {}))})
            )
