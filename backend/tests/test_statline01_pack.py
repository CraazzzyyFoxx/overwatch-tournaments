"""``statslot01``/``statline01`` on a populated database: nothing is lost on the way in.

One template at ``pghot01``, the revision before, holds the facts of the shared legacy seed plus the shapes it lacks;
every case migrates its own clone with the real Alembic process.
"""

from __future__ import annotations

import importlib.util
from contextlib import contextmanager
from pathlib import Path

import pytest
import sqlalchemy as sa

from shared.testing.stats_parity import cached_template, legacy_database, seed_legacy, upgrade_database

BACKEND = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("statline01", BACKEND / "migrations/versions/statline01_pack_facts.py")
assert _spec and _spec.loader
statline01 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(statline01)
MV = "SELECT discipline,stat_id,entity_id,float8send(best_value),float8send(avg),metadata FROM {}"
#: The value by its bytes: SQL equality does not tell -0.0 from 0.0.
FACTS = (
    "SELECT match_id,segment,encounter_team_id,workspace_member_id,entity_id,entity_kind,stat_id,float8send(value) "
    "FROM {}"
)


def _build(url: str) -> dict[str, int]:
    engine = sa.create_engine(url)
    try:
        with engine.begin() as conn:
            ids = seed_legacy(conn)
        result = upgrade_database(url, "pghot01")
        assert result.returncode == 0, result.stdout + result.stderr
        stat = "(SELECT id FROM stats.stat_def WHERE discipline='overwatch' AND code='{}')".format
        line = "match_id=:match_otp_1 AND workspace_member_id=:member AND segment=0 AND entity_id IS NULL"
        insert = "INSERT INTO stats.fact(match_id,segment,encounter_team_id,entity_id,stat_id,value) VALUES"
        with engine.begin() as conn:
            for statement in (
                f"UPDATE stats.fact SET value='-0' WHERE {line} AND stat_id={stat('eliminations')}",
                f"UPDATE stats.fact SET value=0 WHERE {line} AND stat_id={stat('deaths')}",
                f"DELETE FROM stats.fact WHERE {line} AND stat_id={stat('final_blows')}",
                # A team's round, and a team on a character: the protocol allows both, no decoder writes them. ``score``
                # is the rarest stat, so the character's line starts with a gap.
                f"{insert} (:match,1,:encounter_team_home,NULL,{stat('score')},1)",
                f"{insert} (:match,0,:encounter_team_home,:hero,{stat('score')},3)",
            ):
                assert conn.execute(sa.text(statement), ids).rowcount == 1, statement
            conn.execute(sa.text("REFRESH MATERIALIZED VIEW stats.mv_entity_global_stats"))
        return ids
    finally:
        engine.dispose()


@contextmanager
def populated():
    """A clone at ``pghot01`` whose facts and materialized view are also kept as plain tables."""
    template, ids = cached_template("statline", _build)
    with legacy_database(template_url=template) as url:
        engine = sa.create_engine(url)
        try:
            with engine.begin() as conn:
                keep(conn)
            yield engine, url, ids
        finally:
            engine.dispose()


def keep(conn, facts="stats.fact"):
    conn.execute(sa.text("DROP TABLE IF EXISTS kept_facts, kept_mv"))
    conn.execute(sa.text(f"CREATE TABLE kept_facts AS SELECT * FROM {facts}"))
    conn.execute(sa.text("CREATE TABLE kept_mv AS SELECT * FROM stats.mv_entity_global_stats"))


def assert_kept(conn, facts):
    for query, kept, now in ((FACTS, "kept_facts", facts), (MV, "kept_mv", "stats.mv_entity_global_stats")):
        old, new = query.format(kept), query.format(now)
        assert conn.scalar(sa.text(f"SELECT count(*) FROM {kept}")) > 0
        assert conn.execute(sa.text(f"({old}) EXCEPT ALL ({new})")).all() == [], f"{now} lost rows"
        assert conn.execute(sa.text(f"({new}) EXCEPT ALL ({old})")).all() == [], f"{now} has new rows"


def upgrade(url):
    result = upgrade_database(url, "statline01")  # ``factdrop01`` drops the old table later
    assert result.returncode == 0, result.stdout + result.stderr


def test_upgrade_keeps_every_fact_and_freezes_the_old_table():
    with populated() as (engine, url, ids):
        upgrade(url)
        with engine.connect() as conn:
            assert_kept(conn, "stats.fact_rows")
            observed = dict(
                conn.execute(
                    sa.text(
                        """SELECT d.code,encode(float8send(r.value),'hex') FROM stats.fact_rows r
                        JOIN stats.stat_def d ON d.id=r.stat_id
                        WHERE match_id=:match_otp_1 AND workspace_member_id=:member AND segment=0 AND entity_id IS NULL
                          AND d.code IN ('eliminations','deaths','final_blows')"""
                    ),
                    ids,
                ).all()
            )
            assert observed == {"eliminations": "80" + "00" * 7, "deaths": "00" * 8}, "-0.0, zero and nothing differ"
            gap = conn.scalar(
                sa.text(
                    """SELECT "values" FROM stats.match_line
                    WHERE match_id=:match AND workspace_member_id IS NULL AND entity_id=:hero"""
                ),
                ids,
            )
            assert len(gap) > 1 and gap == [None] * (len(gap) - 1) + [3.0]

        for statement in (
            "INSERT INTO stats.fact SELECT * FROM stats.fact WHERE match_id=:match LIMIT 1",
            "UPDATE stats.fact SET value=value+1 WHERE match_id=:match",
            "DELETE FROM stats.fact WHERE match_id=:match",
        ):
            with pytest.raises(sa.exc.DBAPIError, match="frozen copy"), engine.begin() as conn:
                conn.execute(sa.text(statement), ids)

        tables = ("fact", "match_line", "round_line", "match_team")
        count = " UNION ALL ".join(f"SELECT count(*) FROM stats.{t} WHERE match_id=:match_career_1" for t in tables)
        with engine.begin() as conn:
            assert 0 not in conn.execute(sa.text(count), ids).scalars().all()
            conn.execute(sa.text("DELETE FROM stats.match WHERE id=:match_career_1"), ids)
        with engine.connect() as conn:
            assert set(conn.execute(sa.text(count), ids).scalars()) == {0}


@pytest.mark.parametrize("teams", ((10, 20), (1, 2**32)), ids=("ordinary", "same_when_folded_to_32_bits"))
def test_the_checksum_sees_two_teams_trade_scores(teams):
    """Over one record hash per row, with whole numbers this small, at least one of the three trades goes unnoticed."""
    rows = """(SELECT 1::bigint AS match_id, 0::smallint AS segment, t.team AS encounter_team_id,
        NULL::bigint AS workspace_member_id, NULL::bigint AS entity_id, 'character'::varchar(16) AS entity_kind,
        5::bigint AS stat_id, t.value
        FROM (VALUES (CAST(:one AS bigint), CAST(:home AS float8)), (:two, CAST(:away AS float8))) t(team, value)) f"""
    query = sa.text(statline01._CHECKSUM.format(source=rows)).bindparams(one=teams[0], two=teams[1])
    with populated() as (engine, _url, _ids), engine.connect() as conn:
        for home, away in ((0, 1), (0, 2), (1, 2)):
            before = conn.execute(query, {"home": home, "away": away}).one()
            assert before != conn.execute(query, {"home": away, "away": home}).one(), (home, away)


def test_a_fact_the_lines_cannot_hold_stops_the_upgrade():
    with populated() as (engine, url, ids):
        with engine.begin() as conn:
            conn.execute(
                sa.text(
                    """WITH foreign_stat AS (
                      INSERT INTO stats.stat_def(discipline,code,name,value_format,aggregation)
                      VALUES('lol','score','Score','number','sum') RETURNING id)
                    INSERT INTO stats.fact(match_id,segment,encounter_team_id,workspace_member_id,stat_id,value)
                    SELECT :match,0,:encounter_team_home,:member,id,5 FROM foreign_stat"""
                ),
                ids,
            )
            keep(conn)
        result = upgrade_database(url, "head")
        assert result.returncode != 0
        assert f"1 matches differ from their packed form, first: [{ids['match']}]" in result.stderr
        with engine.connect() as conn:
            assert conn.scalar(sa.text("SELECT version_num FROM alembic_version")) == "statslot01"
            assert conn.scalar(sa.text("SELECT to_regclass('stats.match_line')")) is None
            assert_kept(conn, "stats.fact")
