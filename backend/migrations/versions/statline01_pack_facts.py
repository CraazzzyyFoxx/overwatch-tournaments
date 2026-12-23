"""Pack ``stats.fact`` into one row per player and character of a match: ``stats.match_line``, ``stats.round_line``.

Revision ID: statline01
Revises: statslot01

``stats.fact`` held one row per stat with its full key: 28.5M rows, 5.8 GB, 83% of the production database and 91% of
its disk reads, half of the values zero. The same numbers as arrays are 0.7M rows. ``values[slot]`` is the stat
whose ``stats.stat_def.slot`` that is; NULL or past the end means not observed, which stays different from zero. Rounds get
their own table, because almost every read wants whole matches; a team's own stats move to ``stats.match_team.values``.
The view ``stats.fact_rows`` shows all of them as the old rows.

The old containers serve the site while this runs, so it never blocks a read of ``stats.fact``. It does block writes,
from its first lock to the end: a match log, a score edit or a member merge waits, then fails on ``lock_timeout``. Stop
``stats-worker`` first (docs/releases/2026-12-23-stats-lines.md). Every match is compared with its packed form before
anything commits, bit for bit; one difference stops the migration and leaves the database as it was.

``stats.fact`` stays, frozen, as the way back. Writing to it raises, so a write by the previous release after this
commit fails loudly instead of vanishing. Only the foreign keys' own deletes pass: a match that is reparsed, merged or
removed later loses its old rows. That is why ``downgrade`` does not add the new matches only: it compares every match
again and rewrites each one that differs from the arrays, whatever changed it. A later revision drops the table.
"""

import time
from collections.abc import Callable, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.exc import OperationalError

revision: str = "statline01"
down_revision: str | Sequence[str] | None = "statslot01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

LOCK_NOT_AVAILABLE = "55P03"
LOCK_TIMEOUT = "3s"
LOCK_ATTEMPTS = 40
LOCK_BACKOFF_SECONDS = 6.0

_KEY = "match_id, segment, encounter_team_id, workspace_member_id, entity_id"

#: One array per (match, segment, team, member, entity) of the facts matching ``{grain}``. The slots of a line usually
#: run without a gap, and then the ordered values are the array; otherwise the missing ones are filled with NULL.
_PACK = f"""
SELECT {_KEY},
       CASE WHEN slots[cardinality(slots)] = cardinality(slots) THEN vals
            ELSE (SELECT array_agg(p.v ORDER BY s.slot)
                  FROM generate_series(1, slots[cardinality(slots)]) AS s(slot)
                  LEFT JOIN unnest(slots, vals) AS p(slot, v) ON p.slot = s.slot)
       END AS packed
FROM (SELECT {", ".join(f"f.{column}" for column in _KEY.split(", "))},
             array_agg(f.value ORDER BY d.slot) AS vals, array_agg(d.slot::int ORDER BY d.slot) AS slots
      FROM stats.fact f JOIN stats.stat_def d ON d.id = f.stat_id
      WHERE {{grain}}
      GROUP BY {", ".join(f"f.{column}" for column in _KEY.split(", "))}) lines
"""
_TEAM_TOTAL = "f.workspace_member_id IS NULL AND f.entity_id IS NULL"

#: Count and order-independent checksum of every match's rows. The value enters by its bytes: -0.0 is not 0.0. Its hash
#: is seeded with its key's: a record's hash is linear in its columns, so summed over one record per row it would not
#: change when two rows trade values. Ids enter by their bytes too: the hash of a bigint folds its halves together.
_CHECKSUM = """
SELECT match_id, count(*) AS n,
       sum(hash_record_extended(ROW(float8send(value)), hash_record_extended(
           ROW(segment, int8send(encounter_team_id), int8send(workspace_member_id), int8send(entity_id), entity_kind,
               stat_id), 0))::numeric) AS checksum
FROM {source} GROUP BY match_id
"""
_DIFFERENT = f"""
SELECT coalesce(old.match_id, new.match_id) AS match_id
FROM ({_CHECKSUM.format(source="stats.fact")}) old
FULL JOIN ({_CHECKSUM.format(source="stats.fact_rows")}) new ON new.match_id = old.match_id
WHERE (old.n, old.checksum) IS DISTINCT FROM (new.n, new.checksum)
"""

_TABLE = """
CREATE TABLE stats.{table} (
    match_id BIGINT NOT NULL,
    encounter_team_id BIGINT NOT NULL,
    workspace_member_id BIGINT,
    entity_id BIGINT,
    {segment}
    entity_kind VARCHAR(16) NOT NULL DEFAULT 'character',
    "values" DOUBLE PRECISION[] NOT NULL
)
"""
_ROWS = """
SELECT l.match_id, {segment} AS segment, l.encounter_team_id, {member} AS workspace_member_id, {entity} AS entity_id,
       'character'::varchar(16) AS entity_kind, d.id AS stat_id, l."values"[d.slot] AS value, d.discipline, d.code
FROM stats.{table} l
JOIN stats.match m ON m.id = l.match_id
JOIN stats.stat_def d ON d.discipline = m.discipline
WHERE l."values"[d.slot] IS NOT NULL
"""
_VIEW = " UNION ALL ".join(
    (
        _ROWS.format(table="match_line", segment="0::smallint", member="l.workspace_member_id", entity="l.entity_id"),
        _ROWS.format(table="round_line", segment="l.segment", member="l.workspace_member_id", entity="l.entity_id"),
        _ROWS.format(table="match_team", segment="0::smallint", member="NULL::bigint", entity="NULL::bigint"),
    )
)

#: ``mvfast01``'s view: the best value and the per-10-minute average of every (character, stat) over tournament maps
#: with more than a minute of playtime. Only how ``eligible`` finds its rows differs between the two storages.
_MV = """
WITH {eligible}, agg AS (
 SELECT e.entity_id,e.stat_id,
 sum(e.value ORDER BY e.match_id,e.workspace_member_id) sum_value,
 sum(e.duration_s ORDER BY e.match_id,e.workspace_member_id) sum_time
 FROM eligible e GROUP BY e.entity_id,e.stat_id
), ranked AS (
 SELECT e.*,row_number() OVER (PARTITION BY e.entity_id,e.stat_id ORDER BY e.value *
 CASE WHEN e.code IN ('deaths','damage_taken','environmental_deaths','shots_missed','damage_fb','performance')
 THEN -1.0 ELSE 1.0 END DESC,e.match_id DESC,e.workspace_member_id ASC) rn FROM eligible e
), best AS (
 SELECT r.discipline,r.entity_id,r.stat_id,r.value best_value,m.encounter_id,mp.name map_name,
 mp.image_path map_image_path,t.name tournament_name,u.name username
 FROM ranked r JOIN stats.match m ON m.id=r.match_id
 JOIN catalog.entity mp ON mp.id=m.map_entity_id AND mp.kind='map' AND mp.discipline=m.discipline
 JOIN encounter.encounter enc ON enc.id=m.encounter_id AND enc.workspace_id=m.workspace_id AND enc.discipline=m.discipline
 JOIN tournament.tournament t ON t.id=enc.tournament_id
 JOIN workspace_member wm ON wm.id=r.workspace_member_id AND wm.workspace_id=m.workspace_id
 JOIN players."user" u ON u.id=wm.player_id WHERE r.rn=1
)
SELECT b.discipline,a.stat_id,a.entity_id,b.best_value,(a.sum_value/nullif(a.sum_time,0))*600 AS avg,
 jsonb_build_object('encounter_id',b.encounter_id,'map_name',b.map_name,'map_image_path',b.map_image_path,
 'tournament_name',b.tournament_name,'username',b.username) AS metadata
FROM agg a JOIN best b ON b.entity_id=a.entity_id AND b.stat_id=a.stat_id
"""
_ELIGIBLE_LINES = """
played AS (
 SELECT l.match_id,l.workspace_member_id,l.entity_id,l."values",m.discipline,m.duration_s
 FROM stats.match_line l JOIN stats.match m ON m.id=l.match_id
 JOIN encounter.encounter qe ON qe.id=m.encounter_id AND qe.tournament_id IS NOT NULL
 JOIN catalog.entity ce ON ce.id=l.entity_id AND ce.kind='character' AND ce.discipline=m.discipline
 JOIN stats.stat_def h ON h.discipline=m.discipline AND h.code='hero_time_played'
 WHERE l.workspace_member_id IS NOT NULL AND l."values"[h.slot]>60
), eligible AS (
 SELECT p.match_id,p.workspace_member_id,p.entity_id,d.id stat_id,p."values"[d.slot] value,p.discipline,d.code,p.duration_s
 FROM played p JOIN stats.stat_def d ON d.discipline=p.discipline WHERE p."values"[d.slot] IS NOT NULL
)
"""
_ELIGIBLE_FACTS = """
q AS (
 SELECT f.match_id,f.workspace_member_id,f.entity_id,f.stat_id,f.value,
 bool_or(f.value>60 AND f.stat_id=ANY(ARRAY(SELECT h.id FROM stats.stat_def h WHERE h.code='hero_time_played')))
 OVER (PARTITION BY f.workspace_member_id,f.match_id,f.entity_id) qualified
 FROM stats.fact f WHERE f.segment=0 AND f.entity_id IS NOT NULL AND f.workspace_member_id IS NOT NULL
), eligible AS (
 SELECT q.match_id,q.workspace_member_id,q.entity_id,q.stat_id,q.value,m.discipline,d.code,m.duration_s
 FROM q JOIN stats.match m ON m.id=q.match_id
 JOIN encounter.encounter qe ON qe.id=m.encounter_id AND qe.tournament_id IS NOT NULL
 JOIN stats.stat_def d ON d.id=q.stat_id AND d.discipline=m.discipline
 JOIN catalog.entity ce ON ce.id=q.entity_id AND ce.kind='character' AND ce.discipline=m.discipline
 WHERE q.qualified
)
"""


def _with_lock_retry(operation: Callable[[], None]) -> None:
    """Run a lock-taking statement, retrying while Postgres refuses it the lock (same technique as ``rankdedup01``)."""
    bind = op.get_bind()
    bind.execute(sa.text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
    for attempt in range(1, LOCK_ATTEMPTS + 1):
        savepoint = bind.begin_nested()
        try:
            operation()
        except OperationalError as exc:
            savepoint.rollback()
            if getattr(exc.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE or attempt == LOCK_ATTEMPTS:
                raise
            time.sleep(LOCK_BACKOFF_SECONDS)
        else:
            savepoint.commit()
            return


def _lock_writers(*tables: str) -> None:
    """Every table a writer of observations or a new foreign key needs, at once and first: taken one by one after
    minutes of work, they could deadlock with a writer already waiting for ``stats.fact``. Reads are not affected."""
    names = ", ".join(("catalog.entity", "stats.match_team", "stats.match_player", *tables))
    _with_lock_retry(lambda: op.execute(f"LOCK TABLE {names} IN SHARE ROW EXCLUSIVE MODE"))


def _session_settings() -> None:
    # The build reads and sorts the whole history: minutes, against the server's own 300 s limit.
    op.execute("SET LOCAL statement_timeout = 0")
    op.execute("SET LOCAL work_mem = '256MB'")
    op.execute("SET LOCAL maintenance_work_mem = '256MB'")


def _different_matches() -> list[int]:
    return list(op.get_bind().execute(sa.text(_DIFFERENT)).scalars())


def _replace_mv(eligible: str) -> None:
    """Build the new view beside the served one; only the swap needs its exclusive lock."""
    op.execute(f"CREATE MATERIALIZED VIEW stats.mv_entity_global_stats_new AS {_MV.format(eligible=eligible)}")
    op.execute(
        "CREATE UNIQUE INDEX uq_mv_entity_global_stats_new "
        "ON stats.mv_entity_global_stats_new (discipline, stat_id, entity_id)"
    )

    def swap() -> None:
        op.execute("DROP MATERIALIZED VIEW stats.mv_entity_global_stats")
        op.execute("ALTER MATERIALIZED VIEW stats.mv_entity_global_stats_new RENAME TO mv_entity_global_stats")
        op.execute("ALTER INDEX stats.uq_mv_entity_global_stats_new RENAME TO uq_mv_entity_global_stats")

    _with_lock_retry(swap)


def _add_line_keys(table: str, unique: str) -> None:
    """After the rows: checked once in bulk, not once per inserted row."""
    op.execute(
        f"""
        ALTER TABLE stats.{table}
          ADD CONSTRAINT uq_{table} UNIQUE NULLS NOT DISTINCT ({unique}),
          ADD CONSTRAINT ck_{table}_entity_kind CHECK (entity_kind = 'character'),
          ADD CONSTRAINT fk_{table}_team FOREIGN KEY (match_id, encounter_team_id)
            REFERENCES stats.match_team (match_id, encounter_team_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
          ADD CONSTRAINT fk_{table}_player FOREIGN KEY (match_id, workspace_member_id)
            REFERENCES stats.match_player (match_id, workspace_member_id) ON DELETE CASCADE
            DEFERRABLE INITIALLY DEFERRED,
          ADD CONSTRAINT fk_{table}_entity FOREIGN KEY (entity_id, entity_kind)
            REFERENCES catalog.entity (id, kind) ON DELETE RESTRICT
        """
    )


def upgrade() -> None:
    # Commits ``statslot01``: its exclusive locks on ``stat_def`` and ``match_team`` must not last through the build.
    with op.get_context().autocommit_block():
        pass
    _session_settings()
    _lock_writers("stats.fact")

    op.execute(_TABLE.format(table="match_line", segment=""))
    op.execute(_TABLE.format(table="round_line", segment="segment SMALLINT NOT NULL,"))
    op.execute(
        f"""
        INSERT INTO stats.match_line (match_id, encounter_team_id, workspace_member_id, entity_id, "values")
        SELECT match_id, encounter_team_id, workspace_member_id, entity_id, packed
        FROM ({_PACK.format(grain=f"f.segment = 0 AND NOT ({_TEAM_TOTAL})")}) p
        """
    )
    op.execute(
        f"""
        INSERT INTO stats.round_line (match_id, encounter_team_id, workspace_member_id, entity_id, segment, "values")
        SELECT match_id, encounter_team_id, workspace_member_id, entity_id, segment, packed
        FROM ({_PACK.format(grain="f.segment > 0")}) p
        """
    )
    op.execute(
        f"""
        UPDATE stats.match_team t SET "values" = p.packed
        FROM ({_PACK.format(grain=f"f.segment = 0 AND {_TEAM_TOTAL}")}) p
        WHERE t.match_id = p.match_id AND t.encounter_team_id = p.encounter_team_id
        """
    )
    _add_line_keys("match_line", "match_id, workspace_member_id, entity_id, encounter_team_id")
    _add_line_keys("round_line", "match_id, segment, workspace_member_id, entity_id, encounter_team_id")
    op.execute(
        "ALTER TABLE stats.match_line ADD CONSTRAINT ck_match_line_not_team_total "
        "CHECK (workspace_member_id IS NOT NULL OR entity_id IS NOT NULL)"
    )
    op.execute("ALTER TABLE stats.round_line ADD CONSTRAINT ck_round_line_segment CHECK (segment >= 1)")
    op.execute("CREATE INDEX ix_match_line_member ON stats.match_line (workspace_member_id, entity_id)")
    # The new containers start on these statistics; autovacuum would come minutes later.
    op.execute("ANALYZE stats.match_line, stats.round_line, stats.match_team, stats.stat_def")

    op.execute(f"CREATE VIEW stats.fact_rows AS {_VIEW}")
    if different := _different_matches():
        raise RuntimeError(f"{len(different)} matches differ from their packed form, first: {different[:10]}")

    _replace_mv(_ELIGIBLE_LINES)
    op.execute(
        """
        CREATE FUNCTION stats.fact_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          -- Depth 1 is this trigger; a cascade deletes from inside the foreign key's own.
          IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
            RETURN NULL;
          END IF;
          RAISE EXCEPTION 'stats.fact is a frozen copy, observations are written to stats.match_line'
            USING HINT = 'This process runs a release older than migration statline01.';
        END $$
        """
    )
    op.execute(
        "CREATE TRIGGER fact_frozen BEFORE INSERT OR UPDATE OR DELETE ON stats.fact "
        "FOR EACH STATEMENT EXECUTE FUNCTION stats.fact_frozen()"
    )


def downgrade() -> None:
    _session_settings()
    _lock_writers("stats.match_line", "stats.round_line", "stats.fact")
    op.execute("DROP TRIGGER fact_frozen ON stats.fact")
    op.execute("DROP FUNCTION stats.fact_frozen()")
    op.execute(f"CREATE TEMPORARY TABLE changed_match ON COMMIT DROP AS {_DIFFERENT}")
    op.execute("DELETE FROM stats.fact f USING changed_match c WHERE f.match_id = c.match_id")
    op.execute(
        """
        INSERT INTO stats.fact
            (match_id, segment, encounter_team_id, workspace_member_id, entity_id, entity_kind, stat_id, value)
        SELECT r.match_id, r.segment, r.encounter_team_id, r.workspace_member_id, r.entity_id, r.entity_kind, r.stat_id,
               r.value
        FROM stats.fact_rows r JOIN changed_match c ON c.match_id = r.match_id
        """
    )
    if different := _different_matches():
        raise RuntimeError(f"{len(different)} matches were not restored, first: {different[:10]}")
    _replace_mv(_ELIGIBLE_FACTS)
    op.execute('UPDATE stats.match_team SET "values" = NULL WHERE "values" IS NOT NULL')

    def drop() -> None:
        op.execute("DROP VIEW stats.fact_rows")
        op.execute("DROP TABLE stats.match_line, stats.round_line")

    _with_lock_retry(drop)
