"""Frozen stats rows and isolated PostgreSQL databases for the stats parity tests.

``stats_parity_seed.sql`` is raw SQL, independent of the current ORM models: the rows the services had before the stats
cutover, as the migrations up to v2.22.26 turned them into today's tables. The golden files hold what the old services
read from those rows.
"""

from __future__ import annotations

import functools
import hashlib
import inspect
import json
import os
import subprocess
import sys
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from enum import Enum
from pathlib import Path
from typing import Any

import psycopg
import pytest
import sqlalchemy as sa
from psycopg import sql
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import URL, Connection, make_url

from shared.testing.db import ensure_test_postgres, is_ephemeral_test_dsn, postgres_env

BASE = 910_000
STAMP = datetime(2026, 1, 2, 12, tzinfo=UTC)
_BACKEND = Path(__file__).resolve().parents[2]
_PREFIX = "p4_stats01_"
_DATES = {"created_at": STAMP, "updated_at": STAMP + timedelta(seconds=1)}
_JSON_COLUMNS = frozenset(
    {"attrs", "aliases", "columns", "condition_tree", "depends_on", "evidence_json", "meta", "payload_json"}
)

_SEED = Path(__file__).with_name("stats_parity_seed.sql")
_SEED_REVISION = "tournews01"  #: the revision whose tables ``_SEED`` fills

#: The seeded ids the cases name, by their offset from ``BASE``.
_SEEDED = {
    -29: "tournament_career_1 encounter_career_1 game_career_1 match_career_1",
    -28: "tournament_career_2 encounter_career_2 game_career_2 match_career_2",
    -27: "tournament_career_3 encounter_career_3 game_career_3 match_career_3",
    0: (
        "workspace auth_user tournament encounter team_home encounter_team_home game match player member map "
        "record baseline channel alias_miss rule evaluation_result override outbox team_report game_claim "
        "readiness roster_player grid grid_version algorithm roster_tournament_member"
    ),
    1: (
        "workspace_other auth_user_no_member tournament_other encounter_other team_away encounter_team_away "
        "game_reversed match_reversed player_away member_away map_other record_reversed roster_away "
        "roster_tournament_member_away"
    ),
    2: (
        "tournament_hidden encounter_hidden team_other_home encounter_team_other_home game_no_raw "
        "match_no_raw player_event_only member_event_only hero record_other "
        "roster_tournament_member_event_only"
    ),
    3: (
        "team_other_away encounter_team_other_away game_other match_other player_other member_other "
        "hero_other record_hidden roster_tournament_member_removed"
    ),
    4: (
        "team_hidden_home encounter_team_hidden_home game_hidden match_hidden player_removed "
        "member_other_away mode record_unlinked roster_tournament_other_member_other"
    ),
    5: (
        "team_hidden_away encounter_team_hidden_away player_no_member member_removed "
        "roster_tournament_other_member_other_away"
    ),
    6: "roster_tournament_hidden_member",
    7: "roster_tournament_hidden_member_away",
    8: "roster_tournament_career_1_member",
    9: "roster_tournament_career_1_member_away",
    10: "game_otp_1 match_otp_1 roster_tournament_career_2_member",
    11: "game_otp_2 match_otp_2 roster_tournament_career_2_member_away",
    12: "game_otp_3 match_otp_3 roster_tournament_career_3_member",
    13: "game_otp_4 match_otp_4 roster_tournament_career_3_member_removed",
    30: "event_timeline_first",
    31: "event_timeline_second",
    32: "team_career_1_home encounter_team_career_1_home event_timeline_third",
    33: "team_career_1_away encounter_team_career_1_away",
    34: "team_career_2_home encounter_team_career_2_home",
    35: "team_career_2_away encounter_team_career_2_away",
    36: "team_career_3_home encounter_team_career_3_home",
    37: "team_career_3_away encounter_team_career_3_away",
}

#: The MVP surface the frozen legacy golden cannot reproduce (the impact formula replaced it, and ``fight_swing`` came
#: with it): stat codes, and the API keys that carry a placement or a per-match MVP value. The parity proofs compare
#: everything else exactly.
MVP_STATS = frozenset(
    {
        "performance",
        "performance_points",
        "impact_points",
        "impact_rank",
        "overperformance_score",
        "overperformance_badge",
        "fight_swing",
    }
)
_MVP_KEYS = MVP_STATS | {"avg_mvp", "mvp_maps", "mvp_score_avg", "mvp", "mvp_no_stats"}


def is_mvp_stat(code: object) -> bool:
    """Whether ``code`` is an MVP stat code (``contrib_*`` included)."""
    return isinstance(code, str) and (code in MVP_STATS or code.startswith("contrib_"))


def without_mvp(node: Any) -> Any:
    """A copy of a decoded reader output without its MVP surface, applied to golden and native alike.

    Drops the MVP keys of any mapping (match rows, stat maps, tournament leaderboards/profile stats, ``avg_mvp``,
    ``mvp_maps``, ``mvp_score_avg``, the tournament ``mvp`` reads and the ``mvp1`` encounter page), and the list rows
    that are one MVP stat: ``{"stat"|"name": code}``, ``{"key": "mvp_score_avg"}`` and ``[code, ...]`` /
    ``[id, code, ...]`` tuples.
    """
    if isinstance(node, dict):
        return {key: without_mvp(value) for key, value in node.items() if key not in _MVP_KEYS and not is_mvp_stat(key)}
    if isinstance(node, list):
        return [without_mvp(row) for row in node if not _is_mvp_row(row)]
    return node


def _is_mvp_row(row: Any) -> bool:
    if isinstance(row, dict):
        return is_mvp_stat(row.get("stat")) or is_mvp_stat(row.get("name")) or row.get("key") == "mvp_score_avg"
    return isinstance(row, list) and any(is_mvp_stat(item) for item in row[:2])


def _insert(conn: Connection, table_name: str, **values: Any) -> None:
    schema, _, name = table_name.rpartition(".")
    table = sa.table(
        name,
        *(sa.column(key, JSONB(none_as_null=True) if key in _JSON_COLUMNS else None) for key in values),
        schema=schema or None,
    )
    conn.execute(sa.insert(table), values)


def _owned_url(url: str) -> URL:
    parsed = make_url(url)
    env = postgres_env()
    if (
        not is_ephemeral_test_dsn()
        or parsed.host != env["host"]
        or parsed.port != int(env["port"])
        or not (parsed.database or "").startswith(_PREFIX)
    ):
        raise ValueError("stats fixture only accepts its owned ephemeral PostgreSQL database")
    return parsed


def upgrade_database(url: str, target: str) -> subprocess.CompletedProcess[str]:
    """Return actual Alembic success/refusal output for an owned local database."""
    _owned_url(url)
    return subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", target],
        cwd=_BACKEND,
        env={**os.environ, "DATABASE_URL": url},
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )


def _database_url(name: str) -> str:
    env = postgres_env()
    return URL.create(
        "postgresql+psycopg",
        username=env["user"],
        password=env["password"],
        host=env["host"],
        port=int(env["port"]),
        database=name,
    ).render_as_string(hide_password=False)


def _admin() -> psycopg.Connection:
    env = postgres_env()
    return psycopg.connect(
        host=env["host"],
        port=int(env["port"]),
        user=env["user"],
        password=env["password"],
        dbname="postgres",
        autocommit=True,
    )


@contextmanager
def cloned_database(template_url: str) -> Iterator[str]:
    """A cheap clone of a template; never reset the shared anak_test DB."""
    if not is_ephemeral_test_dsn():
        pytest.skip("stats migration fixtures require the committed ephemeral test PostgreSQL")
    ensure_test_postgres()
    name = f"{_PREFIX}{uuid.uuid4().hex[:16]}"
    url = _database_url(name)
    template = _owned_url(template_url).database
    with _admin() as admin:
        admin.execute(sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(sql.Identifier(name), sql.Identifier(template)))
        try:
            yield url
        finally:
            admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))


# Populated templates outlive the test run: ``<prefix>tpl_<family>_<digest>`` is a finished, immutable template
# (renamed into place only after a successful build, so a crashed build is never cloned). The digest covers
# everything the build reads, so any change builds a new template and prunes the family's old ones.
_TEMPLATE_PREFIX = f"{_PREFIX}tpl_"
_BUILD_PREFIX = f"{_PREFIX}bld_"
#: Names of the templates this process actually built (a cache hit builds nothing).
TEMPLATE_BUILDS: list[str] = []


@functools.cache
def _digest(family: str, build_source: str, sources: tuple[Path, ...]) -> str:
    digest = hashlib.sha256(f"{family}\0{build_source}".encode())
    files: set[Path] = set()
    for root in (Path(__file__).resolve(), _SEED.resolve(), _BACKEND / "migrations", *(p.resolve() for p in sources)):
        files.update(
            [root]
            if root.is_file()
            else (p for p in root.rglob("*.py") if not {"tests", "testing"} & set(p.relative_to(root).parts))
        )
    for path in sorted(files):
        digest.update(f"\0{path.relative_to(_BACKEND).as_posix()}\0".encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()[:16]


def _template_payload(admin: psycopg.Connection, name: str) -> Any | None:
    row = admin.execute(
        "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = %s", (name,)
    ).fetchone()
    return None if row is None else json.loads(row[0])["payload"]


def _drop_stale(admin: psycopg.Connection, family: str, keep: str) -> None:
    # Held under the family lock, so any build database left over is an orphan of a crashed builder.
    for (orphan,) in admin.execute(
        "SELECT datname FROM pg_database WHERE starts_with(datname, %s)", (f"{_BUILD_PREFIX}{family}_",)
    ).fetchall():
        admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(orphan)))
    for (old,) in admin.execute(
        "SELECT datname FROM pg_database WHERE starts_with(datname, %s) AND datname <> %s",
        (f"{_TEMPLATE_PREFIX}{family}_", keep),
    ).fetchall():
        identifier = sql.Identifier(old)
        admin.execute(sql.SQL("ALTER DATABASE {} WITH IS_TEMPLATE false").format(identifier))
        try:
            admin.execute(sql.SQL("DROP DATABASE {}").format(identifier))  # no FORCE: leave one still being cloned
        except psycopg.errors.ObjectInUse:
            admin.execute(sql.SQL("ALTER DATABASE {} WITH IS_TEMPLATE true").format(identifier))


def _build_template(admin: psycopg.Connection, family: str, name: str, build: Callable[[str], Any]) -> Any:
    scratch = f"{_BUILD_PREFIX}{family}_{uuid.uuid4().hex[:12]}"
    started = time.monotonic()
    admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(scratch)))
    try:
        url = _database_url(scratch)
        result = upgrade_database(url, _SEED_REVISION)
        if result.returncode:
            raise RuntimeError(f"stats fixture migration failed:\n{result.stdout}\n{result.stderr}")
        payload = build(url)
        document = json.dumps({"payload": payload, "built_s": round(time.monotonic() - started, 1)})
        if json.loads(document)["payload"] != payload:
            raise TypeError("a template payload must survive a JSON round trip unchanged")
        identifier = sql.Identifier(scratch)
        admin.execute(sql.SQL("COMMENT ON DATABASE {} IS {}").format(identifier, sql.Literal(document)))
        admin.execute(sql.SQL("ALTER DATABASE {} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false").format(identifier))
        admin.execute(sql.SQL("ALTER DATABASE {} RENAME TO {}").format(identifier, sql.Identifier(name)))
    except BaseException:
        admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(scratch)))
        raise
    TEMPLATE_BUILDS.append(name)
    _drop_stale(admin, family, name)
    return payload


def cached_template(family: str, build: Callable[[str], Any], *sources: Path) -> tuple[str, Any]:
    """Clone source URL + JSON payload of the persistent template ``build`` produces, built once per digest.

    ``build(url)`` receives a fresh database at ``_SEED_REVISION`` and returns a JSON-able payload (the seeded ids).
    The digest covers the migrations, this module, ``build``'s source and ``sources`` (files or trees of ``*.py``).
    Concurrent callers (xdist workers, parallel suites) serialise on an advisory lock: one builds, the rest wait.
    """
    if not is_ephemeral_test_dsn():
        pytest.skip("stats migration fixtures require the committed ephemeral test PostgreSQL")
    ensure_test_postgres()
    name = f"{_TEMPLATE_PREFIX}{family}_{_digest(family, inspect.getsource(build), sources)}"
    _owned_url(_database_url(name))
    with _admin() as admin:
        payload = _template_payload(admin, name)
        if payload is None:
            admin.execute("SELECT pg_advisory_lock(hashtext(%s))", (name,))
            try:
                payload = _template_payload(admin, name)
                if payload is None:
                    payload = _build_template(admin, family, name, build)
            finally:
                admin.execute("SELECT pg_advisory_unlock(hashtext(%s))", (name,))
    return _database_url(name), payload


def _json_default(value: Any) -> Any:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise ValueError("golden timestamps must carry their timezone")
        return value.astimezone(UTC).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, Decimal):
        return str(value)
    if hasattr(value, "item"):
        return value.item()
    raise TypeError(f"unsupported golden value: {type(value).__name__}")


def _build_parity_template(url: str) -> dict[str, int]:
    engine = sa.create_engine(url)
    try:
        with engine.begin() as conn:
            conn.exec_driver_sql(_SEED.read_text(encoding="utf-8"), execution_options={"no_parameters": True})
    finally:
        engine.dispose()
    # The later migrations run over the rows: the ORM selects every current model column.
    result = upgrade_database(url, "head")
    if result.returncode:
        raise RuntimeError(f"stats parity upgrade failed:\n{result.stdout}\n{result.stderr}")
    ids = {key: BASE + offset for offset, keys in _SEEDED.items() for key in keys.split()}
    return ids | {"role_dimension": 1, "role_tank": 1, "role_damage": 2, "role_support": 3}


@pytest.fixture(scope="module")
def stats_parity_template() -> tuple[str, dict[str, int]]:
    """The populated native template (persistent, read-only) shared by a service's parity cases."""
    return cached_template("parity", _build_parity_template)


@pytest.fixture
def stats_parity_database(stats_parity_template: tuple[str, dict[str, int]]) -> Iterator[tuple[str, dict[str, int]]]:
    template, ids = stats_parity_template
    with cloned_database(template) as url:
        yield url, ids.copy()


def seed_native_sentinel(conn: Connection, ids: dict[str, int]) -> None:
    """Foreign-discipline data, which a case adds itself: the template holds only Overwatch."""
    from shared.disciplines import discipline
    from shared.testing.facts import put_facts

    dimension = discipline("lol").rated_dimension
    dimension_id = conn.scalar(
        sa.text(
            "INSERT INTO catalog.role_dimension(discipline,code,name,selection_mode,rated) "
            "VALUES ('lol',:code,:name,:selection_mode,true) "
            "ON CONFLICT (discipline,code) DO UPDATE SET rated=true RETURNING id"
        ),
        {"code": dimension.code, "name": dimension.name, "selection_mode": dimension.selection_mode},
    )
    role = dimension.roles[0]
    conn.execute(
        sa.text(
            "INSERT INTO catalog.role(dimension_id,code,name) VALUES (:dimension,:code,:name) "
            "ON CONFLICT (dimension_id,code) WHERE workspace_id IS NULL DO NOTHING"
        ),
        {"dimension": dimension_id, "code": role.code, "name": role.name},
    )
    for kind in ("tournament", "encounter", "game", "match", "map", "role"):
        ids[f"{kind}_lol"] = BASE + 90
    ids.update(
        hero_lol=BASE + 91,
        team_lol_home=BASE + 90,
        team_lol_away=BASE + 91,
        encounter_team_lol_home=BASE + 90,
        encounter_team_lol_away=BASE + 91,
    )
    parent = conn.execute(
        sa.text(
            "SELECT r.id,r.dimension_id FROM catalog.role r JOIN catalog.role_dimension d ON d.id=r.dimension_id "
            "WHERE d.discipline='lol' AND d.rated AND r.workspace_id IS NULL AND r.parent_role_id IS NULL "
            "ORDER BY r.id LIMIT 1"
        )
    ).one()
    _insert(
        conn,
        "catalog.role",
        id=ids["role_lol"],
        dimension_id=parent.dimension_id,
        workspace_id=ids["workspace"],
        parent_role_id=parent.id,
        code="damage",
        name="P4 LoL damage",
        **_DATES,
    )
    for kind, key in (("map", "map_lol"), ("character", "hero_lol")):
        _insert(
            conn,
            "catalog.entity",
            id=ids[key],
            discipline="lol",
            kind=kind,
            slug=f"p4-lol-{kind}",
            name=f"P4 LoL {kind}",
            **_DATES,
        )
    for code in ("hero_damage_dealt", "hero_time_played", "score"):
        ids[f"stat_lol_{code}"] = conn.scalar(
            sa.text(
                "INSERT INTO stats.stat_def(discipline,code,name,value_format,aggregation) "
                "VALUES ('lol',:code,:code,'decimal','sum') RETURNING id"
            ),
            {"code": code},
        )
    ids["event_type_lol_kill"] = conn.scalar(
        sa.text("INSERT INTO stats.event_type(discipline,code,name) VALUES ('lol','kill','Kill') RETURNING id")
    )
    _insert(
        conn,
        "tournament.tournament",
        id=ids["tournament_lol"],
        workspace_id=ids["workspace"],
        discipline="lol",
        name="P4 LoL sentinel",
        slug="p4-lol-sentinel",
        status="completed",
        is_finished=True,
        start_date=STAMP,
        end_date=STAMP + timedelta(days=1),
        **_DATES,
    )
    _insert(
        conn,
        "encounter.scoring_rule",
        id=BASE + 90,
        workspace_id=ids["workspace"],
        preset="wins",
        game_formula="win",
        end_formula="games >= best_of or max_wins * 2 > best_of",
        **_DATES,
    )
    _insert(
        conn,
        "encounter.encounter",
        id=ids["encounter_lol"],
        workspace_id=ids["workspace"],
        discipline="lol",
        tournament_id=ids["tournament_lol"],
        scoring_rule_id=BASE + 90,
        name="P4 LoL sentinel",
        slot_count=2,
        status="COMPLETED",
        result_status="confirmed",
        result_source="admin",
        confirmed_at=STAMP,
        **_DATES,
    )
    _insert(
        conn,
        "encounter.game",
        id=ids["game_lol"],
        encounter_id=ids["encounter_lol"],
        position=1,
        map_id=ids["map_lol"],
        state="confirmed",
        result_source="admin",
        confirmed_at=STAMP,
        **_DATES,
    )
    for slot, side in ((1, "home"), (2, "away")):
        team, seat = ids[f"team_lol_{side}"], ids[f"encounter_team_lol_{side}"]
        _insert(
            conn,
            "tournament.team",
            id=team,
            tournament_id=ids["tournament_lol"],
            name=f"P4 LoL {side}",
            balancer_name=f"p4-lol-{side}",
            **_DATES,
        )
        _insert(
            conn,
            "encounter.team",
            id=seat,
            encounter_id=ids["encounter_lol"],
            tournament_id=ids["tournament_lol"],
            team_id=team,
            slot=slot,
            name=f"P4 LoL {side}",
            **_DATES,
        )
        _insert(
            conn,
            "encounter.game_team",
            game_id=ids["game_lol"],
            encounter_id=ids["encounter_lol"],
            encounter_team_id=seat,
            score=slot,
        )
    _insert(
        conn,
        "stats.match",
        id=ids["match_lol"],
        workspace_id=ids["workspace"],
        discipline="lol",
        encounter_id=ids["encounter_lol"],
        source_map_index=1,
        encounter_game_id=ids["game_lol"],
        map_entity_id=ids["map_lol"],
        duration_s=600.0,
        **_DATES,
    )
    for slot, side, member in ((1, "home", "member"), (2, "away", "member_away")):
        seat = ids[f"encounter_team_lol_{side}"]
        _insert(
            conn,
            "stats.match_team",
            match_id=ids["match_lol"],
            encounter_id=ids["encounter_lol"],
            encounter_team_id=seat,
            source_position=slot,
        )
        _insert(
            conn,
            "stats.match_player",
            match_id=ids["match_lol"],
            encounter_team_id=seat,
            workspace_member_id=ids[member],
            handle_snapshot=f"P4{side}#EUW",
            observed_role_id=ids["role_lol"],
        )
    facts = [
        {
            "match_id": ids["match_lol"],
            "encounter_team_id": ids[f"encounter_team_lol_{side}"],
            "stat_id": ids["stat_lol_score"],
            "value": float(slot),
        }
        for slot, side in ((1, "home"), (2, "away"))
    ]
    facts += [
        {
            "match_id": ids["match_lol"],
            "encounter_team_id": ids["encounter_team_lol_home"],
            "workspace_member_id": ids["member"],
            "entity_id": entity,
            "stat_id": ids[f"stat_lol_{code}"],
            "value": value,
        }
        for entity in (None, ids["hero_lol"])
        for code, value in (("hero_damage_dealt", 1_000_000.0), ("hero_time_played", 600.0))
    ]
    put_facts(conn, facts)
    _insert(
        conn,
        "stats.event",
        match_id=ids["match_lol"],
        segment=0,
        t=10.0,
        type_id=ids["event_type_lol_kill"],
        actor_member_id=ids["member"],
        actor_team_id=ids["encounter_team_lol_home"],
        target_member_id=ids["member_away"],
        target_team_id=ids["encounter_team_lol_away"],
        entity_id=ids["hero_lol"],
    )
    ids["baseline_lol"] = conn.scalar(
        sa.text(
            "INSERT INTO stats.stat_baseline(formula_version,role_id,rank_bucket,stat_id,mean,std,computed_at) "
            "VALUES ('p4-frozen-formula',:role,-1,:stat,1000000,25,:computed_at) RETURNING id"
        ),
        {"role": ids["role_lol"], "stat": ids["stat_lol_hero_damage_dealt"], "computed_at": STAMP},
    )
    conn.execute(sa.text("SET CONSTRAINTS ALL IMMEDIATE"))
    conn.execute(sa.text("SET CONSTRAINTS ALL DEFERRED"))
