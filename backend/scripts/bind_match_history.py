"""Give the historical Overwatch logs their place in the series they were played in.

``stats01`` moved every old log over as an observation of its encounter with no ``encounter.game``: the series had no
per-map results then, so nothing said which position a log was. The evidence is still there -- the game client names a
log by the moment the map started, and the series' official score says how many maps each team won -- so the position
and the result of most of them can be proven:

* a series whose logs give exactly its official score is bound map by map, in the order the maps started;
* a map whose log cannot name its winner (Push and Clash always write 0:0) or was never uploaded gets its result by
  exclusion, when only one team can have won it. Either the whole series is bound or none of it: a team's maps are
  counted from the confirmed games as soon as there is one (``encounter_seats.Seat``), so half a series would lower
  its record;
* two meetings of the same teams whose logs all landed on one encounter are split where the evening ends, when exactly
  one split fits both official scores.

Everything else is reported and left alone. Official series results, standings and brackets are never written.

``--decided`` adds what the organizer settled by hand on 2026-12-23 (``DECIDED``, ``COPIES``): which logs belong to a
series the rule cannot read, and which are second uploads to delete. The ids are production's, so it is off by default.

Run from the release, with nobody importing logs::

    docker compose -f docker-compose.production.yml run --rm --no-deps -T stats-svc \\
        sh -c "cd /app && python -m scripts.bind_match_history plan" > plan.txt
    ... python -m scripts.bind_match_history apply [--decided]
    ... python -m scripts.bind_match_history rollback --run <id printed by apply>

``apply`` is one transaction and keeps the previous rows in ``audit_log`` (``match_history.bind``); ``rollback`` puts
them back and refuses when something changed them since. Both are safe to run again.
"""

from __future__ import annotations

import argparse
import asyncio
import itertools
import json
import re
import uuid
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import sqlalchemy as sa
from pydantic import RedisDsn
from pydantic_settings import SettingsConfigDict
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from shared.core.config import BaseServiceSettings
from shared.core.db import create_database_from_settings
from shared.domain.objectiveless_maps import OBJECTIVELESS_GAMEMODES
from shared.services.cache_generations import configure_generations
from shared.services.realtime import Resource, resource_generation
from shared.services.user_cache import RECORDS_GENERATIONS, invalidate_after_commit

ACTION = "match_history.bind"
#: encounter id -> the logs of its maps, where the organizer read the evidence. Positions entered by hand that say
#: otherwise are rewritten; a log of these series that is not named here was played in a meeting the site does not have.
DECIDED: Mapping[int, tuple[int, ...]] = {
    # The other meeting of the pair.
    1552: (568, 557, 570),
    1628: (688, 689),
    1676: (682, 683),
    5247: (6579,),
    5259: (6609, 6612),
    5268: (6571, 6628),
    5653: (6884, 6906),
    5660: (6897, 6896, 6895),
    5892: (7105, 7106),
    5937: (7166, 7168, 7170),
    5939: (7163, 7164),
    5945: (7167, 7169, 7171),
    5946: (7176, 7177, 7178),
    6297: (7559, 7560),
    6345: (7515,),
    # Another map was entered than the one played, or a position was opened and never reported.
    5944: (7173, 7174, 7175),
    6139: (7284, 7297),
    6140: (7279, 7290),
    6285: (7512, 7483),
    6296: (7495, 7496),
    6299: (7491, 7490),
    6402: (7534, 7554, 7553),
    # Its second upload is in ``COPIES``.
    2959: (2548, 2562),
    # The rest of its logs is of a later meeting that was never entered.
    5224: (6595, 6599),
    6149: (7363, 7364),
    6162: (7346, 7347),
    6171: (7395, 7396),
    6241: (7445, 7446),
    6248: (7440, 7439),
}
#: Logs uploaded a second time, to a series they were not played in.
COPIES = frozenset({4520, 4521, 5911, 5912})
#: One evening's maps follow each other within the hour; two meetings of a pair are a day apart.
SAME_EVENING = timedelta(hours=3)
_CLOCK = re.compile(r"Log-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})")

_env_dir = Path(__file__).resolve().parent.parent / "env"


class _ScriptSettings(BaseServiceSettings):
    model_config = SettingsConfigDict(
        env_file=(str(_env_dir / "common.env"), ".env", ".env.prod"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    redis_url: RedisDsn


# -- the rule ----------------------------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Log:
    match_id: int
    map_id: int
    mode_id: int | None
    #: The log never names the winner: Push and Clash end 0:0 whoever won.
    blind: bool
    filename: str
    #: tournament team id -> what the log counted
    scores: Mapping[int, int]
    #: Uploaded a second time, to another meeting of the pair (``load``).
    copied: bool = False
    #: The ``encounter.game`` it is bound to.
    game_id: int | None = None

    @property
    def started(self) -> datetime | None:
        """The host PC's wall clock at the map's start. Its UTC offset is unknown: good for order and gaps only."""
        found = _CLOCK.search(self.filename)
        return datetime(*(int(part) for part in found.groups()), tzinfo=UTC) if found else None

    @property
    def winner(self) -> int | None:
        (one, first), (two, second) = self.scores.items()
        return one if first > second else two if second > first else None


@dataclass(frozen=True, slots=True)
class Series:
    encounter_id: int
    #: (tournament, the pair of teams): two series with one key are two meetings.
    pair: tuple[int, frozenset[int]]
    #: Where the meeting stands in the tournament (``meeting_order``).
    order: tuple[int, bool, int]
    #: tournament team id -> official maps won
    score: Mapping[int, int]
    logs: tuple[Log, ...] = ()
    #: Why this encounter is not ours to number, nor a place to move logs to.
    blocked: str | None = None
    #: The logs that have their position already.
    numbered: tuple[Log, ...] = ()


@dataclass(frozen=True, slots=True)
class Position:
    #: ``None``: a map that was played and has no log.
    log: Log | None
    scores: Mapping[int, int]


@dataclass(frozen=True, slots=True)
class Verdict:
    kind: str  # bound | open | conflict
    positions: tuple[Position, ...] = ()


OPEN, CONFLICT = Verdict("open"), Verdict("conflict")


def meeting_order(stage_order: int, round_number: int) -> tuple[int, bool, int]:
    """Sorts one pair's meetings by when they were played.

    Lower-bracket rounds are negative and count away from zero. A pair gets there only after an upper-bracket meeting,
    and one of them leaves the tournament there, so the lower-bracket meeting is always the later one.
    """
    return stage_order, round_number < 0, abs(round_number)


def play_order(logs: Iterable[Log]) -> list[Log]:
    """By start time; a renamed file has none, then by the numbers in the names and the upload order."""
    logs = list(logs)
    if all(log.started for log in logs):
        return sorted(logs, key=lambda log: (log.started, log.match_id))
    return sorted(logs, key=lambda log: (tuple(int(n) for n in re.findall(r"\d+", log.filename)), log.match_id))


def settle(score: Mapping[int, int], logs: Sequence[Log]) -> Verdict:
    """The series' positions, when its official ``score`` leaves one way to read the logs."""
    left = dict(score)
    blind = 0
    for log in logs:
        if log.winner is not None:
            left[log.winner] -= 1
        elif log.blind:
            blind += 1
    unlogged = sum(left.values()) - blind
    if min(left.values()) < 0 or unlogged < 0:
        return CONFLICT
    if all(left.values()):  # both teams are still owed a win: whose map was which is anybody's guess
        return OPEN
    positions = []
    for log in play_order(logs):
        scores = log.scores
        if log.winner is None and log.blind:
            winner = max(left, key=lambda team: left[team])
            left[winner] -= 1
            scores = {team: int(team == winner) for team in score}
        positions.append(Position(log, scores))
    for winner in sorted(left):
        positions += [Position(None, {team: int(team == winner) for team in score})] * left[winner]
    return Verdict("bound", tuple(positions))


def split(series: Series, meetings: Sequence[Series]) -> list[dict[int, tuple[Log, ...]]]:
    """Every way to deal ``series.logs`` out to the pair's ``meetings``, in play order and within the scores.

    Best is a deal that gives each meeting one evening and explains every one of its maps. Without one, a deal that
    does only the first half and a deal that does only the second are equally likely, so both are returned.
    """
    logs = play_order(series.logs)
    if not all(log.started for log in logs):
        return []
    found: dict[tuple[bool, bool], list[dict[int, tuple[Log, ...]]]] = defaultdict(list)
    for parts in range(1, min(len(meetings), len(logs)) + 1):
        for cuts in itertools.combinations(range(1, len(logs)), parts - 1):
            edges = (0, *cuts, len(logs))
            chunks = [tuple(logs[a:b]) for a, b in itertools.pairwise(edges)]
            evenings = {i for i in range(1, len(logs)) if logs[i].started - logs[i - 1].started > SAME_EVENING}
            for order in itertools.permutations(meetings, parts):
                if [m.order for m in order] != sorted(m.order for m in order):
                    continue
                if any(settle(m.score, chunk) is CONFLICT for m, chunk in zip(order, chunks, strict=True)):
                    continue
                whole = all(
                    sum(m.score.values()) == sum(log.winner is not None or log.blind for log in chunk)
                    for m, chunk in zip(order, chunks, strict=True)
                )
                found[whole, evenings == set(cuts)].append(
                    {m.encounter_id: chunk for m, chunk in zip(order, chunks, strict=True)}
                )
    return found[True, True] or found[True, False] + found[False, True] or found[False, False]


@dataclass(frozen=True, slots=True)
class Plan:
    #: encounter id -> its positions
    bound: dict[int, tuple[Position, ...]]
    #: match id -> the encounter it was really played in
    moves: dict[int, int]
    #: encounter id -> (reason, the logs left where they are)
    left: dict[int, tuple[str, tuple[Log, ...]]]
    #: match id -> the encounter it is deleted from
    dropped: dict[int, int] = field(default_factory=dict)
    #: encounters whose entered positions may be rewritten
    decided: set[int] = field(default_factory=set)


def _one_evening(logs: Sequence[Log]) -> bool:
    """Whether nothing in the clocks says the logs are of two meetings."""
    logs = play_order(logs)
    return not all(log.started for log in logs) or all(
        b.started - a.started <= SAME_EVENING for a, b in itertools.pairwise(logs)
    )


def make_plan(all_series: Sequence[Series]) -> Plan:
    meetings: dict[tuple[int, frozenset[int]], list[Series]] = defaultdict(list)
    for series in all_series:
        meetings[series.pair].append(series)
    plan = Plan({}, {}, {})
    dealt: dict[int, tuple[Log, ...]] = {}
    deals: dict[int, dict[int, tuple[Log, ...]]] = {}
    for series in all_series:
        if not series.logs:
            continue
        if series.blocked:
            plan.left[series.encounter_id] = (series.blocked, series.logs)
            continue
        if any(log.copied for log in series.logs):
            plan.left[series.encounter_id] = ("copied_log", series.logs)
            continue
        free = [m for m in meetings[series.pair] if m is series or not (m.logs or m.blocked)]
        if settle(series.score, series.logs) is not CONFLICT and (len(free) == 1 or _one_evening(series.logs)):
            dealt[series.encounter_id] = series.logs
            continue
        ways = split(series, free)
        if len(ways) == 1:
            deals[series.encounter_id] = ways[0]
        else:
            plan.left[series.encounter_id] = ("several_splits" if ways else "score_contradicts_logs", series.logs)
    logs_of = {series.encounter_id: series.logs for series in all_series}
    # Two series may each have one way out, and it is the same free meeting: then neither has it.
    claims = Counter(target for deal in deals.values() for target in deal)
    for source, deal in deals.items():
        if any(claims[target] > 1 for target in deal):
            plan.left[source] = ("several_splits", logs_of[source])
            continue
        dealt.update(deal)
        plan.moves.update({log.match_id: target for target, chunk in deal.items() if target != source for log in chunk})
    scores = {series.encounter_id: series.score for series in all_series}
    for encounter_id, logs in dealt.items():
        verdict = settle(scores[encounter_id], logs)
        if verdict is OPEN:
            plan.left[encounter_id] = ("winner_unknown", logs)
        else:
            plan.bound[encounter_id] = verdict.positions
    return plan


def make_decided_plan(
    all_series: Sequence[Series], decided: Mapping[int, tuple[int, ...]], copies: Iterable[int]
) -> Plan:
    """``make_plan`` with the organizer's decisions; refuses a decision that the logs or the score contradict."""
    by_id = {series.encounter_id: series for series in all_series}
    home = {log.match_id: (log, series) for series in all_series for log in (*series.logs, *series.numbered)}
    named = {match_id for match_ids in decided.values() for match_id in match_ids}
    if missing := sorted(named - set(home)) or sorted(set(decided) - set(by_id)):
        raise SystemExit(f"decided logs or series are not here: {missing}")
    # A copy that is gone was deleted by an earlier run.
    dropped = {match_id: home[match_id] for match_id in copies if match_id in home}
    if wrong := sorted(match_id for match_id, (log, _) in dropped.items() if not log.copied or log.game_id):
        raise SystemExit(f"not a second upload: {wrong}")
    taken = {*decided, *(home[match_id][1].encounter_id for match_id in {*named, *dropped})}
    plan = make_plan([series for series in all_series if series.encounter_id not in taken])
    plan.dropped.update({match_id: series.encounter_id for match_id, (_, series) in dropped.items()})
    for encounter_id, match_ids in decided.items():
        series, logs = by_id[encounter_id], [home[match_id][0] for match_id in match_ids]
        verdict = settle(series.score, logs)
        if any(home[match_id][1].pair != series.pair for match_id in match_ids) or verdict.kind != "bound":
            raise SystemExit(f"the decision about encounter {encounter_id} does not fit its teams or its score")
        if all(home[match_id][1] is series and home[match_id][0].game_id for match_id in match_ids):
            continue  # an earlier run
        plan.decided.add(encounter_id)
        plan.bound[encounter_id] = verdict.positions
        plan.moves.update(
            {match_id: encounter_id for match_id in match_ids if home[match_id][1].encounter_id != encounter_id}
        )
    for encounter_id in sorted(taken):
        if loose := tuple(log for log in by_id[encounter_id].logs if log.match_id not in {*named, *dropped}):
            plan.left[encounter_id] = ("decided_to_leave", loose)
    return plan


# -- the database ------------------------------------------------------------------------------------------------------

_SERIES = """
WITH scope AS (
    SELECT DISTINCT e.tournament_id FROM stats.match m JOIN encounter.encounter e ON e.id = m.encounter_id
    WHERE m.discipline = 'overwatch' AND e.tournament_id IS NOT NULL
      AND (m.encounter_game_id IS NULL OR e.id = ANY(:decided))  -- a second run finds its decisions carried out
)
SELECT e.id, e.tournament_id, coalesce(st."order", 0) AS stage_order, coalesce(be.round, 0) AS round,
       array_agg(t.team_id ORDER BY t.slot) AS teams, array_agg(t.score::int ORDER BY t.slot) AS scores,
       -- A planned position with nothing but a replay code is ours to fill; anything else was entered by somebody.
       EXISTS (SELECT 1 FROM encounter.game g WHERE g.encounter_id = e.id AND g.state <> 'cancelled'
                AND (g.map_id IS NOT NULL OR g.state <> 'planned'
                     OR EXISTS (SELECT 1 FROM encounter.game_claim c WHERE c.game_id = g.id)
                     OR EXISTS (SELECT 1 FROM encounter.game_team gt WHERE gt.game_id = g.id
                                AND num_nonnulls(gt.score, gt.placement, gt.starting_side) > 0)))
       OR EXISTS (SELECT 1 FROM stats.match m WHERE m.encounter_id = e.id AND m.encounter_game_id IS NOT NULL)
         AS occupied,
       (SELECT count(*) FROM stats.match m WHERE m.encounter_id = e.id AND m.encounter_game_id IS NULL) AS loose
FROM encounter.encounter e
JOIN scope ON scope.tournament_id = e.tournament_id
JOIN encounter.scoring_rule r ON r.id = e.scoring_rule_id AND r.preset = 'wins'
JOIN encounter.team t ON t.encounter_id = e.id AND t.active AND t.team_id IS NOT NULL
LEFT JOIN tournament.bracket_encounter be ON be.encounter_id = e.id
LEFT JOIN tournament.stage st ON st.id = be.stage_id
WHERE e.discipline = 'overwatch' AND e.slot_count = 2 AND e.status = 'COMPLETED' AND e.result_status = 'confirmed'
GROUP BY e.id, st."order", be.round
HAVING count(*) = 2
ORDER BY e.id
"""

#: The bound logs too: a copy of one is still a copy.
_LOGS = """
SELECT m.id, m.encounter_id, e.tournament_id, m.encounter_game_id AS game_id,
       m.map_entity_id, m.mode_entity_id, coalesce(mode.slug, '') AS mode,
       coalesce(j.filename, '') AS filename, array_agg(t.team_id) AS teams, array_agg(mt.values[d.slot]) AS scores
FROM stats.match m
JOIN encounter.encounter e ON e.id = m.encounter_id
JOIN stats.match_team mt ON mt.match_id = m.id
JOIN encounter.team t ON t.id = mt.encounter_team_id AND t.active AND t.team_id IS NOT NULL
JOIN stats.stat_def d ON d.discipline = 'overwatch' AND d.code = 'score'
LEFT JOIN stats.ingest_job j ON j.id = m.ingest_job_id
LEFT JOIN catalog.entity mode ON mode.id = m.mode_entity_id
WHERE m.discipline = 'overwatch'
GROUP BY m.id, e.tournament_id, mode.slug, j.filename
HAVING count(*) = 2 AND bool_and(mt.values[d.slot] IS NOT NULL)
ORDER BY m.id
"""


async def load(conn: AsyncConnection) -> list[Series]:
    logs: dict[int, list[Log]] = defaultdict(list)
    numbered: dict[int, list[Log]] = defaultdict(list)
    # A pair cannot start one map twice at the same second. Two lobbies of a tournament can, hence the teams.
    first: dict[tuple[int, frozenset[int], int, datetime], int] = {}
    for row in await conn.execute(sa.text(_LOGS)):
        log = Log(
            match_id=row.id,
            map_id=row.map_entity_id,
            mode_id=row.mode_entity_id,
            blind=row.mode in OBJECTIVELESS_GAMEMODES,
            filename=row.filename,
            scores={team: int(score) for team, score in zip(row.teams, row.scores, strict=True)},
            game_id=row.game_id,
        )
        if log.started is not None:
            start = (row.tournament_id, frozenset(row.teams), log.map_id, log.started)
            if first.setdefault(start, row.encounter_id) != row.encounter_id:
                log = replace(log, copied=True)
        (numbered if row.game_id else logs)[row.encounter_id].append(log)
    series = []
    for row in await conn.execute(sa.text(_SERIES).bindparams(decided=list(DECIDED))):
        own = tuple(log for log in logs.pop(row.id, ()) if set(log.scores) == set(row.teams))
        # A log without a score, or of teams that no longer hold the seats, still belongs to the series.
        blocked = "maps_already_entered" if row.occupied else "unreadable_log" if len(own) != row.loose else None
        series.append(
            Series(
                encounter_id=row.id,
                pair=(row.tournament_id, frozenset(row.teams)),
                order=meeting_order(row.stage_order, row.round),
                score=dict(zip(row.teams, row.scores, strict=True)),
                logs=own,
                blocked=blocked,
                numbered=tuple(numbered.pop(row.id, ())),
            )
        )
    return series


#: Where a match names its teams; a moved match names the same teams' seats in the other encounter.
_SEAT_COLUMNS = (
    ("stats.match_team", "encounter_team_id"),
    ("stats.match_player", "encounter_team_id"),
    ("stats.match_line", "encounter_team_id"),
    ("stats.round_line", "encounter_team_id"),
    ("stats.event", "actor_team_id"),
    ("stats.event", "target_team_id"),
)


#: What a deleted match owns, parents first. ``stats.fact`` is not kept: it is the frozen way back of ``statline01``.
_OWNED = (
    ("stats.match", "id"),
    ("stats.match_team", "match_id"),
    ("stats.match_player", "match_id"),
    ("stats.segment", "match_id"),
    ("stats.match_line", "match_id"),
    ("stats.round_line", "match_id"),
    ("stats.event", "match_id"),
    ("achievements.evaluation_result", "match_id"),
    ("achievements.override", "match_id"),
)


async def _drop(conn: AsyncConnection, match_ids: Sequence[int]) -> dict[str, list[dict[str, Any]]]:
    """Delete the matches with everything observed in them and return the rows. Their uploads and files stay."""
    rows = {}
    for table, key in _OWNED:
        rows[table] = [
            row["data"]
            for row in await _rows(
                conn,
                # ``stats.event`` has a column ``t``: under that alias this would keep one number instead of the row.
                f"SELECT to_jsonb(whole_row) AS data FROM {table} whole_row WHERE {key} = ANY(:ids)",  # noqa: S608
                ids=list(match_ids),
            )
        ]
    await conn.execute(sa.text("DELETE FROM stats.match WHERE id = ANY(:ids)"), {"ids": list(match_ids)})
    return rows


async def _thaw(conn: AsyncConnection) -> bool:
    """Let the moved and deleted matches change in ``stats.fact`` too, while that table is there.

    ``statline01`` keeps it frozen as the way back from the packed statistics, and its rows still name the seats.
    """
    if await conn.scalar(sa.text("SELECT to_regclass('stats.fact')")) is None:
        return False
    await conn.execute(sa.text("ALTER TABLE stats.fact DISABLE TRIGGER fact_frozen"))
    return True


async def _settle_constraints(conn: AsyncConnection, *, thawed: bool) -> None:
    """Check every deferred key now; only then may ``stats.fact`` be altered again."""
    await conn.execute(sa.text("SET CONSTRAINTS ALL IMMEDIATE"))
    if thawed:
        await conn.execute(sa.text("ALTER TABLE stats.fact ENABLE TRIGGER fact_frozen"))


async def _reseat(
    conn: AsyncConnection, match_id: int, encounter_id: int, seats: Mapping[int, int], *, thawed: bool
) -> None:
    """Point one match and everything observed in it at ``encounter_id`` (every foreign key here is deferred)."""
    (old_a, new_a), (old_b, new_b) = seats.items()
    params = {"match": match_id, "old_a": old_a, "new_a": new_a, "old_b": old_b, "new_b": new_b}
    for table, column in (*_SEAT_COLUMNS, *([("stats.fact", "encounter_team_id")] if thawed else [])):
        await conn.execute(
            sa.text(
                f"UPDATE {table} SET {column} = CASE {column} WHEN :old_a THEN CAST(:new_a AS bigint) "  # noqa: S608
                f"ELSE CAST(:new_b AS bigint) END WHERE match_id = :match AND {column} IN (:old_a, :old_b)"
            ),
            params,
        )
    for table, key in (("stats.match_team", "match_id"), ("stats.match", "id")):
        await conn.execute(
            sa.text(f"UPDATE {table} SET encounter_id = :encounter WHERE {key} = :match"),  # noqa: S608
            {"encounter": encounter_id, "match": match_id},
        )


async def _rows(conn: AsyncConnection, query: str, **params: Any) -> list[dict[str, Any]]:
    return [dict(row) for row in (await conn.execute(sa.text(query), params)).mappings()]


async def _lock(conn: AsyncConnection) -> None:
    await conn.execute(sa.text("SET LOCAL lock_timeout = '10s'"))
    # The deferred keys of everything written are checked in one statement at the end.
    await conn.execute(sa.text("SET LOCAL statement_timeout = '10min'"))
    await conn.execute(sa.text("SET LOCAL timezone = 'UTC'"))  # timestamps in ``_STATE`` read the same every time
    # The encounter first, as every writer of a result does: a reopened series must not gain confirmed maps.
    await conn.execute(
        sa.text(
            "LOCK TABLE encounter.encounter, encounter.team, encounter.game, encounter.game_team, encounter.game_claim, "
            "stats.ingest_job, stats.match, stats.match_team IN SHARE ROW EXCLUSIVE MODE"
        )
    )


#: Everything a rollback would overwrite or delete, per encounter. Named columns: a later release may add its own.
_STATE = """
SELECT e.id, md5(concat_ws('|',
    (SELECT string_agg(jsonb_build_array(g.id, g.position, g.map_id, g.mode_id, g.state, g.result_source,
                                         g.result_version, g.confirmed_at)::text, ',' ORDER BY g.id)
     FROM encounter.game g WHERE g.encounter_id = e.id),
    (SELECT string_agg(jsonb_build_array(gt.game_id, gt.encounter_team_id, gt.score, gt.placement, gt.starting_side,
                                         gt.replay_code, gt.column_values)::text, ',' ORDER BY gt.game_id, gt.encounter_team_id)
     FROM encounter.game_team gt WHERE gt.encounter_id = e.id),
    (SELECT string_agg(c.id::text, ',' ORDER BY c.id)
     FROM encounter.game_claim c JOIN encounter.game g ON g.id = c.game_id WHERE g.encounter_id = e.id),
    -- Logs an administrator attached to one of the games: deleting the game would silently detach them.
    (SELECT string_agg(j.id::text, ',' ORDER BY j.id)
     FROM stats.ingest_job j JOIN encounter.game g ON g.id = j.hint_encounter_game_id WHERE g.encounter_id = e.id),
    (SELECT string_agg(jsonb_build_array(m.id, m.encounter_game_id, m.ingest_job_id, m.revision)::text, ',' ORDER BY m.id)
     FROM stats.match m WHERE m.encounter_id = e.id),
    (SELECT string_agg(jsonb_build_array(mt.match_id, mt.encounter_team_id, mt.values[d.slot])::text, ','
                       ORDER BY mt.match_id, mt.encounter_team_id)
     FROM stats.match_team mt JOIN stats.stat_def d ON d.discipline = 'overwatch' AND d.code = 'score'
     WHERE mt.encounter_id = e.id)
)) AS state
FROM encounter.encounter e WHERE e.id = ANY(:ids)
"""


async def _states(conn: AsyncConnection, encounter_ids: Sequence[int]) -> dict[int, str]:
    return {row["id"]: row["state"] for row in await _rows(conn, _STATE, ids=list(encounter_ids))}


async def bind(conn: AsyncConnection, series: Sequence[Series], plan: Plan) -> str:
    """Write ``plan`` in the caller's transaction and return the run id ``rollback`` takes."""
    run = uuid.uuid4().hex
    touched = sorted({*plan.bound, *plan.moves.values(), *plan.dropped.values()})
    owner = {
        row["id"]: row
        for row in await _rows(
            conn, "SELECT id, workspace_id, confirmed_at FROM encounter.encounter WHERE id = ANY(:ids)", ids=touched
        )
    }
    seat_rows = await _rows(
        conn,
        "SELECT encounter_id, team_id, id FROM encounter.team WHERE active AND encounter_id = ANY(:ids)",
        ids=[item.encounter_id for item in series],
    )
    seats: dict[int, dict[int, int]] = defaultdict(dict)
    for row in seat_rows:
        seats[row["encounter_id"]][row["team_id"]] = row["id"]
    planned = {
        (row["encounter_id"], row["position"]): row
        for row in await _rows(
            conn,
            """SELECT g.encounter_id, g.id, g.position, to_jsonb(g) AS game,
                  (SELECT coalesce(jsonb_agg(to_jsonb(gt) ORDER BY gt.encounter_team_id), '[]') FROM encounter.game_team gt
                   WHERE gt.game_id = g.id) AS lines
           FROM encounter.game g WHERE g.encounter_id = ANY(:ids)
             AND (g.state = 'planned' OR (g.state <> 'cancelled' AND g.encounter_id = ANY(:decided)))""",
            ids=touched,
            decided=list(plan.decided),
        )
    }
    score_slot = await conn.scalar(
        sa.text("SELECT slot FROM stats.stat_def WHERE discipline = 'overwatch' AND code = 'score'")
    )
    source = {log.match_id: item.encounter_id for item in series for log in (*item.logs, *item.numbered)}
    logs = {encounter_id: [p.log for p in positions if p.log] for encounter_id, positions in plan.bound.items()}
    for match_id, encounter_id in plan.moves.items():
        if encounter_id not in plan.bound:
            logs.setdefault(encounter_id, []).append(
                next(log for item in series for log in item.logs if log.match_id == match_id)
            )

    thawed = bool(plan.moves or plan.dropped) and await _thaw(conn)
    entries: list[dict[str, Any]] = []
    for encounter_id in touched:
        before: dict[str, Any] = {"games": [], "game_teams": [], "scores": []}
        after: dict[str, Any] = {"run": run, "games": [], "matches": []}
        reseated: dict[int, dict[int, int]] = {}
        if copies := [match_id for match_id, source_id in plan.dropped.items() if source_id == encounter_id]:
            before["dropped"] = await _drop(conn, copies)
        for log in logs.get(encounter_id, ()):
            if source[log.match_id] != encounter_id:
                old, new = seats[source[log.match_id]], seats[encounter_id]
                reseated[log.match_id] = {old[team]: new[team] for team in old}
                await _reseat(conn, log.match_id, encounter_id, reseated[log.match_id], thawed=thawed)
        game_of: dict[int, int] = {}
        for number, position in enumerate(plan.bound.get(encounter_id, ()), start=1):
            log = position.log
            values = {
                "encounter": encounter_id,
                "position": number,
                "map": log.map_id if log else None,
                "mode": log.mode_id if log else None,
                # A map nobody logged was decided by the organizer's score alone.
                "source": "admin_log" if log else "admin",
                "confirmed": owner[encounter_id]["confirmed_at"],
            }
            if reuse := planned.get((encounter_id, number)):
                game_id = reuse["id"]
                if log and _is_right(reuse, log, position, seats[encounter_id]):
                    continue
                before["games"].append(reuse["game"])
                before["game_teams"] += reuse["lines"]
                await conn.execute(
                    sa.text(
                        """UPDATE encounter.game SET map_id = :map, mode_id = :mode, state = 'confirmed',
                           result_source = CAST(:source AS encounter.encountergameresultsource),
                           result_version = result_version + 1, confirmed_at = :confirmed WHERE id = :id"""
                    ),
                    {k: v for k, v in values.items() if k not in ("encounter", "position")} | {"id": game_id},
                )
            else:
                game_id = await conn.scalar(
                    sa.text(
                        """INSERT INTO encounter.game
                             (encounter_id, position, map_id, mode_id, state, result_source, result_version, confirmed_at)
                           VALUES (:encounter, :position, :map, :mode, 'confirmed',
                             CAST(:source AS encounter.encountergameresultsource), 1, :confirmed) RETURNING id"""
                    ),
                    values,
                )
            after["games"].append(game_id)
            await conn.execute(
                sa.text(
                    """INSERT INTO encounter.game_team (game_id, encounter_id, encounter_team_id, score)
                       VALUES (:game, :encounter, :seat, :score)
                       ON CONFLICT (game_id, encounter_team_id) DO UPDATE SET score = excluded.score"""
                ),
                [
                    {"game": game_id, "encounter": encounter_id, "seat": seats[encounter_id][team], "score": score}
                    for team, score in position.scores.items()
                ],
            )
            if log is None:
                continue
            game_of[log.match_id] = game_id
            await conn.execute(
                sa.text("UPDATE stats.match SET encounter_game_id = :game WHERE id = :match"),
                {"game": game_id, "match": log.match_id},
            )
            if position.scores != log.scores:
                # Push and Clash: the observed 0:0 becomes the result, as ``objectiveless.resolve_encounter_maps`` does.
                for team, score in position.scores.items():
                    seat = seats[encounter_id][team]
                    before["scores"].append([log.match_id, seat, log.scores[team]])
                    await conn.execute(
                        sa.text(
                            "UPDATE stats.match_team SET values[:slot] = :score "
                            "WHERE match_id = :match AND encounter_team_id = :seat"
                        ),
                        {"slot": score_slot, "score": float(score), "match": log.match_id, "seat": seat},
                    )
        before["matches"] = [
            {"id": log.match_id, "encounter_id": source[log.match_id], "encounter_game_id": log.game_id}
            for log in logs.get(encounter_id, ())
        ]
        after["matches"] = [
            {
                "id": log.match_id,
                "encounter_id": encounter_id,
                "encounter_game_id": game_of.get(log.match_id, log.game_id),
                "seats": sorted(reseated.get(log.match_id, {}).items()),
            }
            for log in logs.get(encounter_id, ())
        ]
        entries.append({"encounter": encounter_id, "before": before, "after": after})
    await _settle_constraints(conn, thawed=thawed)
    await _check(
        conn, sorted(plan.bound), loose=[encounter_id for encounter_id in plan.left if encounter_id in plan.bound]
    )
    states = await _states(conn, touched)
    await conn.execute(
        sa.text(
            """INSERT INTO audit_log (workspace_id, source, action, entity_type, entity_id, before_json, after_json)
               VALUES (:workspace, 'system', :action, 'encounter', :encounter,
                       CAST(:before AS jsonb), CAST(:after AS jsonb))"""
        ),
        [
            {
                "workspace": owner[entry["encounter"]]["workspace_id"],
                "action": ACTION,
                "encounter": entry["encounter"],
                "before": json.dumps(entry["before"]),
                "after": json.dumps(entry["after"] | {"state": states[entry["encounter"]]}),
            }
            for entry in entries
        ],
    )
    return run


def _is_right(entered: Mapping[str, Any], log: Log, position: Position, seats: Mapping[int, int]) -> bool:
    """Whether a position entered by hand says already what the log does: then it keeps its author and its version."""
    game = entered["game"]
    scores = {line["encounter_team_id"]: line["score"] for line in entered["lines"]}
    return (
        game["state"] == "confirmed"
        and game["map_id"] == log.map_id
        and log.game_id == game["id"]
        and scores == {seats[team]: score for team, score in position.scores.items()}
    )


#: What must hold for every bound series, whatever the plan said.
_BROKEN = """
WITH won AS (
    SELECT mine.encounter_team_id, count(*) FILTER (WHERE mine.score > other.score) AS maps
    FROM encounter.game g
    JOIN encounter.game_team mine ON mine.game_id = g.id
    JOIN encounter.game_team other ON other.game_id = g.id AND other.encounter_team_id <> mine.encounter_team_id
    WHERE g.encounter_id = ANY(:ids) AND g.state = 'confirmed'
    GROUP BY 1
)
SELECT t.encounter_id, 'maps won differ from the official score' AS problem
FROM encounter.team t LEFT JOIN won ON won.encounter_team_id = t.id
WHERE t.active AND t.encounter_id = ANY(:ids) AND t.score <> coalesce(won.maps, 0)
UNION ALL
SELECT m.encounter_id, 'a log sits on another map or encounter'
FROM stats.match m JOIN encounter.game g ON g.id = m.encounter_game_id
WHERE m.encounter_id = ANY(:ids) AND (g.encounter_id <> m.encounter_id OR g.map_id IS DISTINCT FROM m.map_entity_id)
UNION ALL
SELECT m.encounter_id, 'a log is still loose' FROM stats.match m
WHERE m.encounter_id = ANY(:ids) AND m.encounter_id <> ALL(:loose) AND m.encounter_game_id IS NULL
LIMIT 20
"""


async def _check(conn: AsyncConnection, encounter_ids: Sequence[int], *, loose: Sequence[int]) -> None:
    broken = await _rows(conn, _BROKEN, ids=list(encounter_ids), loose=list(loose))
    if broken:
        raise SystemExit(f"nothing was written, the result does not add up: {broken}")


async def unbind(conn: AsyncConnection, run: str) -> list[int]:
    """Put every row of ``run`` back as it was; refuses when one of them changed since."""
    entries = await _rows(
        conn,
        """SELECT entity_id, before_json, after_json FROM audit_log
           WHERE action = :action AND after_json ->> 'run' = :run ORDER BY id DESC""",
        action=ACTION,
        run=run,
    )
    if not entries:
        raise SystemExit(f"no run {run}")
    states = await _states(conn, [entry["entity_id"] for entry in entries])
    changed = sorted(
        entry["entity_id"] for entry in entries if states.get(entry["entity_id"]) != entry["after_json"]["state"]
    )
    if changed:
        raise SystemExit(f"changed since the run, nothing was rolled back: encounters {changed}")
    score_slot = await conn.scalar(
        sa.text("SELECT slot FROM stats.stat_def WHERE discipline = 'overwatch' AND code = 'score'")
    )
    moved = any(match["seats"] for entry in entries for match in entry["after_json"]["matches"])
    thawed = moved and await _thaw(conn)
    had_game = []
    for entry in entries:
        before, after = entry["before_json"], entry["after_json"]
        for match_id, seat, score in before["scores"]:
            await conn.execute(
                sa.text(
                    "UPDATE stats.match_team SET values[:slot] = :score "
                    "WHERE match_id = :match AND encounter_team_id = :seat"
                ),
                {"slot": score_slot, "score": float(score), "match": match_id, "seat": seat},
            )
        await conn.execute(
            sa.text("UPDATE stats.match SET encounter_game_id = NULL WHERE id = ANY(:ids)"),
            {"ids": [match["id"] for match in after["matches"]]},
        )
        had_game += [match for match in before["matches"] if match["encounter_game_id"]]
        was_in = {match["id"]: match["encounter_id"] for match in before["matches"]}
        for match in after["matches"]:
            if match["seats"]:
                seats = {new: old for old, new in match["seats"]}
                await _reseat(conn, match["id"], was_in[match["id"]], seats, thawed=thawed)
        await conn.execute(
            sa.text("DELETE FROM encounter.game_team WHERE game_id = ANY(:ids)"), {"ids": after["games"]}
        )
        # The position that was there before is updated back: deleting it would cascade to whatever hangs off it.
        await conn.execute(
            sa.text("DELETE FROM encounter.game WHERE id = ANY(:ids) AND id <> ALL(:kept)"),
            {"ids": after["games"], "kept": [game["id"] for game in before["games"]]},
        )
        await conn.execute(
            sa.text(
                """UPDATE encounter.game g SET map_id = old.map_id, mode_id = old.mode_id, state = old.state,
                     result_source = old.result_source, result_version = old.result_version,
                     confirmed_at = old.confirmed_at
                   FROM jsonb_populate_recordset(NULL::encounter.game, CAST(:rows AS jsonb)) old WHERE g.id = old.id"""
            ),
            {"rows": json.dumps(before["games"])},
        )
        await conn.execute(
            sa.text(
                """INSERT INTO encounter.game_team
                   SELECT * FROM jsonb_populate_recordset(NULL::encounter.game_team, CAST(:rows AS jsonb))"""
            ),
            {"rows": json.dumps(before["game_teams"])},
        )
        for table, rows in before.get("dropped", {}).items():
            await conn.execute(
                sa.text(
                    f"INSERT INTO {table} "  # noqa: S608
                    f"SELECT * FROM jsonb_populate_recordset(NULL::{table}, CAST(:rows AS jsonb))"
                ),
                {"rows": json.dumps(rows)},
            )
        await conn.execute(
            sa.text(
                """INSERT INTO audit_log (source, action, entity_type, entity_id, after_json)
                   VALUES ('system', 'match_history.unbind', 'encounter', :encounter, CAST(:after AS jsonb))"""
            ),
            {"encounter": entry["entity_id"], "after": json.dumps({"run": run})},
        )
    for match in had_game:
        await conn.execute(
            sa.text("UPDATE stats.match SET encounter_game_id = :game WHERE id = :match"),
            {"game": match["encounter_game_id"], "match": match["id"]},
        )
    await _settle_constraints(conn, thawed=thawed)
    return [entry["entity_id"] for entry in entries]


# -- the command line --------------------------------------------------------------------------------------------------


def describe(series: Sequence[Series], plan: Plan) -> str:
    """The totals, then one line per series that is moved, or that somebody has to look at."""
    score = {item.encounter_id: item.score for item in series}
    logged = [position for positions in plan.bound.values() for position in positions if position.log]
    lines = [
        f"bound: {len(plan.bound)} series, {len(logged)} logs, "
        f"{sum(len(p) for p in plan.bound.values()) - len(logged)} maps without a log",
        f"moved to the pair's other meeting: {len(plan.moves)} logs",
    ]
    if plan.decided or plan.dropped:
        lines.append(
            f"decided by hand: {len(plan.decided)} of the series bound, {len(plan.dropped)} copied logs deleted"
        )
    reasons = Counter(reason for reason, _ in plan.left.values())
    for reason, count in reasons.most_common():
        logs = sum(len(logs) for why, logs in plan.left.values() if why == reason)
        lines.append(f"left alone, {reason}: {count} series, {logs} logs")
    for match_id, target in sorted(plan.moves.items()):
        lines.append(f"move match {match_id} -> encounter {target}")
    for match_id, encounter_id in sorted(plan.dropped.items()):
        lines.append(f"delete match {match_id} of encounter {encounter_id}")
    for encounter_id in sorted(plan.decided):
        official = score[encounter_id]
        maps = ", ".join(
            (f"#{p.log.match_id} " if p.log else "no log ") + "-".join(str(p.scores[team]) for team in official)
            for p in plan.bound[encounter_id]
        )
        lines.append(f"decided encounter {encounter_id}: official {dict(official)}, maps {maps}")
    for encounter_id, (reason, logs) in sorted(plan.left.items()):
        official = score[encounter_id]
        maps = ", ".join(
            f"#{log.match_id} {'-'.join(str(log.scores[team]) for team in official)}" for log in play_order(logs)
        )
        lines.append(f"look at encounter {encounter_id} ({reason}): official {dict(official)}, logs {maps}")
    return "\n".join(lines)


async def _invalidate(conn: AsyncConnection, encounter_ids: Sequence[int]) -> None:
    tournaments = await conn.scalars(
        sa.text("SELECT DISTINCT tournament_id FROM encounter.encounter WHERE id = ANY(:ids)"),
        {"ids": list(encounter_ids)},
    )
    configure_generations(str(_ScriptSettings().redis_url))
    await invalidate_after_commit(
        *RECORDS_GENERATIONS, *(resource_generation(Resource.TOURNAMENT_ENCOUNTERS, scope) for scope in tournaments)
    )


def _engine() -> AsyncEngine:
    return create_database_from_settings(_ScriptSettings(), name="bind-match-history").async_engine


async def _plan(engine: AsyncEngine, *, decided: bool) -> None:
    async with engine.connect() as conn:
        await conn.execute(sa.text("SET TRANSACTION READ ONLY"))
        series = await load(conn)
    print(describe(series, make_decided_plan(series, DECIDED, COPIES) if decided else make_plan(series)))


async def _apply(engine: AsyncEngine, *, decided: bool) -> None:
    async with engine.begin() as conn:
        await _lock(conn)
        series = await load(conn)
        made = make_decided_plan(series, DECIDED, COPIES) if decided else make_plan(series)
        run = await bind(conn, series, made) if made.bound or made.moves or made.dropped else None
    # Committed: say so before anything else can fail.
    print("nothing to bind" if run is None else f"run {run}", flush=True)
    print(describe(series, made))
    if run is None:
        return
    async with engine.connect() as conn:
        await _invalidate(conn, [*made.bound, *made.moves.values(), *made.dropped.values()])


async def _rollback(engine: AsyncEngine, run: str) -> None:
    async with engine.begin() as conn:
        await _lock(conn)
        encounter_ids = await unbind(conn, run)
    print(f"rolled back {len(encounter_ids)} series")
    async with engine.connect() as conn:
        await _invalidate(conn, encounter_ids)


async def main(args: argparse.Namespace) -> None:
    engine = _engine()
    try:
        if args.command == "plan":
            await _plan(engine, decided=args.decided)
        elif args.command == "apply":
            await _apply(engine, decided=args.decided)
        else:
            await _rollback(engine, args.run)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    # argparse: the release images carry no click.
    parser = argparse.ArgumentParser(description="Bind the historical Overwatch logs.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, about in (
        ("plan", "print what `apply` would do, read-only"),
        ("apply", "bind everything `plan` lists, in one transaction"),
    ):
        commands.add_parser(name, help=about).add_argument(
            "--decided", action="store_true", help="with the organizer's decisions about production's disputed series"
        )
    commands.add_parser("rollback", help="undo one `apply`").add_argument("--run", required=True)
    asyncio.run(main(parser.parse_args()))
