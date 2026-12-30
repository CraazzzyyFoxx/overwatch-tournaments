"""Which encounter game a validated document belongs to, and which of its teams is which seat.

Pure evidence, never a guess: a candidate is a non-cancelled game of this workspace and discipline on the document's
map (a hinted document may also take a game that names no map yet) whose mode, when both have one, is the document's;
its seats are the game's actual ``game_team`` participations and their ``team_member`` rosters (a seat that went
inactive later still counts for a game it played). A document team is tied to a seat only by the identities of its
participants:

* every known participant of the team is rostered on that one seat and on no other seat of the game,
* at least one is (an all-unknown team identifies nothing, and a hint cannot stand in for evidence),
* and the teams map one-to-one onto the game's seats. Team names and document order are never identity.

A unique fitting game is the binding, occupied or not. Several fitting games (the same teams met twice on one map) are
told apart by time evidence only: every one of them has a confirmed result, exactly one was confirmed right after the
log's end under a UTC offset known from the same uploader's bound logs (:mod:`src.domain.log_timing`), and most of
each document team is that game's own (:func:`_mostly_own_players`). Otherwise the choice is an administrator's;
occupancy alone never decides. Unless an operator hinted the encounter or the game, time also refutes a fitting game,
the only one included: one whose result no UTC offset can put soon after the log's end. It never leaves the other game
of a tie as the unique one. So does a game another play of the map is already observed on (:func:`_another_play`).

A log of our own lobby code also carries a match number (``ingest_job.lobby_encounter_id``), a claim of the file. The
search runs as if there were none; only when it ends undecided between several matches does the number choose among
exactly those (:func:`_by_number`), and the chosen one passes every check a match picked by time does. So a number only
turns a waiting log into a bound one: it changes no result and replaces no observation.

When no game on the document's map fits, a series with an official result still may (:func:`_find_off_map`):

* the captains named another map: the one confirmed game without statistics whose result came right after the log's end
  and agrees with its winner, unless a position without a result names the document's map. The bind gives that game the
  document's map;
* the series was reported whole, so its result counts maps no game names: the series whose unaccounted wins admit the
  log's winner takes the log on a cancelled position without a map. Several such series are told apart by a position that
  names the map, then by the uploader's bound log played right before or after this one.

A hinted encounter or tournament where the document's teams never met (the log was filed under the wrong one) is dropped
for the next wider scope: the encounter's tournament, then the workspace as without a hint.

Without a hint nothing narrows the search, so the one fitting game must also hold every
participant on the line-up of the seat their team maps to; a participant outside it (unknown, rostered after the
line-up was taken, another team's member) leaves the document to an administrator. A hint (already validated by
``validate_document``) only narrows candidates: a locally valid hint the evidence contradicts is
:class:`BindingMismatch`. An operator's map is checked against the line-ups (:func:`check_forced_teams`) and, for the
participants no line-up places, against the tournament rosters (:func:`check_roster_owners`). What an administrator is
offered for a parked log (:func:`suggest`) is weaker than a binding and never becomes one by itself.

Everything here reads; locks and writes belong to the writer.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence, Set
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal, NamedTuple

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.disciplines.ingest import BoundMatch, BoundParticipant
from shared.domain.bracket_roles import third_place_condition
from shared.domain.log_clock import log_clock
from shared.domain.pick_ban_config import pool_items
from shared.repository.pick_ban import CONFIG_POOL_LOAD, PickBanConfigRepository
from shared.repository.roles import CatalogRoleRepository
from shared.repository.stats_queries import team_scores
from shared.schemas.match_doc import MatchDoc, MatchHint
from src.domain.log_timing import (
    confirmation_window,
    confirmed_in_time,
    log_end,
    pick_by_time,
    played_next_to,
    refuted_by_time,
    same_play,
    uploader_offset,
)
from src.services.ingest.validation import ValidatedDocument

__all__ = (
    "BindingMismatch",
    "InvalidTeamMap",
    "MapMismatch",
    "MapNotInPool",
    "ModeNotInPool",
    "ParticipantOtherTeam",
    "REPLACEABLE",
    "ReplacementRefused",
    "Suggestion",
    "check_pool",
    "GameSeats",
    "bound_match",
    "check_forced_teams",
    "check_roster_owners",
    "bound_participants",
    "find_binding",
    "fits",
    "load_game_seats",
    "match_teams",
    "rank_suggestion",
    "suggest",
)

Verdict = Literal["bound", "unevidenced", "contradicted"]
#: The one state in which a bind may replace a game's map: the result is accepted, so a log cannot decide it.
REPLACEABLE = enums.EncounterGameState.CONFIRMED
#: How far from the log, either way, an uploader's games tell the UTC offset of their PC (daylight saving moves it).
_OFFSET_EVIDENCE_SPAN = timedelta(days=30)


class BindingMismatch(ValueError):
    """A hint or an operator's team map names a game the document's own participants contradict."""

    code = "binding_mismatch"


class MapMismatch(BindingMismatch):
    """The named game is played on another map or mode than the document's."""

    code = "binding_map_mismatch"


class ParticipantOtherTeam(BindingMismatch):
    """A participant is rostered in the tournament, but not on the team they are mapped to."""

    code = "participant_other_team"

    def __init__(self, participant: str, *, played_for: str, rostered_on: str) -> None:
        super().__init__(
            f"{participant} played for {played_for} in the log, but the tournament rosters have them on {rostered_on}"
        )
        self.values = {"participant": participant, "played_for": played_for, "rostered_on": rostered_on}


class ReplacementRefused(BindingMismatch):
    """The game's map may not be replaced: its result is not accepted yet."""

    code = "replace_map_unconfirmed"


class MapNotInPool(ValueError):
    """The document's map is outside the maps the pool of its tournament/stage/round names."""

    code = "map_not_in_pool"


class ModeNotInPool(ValueError):
    """The document's mode is outside the modes the pool of its tournament/stage/round names."""

    code = "mode_not_in_pool"


class InvalidTeamMap(BindingMismatch):
    """The operator's map is not a complete bijection onto the document's teams and the game's seats."""

    code = "invalid_team_map"


@dataclass(frozen=True, slots=True)
class GameSeats:
    """One candidate game as it is right now: its seats and each seat's rostered global players and member ids."""

    game_id: int
    encounter_id: int
    map_id: int | None
    mode_id: int | None
    result_version: int
    seats: tuple[int, ...]
    #: seat (``encounter.team`` id) -> global player ids of its roster
    players: Mapping[int, frozenset[int]]
    #: seat -> workspace member ids of its roster
    members: Mapping[int, frozenset[int]]
    confirmed_at: datetime | None = None
    state: enums.EncounterGameState = enums.EncounterGameState.PLANNED


#: A game (or a cancelled position) whose rosters prove the document's teams, with the team -> seat map.
type Match = tuple[GameSeats, Mapping[str, int]]


class _Play(NamedTuple):
    """The play a game's statistics come from: its start on the uploader's clock, its duration and map."""

    started: datetime | None
    duration_s: float | None
    map_id: int
    #: the seat that won it, when the statistics tell
    winner: int | None


@dataclass(frozen=True, slots=True)
class _Series:
    """What an official series result leaves unaccounted: the maps it counts that no game row names."""

    confirmed_at: datetime | None
    unrecorded: int
    #: seat -> its map wins that neither a confirmed game nor a log on a cancelled position accounts for
    wins_left: Mapping[int, float]


@dataclass(frozen=True, slots=True)
class Suggestion:
    """What an administrator is offered for a parked log; empty when the rosters single nothing out."""

    encounter_id: int | None = None
    game: GameSeats | None = None
    teams: Mapping[str, int] = field(default_factory=dict)


def fits(game: GameSeats, doc: ValidatedDocument) -> bool:
    """The game's map and mode leave room for the document's: a named map is the document's, and so is the mode when
    both have one (an unnamed map or mode is the observation's to fill)."""
    return game.map_id in (None, doc.map_id) and (None in (game.mode_id, doc.mode_id) or game.mode_id == doc.mode_id)


def _seat_hits(doc: MatchDoc, known: Mapping[str, int], game: GameSeats) -> dict[str, set[int]]:
    """Document team key -> the seats of this game that any known participant of the team is rostered on."""
    hits: dict[str, set[int]] = {team.key: set() for team in doc.teams}
    for person in doc.participants:
        player = known.get(person.key)
        if player is None:
            continue
        hits[person.team].update(seat for seat in game.seats if player in game.players.get(seat, ()))
    return hits


def match_teams(doc: MatchDoc, known: Mapping[str, int], game: GameSeats) -> tuple[Verdict, dict[str, int] | None]:
    """Classify ``game`` for the document and give the unique team -> seat map when the evidence proves one."""
    if len(doc.teams) != len(game.seats):
        return "contradicted", None
    hits = _seat_hits(doc, known, game)
    if any(len(seats) > 1 for seats in hits.values()):
        return "contradicted", None
    mapped = {key: next(iter(seats)) for key, seats in hits.items() if seats}
    if len(set(mapped.values())) != len(mapped):
        return "contradicted", None
    if len(mapped) != len(doc.teams):
        return "unevidenced", None
    return "bound", mapped


def check_forced_teams(doc: MatchDoc, known: Mapping[str, int], game: GameSeats, teams: Mapping[str, int]) -> None:
    """An operator's complete map: a bijection onto the game's seats that no known participant contradicts.

    Zero overlap is allowed (that is what the operator is resolving); a participant rostered on another seat is not.
    """
    if set(teams) != {team.key for team in doc.teams}:
        raise InvalidTeamMap("the team map must name every document team exactly once")
    if len(set(teams.values())) != len(teams) or set(teams.values()) != set(game.seats):
        raise InvalidTeamMap("the team map must be a bijection onto the game's participating teams")
    for key, seats in _seat_hits(doc, known, game).items():
        if seats - {teams[key]}:
            raise BindingMismatch(f"team {key!r} has a participant rostered on another team of this game")


async def _tournament_rosters(
    session: AsyncSession, *, workspace_id: int, game: GameSeats, players: Set[int]
) -> tuple[dict[int, int | None], dict[int, set[int]]]:
    """``(seat -> its tournament team, player -> every team of the tournament they are rostered on)``, registered
    substitutes included. A mix encounter has no tournament roster: nobody is on a team."""
    seat, roster, anchor = models.EncounterTeam, models.Player, models.WorkspaceMember
    seats = (
        await session.execute(sa.select(seat.id, seat.team_id, seat.tournament_id).where(seat.id.in_(game.seats)))
    ).all()
    rostered: dict[int, set[int]] = {}
    for player, team_id in await session.execute(
        sa.select(anchor.player_id, roster.team_id)
        .join(anchor, anchor.id == roster.workspace_member_id)
        .where(
            roster.tournament_id == seats[0].tournament_id,
            anchor.workspace_id == workspace_id,
            anchor.player_id.in_(players),
        )
    ):
        rostered.setdefault(player, set()).add(team_id)
    return {row.id: row.team_id for row in seats}, rostered


async def check_roster_owners(
    session: AsyncSession,
    *,
    workspace_id: int,
    doc: MatchDoc,
    known: Mapping[str, int],
    game: GameSeats,
    teams: Mapping[str, int],
) -> None:
    """An operator's map against the tournament rosters, for the participants off their mapped seat's line-up.

    Those reach the match layer as extras, and its owner policy refuses an extra rostered on other teams of the
    tournament only (``extra_member_other_team``): a reversed map over seats without a line-up, a third team's member,
    an unregistered stand-in. Whoever is on the mapped team too, a registered substitute included, is its player.
    The map is refused here, before anything is written, instead of a binding that stands while its evidence is refused.
    """
    loose = {
        person.key: player
        for person in doc.participants
        if (player := known.get(person.key)) is not None and player not in game.players.get(teams[person.team], ())
    }
    if not loose:
        return
    team_of, rostered = await _tournament_rosters(
        session, workspace_id=workspace_id, game=game, players=set(loose.values())
    )
    for person in doc.participants:
        others = rostered.get(loose.get(person.key, 0), set())
        if others and team_of[teams[person.team]] not in others:
            played_for = await session.scalar(
                sa.select(models.EncounterTeam.name).where(models.EncounterTeam.id == teams[person.team])
            )
            names = await session.scalars(
                sa.select(models.Team.name).where(models.Team.id.in_(others)).order_by(models.Team.name)
            )
            raise ParticipantOtherTeam(person.identity.id, played_for=played_for, rostered_on=", ".join(names))


async def _mostly_own_players(
    session: AsyncSession,
    *,
    workspace_id: int,
    doc: MatchDoc,
    known: Mapping[str, int],
    game: GameSeats,
    teams: Mapping[str, int],
) -> bool:
    """In every document team more than half of all participants are on the mapped seat's line-up or on its tournament
    team's roster: one stand-in does not refute a game, a reversed map or a third team does."""
    team_of, rostered = await _tournament_rosters(
        session, workspace_id=workspace_id, game=game, players=set(known.values())
    )
    balance = dict.fromkeys(teams, 0)
    for person in doc.participants:
        seat, player = teams[person.team], known.get(person.key)
        own = player is not None and (player in game.players.get(seat, ()) or team_of[seat] in rostered.get(player, ()))
        balance[person.team] += 1 if own else -1
    return all(value > 0 for value in balance.values())


async def load_game_seats(
    session: AsyncSession,
    *,
    workspace_id: int,
    discipline: str,
    doc: ValidatedDocument | None = None,
    hinted: bool = False,
    game_ids: Sequence[int] | None = None,
    encounter_id: int | None = None,
    tournament_id: int | None = None,
    players: Sequence[int] | None = None,
    include_cancelled: bool = False,
    confirmed_within: tuple[datetime, datetime] | None = None,
) -> list[GameSeats]:
    """Games of the owner, filtered by the given constraints, with their seats and rosters.

    A search skips cancelled games unless ``include_cancelled``; a game named in ``game_ids`` (an operator's pin, or the
    game an observation already sits on) is loaded whatever its state. ``doc`` keeps only games its map and mode fit
    (:func:`fits`); ``hinted`` also admits a game that names no map yet. ``players`` keeps only games where at least one
    of those global players is rostered on a participating seat, so the search starts from evidence and never walks a
    workspace's whole history. ``confirmed_within`` keeps only series without a result yet and those whose result was
    accepted between the two moments.
    """
    game, encounter, side, member, anchor = (
        models.EncounterGame,
        models.Encounter,
        models.EncounterGameTeam,
        models.EncounterTeamMember,
        models.WorkspaceMember,
    )
    rostered = (
        sa.select(side.game_id)
        .join(member, member.encounter_team_id == side.encounter_team_id)
        .join(anchor, anchor.id == member.workspace_member_id)
        .where(side.encounter_id == game.encounter_id, anchor.workspace_id == workspace_id)
    )
    query = (
        sa.select(
            game.id, game.encounter_id, game.map_id, game.mode_id, game.result_version, game.confirmed_at, game.state
        )
        .join(encounter, encounter.id == game.encounter_id)
        .where(encounter.workspace_id == workspace_id, encounter.discipline == discipline)
        .order_by(game.id)
    )
    if game_ids is None and not include_cancelled:
        query = query.where(game.state != enums.EncounterGameState.CANCELLED)
    if doc is not None:
        query = query.where(
            sa.or_(game.map_id == doc.map_id, game.map_id.is_(None)) if hinted else game.map_id == doc.map_id
        )
        if doc.mode_id is not None:
            query = query.where(sa.or_(game.mode_id == doc.mode_id, game.mode_id.is_(None)))
    if game_ids is not None:
        query = query.where(game.id.in_(game_ids))
    if encounter_id is not None:
        query = query.where(game.encounter_id == encounter_id)
    if tournament_id is not None:
        query = query.where(encounter.tournament_id == tournament_id)
    if confirmed_within is not None:
        query = query.where(sa.or_(encounter.confirmed_at.is_(None), encounter.confirmed_at.between(*confirmed_within)))
    if players is not None:
        if not players:
            return []
        query = query.where(game.id.in_(rostered.where(anchor.player_id.in_(players))))
    games = (await session.execute(query)).all()
    if not games:
        return []
    ids = [row.id for row in games]
    seats: dict[int, list[int]] = {game_id: [] for game_id in ids}
    for game_id, seat in await session.execute(
        sa.select(side.game_id, side.encounter_team_id)
        .where(side.game_id.in_(ids))
        .order_by(side.game_id, side.encounter_team_id)
    ):
        seats[game_id].append(seat)
    seat_ids = {seat for rows in seats.values() for seat in rows}
    roster_players: dict[int, set[int]] = {seat: set() for seat in seat_ids}
    roster_members: dict[int, set[int]] = {seat: set() for seat in seat_ids}
    if seat_ids:
        for seat, member_id, player_id in await session.execute(
            sa.select(member.encounter_team_id, member.workspace_member_id, anchor.player_id)
            .join(anchor, anchor.id == member.workspace_member_id)
            .where(member.encounter_team_id.in_(seat_ids), anchor.workspace_id == workspace_id)
        ):
            roster_players[seat].add(player_id)
            roster_members[seat].add(member_id)
    return [
        GameSeats(
            game_id=row.id,
            encounter_id=row.encounter_id,
            map_id=row.map_id,
            mode_id=row.mode_id,
            result_version=row.result_version,
            seats=tuple(seats[row.id]),
            players={seat: frozenset(roster_players[seat]) for seat in seats[row.id]},
            members={seat: frozenset(roster_members[seat]) for seat in seats[row.id]},
            confirmed_at=row.confirmed_at,
            state=row.state,
        )
        for row in games
    ]


def bound_match(workspace_id: int, discipline: str, game: GameSeats, teams: Mapping[str, int]) -> BoundMatch:
    """The candidate binding: members are not known until identities are materialized."""
    return BoundMatch(
        workspace_id=workspace_id,
        encounter_id=game.encounter_id,
        encounter_game_id=game.game_id,
        participants={},
        discipline=discipline,
        team_ids=dict(teams),
        basis_game_result_version=game.result_version,
    )


async def _uploader_offsets(
    session: AsyncSession, *, workspace_id: int, uploader_user_id: int | None, ended: datetime | None
) -> set[int]:
    """The UTC offsets of the PCs this person uploads from, read off their bound logs of games played around ``ended``."""
    if uploader_user_id is None or ended is None:
        return set()
    job, match, game = models.IngestJob, models.StatsMatch, models.EncounterGame
    offsets: set[int] = set()
    for filename, duration_s, confirmed_at in await session.execute(
        sa.select(job.filename, match.duration_s, game.confirmed_at)
        .join(match, match.ingest_job_id == job.id)
        .join(game, game.id == match.encounter_game_id)
        .where(
            job.workspace_id == workspace_id,
            job.uploader_user_id == uploader_user_id,
            game.confirmed_at.between(ended - _OFFSET_EVIDENCE_SPAN, ended + _OFFSET_EVIDENCE_SPAN),
        )
    ):
        bound_end = log_end(filename, duration_s)
        offset = None if bound_end is None else uploader_offset(bound_end, confirmed_at)
        if offset is not None:
            offsets.add(offset)
    return offsets


def _log_scores(doc: MatchDoc) -> dict[str, float] | None:
    """Each team's score as the log counted it; ``None`` without a winner (raw Push and Clash logs carry 0:0)."""
    scores = {
        fact.team: fact.value
        for fact in doc.facts
        if fact.team is not None and fact.stat == "score" and fact.segment == 0 and fact.entity is None
    }
    return scores if len(scores) == len(doc.teams) and _winner(scores) is not None else None


def _winner[K](scores: Mapping[K, float]) -> K | None:
    """The single best scorer, if there is one."""
    best = [key for key, value in scores.items() if value == max(scores.values())]
    return best[0] if len(best) == 1 else None


async def _observed_plays(session: AsyncSession, games: Iterable[GameSeats], *, discipline: str) -> dict[int, _Play]:
    match, job = models.StatsMatch, models.IngestJob
    scores = team_scores(discipline=discipline, stat_code="score")
    plays: dict[int, _Play] = {}
    by_seat: dict[int, dict[int, float]] = {}
    for game_id, filename, lasted, map_id, seat, value in await session.execute(
        sa.select(
            match.encounter_game_id,
            job.filename,
            match.duration_s,
            match.map_entity_id,
            scores.c.encounter_team_id,
            scores.c.value,
        )
        .outerjoin(job, job.id == match.ingest_job_id)
        .outerjoin(scores, scores.c.match_id == match.id)
        .where(match.encounter_game_id.in_([game.game_id for game in games]))
    ):
        if seat is not None:
            by_seat.setdefault(game_id, {})[seat] = value
        plays[game_id] = _Play(log_clock(filename), lasted, map_id, _winner(by_seat.get(game_id, {})))
    return plays


async def _load_series(session: AsyncSession, encounter_ids: Iterable[int], *, discipline: str) -> dict[int, _Series]:
    """The duels among ``encounter_ids`` with an official result counted in map wins."""
    encounter, seat, game, line, match = (
        models.Encounter,
        models.EncounterTeam,
        models.EncounterGame,
        models.EncounterGameTeam,
        models.StatsMatch,
    )
    decided = dict(
        (
            await session.execute(
                sa.select(encounter.id, encounter.confirmed_at).where(
                    encounter.id.in_(sorted(set(encounter_ids))),
                    encounter.result_status == enums.EncounterResultStatus.CONFIRMED,
                    encounter.scoring_preset == "wins",
                )
            )
        ).all()
    )
    if not decided:
        return {}
    totals: dict[int, dict[int, float]] = {}
    for encounter_id, seat_id, score in await session.execute(
        sa.select(seat.encounter_id, seat.id, seat.score).where(seat.encounter_id.in_(decided), seat.active.is_(True))
    ):
        totals.setdefault(encounter_id, {})[seat_id] = score
    # The result counts the maps of the line-ups it stands for, not those a replaced one played.
    replaced = set(
        await session.scalars(
            sa.select(line.game_id)
            .join(seat, seat.id == line.encounter_team_id)
            .where(line.encounter_id.in_(decided), seat.active.is_(False))
        )
    )
    #: (encounter, game or match) -> seat -> score of every map something accounts for
    accounted: dict[tuple[int, int], dict[int, float]] = {}
    for encounter_id, game_id, seat_id, score, placement in await session.execute(
        sa.select(game.encounter_id, game.id, line.encounter_team_id, line.score, line.placement)
        .join(line, line.game_id == game.id)
        .where(game.encounter_id.in_(decided), game.state == enums.EncounterGameState.CONFIRMED)
    ):
        if game_id not in replaced:
            value = score if score is not None else -(placement or 0)
            accounted.setdefault((encounter_id, game_id), {})[seat_id] = value
    # A confirmed draw is no win of the result; a log without a winner still takes one of its maps.
    accounted = {key: scores for key, scores in accounted.items() if _winner(scores) is not None}
    scores = team_scores(discipline=discipline, stat_code="score")
    for encounter_id, game_id, seat_id, value in await session.execute(
        sa.select(match.encounter_id, game.id, scores.c.encounter_team_id, scores.c.value)
        .join(game, game.id == match.encounter_game_id)
        .outerjoin(scores, scores.c.match_id == match.id)
        .where(
            match.encounter_id.in_(decided),
            game.state == enums.EncounterGameState.CANCELLED,
            game.confirmed_at.is_(None),  # an annulled result is no map of the series
        )
    ):
        if game_id not in replaced:
            accounted.setdefault((encounter_id, game_id), {})[seat_id or 0] = value or 0
    out: dict[int, _Series] = {}
    for encounter_id, confirmed_at in decided.items():
        wins = totals.get(encounter_id, {})
        if len(wins) != 2:
            continue
        maps = [by_seat for (owner, _), by_seat in accounted.items() if owner == encounter_id]
        won = Counter(_winner(by_seat) for by_seat in maps)
        out[encounter_id] = _Series(
            confirmed_at=confirmed_at,
            unrecorded=int(sum(wins.values())) - len(maps),
            wins_left={seat_id: value - won[seat_id] for seat_id, value in wins.items()},
        )
    return out


async def _official_scores(session: AsyncSession, game_ids: Iterable[int]) -> dict[int, dict[int, float]]:
    line = models.EncounterGameTeam
    out: dict[int, dict[int, float]] = {}
    for game_id, seat, score in await session.execute(
        sa.select(line.game_id, line.encounter_team_id, line.score).where(line.game_id.in_(list(game_ids)))
    ):
        out.setdefault(game_id, {})[seat] = score or 0
    return out


def _of_result(matched: Iterable[Match], series: Mapping[int, _Series]) -> list[Match]:
    """The games of ``series`` between the line-ups its result stands for, not one since replaced."""
    return [
        (game, teams)
        for game, teams in matched
        if game.encounter_id in series and series[game.encounter_id].wins_left.keys() >= set(teams.values())
    ]


def _misnamed(
    matched: Sequence[Match],
    doc: ValidatedDocument,
    *,
    ended: datetime | None,
    offsets: Set[int],
    observed: Set[int],
    official: Mapping[int, Mapping[int, float]],
    series: Mapping[int, _Series],
) -> list[Match]:
    """The confirmed games of a decided series the captains may have named another map for; only a single one is proven.

    Free of statistics, confirmed right after the log's end (under a known offset of the uploader's PC when there is
    one) and won by the log's winner. While a series the teams played counts a map no game names, the log may as well be
    that one: only an exact score under a known offset outweighs it.
    """
    scores = _log_scores(doc.doc)
    found: list[Match] = []
    exact: list[Match] = []
    for game, teams in matched:
        offset = None if None in (ended, game.confirmed_at) else uploader_offset(ended, game.confirmed_at)
        if (
            game.state != REPLACEABLE
            or game.game_id in observed
            or fits(game, doc)
            or offset is None
            or (offsets and offset not in offsets)
        ):
            continue
        result = official.get(game.game_id, {})
        if scores is not None:
            if _winner(result) != teams[_winner(scores)]:
                continue
            if all(result.get(teams[key]) == value for key, value in scores.items()):
                exact.append((game, teams))
        found.append((game, teams))
    if any(left.unrecorded > 0 and not refuted_by_time(ended, left.confirmed_at) for left in series.values()):
        found = exact if offsets else []
    elif exact:
        found = exact
    return found


def _unnamed(
    matched: Sequence[Match],
    doc: ValidatedDocument,
    *,
    ended: datetime | None,
    observed: Set[int],
    series: Mapping[int, _Series],
) -> list[Match]:
    """One free cancelled position per series whose result still has room for the log's winner; a position that names the
    document's map beats those that name none."""
    scores = _log_scores(doc.doc)
    places: dict[int, Match] = {}
    for game, teams in sorted(matched, key=lambda pair: (pair[0].map_id is None, pair[0].game_id)):
        left = series[game.encounter_id]
        if (
            game.state == enums.EncounterGameState.CANCELLED
            and game.confirmed_at is None  # not a played game whose result was annulled
            and game.game_id not in observed
            and fits(game, doc)
            and left.unrecorded > 0
            and not refuted_by_time(ended, left.confirmed_at)
            and (scores is None or left.wins_left.get(teams[_winner(scores)], 0) >= 1)
        ):
            places.setdefault(game.encounter_id, (game, teams))
    named = [pair for pair in places.values() if pair[0].map_id is not None]
    return named or list(places.values())


def _recorded_again(
    game: GameSeats,
    teams: Mapping[str, int],
    doc: ValidatedDocument,
    *,
    plays: Mapping[int, _Play],
    series: Mapping[int, _Series],
    filename: str | None,
) -> bool:
    """Whether the document is another recording of the map this cancelled position already has statistics of."""
    play = plays.get(game.game_id)
    if play is None or game.state != enums.EncounterGameState.CANCELLED or game.confirmed_at is not None:
        return False
    scores = _log_scores(doc.doc)
    lasted = doc.doc.duration_s
    return (
        play.map_id == doc.map_id
        and same_play(log_clock(filename), lasted, play.started, play.duration_s)
        and not refuted_by_time(log_end(filename, lasted), series[game.encounter_id].confirmed_at)
        and (scores is None or play.winner in (None, teams[_winner(scores)]))
    )


async def _played_around(
    session: AsyncSession,
    encounter_ids: Iterable[int],
    *,
    uploader_user_id: int | None,
    started: datetime | None,
    duration_s: float | None,
) -> set[int]:
    """The series with a bound log of this uploader played right before or after a log of these clocks."""
    if uploader_user_id is None or started is None or duration_s is None:
        return set()
    job, match = models.IngestJob, models.StatsMatch
    rows = await session.execute(
        sa.select(match.encounter_id, job.filename, match.duration_s)
        .join(job, job.id == match.ingest_job_id)
        .where(match.encounter_id.in_(list(encounter_ids)), job.uploader_user_id == uploader_user_id)
    )
    return {
        encounter_id
        for encounter_id, filename, lasted in rows
        if played_next_to(started, duration_s, log_clock(filename), lasted)
    }


def _by_number(undecided: Sequence[Match], match_number: int | None, *, observed: Set[int]) -> list[Match]:
    """The one game of the match the log's own text claims, among those nothing else tells apart, or nothing.

    A tie with an observed game stays one: the log may be another recording of that play. So does a tie with a game
    still without a result, unless that is the claimed one: a lobby left open keeps the number of the match before.
    """
    named = [pair for pair in undecided if pair[0].encounter_id == match_number]
    if len(named) != 1 or any(game.game_id in observed for game, _ in undecided):
        return []
    # A cancelled position waits for no result: its series has one.
    still_open = [
        game.game_id
        for game, _ in undecided
        if game.confirmed_at is None and game.state != enums.EncounterGameState.CANCELLED
    ]
    return named if not still_open or named[0][0].game_id in still_open else []


async def _find_off_map(
    session: AsyncSession,
    *,
    workspace_id: int,
    doc: ValidatedDocument,
    known_players: Mapping[str, int],
    hint: MatchHint | None,
    filename: str | None,
    uploader_user_id: int | None,
    match_number: int | None,
) -> tuple[Match | None, bool]:
    """The document's place in a decided series none of whose games fits it, and whether its teams met at all here."""
    started, ended = log_clock(filename), log_end(filename, doc.doc.duration_s)
    window = None
    if hint is None:
        if ended is None:
            return None, False  # a whole workspace is searched only around the log's time
        window = confirmation_window(ended)
    games = await load_game_seats(
        session,
        workspace_id=workspace_id,
        discipline=doc.discipline,
        tournament_id=None if hint is None else hint.tournament_id,
        encounter_id=None if hint is None else hint.encounter_id,
        players=sorted(set(known_players.values())),
        include_cancelled=True,
        confirmed_within=window,
    )
    lined_up = _holds_everyone if hint is None else _holds_most
    matched = [
        (game, teams)
        for game in games
        for _, teams in (match_teams(doc.doc, known_players, game),)
        if teams is not None and lined_up(doc.doc, known_players, game, teams)
    ]
    if not matched:
        return None, False
    series = await _load_series(session, {game.encounter_id for game, _ in matched}, discipline=doc.discipline)
    if any(game.encounter_id not in series and game.state != enums.EncounterGameState.CANCELLED for game, _ in matched):
        return None, True  # the teams are playing again: the log may be of that series, whose result retries it
    matched = _of_result(matched, series)
    plays = await _observed_plays(session, [game for game, _ in matched], discipline=doc.discipline)
    copies = [pair for pair in matched if _recorded_again(*pair, doc, plays=plays, series=series, filename=filename)]
    if copies:
        return copies[0] if len(copies) == 1 else None, True
    places = _unnamed(matched, doc, ended=ended, observed=plays.keys(), series=series)
    misnamed: list[Match] = []
    if hint is not None and all(game.map_id is None for game, _ in places):
        misnamed = _misnamed(
            matched,
            doc,
            ended=ended,
            offsets=await _uploader_offsets(
                session, workspace_id=workspace_id, uploader_user_id=uploader_user_id, ended=ended
            ),
            observed=plays.keys(),
            official=await _official_scores(session, [game.game_id for game, _ in matched]),
            series=series,
        )
    if len(misnamed) == 1:
        return misnamed[0], True
    if len(places) > 1:
        near = await _played_around(
            session,
            [game.encounter_id for game, _ in places],
            uploader_user_id=uploader_user_id,
            started=started,
            duration_s=doc.doc.duration_s,
        )
        places = [pair for pair in places if pair[0].encounter_id in near] or places
    if len(places) != 1:
        places = _by_number([*misnamed, *places], match_number, observed=plays.keys())
    return places[0] if places else None, True


async def find_binding(
    session: AsyncSession,
    *,
    workspace_id: int,
    doc: ValidatedDocument,
    known_players: Mapping[str, int],
    hint: MatchHint | None = None,
    linked_game_id: int | None = None,
    filename: str | None = None,
    uploader_user_id: int | None = None,
    match_number: int | None = None,
    widened: bool = False,
) -> BoundMatch | None:
    """The one game ``doc`` provably belongs to, or ``None`` (unlinked or ambiguous -> awaiting an administrator).

    ``hint`` is the job's current candidate constraint (the stored document's hint may predate an operator edit);
    ``linked_game_id`` pins a document whose observation already exists to that game. ``filename`` and
    ``uploader_user_id`` are the job's: the time evidence that may tell several fitting games apart. The game may name
    another map than the document's: its confirmed result is this log's, and the bind replaces the map.
    ``match_number`` is the encounter the log's own text claims (:func:`_by_number`). ``widened``: the
    hint is what a wrong, narrower one was dropped for, so one known player a side is not enough here.
    """
    if not known_players:
        return None
    hint = hint if hint is not None and hint.model_dump(exclude_none=True) else None
    game_ids = None if linked_game_id is None else [linked_game_id]
    if hint is not None and hint.encounter_game_id is not None:
        if game_ids is not None and game_ids != [hint.encounter_game_id]:
            raise BindingMismatch("the attached game differs from the game this log is already bound to")
        game_ids = [hint.encounter_game_id]
    pinned = hint is not None or game_ids is not None

    async def search(*, include_cancelled: bool = False) -> list[GameSeats]:
        return await load_game_seats(
            session,
            workspace_id=workspace_id,
            discipline=doc.discipline,
            doc=doc,
            hinted=pinned,
            game_ids=game_ids,
            encounter_id=None if hint is None else hint.encounter_id,
            tournament_id=None if hint is None else hint.tournament_id,
            # Evidence first: without a hint only games where a known participant is rostered are searched at all.
            players=None if pinned else sorted(set(known_players.values())),
            include_cancelled=include_cancelled,
        )

    async def off_map() -> tuple[BoundMatch | None, bool]:
        if game_ids is not None:
            return None, True
        found, met = await _find_off_map(
            session,
            workspace_id=workspace_id,
            doc=doc,
            known_players=known_players,
            hint=hint,
            filename=filename,
            uploader_user_id=uploader_user_id,
            match_number=match_number,
        )
        return (None if found is None else bound_match(workspace_id, doc.discipline, *found)), met

    candidates = await search()
    if (
        not candidates
        and game_ids is None
        and hint is not None
        and hint.encounter_id is not None
        and not await load_game_seats(
            session, workspace_id=workspace_id, discipline=doc.discipline, encounter_id=hint.encounter_id
        )
    ):
        # The operator named an encounter that has no live game at all: a series entered whole keeps only the
        # positions its room cancelled, and the log can be observed nowhere else. A result says which ones (off_map).
        if not await _load_series(session, [hint.encounter_id], discipline=doc.discipline):
            candidates = await search(include_cancelled=True)
    if hint is not None and hint.encounter_game_id is not None and not candidates:
        # The hint names a game of this workspace (validated) that the document's map/mode does not fit.
        raise MapMismatch("the attached game is played on another map or mode than the log's")
    verdicts = [(game, *match_teams(doc.doc, known_players, game)) for game in candidates]
    fitting = [(game, teams) for game, verdict, teams in verdicts if verdict == "bound"]
    ended = log_end(filename, doc.doc.duration_s)
    refuted: set[int] = set()
    plays: dict[int, _Play] = {}
    if linked_game_id is None and (hint is None or (hint.encounter_id is None and hint.encounter_game_id is None)):
        plays = await _observed_plays(session, [game for game, _ in fitting], discipline=doc.discipline)
        started = log_clock(filename)
        fitting = [
            pair
            for pair in fitting
            if (play := plays.get(pair[0].game_id)) is None
            or same_play(started, doc.doc.duration_s, play.started, play.duration_s)
        ]
        refuted = {game.game_id for game, _ in fitting if refuted_by_time(ended, game.confirmed_at)}
    if len(refuted) == len(fitting):
        found, met = await off_map()
        if found is not None:
            return found
        if not met and hint is not None:
            # These teams never met in the hinted encounter or tournament: the log was filed under the wrong one.
            wider = None if hint.encounter_id is None else MatchHint(tournament_id=hint.tournament_id)
            elsewhere = await find_binding(
                session,
                workspace_id=workspace_id,
                doc=doc,
                known_players=known_players,
                hint=wider,
                filename=filename,
                uploader_user_id=uploader_user_id,
                match_number=match_number,
                widened=True,
            )
            if elsewhere is not None:
                return elsewhere
        # A valid hint says where the log should be: its games are either refuted by the participants (mismatch)
        # or merely lack evidence, or no such game exists yet (the log waits for an administrator).
        if hint is not None and verdicts and all(verdict == "contradicted" for _, verdict, _ in verdicts):
            raise BindingMismatch("the attached game or encounter does not agree with the log's map and players")
        return None
    if fitting:
        refusals = [
            await pool_refusal(session, encounter_id=game.encounter_id, map_id=doc.map_id, mode_id=doc.mode_id)
            for game, _ in fitting
        ]
        permitted = [pair for pair, refusal in zip(fitting, refusals, strict=True) if refusal is None]
        if not permitted:
            if ModeNotInPool in refusals:
                raise ModeNotInPool("the mode is outside the configured pool of every matching encounter")
            raise MapNotInPool("the map is outside the configured map pool of every matching encounter")
        fitting = permitted
    if len(fitting) > 1:
        picked = pick_by_time(
            ended,
            {game.game_id: game.confirmed_at for game, _ in fitting},
            await _uploader_offsets(session, workspace_id=workspace_id, uploader_user_id=uploader_user_id, ended=ended),
        )
        fitting = [pair for pair in fitting if pair[0].game_id == picked] or _by_number(
            fitting, match_number, observed=plays.keys()
        )
        for game, teams in fitting:
            if not await _mostly_own_players(
                session, workspace_id=workspace_id, doc=doc.doc, known=known_players, game=game, teams=teams
            ):
                return None
    fitting = [pair for pair in fitting if pair[0].game_id not in refuted]
    if len(fitting) != 1:
        return None
    game, teams = fitting[0]
    if hint is None and linked_game_id is None and not _holds_everyone(doc.doc, known_players, game, teams):
        return None
    if widened and not _holds_most(doc.doc, known_players, game, teams):
        return None
    return bound_match(workspace_id, doc.discipline, game, teams)


def _holds_everyone(doc: MatchDoc, known: Mapping[str, int], game: GameSeats, teams: Mapping[str, int]) -> bool:
    """Every participant is a known player on the line-up of the seat their team maps to."""
    return all(known.get(person.key) in game.players.get(teams[person.team], ()) for person in doc.participants)


def _holds_most(doc: MatchDoc, known: Mapping[str, int], game: GameSeats, teams: Mapping[str, int]) -> bool:
    """More than half of each document team is on the line-up of the seat it maps to."""
    balance = Counter(dict.fromkeys(teams, 0))
    for person in doc.participants:
        balance[person.team] += 1 if known.get(person.key) in game.players.get(teams[person.team], ()) else -1
    return all(value > 0 for value in balance.values())


def rank_suggestion(
    matched: Sequence[tuple[GameSeats, Mapping[str, int]]],
    doc: ValidatedDocument,
    *,
    in_time: Set[int],
    occupied: Set[int],
) -> Suggestion:
    """The best offer among the games whose rosters prove the document's teams.

    In order: the one game time evidence names; the one free live game on the document's map; the one free live game
    when all belong to one series; that series alone. A game that cannot be bound is never offered: one that has an
    observation, or one on another map without a confirmed result (:data:`REPLACEABLE`). When time evidence names such a
    game, only its series is.
    """
    bindable = {
        game.game_id
        for game, _ in matched
        if game.game_id not in occupied and (fits(game, doc) or game.state == REPLACEABLE)
    }
    timed = [pair for pair in matched if pair[0].game_id in in_time]
    free = [
        pair for pair in matched if pair[0].game_id in bindable and pair[0].state != enums.EncounterGameState.CANCELLED
    ]
    on_map = [pair for pair in free if pair[0].map_id is not None and fits(pair[0], doc)]
    one_series = len({game.encounter_id for game, _ in matched}) == 1
    if len(timed) == 1:
        game, teams = timed[0]
    elif len(on_map) == 1:
        game, teams = on_map[0]
    elif one_series and len(free) == 1:
        game, teams = free[0]
    elif one_series:
        game, teams = matched[0]
        proven = all(other == teams for _, other in matched)
        return Suggestion(game.encounter_id, None, teams if proven else {})
    else:
        return Suggestion()
    return Suggestion(game.encounter_id, game if game.game_id in bindable else None, teams)


async def suggest(
    session: AsyncSession,
    *,
    workspace_id: int,
    doc: ValidatedDocument,
    known_players: Mapping[str, int],
    hint: MatchHint | None,
    filename: str | None,
    uploader_user_id: int | None,
    match_number: int | None,
) -> Suggestion:
    """What to offer the administrator who binds this parked log: rosters over the hinted tournament, whatever map its
    games name and cancelled positions included. A hinted encounter the rosters agree with narrows it. When several
    series are left and nothing prefers one, the one the log's own text claims goes first."""
    if hint is None or (hint.tournament_id is None and hint.encounter_id is None):
        return Suggestion()
    games = await load_game_seats(
        session,
        workspace_id=workspace_id,
        discipline=doc.discipline,
        tournament_id=hint.tournament_id,
        encounter_id=hint.encounter_id if hint.tournament_id is None else None,
        players=sorted(set(known_players.values())),
        include_cancelled=True,
    )
    matched = [
        (game, teams)
        for game in games
        for _, teams in (match_teams(doc.doc, known_players, game),)
        if teams is not None
    ]
    matched = [pair for pair in matched if pair[0].encounter_id == hint.encounter_id] or matched
    if not matched:
        return Suggestion()
    ended = log_end(filename, doc.doc.duration_s)
    offsets = await _uploader_offsets(
        session, workspace_id=workspace_id, uploader_user_id=uploader_user_id, ended=ended
    )
    in_time = {game.game_id for game, _ in matched if confirmed_in_time(ended, game.confirmed_at, offsets)}
    occupied = set(
        await session.scalars(
            sa.select(models.StatsMatch.encounter_game_id).where(
                models.StatsMatch.encounter_game_id.in_([game.game_id for game, _ in matched])
            )
        )
    )
    found = rank_suggestion(matched, doc, in_time=in_time, occupied=occupied)
    if found.encounter_id is None:
        numbered = [pair for pair in matched if pair[0].encounter_id == match_number]
        found = rank_suggestion(numbered, doc, in_time=in_time, occupied=occupied)
    if found.encounter_id is None or (
        found.game is not None and (fits(found.game, doc) or found.game.game_id in in_time)
    ):
        return found
    # Neither the map nor the time names a game: the series may count a map nobody entered.
    series = await _load_series(session, [found.encounter_id], discipline=doc.discipline)
    places = _unnamed(
        _of_result(matched, series),
        doc,
        ended=None,
        observed=occupied,
        series=series,
    )
    return Suggestion(found.encounter_id, *places[0]) if len(places) == 1 else found


async def bound_participants(
    session: AsyncSession,
    *,
    doc: MatchDoc,
    binding: BoundMatch,
    game: GameSeats,
    members: Mapping[str, models.WorkspaceMember],
) -> dict[str, BoundParticipant]:
    """Every participant as the discipline's derivation needs it: member, global player, seat and roster role.

    A player (substitutes registered on the team included) on the tournament roster of the seat's source team keeps
    the rated role of that roster row. Only a participant the tournament roster does not have (substitute, virtual
    player) falls back to the encounter roster snapshot, and without any row carries no role.
    """
    tournament_roster: dict[tuple[int, int], str | None] = {}
    if game.seats:
        player, seat_row = models.Player, models.EncounterTeam
        for seat_id, member_id, role in await session.execute(
            sa.select(seat_row.id, player.workspace_member_id, player.role)
            .join(player, sa.and_(player.team_id == seat_row.team_id, player.tournament_id == seat_row.tournament_id))
            .where(
                seat_row.id.in_(game.seats),
                player.workspace_member_id.in_([anchor.id for anchor in members.values()]),
            )
            # Every roster Player of the team matches, registered substitutes included; the regular row wins.
            .order_by(player.is_substitution, player.id)
        ):
            tournament_roster.setdefault((seat_id, member_id), role)
    member = models.EncounterTeamMember
    roster: dict[tuple[int, int], int] = {}
    role_of: dict[int, int] = {}
    if game.seats:
        rows = (
            await session.execute(
                sa.select(member.id, member.encounter_team_id, member.workspace_member_id).where(
                    member.encounter_team_id.in_(game.seats)
                )
            )
        ).all()
        roster = {(row.encounter_team_id, row.workspace_member_id): row.id for row in rows}
        if rows:
            for team_member_id, role_id in await session.execute(
                sa.select(models.EncounterTeamMemberRole.team_member_id, models.EncounterTeamMemberRole.role_id)
                .where(models.EncounterTeamMemberRole.team_member_id.in_([row.id for row in rows]))
                .order_by(models.EncounterTeamMemberRole.role_id.desc())
            ):
                role_of[team_member_id] = role_id
    ontology = (
        await CatalogRoleRepository().ontology(
            session, discipline=binding.discipline, workspace_id=binding.workspace_id
        )
        if role_of
        else None
    )
    rated = None if ontology is None else ontology.rated.code
    out: dict[str, BoundParticipant] = {}
    for person in doc.participants:
        anchor = members[person.key]
        seat = binding.team_ids[person.team]
        row_id = roster.get((seat, anchor.id))
        role_code = None
        if row_id is not None and row_id in role_of and ontology is not None:
            node = ontology.by_id(role_of[row_id])
            if node.dimension == rated:
                role_code = ontology.root(node).code
        if (seat, anchor.id) in tournament_roster:
            role_code = tournament_roster[(seat, anchor.id)] or role_code
        out[person.key] = BoundParticipant(
            member_id=anchor.id,
            user_id=anchor.player_id,
            encounter_team_id=seat,
            role=role_code,
        )
    return out


async def pool_refusal(
    session: AsyncSession, *, encounter_id: int, map_id: int, mode_id: int | None
) -> type[MapNotInPool] | type[ModeNotInPool] | None:
    """The refusal the encounter's effective tournament/stage/round pool gives this map and mode, if any.

    A pool may name maps and modes: the map is checked against its map items only and the mode against its mode items
    only, so a pool of only modes admits every map and one of only maps every mode (no pool admits all).

    A decided encounter (confirmed, or a series claim/admin/import/host result) admits anything: the log can no longer
    decide a game there (tournament ``log_evidence`` refuses it as ``encounter_decided``), it only adds statistics.
    """
    encounter = (
        await session.execute(
            sa.select(
                models.Encounter.tournament_id, models.Encounter.result_status, models.Encounter.result_source
            ).where(models.Encounter.id == encounter_id)
        )
    ).first()
    if encounter is None or encounter.tournament_id is None:
        return None  # mixes and scrims carry no tournament pool
    if encounter.result_status == enums.EncounterResultStatus.CONFIRMED or encounter.result_source not in (
        None,
        enums.EncounterResultSource.GAMES.value,
    ):
        return None
    tournament_id = encounter.tournament_id
    stage_id, round_, third_place = (
        await session.execute(
            sa.select(
                models.BracketEncounter.stage_id,
                models.BracketEncounter.round,
                third_place_condition(models.BracketEncounter.encounter_id, models.BracketEncounter.round),
            ).where(models.BracketEncounter.encounter_id == encounter_id)
        )
    ).first() or (None, None, False)
    pools = await PickBanConfigRepository().list_by_tournament(
        session, tournament_id, kind=enums.PickBanKind.MAP, options=CONFIG_POOL_LOAD
    )
    items = pool_items(pools, stage_id=stage_id, round=round_, third_place=third_place)
    if not items:
        return None
    modes = set(
        await session.scalars(
            sa.select(models.CatalogEntity.id).where(
                models.CatalogEntity.id.in_(items), models.CatalogEntity.kind == "mode"
            )
        )
    )
    maps = items - modes
    if maps and map_id not in maps:
        return MapNotInPool
    if modes and mode_id not in modes:
        return ModeNotInPool
    return None


async def check_pool(session: AsyncSession, *, encounter_id: int, map_id: int, mode_id: int | None) -> None:
    refusal = await pool_refusal(session, encounter_id=encounter_id, map_id=map_id, mode_id=mode_id)
    if refusal is MapNotInPool:
        raise MapNotInPool(f"map {map_id} is outside the configured map pool for encounter {encounter_id}")
    if refusal is ModeNotInPool:
        raise ModeNotInPool(f"mode {mode_id} is outside the configured mode pool for encounter {encounter_id}")
