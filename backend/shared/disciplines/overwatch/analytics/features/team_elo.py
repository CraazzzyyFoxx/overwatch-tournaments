"""What the people of a team won before: every finished series, replayed as an Elo rating per player.

The player is the person across all communities, not a workspace member. Nothing is stored: the whole history replays in
well under a second.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import date

import pandas as pd
import sqlalchemy as sa
from scipy.special import expit
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums

__all__ = ("load_rosters", "load_series", "replay_elo")

#: How far one series moves a rating.
STEP = 0.25

_COLUMNS = ("tournament_id", "home_team_id", "away_team_id", "home_maps", "away_maps")


async def _maps_before_technical_loss(
    session: AsyncSession, tournament_ids: Sequence[int]
) -> dict[int, dict[int, int]]:
    """``encounter -> participation -> maps really won`` of every series whose standing result is a technical loss.

    A map of a lineup that was replaced since is nobody's (``shared.services.encounter.result.refresh_from_games``).
    """
    event, audit, encounter = models.EncounterRoomEvent, models.EncounterResultAudit, models.Encounter
    game, line, seat = models.EncounterGame, models.EncounterGameTeam, models.EncounterTeam
    rows = await session.execute(
        sa.select(encounter.id, game.id, seat.id, line.placement, line.score)
        .outerjoin(game, sa.and_(game.encounter_id == encounter.id, game.state == enums.EncounterGameState.CONFIRMED))
        .outerjoin(line, line.game_id == game.id)
        .outerjoin(seat, sa.and_(seat.id == line.encounter_team_id, seat.active.is_(True)))
        .where(
            encounter.tournament_id.in_(tournament_ids),
            sa.exists().where(
                event.encounter_id == encounter.id,
                event.action == "technical_loss",
                # A result confirmed later replaced the technical one; its own audit row is of the same transaction.
                ~sa.exists().where(audit.encounter_id == event.encounter_id, audit.created_at > event.created_at),
            ),
        )
    )
    games: defaultdict[tuple[int, int | None], list[tuple[int | None, tuple[int, int]]]] = defaultdict(list)
    for encounter_id, game_id, seat_id, placement, score in rows:
        # A place decides the map; without one its score does (more is better, a smaller place is).
        games[encounter_id, game_id].append((seat_id, (-(placement or 0), score or 0)))
    won: dict[int, dict[int, int]] = {}
    for (encounter_id, _), lines in games.items():
        maps = won.setdefault(encounter_id, {})
        best = max(result for _, result in lines)
        winners = [seat_id for seat_id, result in lines if result == best]
        if len(lines) == 2 and len(winners) == 1 and all(seat_id is not None for seat_id, _ in lines):
            maps[winners[0]] = maps.get(winners[0], 0) + 1
    return won


async def load_series(session: AsyncSession, tournament_ids: Sequence[int]) -> pd.DataFrame:
    """The finished duels in stage, round, id order, with the maps each side won.

    A technical loss says nothing about strength: only the maps confirmed before it count. A series without a map is
    left out.
    """
    first, second = sa.orm.aliased(models.EncounterTeam), sa.orm.aliased(models.EncounterTeam)
    encounter, position, stage = models.Encounter, models.BracketEncounter, models.Stage
    rows = await session.execute(
        sa.select(
            encounter.id,
            encounter.tournament_id,
            first.id,
            first.team_id,
            first.score,
            second.id,
            second.team_id,
            second.score,
        )
        .join(position, position.encounter_id == encounter.id)
        .join(stage, stage.id == position.stage_id)
        .join(first, sa.and_(first.encounter_id == encounter.id, first.slot == 1, first.active.is_(True)))
        .join(second, sa.and_(second.encounter_id == encounter.id, second.slot == 2, second.active.is_(True)))
        .where(
            encounter.tournament_id.in_(tournament_ids),
            encounter.status == enums.EncounterStatus.COMPLETED,
            encounter.slot_count == 2,
            encounter.scoring_preset == "wins",
            first.team_id.is_not(None),
            second.team_id.is_not(None),
        )
        .order_by(encounter.tournament_id, stage.order, stage.id, position.round, encounter.id)
    )
    technical = await _maps_before_technical_loss(session, tournament_ids)
    out = []
    for encounter_id, tournament_id, home_seat, home, home_maps, away_seat, away, away_maps in rows:
        if encounter_id in technical:
            maps = technical[encounter_id]
            home_maps, away_maps = maps.get(home_seat, 0), maps.get(away_seat, 0)
        if home_maps + away_maps > 0:
            out.append((tournament_id, home, away, float(home_maps), float(away_maps)))
    return pd.DataFrame(out, columns=list(_COLUMNS))


async def load_rosters(session: AsyncSession, tournament_ids: Sequence[int]) -> dict[int, tuple[int, ...]]:
    """``team -> its players`` without the substitutes. The player is the same person in every community."""
    rows = await session.execute(
        sa.select(models.Player.team_id, models.WorkspaceMember.player_id)
        .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
        .where(
            models.Player.tournament_id.in_(tournament_ids),
            models.Player.team_id.is_not(None),
            models.Player.is_substitution.is_(False),
        )
        .distinct()
    )
    rosters: defaultdict[int, list[int]] = defaultdict(list)
    for team_id, player_id in rows:
        rosters[team_id].append(player_id)
    return {team_id: tuple(players) for team_id, players in rosters.items()}


def replay_elo(
    series: pd.DataFrame, rosters: Mapping[int, Sequence[int]], days: Mapping[int, tuple[date, date]]
) -> dict[int, float]:
    """``team -> mean Elo of its people`` as it stood before the team's own tournament.

    ``days`` are the first and the last day of every tournament that counts; series of others are not replayed. A
    tournament changes the ratings only of those that start after its last day. A team without a series in them is about
    to play, so it gets the ratings after the last one.
    """
    rating: defaultdict[int, float] = defaultdict(float)

    def team_elo(team_id: int) -> float:
        people = rosters.get(team_id, ())
        return sum(rating[p] for p in people) / len(people) if people else 0.0

    by_tournament = {
        tournament_id: list(rows[list(_COLUMNS[1:])].itertuples(index=False, name=None))
        for tournament_id, rows in series.groupby("tournament_id", sort=False)
    }
    before: dict[int, float] = {}
    events = [(first, 0, tournament_id) for tournament_id, (first, _) in days.items()]
    events += [(last, 1, tournament_id) for tournament_id, (_, last) in days.items()]
    for _, is_over, tournament_id in sorted(events):
        played = by_tournament.get(tournament_id, [])
        if not is_over:
            before |= {team: team_elo(team) for home, away, *_ in played for team in (home, away)}
            continue
        for home, away, home_maps, away_maps in played:
            result = 0.5 * (1 + (home_maps > away_maps) - (home_maps < away_maps))
            share = home_maps / (home_maps + away_maps)
            surprise = 0.5 * share + 0.5 * result - float(expit(team_elo(home) - team_elo(away)))
            for player in rosters.get(home, ()):
                rating[player] += STEP * surprise
            for player in rosters.get(away, ()):
                rating[player] -= STEP * surprise
    return {team_id: before[team_id] if team_id in before else team_elo(team_id) for team_id in rosters}
