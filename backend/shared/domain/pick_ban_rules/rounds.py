"""Opening one round: which items it offers, which bans it inherits, which steps it plays.

The one answer to "what does map N look like" for the live room, which writes it as rows, and for the constructor's
trial match, which plays it in memory.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass

from shared.core.enums import MapVetoMode, PickBanKind

from .compile import resolve_round, select_phase
from .registry import RoundCtx
from .runtime import CarriedBan, RuntimeCtx, SubmissionLike, applied_items, carried_bans, filter_pool, history_of
from .schema import ResolvedStep, Ruleset

#: Fewer candidates than this and a slot has nothing to ban from.
SLOT_CANDIDATE_FLOOR = 2


@dataclass(frozen=True, slots=True)
class OpenedRound:
    #: What the round offers, in pool order: neither a carried ban nor, in a map-by-map pool, a played map.
    candidates: list[int]
    #: Bans of earlier rounds whose ``lifetime`` still covers this one.
    carried: list[CarriedBan]
    steps: list[ResolvedStep]


@dataclass(frozen=True, slots=True)
class LimitedMap:
    """A map of the series only the named heroes are played on."""

    round: int
    item_ids: list[int]
    #: Whether the captains still ban on it.
    bans: bool


def limited_maps(
    ruleset: Ruleset,
    *,
    best_of: int,
    steps: Sequence[ResolvedStep] = (),
    submissions: Iterable[SubmissionLike] = (),
) -> list[LimitedMap]:
    """The maps of a ``best_of`` series a hero ruleset names the playable heroes of, in play order, less the heroes
    the bans in ``submissions`` keep off each of them."""
    rows = list(submissions)
    bans = [applied for applied in applied_items(steps, rows) if applied.action == "ban"]
    limited: list[LimitedMap] = []
    for number in range(1, best_of + 1):
        phase = select_phase(ruleset, RoundCtx(round=number, best_of=best_of, kind=PickBanKind.HERO.value))
        if phase is None or phase.playable is None:
            continue
        off = {ban.item_id for ban in carried_bans(steps, rows, number)}
        off.update(ban.item_id for ban in bans if ban.round == number)
        limited.append(
            LimitedMap(
                round=number,
                item_ids=[item_id for item_id in phase.playable if item_id not in off],
                bans=bool(phase.steps),
            )
        )
    return limited


def open_round(
    ruleset: Ruleset,
    *,
    kind: str,
    mode: str,
    round: int | None,
    best_of: int,
    items: Sequence[int],
    groups: Mapping[int, str | None],
    steps: Sequence[ResolvedStep] = (),
    submissions: Iterable[SubmissionLike] = (),
    played: Collection[int] = (),
    participants: Sequence[int],
    opener: int,
    prev_winner: int | None = None,
    members: Mapping[int, Sequence[int]] | None = None,
) -> OpenedRound:
    """The round after everything in ``steps``/``submissions``; ``round=None`` is the flat veto of a whole series.

    ``items`` are the candidates the session's pool snapshot offers this round, ``played`` the ones an earlier round
    settled. ``groups`` covers the history's items too: ``group_picked_by`` compares a candidate's group with theirs.
    """
    rows = list(submissions)
    carried = carried_bans(steps, rows, round) if round is not None else []
    out = {ban.item_id for ban in carried}
    if mode == MapVetoMode.PROGRESSIVE:
        # The shared pool loses every map an earlier round already settled: a map is played once per series.
        out.update(played)
    phase = select_phase(ruleset, RoundCtx(round=round or 1, best_of=max(best_of, 1), kind=kind))
    candidates = list(items)
    if phase is not None:
        history = history_of(steps, rows)
        candidates = filter_pool(
            phase.pool_filter,
            candidates,
            RuntimeCtx(kind=kind, round=round, best_of=best_of, groups=groups, history=history),
        )
        if phase.playable is not None:
            # The pool names who may be banned. A map nobody bans on still offers its heroes: a round without steps is
            # told from one never opened by its entries. So does a map whose steps would find nobody in the pool.
            bannable = [item_id for item_id in candidates if item_id in phase.playable and item_id not in out]
            candidates = bannable if phase.steps and bannable else phase.playable
    candidates = [item_id for item_id in candidates if item_id not in out]
    return OpenedRound(
        candidates=candidates,
        carried=carried,
        steps=resolve_round(
            ruleset,
            kind=kind,
            round=round,
            start_index=len(steps),
            participants=participants,
            opener=opener,
            prev_winner=prev_winner,
            best_of=best_of,
            pool_size=len(items),
            candidate_count=len(candidates),
            members=members,
        ),
    )


def _demand(steps: Iterable[ResolvedStep]) -> int:
    return sum(step.count * max(len(step.actors), 1) for step in steps if step.action != "side_pick")


def shortage(mode: str, candidates: Sequence[int], steps: Iterable[ResolvedStep]) -> tuple[int, int] | None:
    """``(candidates, needed)`` of a map round that cannot END on a decided map; ``None`` when it can."""
    have = len(candidates)
    if mode == MapVetoMode.SLOTS and have < SLOT_CANDIDATE_FLOOR:
        return have, SLOT_CANDIDATE_FLOOR
    needed = _demand(steps)
    return (have, needed) if have < needed else None


#: Stand-in seats: only HOW MANY items a step spends matters to the arithmetic, never whose they are.
_SEATS = (1, 2)


def first_unserved_map(ruleset: Ruleset, *, pool_size: int, best_of: int) -> tuple[int, int, int] | None:
    """The first map of a ``best_of`` series a map-by-map pool cannot serve, as ``(map, needed, left)``: every earlier
    map was played once and drops out, and so does every earlier ban still in force."""
    bans: list[tuple[int, ResolvedStep]] = []
    for number in range(1, best_of + 1):
        steps = resolve_round(
            ruleset,
            kind="map",
            round=number,
            start_index=0,
            participants=_SEATS,
            opener=_SEATS[0],
            best_of=best_of,
            pool_size=pool_size,
            candidate_count=pool_size,
        )
        in_force = (ban for made_on, ban in bans if ban.lifetime is None or made_on + ban.lifetime > number)
        left = pool_size - _demand(in_force) - (number - 1)
        needed = _demand(steps)
        if needed > left:
            return number, needed, left
        bans.extend((number, step) for step in steps if step.action == "ban")
    return None
