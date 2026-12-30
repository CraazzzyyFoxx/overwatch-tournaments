"""Pure draft business rules: validation, seat ordering, pick-slot resolution,
role-edit validation. No database access, no async.

Roles and ranks are never derived here: every rule takes the ``PlayerRoster``
the one engine (``shared.services.roster``) resolved.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from datetime import datetime, timedelta
from typing import Final, Protocol, TypeVar

from shared.core.enums import (
    DraftCaptainOrder,
    DraftFormat,
    DraftPickStatus,
    DraftPlayerStatus,
    DraftStatus,
)
from shared.core.errors import ApiHTTPException
from shared.domain.roster import PlayerRoster
from shared.domain.roster_shape import FLEX_SLOT_CODE, RosterShape
from shared.models.draft import DraftPick, DraftPlayer, DraftSession, DraftTeam
from src.domain.draft.entities import (
    DraftFeasibilityReport,
    DraftFeasibilityState,
    DraftResult,
    DraftSnapshot,
    EligiblePlayer,
    FitConfig,
    PoolSeat,
    RoleEditPreview,
    SlotDecision,
)
from src.domain.draft.errors import err as _err
from src.domain.draft.feasibility import analyze_draft_feasibility, describe_role_deficits
from src.domain.draft.ranks import seat_role

__all__ = (
    "DELETABLE_STATUSES",
    "DYNAMIC_ROUND_RULES",
    "arm_clock",
    "available_player_from",
    "average_seat_order",
    "bump_seed_version",
    "is_on_clock_captain",
    "mark_role_shortage_paused",
    "order_captain_ids",
    "pick_conflict",
    "preview_role_addition",
    "resolve_pick_slot",
    "role_openings",
    "role_shortage_error",
    "round_seat_order",
    "team_fit_config",
    "team_slot_counts",
    "unranked_pool_error",
    "unsafe_pick_error",
    "validate_captain_roles",
    "validate_current_pick",
    "validate_draft_rounds",
    "validate_seat_identities",
    "validate_seed_version",
)

# Every other status is erasable; a LIVE/PAUSED draft has captains on a clock
# and must be cancelled first (services/draft/lifecycle.py::delete_session).
DELETABLE_STATUSES = (
    DraftStatus.SETUP.value,
    DraftStatus.READY.value,
    DraftStatus.COMPLETED.value,
    DraftStatus.CANCELLED.value,
)


# --- lifecycle / seeding -----------------------------------------------------


def validate_draft_rounds(*, rounds: int, shape: RosterShape) -> None:
    """A draft has exactly one pick per roster slot the captain does not fill."""
    if rounds != shape.draft_rounds:
        raise _err(
            "invalid_roster_shape",
            f"rounds must be {shape.draft_rounds}: the roster shape {shape.slots} has "
            f"{shape.team_size} slots and the captain already fills one",
            status_code=422,
        )


def validate_seed_version(draft_session: DraftSession, *, expected_version: int | None) -> None:
    if expected_version is not None and draft_session.version != expected_version:
        raise _err("draft_session_stale", "Draft setup changed; reload the seed preview", status_code=409)


def bump_seed_version(draft_session: DraftSession) -> None:
    draft_session.version = (draft_session.version or 0) + 1


def role_shortage_error(report: DraftFeasibilityReport) -> ApiHTTPException:
    details = describe_role_deficits(report)
    message = "Draft pool cannot fill every team role"
    if details:
        message = f"{message}: {details}"
    return _err("role_shortage", message, status_code=422)


def unranked_pool_error(rosters: Sequence[PlayerRoster]) -> ApiHTTPException:
    """Refuse to seat a registration the balancer cannot rank on any role.

    There is no honest default role or rank: the fix is a rank in the
    balancer, so say so.
    """
    names = ", ".join(roster.handle or roster.display_name or f"#{roster.registration_id}" for roster in rosters[:10])
    more = f" and {len(rosters) - 10} more" if len(rosters) > 10 else ""
    return _err(
        "draft_pool_unranked",
        f"These pool registrations have no ranked role: {names}{more}. Set their ranks in the balancer, then seed.",
        status_code=422,
    )


def validate_seat_identities(seats: Sequence[PoolSeat], *, mix: bool) -> None:
    """A tournament seat names a registration; a mix seat a workspace member and no registration (spec §9.1).

    Enforced here, not in the database: ``ck_draft_player_identity`` only demands one of the two, because a CHECK
    cannot see the session's owner, and tournament seats from before the mix draft carry no member.
    """
    if mix:
        wrong = [seat for seat in seats if seat.registration_id is not None or seat.workspace_member_id is None]
    else:
        wrong = [seat for seat in seats if seat.registration_id is None]
    if wrong:
        expected = "a workspace member and no registration" if mix else "a registration"
        raise _err(
            "seat_identity_invalid",
            f"A {'mix' if mix else 'tournament'} draft seat names {expected}; {len(wrong)} seat(s) do not",
            status_code=422,
        )


def validate_captain_roles(
    captains: Sequence[PoolSeat], rosters: Mapping[int, PlayerRoster], shape: RosterShape
) -> None:
    """A captain may only be pinned to a role they play and the roster has a slot for.

    A role-less (all-flex) shape seats nobody on a role, so it takes no pin at
    all. Refused rather than dropped: a pin the draft quietly ignored would seat
    the captain somewhere the organizer did not choose.
    """
    for seat in captains:
        if seat.captain_role is None:
            continue
        roster = rosters[seat.key]
        if shape.role_slots.get(seat.captain_role, 0) < 1 or seat.captain_role not in roster.playable_roles:
            name = roster.handle or roster.display_name or f"#{roster.registration_id}"
            raise _err(
                "captain_role_invalid",
                f"{name} cannot captain on {seat.captain_role}: the role must be one they play "
                f"and one the roster {shape.slots} has a slot for",
                status_code=422,
            )


# Round rules whose seat order is only known once the round starts: they rank
# teams by their live average, so seeding and any later resync leave the linear
# order in place and ``DraftSelectionService._apply_dynamic_round_order``
# re-seats the round on its first pick.
DYNAMIC_ROUND_RULES: Final[tuple[str, ...]] = ("team_avg_asc", "team_avg_desc")


class _Seat(Protocol):
    """What seat ordering reads off a team: its id and its seed position."""

    id: int
    draft_position: int


_SeatT = TypeVar("_SeatT", bound=_Seat)


def round_seat_order(
    seats: Sequence[_SeatT],
    *,
    fmt: DraftFormat,
    round_rules: Sequence[str | None],
    round_idx: int,
    captain_ranks: Mapping[int, int],
) -> list[_SeatT]:
    """Seat order for one round: who picks first, second, ... in it.

    ``seats`` is the seed order (position 1 first) and ``round_idx`` is 0-based.
    The single source of truth for what a rule MEANS, shared by seeding and
    ``DraftLifecycleService.resync_pick_order``, so the wizard preview and the
    board cannot read one rule two ways.
    """
    if fmt == DraftFormat.SNAKE:
        return list(reversed(seats)) if round_idx % 2 == 1 else list(seats)
    if fmt != DraftFormat.CUSTOM:
        return list(seats)

    rule = round_rules[round_idx] if round_idx < len(round_rules) else None
    if rule == "reverse":
        return list(reversed(seats))
    if rule == "weakest_first":
        return sorted(seats, key=lambda t: (captain_ranks.get(t.id, -1), t.draft_position))
    if rule == "strongest_first":
        # The exact mirror of weakest_first, ties included: among equal captains
        # the one seated last in a weakest_first round picks first here, so a
        # weak/strong alternation evens out a tie instead of always favouring
        # the lower seed.
        return sorted(seats, key=lambda t: (captain_ranks.get(t.id, -1), t.draft_position), reverse=True)
    # "linear", a dynamic rule, an unknown value, or a hole left by an older
    # client: all keep the seed order here.
    return list(seats)


def average_seat_order(
    seats: Sequence[_SeatT],
    *,
    averages: Mapping[int, float],
    captain_ranks: Mapping[int, int],
    descending: bool,
    tie_reversed: bool = False,
) -> list[_SeatT]:
    """Seat order for a ``team_avg_*`` round: live average, captain, then seed.

    The direction lives in the key rather than in ``reverse=``, because
    ``reverse`` flips the WHOLE key: the seed tie-break would then run backwards
    under ``team_avg_desc`` and forwards under ``team_avg_asc``, so two teams on
    the same average would swap seats purely from the direction of the rule.

    Equal averages break by captain rank IN THE RULE'S DIRECTION -- under
    ``team_avg_asc`` the weaker captain picks first, exactly as the rule already
    does with the averages themselves, and mirrored under ``team_avg_desc``.
    The seed order alone would decide such a tie by the order the organizer
    ticked the captains in (the pool lists them alphabetically), i.e. by battle
    tag. An unranked captain sorts as weakest, as in ``weakest_first``. Teams
    that tie on BOTH fall to the seed, 1 -> N.

    ``tie_reversed`` (the session's ``avg_tie_seed_reverse`` setting) turns the
    whole tie-break around: the captain rank runs AGAINST the rule -- under
    ``team_avg_asc`` the stronger captain picks first, since an equal average
    with a stronger captain means a weaker rest of the roster -- and a full tie
    falls to the seed N -> 1. The result stays deterministic either way.

    A team with no average yet sorts as 0.0. In practice every team has one --
    captains are seeded as PICKED players on their own roster -- so this only
    guards a team whose roster was emptied by hand.
    """
    direction = -1 if descending else 1
    tie = -1 if tie_reversed else 1
    return sorted(
        seats,
        key=lambda t: (
            direction * averages.get(t.id, 0.0),
            tie * direction * captain_ranks.get(t.id, -1),
            tie * t.draft_position,
        ),
    )


def order_captain_ids(
    entries: list[tuple[int, int | None]],
    strategy: DraftCaptainOrder,
    seed: int | None = None,
) -> list[int]:
    """Return captain ids in seat order (position 1 picks first).

    ``entries`` are (id, rank_value) in selection order. WEAKEST_FIRST sorts by
    ascending rank (unknown rank treated as weakest), STRONGEST_FIRST descending,
    RANDOM is a deterministic shuffle, MANUAL keeps selection order. Ties break by
    id for full determinism.
    """
    if strategy == DraftCaptainOrder.MANUAL:
        return [rid for rid, _ in entries]
    if strategy == DraftCaptainOrder.WEAKEST_FIRST:
        ordered = sorted(entries, key=lambda e: (e[1] if e[1] is not None else -1, e[0]))
        return [rid for rid, _ in ordered]
    if strategy == DraftCaptainOrder.STRONGEST_FIRST:
        ordered = sorted(entries, key=lambda e: (-(e[1] if e[1] is not None else -1), e[0]))
        return [rid for rid, _ in ordered]
    # RANDOM: deterministic Mulberry32 shuffle keyed by seed, so a preview and its
    # commit (same seed) always agree on the order.
    rng_seed = seed if seed is not None else 0
    state = rng_seed & 0xFFFFFFFF

    def _next() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = state
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t = (t ^ (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF))) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    ordered = [rid for rid, _ in entries]
    for i in range(len(ordered) - 1, 0, -1):
        j = int(_next() * (i + 1))
        ordered[i], ordered[j] = ordered[j], ordered[i]
    return ordered


def arm_clock(pick: DraftPick, pick_time_seconds: int, now: datetime) -> None:
    pick.status = DraftPickStatus.ON_CLOCK.value
    pick.clock_started_at = now
    pick.clock_expires_at = now + timedelta(seconds=pick_time_seconds)
    pick.clock_remaining_ms = None


# --- pick selection -----------------------------------------------------------


def team_slot_counts(
    players: Collection[DraftPlayer],
    picks: Collection[DraftPick],
    team_id: int,
    shape: RosterShape,
    rosters: Mapping[int, PlayerRoster],
) -> dict[str, int]:
    """Filled-slot counts for one team, computed from the request snapshot.

    Role slots are filled by the drafted role -- a resolved pick's frozen
    ``target_role`` wins over the player's current seat role (a captain's pin,
    else the lead role), so off-role picks count against the drafted role.
    Every remaining picked player occupies a flex slot: a role slot that is
    already full, a role the shape has no slot for, and a player with no usable
    role all land there, which is exactly the spill rule
    ``feasibility._remaining_capacity`` applies to the same rows.
    """
    pick_by_player_id = {
        pk.picked_player_id: pk
        for pk in picks
        if pk.picked_player_id is not None
        and pk.draft_team_id == team_id
        and pk.status in (DraftPickStatus.COMPLETED.value, DraftPickStatus.AUTOPICKED.value)
    }
    role_slot_targets = shape.role_slots
    counts = dict.fromkeys(shape.slots, 0)
    taken = 0
    for p in players:
        if p.drafted_by_team_id != team_id or p.status != DraftPlayerStatus.PICKED.value:
            continue
        taken += 1
        pk = pick_by_player_id.get(p.id)
        code = pk.target_role if pk is not None else seat_role(rosters.get(p.id), p.captain_role)
        if code in role_slot_targets and counts[code] < role_slot_targets[code]:
            counts[code] += 1
    if FLEX_SLOT_CODE in counts:
        counts[FLEX_SLOT_CODE] = min(
            shape.flex_slots,
            max(0, taken - sum(counts[code] for code in role_slot_targets)),
        )
    return counts


def role_openings(shape: RosterShape, counts: Mapping[str, int], roles: Collection[str]) -> dict[str, int]:
    """How many more slots each role can still take on this team.

    A role lands either in its own remaining role slot or in any free flex slot,
    so the two capacities add up. ``fit`` only asks whether a role is still open
    and the ``slot_filled`` guard only asks whether it is zero, so one number
    serves both.
    """
    targets = shape.slots
    free_flex = max(0, targets.get(FLEX_SLOT_CODE, 0) - counts.get(FLEX_SLOT_CODE, 0))
    return {role: max(0, targets.get(role, 0) - counts.get(role, 0)) + free_flex for role in roles}


#: Share of a role's impact a team gives up once every seat that role can take
#: is filled; a half-filled role gives up half of it (x0.75).
FILLED_ROLE_DISCOUNT: Final = 0.5


def team_fit_config(
    shape: RosterShape,
    counts: Mapping[str, int],
    role_impact: Mapping[str, float],
) -> FitConfig:
    """Fit weights for ONE team: a role's impact shrinks as the team fills it.

    A support captain on a 1-2-2 roster still has a support seat open, but the
    team needs its tank and damage more, so support scores at x0.75 there and a
    higher-ranked support can lose to a damage player. A role's seats are its
    own slots plus the flex slots, the same capacity ``role_openings`` counts.
    THE config behind autopick, /suggestions and /fit, so the three agree on
    what a team needs.

    ``role_impact`` is the tournament's effective base impact per role (the
    balancer config's ``role_settings``), read by the caller -- the draft and the
    solver weigh a role the same or a captain's "best fit" is not the balancer's.
    """
    openings = role_openings(shape, counts, role_impact)
    targets = shape.slots
    flex = targets.get(FLEX_SLOT_CODE, 0)
    impact: dict[str, float] = {}
    for role, weight in role_impact.items():
        seats = targets.get(role, 0) + flex
        filled = 1.0 - openings[role] / seats if seats else 1.0
        impact[role] = weight * (1.0 - FILLED_ROLE_DISCOUNT * filled)
    return FitConfig(role_impact=impact)


def validate_current_pick(
    draft_session: DraftSession, pick: DraftPick, *, expected_version: int, expected_team_id: int | None = None
) -> None:
    if draft_session.status != DraftStatus.LIVE.value:
        raise _err("draft_not_live", "Draft is not live")
    if pick.id != draft_session.current_pick_id or pick.status != DraftPickStatus.ON_CLOCK.value:
        raise _err("pick_not_on_clock", "This is not the current on-clock pick")
    # A round seated by team average may hand the same pick to another team after a rollback.
    if expected_team_id is not None and pick.draft_team_id != expected_team_id:
        raise _err("pick_not_on_clock", "Another team is on the clock for this pick now")
    if pick.version != expected_version:
        raise pick_conflict(pick)


def pick_conflict(pick: DraftPick) -> ApiHTTPException:
    """Why a pick's ``(version, on_clock)`` guard failed, read off its CURRENT row.

    Still on the clock means only the version moved (an extension, overtime): the
    caller acted on a board it has to reload. Anything else means somebody
    resolved the pick first.
    """
    if pick.status == DraftPickStatus.ON_CLOCK.value:
        return _err("draft_pick_stale_version", "The board changed; reload and try again")
    return _err("pick_already_resolved", "Pick was already resolved")


def available_player_from(snapshot: DraftSnapshot, player_id: int) -> DraftPlayer:
    player = next((p for p in snapshot.players if p.id == player_id), None)
    if player is None:
        raise _err("player_not_found", "Player not in this draft", status_code=404)
    if player.status != DraftPlayerStatus.AVAILABLE.value:
        raise _err("player_unavailable", "Player is not available")
    return player


def resolve_pick_slot(
    shape: RosterShape,
    counts: Mapping[str, int],
    roster: PlayerRoster | None,
    target_role: str | None,
) -> SlotDecision:
    """Validate one pick against the shape and this team's already filled slots.

    Shared by select, autopick and override so the three cannot drift. Raises
    ``illegal_role`` when the player cannot play the requested role,
    ``player_unranked`` when the balancer ranks them on no role at all, and
    ``slot_filled`` when neither a matching role slot nor a flex slot is left.
    """
    if roster is None or not roster.is_draftable:
        raise _err(
            "player_unranked",
            "This player has no ranked role in the balancer and cannot be picked",
            status_code=422,
        )
    # A role-less roster has no role to validate against, so a requested role
    # carries no meaning: drop it instead of rejecting the request.
    requested = target_role if shape.has_role_slots else None
    if not roster.covers(requested):
        raise _err("illegal_role", "Player cannot play the requested role", status_code=422)
    lead = roster.primary
    if lead is None:  # unreachable while ``is_draftable`` holds; never guess a role
        raise _err(
            "player_unranked",
            "This player has no ranked role in the balancer and cannot be picked",
            status_code=422,
        )
    role = requested or lead.role
    if role_openings(shape, counts, roster.playable_roles).get(role, 0) <= 0:
        raise _err(
            "slot_filled",
            f"No roster slot left for {role} on this team",
            status_code=422,
        )
    return SlotDecision(role=role, recorded_role=role if shape.has_role_slots else None)


def unsafe_pick_error(report: DraftFeasibilityReport) -> ApiHTTPException:
    details = describe_role_deficits(report) or "unknown role deficit"
    return _err(
        "pick_makes_draft_infeasible",
        f"This pick would leave unfillable role slots: {details}",
        status_code=422,
    )


def mark_role_shortage_paused(draft_session: DraftSession, pick: DraftPick) -> DraftResult:
    """Pause on the unresolved current pick when no globally safe option exists."""

    draft_session.status = DraftStatus.PAUSED.value
    draft_session.blocked_reason = "role_shortage"
    pick.clock_expires_at = None
    pick.clock_remaining_ms = 0
    return DraftResult(
        pick=pick,
        next_pick=None,
        completed=False,
        blocked_reason="role_shortage",
    )


def is_on_clock_captain(
    team: DraftTeam | None,
    *,
    actor_auth_user_id: int | None,
    actor_player_ids: Collection[int],
) -> bool:
    if team is None:
        return False
    if actor_auth_user_id is not None and team.captain_auth_user_id == actor_auth_user_id:
        return True
    return team.captain_user_id is not None and team.captain_user_id in actor_player_ids


# --- role edits ---------------------------------------------------------------
#
# An emergency role lands on the REGISTRATION, not on a draft-local copy:
# the balancer is the only writer of roles and ranks, so the board, the pool
# verdict and the algorithm all see the edit at once. What is validated here is
# only whether this draft may accept one.

_EDITABLE_STATUSES = {
    DraftStatus.SETUP.value,
    DraftStatus.READY.value,
    DraftStatus.PAUSED.value,
}


def validate_role_edit_request(
    draft_session: DraftSession,
    player: DraftPlayer,
    roster: PlayerRoster | None,
    *,
    role: str,
    rank_value: int,
    reason: str,
    expected_version: int,
) -> str:
    """Validate both preview and commit; return the normalized private reason.

    ``rank_value`` is required and has no "confirm it is missing" escape hatch:
    a role without a rank is not playable, so adding one would change nothing.
    """

    if draft_session.status not in _EDITABLE_STATUSES:
        raise _err("role_edit_requires_pause", "Pause the draft before editing a player role", status_code=409)
    if player.session_id != draft_session.id:
        raise _err("player_not_found", "Player is not in this draft session", status_code=404)
    if player.status != DraftPlayerStatus.AVAILABLE.value:
        raise _err("player_not_available", "Only a remaining available player can receive an emergency role")
    if player.version != expected_version:
        raise _err("draft_player_stale", "Player snapshot changed; reload the role-edit preview", status_code=409)
    if roster is not None and role in roster.playable_roles:
        raise _err("role_already_exists", f"Player already plays {role}", status_code=409)
    if rank_value <= 0:
        raise _err("role_rank_required", "An emergency role needs a rank; a rankless role is not playable")
    normalized_reason = reason.strip()
    if not normalized_reason:
        raise _err("role_edit_reason_required", "A private audit reason is required")
    return normalized_reason


def preview_role_addition(
    state: DraftFeasibilityState,
    *,
    player_id: int,
    role: str,
) -> RoleEditPreview:
    before = analyze_draft_feasibility(
        team_ids=state.team_ids,
        slot_targets=state.slot_targets,
        players=state.players,
        assignments=state.assignments,
    )
    found = False
    updated_players: list[EligiblePlayer] = []
    for player in state.players:
        if player.player_id == player_id:
            found = True
            updated_players.append(
                EligiblePlayer(
                    player_id=player.player_id,
                    playable_roles=player.playable_roles | {role},
                )
            )
        else:
            updated_players.append(player)
    if not found:
        raise _err("player_not_available", "Player is not available in the remaining draft pool", status_code=404)
    after = analyze_draft_feasibility(
        team_ids=state.team_ids,
        slot_targets=state.slot_targets,
        players=tuple(updated_players),
        assignments=state.assignments,
    )
    return RoleEditPreview(before=before, after=after)
