"""A whole match played in memory: the constructor's live example, its trial match and the check for dead ends.

The live room keeps its state in rows and moves it under a lock; a match here is the same rows, never in a session,
moved by the same engine primitives (``pbr.open_round``, ``pbr.current_step``, ...) and rendered by the
room's own :meth:`PickBanActionService.render_state`. The order is the room's loop: a map's veto (or the whole flat
veto up front), the hero bans for that map, its result, the next map.

Nothing here reads or writes the database.
"""

from __future__ import annotations

import itertools
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime
from functools import partial
from random import Random
from typing import Any

from shared.core import http_status as status
from shared.core.enums import (
    EncounterGameResultSource,
    EncounterGameState,
    MapPoolEntryStatus,
    MapVetoMode,
    MapVetoSessionStatus,
    PickBanKind,
    VetoSeedSource,
)
from shared.core.errors import ApiExc, Refusal
from shared.core.errors import BaseAPIException as HTTPException
from shared.disciplines import discipline as discipline_spec
from shared.division_grid import DEFAULT_GRID
from shared.domain import pick_ban_engine as engine
from shared.domain import pick_ban_rules as pbr
from shared.domain.encounter_scoring import WINS_RULES, EncounterOutcome, GameLine, evaluate_encounter
from shared.domain.pick_ban_config import closes, has_pool, pick_config
from shared.domain.roster_shape import FLEX_SLOT_CODE
from shared.models.encounter.encounter import Encounter
from shared.models.encounter.game import EncounterGame, EncounterGameTeam
from shared.models.encounter.pick_ban import PickBanSession
from shared.models.encounter.team import EncounterTeam
from shared.models.tournament.pick_ban import PickBanConfig
from shared.schemas.identity import PersonDisplayRead
from shared.schemas.role import RoleRef
from src.services.encounter.games import encounter_game_service
from src.services.encounter.pick_ban_action import (
    RosterlessTarget,
    _item,
    _Runtime,
    build_unavailable_state,
    pick_ban_action_service,
    serialize_series,
    serialize_target,
)
from src.services.encounter.pick_ban_session import (
    playable_heroes,
    pool_snapshot,
    round_candidates,
    round_rotation,
    slot_reserves_of,
    unavailable_reason_for,
)
from src.services.encounter.veto_session import (
    REASON_NOT_CONFIGURED,
    SLOT_CANDIDATE_FLOOR,
    rounds_are_progressive,
    side_codes,
)

__all__ = ("plan_problems", "play_trial")

#: The participations of a match in memory: their slots. Slot 1 is the higher seed, so it opens.
SLOTS = (1, 2)
#: The room's loop: a map is settled before its heroes are banned.
KINDS = (PickBanKind.MAP, PickBanKind.HERO)
_READY = {str(slot): True for slot in SLOTS}
#: Opponents of a per-player ban when the tournament's format names no line-up.
_DEFAULT_ROSTER = {FLEX_SLOT_CODE: 5}

#: The empty maps of a slot table named one by one.
LISTED_MAPS = 50
#: The budgets of :func:`plan_problems` in :class:`_Work` units: one slot table's search, and all series together.
SEARCH_WORK = 5_000
PLAN_WORK = 30_000
#: What one step of a series played in full costs in the same units.
PLAYED_STEP = 10
#: The longest trial match, in steps of both rooms.
TRIAL_STEPS = 1_500

#: What answers a step: ``(room, step, actor or None for the engine, ctx) -> items``.
Chooser = Callable[[_Runtime, pbr.ResolvedStep, int | None, pbr.RuntimeCtx], list[dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class _Stop:
    """Where the rules cannot go on."""

    code: str
    #: The map of the series, 1-based.
    map: int
    have: int
    kind: PickBanKind = PickBanKind.MAP


@dataclass(slots=True)
class _Entry:
    """A ``PickBanEntry`` as the engine reads one. Plain: a match reads its board thousands of times, and a mapped
    attribute costs several times a plain one."""

    id: int
    item_id: int
    round: int | None
    order: int
    status: str
    picked_by_kind: str | None = None
    picked_by_team_id: int | None = None
    carried_from_round: int | None = None
    picked_for_member_id: int | None = None
    protected_by_kind: str | None = None
    protected_by_team_id: int | None = None
    action_index: int | None = None


@dataclass(slots=True)
class _Submission:
    """A ``PickBanSubmission`` as the engine reads one."""

    step_index: int
    encounter_team_id: int | None
    items_json: list[dict[str, Any]]
    state: str
    team_member_id: int | None = None
    attempt: int = 1
    locked_at: datetime | None = None
    revealed_at: datetime | None = None


@dataclass(slots=True)
class _Past:
    """The finished rounds of a room. Nothing here is ever taken back, so nothing is replayed to know it."""

    steps: list[pbr.ResolvedStep] = field(default_factory=list)
    submissions: list[_Submission] = field(default_factory=list)
    #: Without the candidates nobody touched.
    entries: list[_Entry] = field(default_factory=list)
    #: What ``submissions`` put on the board.
    applied: tuple[pbr.AppliedItem, ...] = ()


class _Match:
    """One series in memory. ``configs`` holds the kinds that are played; a kind missing from it sits out."""

    def __init__(
        self,
        configs: Mapping[PickBanKind, PickBanConfig],
        *,
        best_of: int,
        discipline: str,
        groups: Mapping[int, str | None],
        choose: Chooser,
        rosters: dict[int, list[RosterlessTarget]] | None = None,
    ) -> None:
        self.configs = configs
        self.groups = dict(groups)
        self.choose = choose
        self.rosters = rosters or {}
        self.encounter = Encounter(id=1, discipline=discipline, slot_count=len(SLOTS), best_of=best_of)
        self.teams = [EncounterTeam(id=slot, slot=slot, name=f"Team {slot}") for slot in SLOTS]
        self.pools = {kind: pool_snapshot(config, kind, best_of=best_of) for kind, config in configs.items()}
        self.rulesets = {kind: pbr.parse_ruleset(config.ruleset_json) for kind, config in configs.items()}
        #: Each open room's round in play; ``past`` holds the rounds before it, :meth:`_whole` puts them together.
        self.rooms: dict[PickBanKind, _Runtime] = {}
        self.past: dict[PickBanKind, _Past] = {kind: _Past() for kind in configs}
        #: How many maps each kind's rounds cover so far; a flat veto covers the whole series at once.
        self.opened: dict[PickBanKind, int] = dict.fromkeys(configs, 0)
        #: ``result_loser_choice``: who the loser named to open the next round.
        self.elected: dict[PickBanKind, int] = {}
        self.games: list[EncounterGame] = []
        self.lines: dict[int, list[EncounterGameTeam]] = {}
        self.winners: list[int] = []
        self.standing = self._standing()
        self.stop: _Stop | None = None
        self._entry_ids = itertools.count(1)

    # -- where the series stands -------------------------------------------
    def _standing(self) -> EncounterOutcome:
        best_of = self.encounter.best_of
        outcome = evaluate_encounter(
            WINS_RULES,
            best_of=best_of,
            team_ids=SLOTS,
            games=[
                [
                    GameLine(encounter_team_id=slot, score=int(slot == winner), placement=None, values={})
                    for slot in SLOTS
                ]
                for winner in self.winners
            ],
        )
        # An even series is a card of maps, all of them played.
        return outcome if best_of % 2 else replace(outcome, ended=outcome.games >= best_of)

    @property
    def reached(self) -> int:
        """The map the series has got to; 0 once it is decided."""
        return 0 if self.standing.ended else self.standing.games + 1

    @property
    def settled(self) -> int:
        """How many maps the veto has named."""
        rt = self.rooms.get(PickBanKind.MAP)
        if rt is None:
            return 0
        entries = itertools.chain(self.past[PickBanKind.MAP].entries, rt.entries)
        return sum(entry.status == MapPoolEntryStatus.PICKED for entry in entries)

    def _whole(self, kind: PickBanKind) -> _Runtime:
        """The room with every round it played, as its rows would read."""
        rt, past = self.rooms[kind], self.past[kind]
        whole = replace(
            rt,
            steps=past.steps + rt.steps,
            submissions=past.submissions + rt.submissions,
            entries=past.entries + rt.entries,
        )
        pbr.project_entries(whole.entries, whole.steps, whole.submissions)
        return whole

    def _idle(self, kind: PickBanKind) -> bool:
        """The kind's room is open and waits for nobody."""
        rt = self.rooms.get(kind)
        return rt is not None and not rt.pick_ban.awaiting_choice and pbr.current_step(rt.steps, rt.submissions) is None

    def owing(self) -> tuple[PickBanKind, int] | None:
        """Whose answer the match waits for: on a blind step, the first team that has not locked."""
        for kind, rt in self._rooms():
            if rt.pick_ban.awaiting_choice:
                return kind, rt.pick_ban.pending_chooser_team_id
            step = pbr.current_step(rt.steps, rt.submissions)
            if step is not None:
                progress = pbr.step_progress(step, rt.submissions)
                return kind, next(actor for actor in step.acting_actors if not progress[actor]["locked"])
        return None

    def _rooms(self) -> Iterator[tuple[PickBanKind, _Runtime]]:
        return ((kind, self.rooms[kind]) for kind in KINDS if kind in self.rooms)

    # -- what happens without a captain -------------------------------------
    def advance(self) -> None:
        """Everything the engine does on its own, up to the next answer a captain owes."""
        while self.stop is None and any(move(kind) for kind in KINDS for move in (self._settle_step, self._open_next)):
            pass

    def _open_next(self, kind: PickBanKind) -> bool:
        """Open the kind's next round if the series owes it. Returns whether anything changed."""
        if kind not in self.configs or (kind in self.rooms and not self._idle(kind)):
            return False
        reached = self.reached
        if kind == PickBanKind.HERO and PickBanKind.MAP in self.configs:
            # As live (``map_round_settled``): a flat veto still going has already named the first maps.
            reached = min(reached, self.settled)
        if self.opened[kind] >= reached:
            if kind == PickBanKind.MAP and self.settled < reached:
                self.stop = self._unsettled()
                return True
            return False

        number = self.opened[kind] + 1
        pool = self.pools[kind]
        flat = not pool["progressive"]
        items = round_candidates(pool, None if flat else number)
        if items is None or (pool["mode"] == MapVetoMode.SLOTS and len(items) < SLOT_CANDIDATE_FLOOR):
            self.stop = _Stop("maps_missing", number, len(items or ()), kind)
            return True
        previous = self.winners[number - 2] if number > 1 else None
        rt = self.rooms.get(kind)
        if rt is not None:
            self._archive(kind, rt)
        past = self.past[kind]
        try:
            opener = engine.resolve_round_opener(
                rotation=round_rotation(
                    pool, self.rulesets[kind], number, kind=kind.value, best_of=self.encounter.best_of
                ),
                round_number=number,
                participants=SLOTS,
                session_opener=SLOTS[0],
                previous_round_winner=previous,
                previous_round_loser_choice=self.elected.pop(kind, None),
            )
        except engine.RotationNeedsChoice:
            rt.pick_ban.awaiting_choice = True
            rt.pick_ban.pending_chooser_team_id = _other(previous)
            return True
        opened = pbr.open_round(
            self.rulesets[kind],
            kind=kind.value,
            mode=pool["mode"],
            round=None if flat else number,
            best_of=self.encounter.best_of,
            items=items,
            groups=self.groups,
            steps=past.steps,
            submissions=past.submissions,
            played={entry.item_id for entry in past.entries if entry.status == MapPoolEntryStatus.PICKED},
            participants=SLOTS,
            opener=opener,
            prev_winner=previous,
        )
        if kind == PickBanKind.MAP and not flat:
            self.stop = self._shortfall(number, items, opened)
            if self.stop is not None:
                return True
        self._enter(kind, None if flat else number, opened)
        self.opened[kind] = self.encounter.best_of if flat else number
        return True

    def _archive(self, kind: PickBanKind, rt: _Runtime) -> None:
        """Close the round in play. Its untouched candidates leave the board, as ``advance_to_next_round`` drops them."""
        past = self.past[kind]
        past.applied += tuple(pbr.applied_items(rt.steps, rt.submissions))
        past.steps += rt.steps
        past.submissions += rt.submissions
        past.entries += [entry for entry in rt.entries if entry.status != MapPoolEntryStatus.AVAILABLE]
        rt.steps, rt.submissions, rt.entries = [], [], []

    def _enter(self, kind: PickBanKind, round_number: int | None, opened: pbr.OpenedRound) -> None:
        """Put the opened round on the kind's board, as ``PickBanSessionService`` writes it."""
        rt = self.rooms.get(kind)
        base = 0
        if rt is None:
            rt = self.rooms[kind] = _Runtime(
                pick_ban=PickBanSession(
                    id=KINDS.index(kind) + 1,
                    kind=kind,
                    first_team_id=SLOTS[0],
                    seed_source=VetoSeedSource.BRACKET_SLOT,
                    ruleset_json=self.configs[kind].ruleset_json,
                    slot_reserves_json=slot_reserves_of(self.configs[kind], best_of=self.encounter.best_of),
                    status=MapVetoSessionStatus.ACTIVE,
                    awaiting_choice=False,
                ),
                encounter=self.encounter,
                teams=self.teams,
                steps=[],
                entries=[],
                submissions=[],
                groups=self.groups,
                rosters=self.rosters,
            )
        else:
            base = (round_number or 0) * 1000
        entry = partial(_Entry, round=round_number)
        rt.entries = [
            entry(id=next(self._entry_ids), item_id=item_id, order=base + offset, status=MapPoolEntryStatus.AVAILABLE)
            for offset, item_id in enumerate(opened.candidates)
        ]
        for offset, ban in enumerate(opened.carried, start=len(opened.candidates)):
            actor_kind, actor = pbr.actor_columns(ban.actor)
            rt.entries.append(
                entry(
                    id=next(self._entry_ids),
                    item_id=ban.item_id,
                    order=base + offset,
                    status=MapPoolEntryStatus.BANNED,
                    picked_by_kind=actor_kind,
                    picked_by_team_id=actor,
                    carried_from_round=ban.from_round,
                )
            )
        rt.steps = opened.steps
        pick_ban_action_service._bind_side_actors(rt)

    def _ctx(self, rt: _Runtime, step: pbr.ResolvedStep, actor: int | None) -> pbr.RuntimeCtx:
        ctx = pick_ban_action_service._ctx(rt, step, actor)
        past = self.past[PickBanKind(rt.pick_ban.kind)].applied
        return replace(ctx, history=pbr.History(items=past + ctx.history.items)) if past else ctx

    def _settle_step(self, kind: PickBanKind) -> bool:
        """Resolve the kind's current step if it needs no captain. Returns whether anything changed."""
        rt = self.rooms.get(kind)
        if rt is None:
            return False
        step = pbr.current_step(rt.steps, rt.submissions)
        rt.pick_ban.status = MapVetoSessionStatus.COMPLETED if step is None else MapVetoSessionStatus.ACTIVE
        if step is None:
            return False
        if step.is_system:
            self._auto_answer(rt, step, None)
            return True
        if not pbr.ready_to_reveal(step, rt.submissions):
            return False
        pick_ban_action_service._reveal(rt, step)
        if step.action == "side_pick":
            assigned = pbr.assigned_sides(
                rt.steps, rt.submissions, side_codes(self.encounter), participants=SLOTS, round=step.round
            )
            taken = {slot: side for side, slot in assigned.items()}
            for line in self.lines[self._game(step.round or 1).id]:
                line.starting_side = taken.get(line.encounter_team_id)
            pick_ban_action_service._bind_side_actors(rt)
        if step.blind:
            pbr.project_entries(rt.entries, rt.steps, rt.submissions)
        return True

    def _auto_answer(self, rt: _Runtime, step: pbr.ResolvedStep, actor: int | None) -> None:
        items = self.choose(rt, step, actor, self._ctx(rt, step, actor))
        if rt.pick_ban.kind == PickBanKind.MAP and len(items) < step.count:
            self.stop = self._run_out(rt, step, len(items))
            return
        self._write(rt, step, actor, items, state=pbr.LOCKED if actor is not None else pbr.REVEALED)

    @staticmethod
    def _write(
        rt: _Runtime, step: pbr.ResolvedStep, actor: int | None, items: Iterable[Mapping[str, Any]], *, state: str
    ) -> None:
        row = pbr.actor_submission(rt.submissions, step.index, actor)
        answer = [_item(item) for item in items]
        if row is None:
            rt.submissions.append(_Submission(step.index, actor, answer, state))
        else:
            row.items_json, row.state = answer, state
        if not step.blind:  # a blind draft reaches the board only when it is revealed
            pbr.project_entries(rt.entries, rt.steps, rt.submissions)

    # -- games -------------------------------------------------------------
    def _game(self, position: int) -> EncounterGame:
        """The series' game at ``position``, seated and unplayed when it is new."""
        while len(self.games) < position:
            game = EncounterGame(
                id=len(self.games) + 1,
                position=len(self.games) + 1,
                state=EncounterGameState.PLANNED,
                result_version=0,
            )
            self.games.append(game)
            self.lines[game.id] = [EncounterGameTeam(game_id=game.id, encounter_team_id=slot) for slot in SLOTS]
        return self.games[position - 1]

    def _sync_games(self) -> None:
        """The games mirror the veto's picks; without a veto the series offers one unnamed game at a time."""
        if PickBanKind.MAP not in self.configs:
            if self.reached:
                self._game(self.reached)
            return
        if PickBanKind.MAP not in self.rooms:
            return
        rt = self._whole(PickBanKind.MAP)
        blocked = pick_ban_action_service._blocked_positions(rt)
        for position, entry in enumerate(engine.settled_in_order(rt.entries), start=1):
            game = self._game(position)
            game.map_id = entry.item_id
            if game.state == EncounterGameState.PLANNED and position not in blocked:
                game.state = EncounterGameState.AWAITING_RESULT

    # -- answers -----------------------------------------------------------
    def answer(self, kind: PickBanKind, slot: int) -> None:
        """Answer for a captain as the chooser would; a losing captain opens the next round themselves."""
        rt = self.rooms[kind]
        if rt.pick_ban.awaiting_choice:
            self.elect(kind, slot)
            return
        self._auto_answer(rt, pick_ban_action_service._require_step(rt), slot)

    def elect(self, kind: PickBanKind, opener: int) -> None:
        pick_ban = self.rooms[kind].pick_ban
        pick_ban.awaiting_choice = False
        pick_ban.pending_chooser_team_id = None
        self.elected[kind] = opener

    def report(self, winner: int) -> None:
        """Both captains agree on the map being played: 1:0."""
        game = self._game(self.reached)
        game.state = EncounterGameState.CONFIRMED
        game.result_source = EncounterGameResultSource.CAPTAIN_AGREEMENT
        game.result_version = 1
        for line in self.lines[game.id]:
            line.score = int(line.encounter_team_id == winner)
        self.winners.append(winner)
        self.standing = self._standing()

    def pass_unanswerable(self) -> bool:
        """An open step its captain has nothing to put on would hold a match without a clock forever: a hero room
        locks it as it stands, as the timer would, and a map room has run out. Returns whether anything changed."""
        owing = self.owing() if self.stop is None else None
        if owing is None or self.rooms[owing[0]].pick_ban.awaiting_choice:
            return False
        kind, slot = owing
        rt = self.rooms[kind]
        step = pick_ban_action_service._require_step(rt)
        if step.blind or step.action == "side_pick":
            return False
        row = pbr.actor_submission(rt.submissions, step.index, slot)
        draft = list(row.items_json) if row is not None else []
        one_more = step.model_copy(update={"count": len(draft) + 1})
        if len(pbr.random_fill(one_more, slot, draft, self._ctx(rt, step, slot), Random(0))) > len(draft):
            return False
        if kind == PickBanKind.MAP:
            self.stop = self._run_out(rt, step, 0)
        else:
            self._write(rt, step, slot, draft, state=pbr.LOCKED)
        return True

    def apply(self, move: Mapping[str, Any]) -> None:
        """One recorded answer, under the captain routes' own checks; 422 when the room would refuse it."""
        try:
            self._apply(move)
        except HTTPException as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=exc.detail) from exc

    def _apply(self, move: Mapping[str, Any]) -> None:
        room = pick_ban_action_service
        if self.stop is not None:
            raise _refused(
                Refusal(
                    "trial_maps_short",
                    f"The match cannot go on: map {self.stop.map} has too little to choose from",
                    map=self.stop.map,
                )
            )
        if move["type"] == "result":
            if not self.reached:
                raise _refused(Refusal("series_decided", "The series is already decided"))
            if self.owing() is not None:
                raise _refused(
                    Refusal(
                        "map_pick_ban_open",
                        f"Map {self.reached} is not played yet: its pick-ban is still going",
                        map=self.reached,
                    )
                )
            self.report(move["winner"])
            return
        kind = PickBanKind(move["kind"])
        rt = self.rooms.get(kind)
        if rt is None:
            raise _refused(Refusal("pick_ban_not_started", "Pick-ban session is not initialized"))
        if move["type"] == "elect_opener":
            if not rt.pick_ban.awaiting_choice:
                raise _refused(Refusal("opener_not_awaited", "No round is awaiting an opener choice"))
            self.elect(kind, move["first_team"])
            return
        slot = move["team"]
        step = room._require_step(rt)
        if move["type"] == "act":
            room._require_open(step)
            room._require_turn(rt, step, slot)
            items = room._with_item(
                self._whole(kind), step, slot, item_id=move["item_id"], target_player_id=move.get("target_player_id")
            )
            lock = len(items) >= step.count
        else:
            items, lock = [_item(item) for item in move["items"]], move["lock"]
            room._require_mix_members(self.encounter, [item.get("member_id") for item in items])
            room._require_drafted(step)
            room._require_turn(rt, step, slot)
            room._assert_valid(self._whole(kind), step, slot, items, final=lock)
        self._write(rt, step, slot, items, state=pbr.LOCKED if lock else pbr.DRAFT)

    # -- why the map rules stop --------------------------------------------
    def _shortfall(self, number: int, items: Sequence[int], opened: pbr.OpenedRound) -> _Stop | None:
        """Why map ``number`` cannot open on ``items``; ``None`` when it can."""
        mode = self.pools[PickBanKind.MAP]["mode"]
        short = pbr.shortage(mode, opened.candidates, opened.steps)
        if short is None:
            return None
        have, needed = short
        history = self.past[PickBanKind.MAP].applied
        if mode == MapVetoMode.SLOTS:
            return _Stop(_slot_code(have, items, history, self._round_ctx(number), self._phase(number)), number, have)
        spent = {ban.item_id for ban in opened.carried}
        spent.update(applied.item_id for applied in history if applied.action in ("pick", "decider"))
        if len(set(items) - spent) < needed:
            return _Stop("maps_short", number, len(items))
        modes = self._modes(number, items)
        if modes is not None and modes < number:
            return _Stop("modes_short", number, modes)
        return _Stop("no_maps_left", number, have)

    def _phase(self, number: int) -> pbr.Phase | None:
        """What the map rules say about map ``number``."""
        return pbr.select_phase(
            self.rulesets[PickBanKind.MAP],
            pbr.RoundCtx(round=number, best_of=self.encounter.best_of, kind=PickBanKind.MAP.value),
        )

    def _round_ctx(self, number: int) -> pbr.RuntimeCtx:
        """Map ``number``'s pool filter as if nothing were played yet."""
        return pbr.RuntimeCtx(
            kind=PickBanKind.MAP.value, round=number, best_of=self.encounter.best_of, groups=self.groups
        )

    def _modes(self, number: int, items: Sequence[int]) -> int | None:
        """How many modes the series can draw on where map ``number`` may not repeat one; ``None`` where it may."""
        phase = self._phase(number)
        if phase is None or not _bars_played_modes(phase.pool_filter):
            return None
        ctx = self._round_ctx(number)
        return len({ctx.group_of(item) for item in pbr.filter_pool(phase.pool_filter, items, ctx)} - {None})

    def _run_out(self, rt: _Runtime, step: pbr.ResolvedStep, have: int) -> _Stop:
        """A step of the map room ``have`` items short of its count."""
        items = self.pools[PickBanKind.MAP]["items"]
        if step.round is None and pbr.shortage(MapVetoMode.POOL, items, rt.steps) is not None:
            return _Stop("maps_short", self.settled + 1, len(items))
        return _Stop("no_maps_left", step.round or self.settled + 1, have)

    def _unsettled(self) -> _Stop:
        """The veto is over and the series' next map has no name."""
        pool = self.pools[PickBanKind.MAP]
        if not pool["progressive"] and len(pool["items"]) < self.encounter.best_of:
            return _Stop("maps_short", self.settled + 1, len(pool["items"]))
        left = sum(
            entry.status == MapPoolEntryStatus.AVAILABLE and entry.round in (None, self.settled + 1)
            for entry in self.rooms[PickBanKind.MAP].entries
        )
        return _Stop("no_maps_left", self.settled + 1, left)

    # -- rendering ---------------------------------------------------------
    def state(self, kind: PickBanKind, viewer: int | None) -> dict[str, Any]:
        """The kind's room on ``viewer``'s screen."""
        self._sync_games()
        if kind not in self.rooms:
            config = self.configs.get(kind)
            reason = (
                REASON_NOT_CONFIGURED
                if config is None
                else unavailable_reason_for(
                    self.encounter,
                    kind,
                    config,
                    seats_complete=True,
                    live=True,
                    all_ready=True,
                    map_round_one_settled=False,
                )
            )
            playable = (
                playable_heroes(config.ruleset_json, best_of=self.encounter.best_of) if config is not None else ()
            )
            state = build_unavailable_state(reason, readiness=dict(_READY), playable=playable)
        else:
            rt = self._whole(kind)
            targets = None
            if any(step.target is not None for step in rt.steps):
                targets = {
                    str(slot): [
                        serialize_target(
                            player, DEFAULT_GRID, PersonDisplayRead.build(canonical=None, snapshot=player.name)
                        )
                        for player in players
                    ]
                    for slot, players in self.rosters.items()
                }
            state = pick_ban_action_service.render_state(
                rt,
                readiness=dict(_READY),
                viewer=viewer,
                targets=targets,
                starting_sides=pick_ban_action_service._sides_state(rt, self.games, self.lines),
                live=False,
            )
        if kind == PickBanKind.MAP:
            state["games"] = [encounter_game_service.serialize(game, self.lines[game.id], []) for game in self.games]
            state["series"] = serialize_series(self.standing)
        return state


def _other(slot: int) -> int:
    return SLOTS[1] if slot == SLOTS[0] else SLOTS[0]


def _refused(detail: Refusal) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=detail)


def _slot_code(
    have: int,
    items: Sequence[int],
    history: Iterable[pbr.AppliedItem],
    ctx: pbr.RuntimeCtx,
    phase: pbr.Phase | None,
) -> str:
    """How a slot left with ``have`` candidates is named: banned out when it would have enough had nobody banned."""
    if have >= SLOT_CANDIDATE_FLOOR or phase is None:
        return "no_maps_left"
    unbanned = replace(ctx, history=pbr.History(items=tuple(row for row in history if row.action != "ban")))
    enough = len(pbr.filter_pool(phase.pool_filter, items, unbanned)) >= SLOT_CANDIDATE_FLOOR
    return "maps_banned_out" if enough else "no_maps_left"


def _bars_played_modes(tree: Mapping[str, Any]) -> bool:
    """Whether the condition reads the modes the whole series has already played."""
    if tree.get("type") == "group_picked_by":
        return tree["params"].get("scope") == "series"
    children = [*tree.get("AND", ()), *tree.get("OR", ()), *([tree["NOT"]] if "NOT" in tree else [])]
    return any(_bars_played_modes(child) for child in children)


def _play_out(match: _Match, winners: Sequence[int], *, last: int | None = None) -> None:
    """Every answer from the match's chooser, every result from ``winners``, then in turn, slot 1 first; up to the
    veto of map ``last``, or to the end."""
    while True:
        match.advance()
        if match.stop is not None:
            return
        owing = match.owing()
        if owing is not None:
            match.answer(*owing)
        elif match.reached and match.reached != last:
            past = match.standing.games - len(winners)
            match.report(winners[match.standing.games] if past < 0 else SLOTS[past % 2])
        else:
            return


def _replay(match: _Match, moves: Iterable[Mapping[str, Any]]) -> None:
    """The recorded answers in order, then up to the next one a captain owes."""

    def settle() -> None:
        match.advance()
        while match.pass_unanswerable():
            match.advance()

    settle()
    for move in moves:
        match.apply(move)
        settle()


# ── choosers ─────────────────────────────────────────────────────────────────


def _seeded(seed: int) -> Chooser:
    """Random answers, one stream per step and actor: a map's draws do not depend on how later maps went, nor on
    whether the captains' answers were drawn or replayed."""

    def choose(rt: _Runtime, step: pbr.ResolvedStep, actor: int | None, ctx: pbr.RuntimeCtx) -> list[dict[str, Any]]:
        rng = Random(f"{seed}:{rt.pick_ban.kind}:{step.round}:{step.index}:{actor}")
        if step.is_system:
            return pbr.resolve_system_step(step, ctx, rng)
        if step.action == "side_pick":
            return [{"item_id": rng.randrange(len(side_codes(rt.encounter)))}]
        return pbr.random_fill(step, actor, [], ctx, rng)

    return choose


def _preferring(rank: Callable[[str, int, Counter[str | None], pbr.RuntimeCtx], Any]) -> Chooser:
    """The answers that ``rank`` lowest: ``(action, item, sizes of the modes still on offer, ctx)``."""

    def choose(rt: _Runtime, step: pbr.ResolvedStep, actor: int | None, ctx: pbr.RuntimeCtx) -> list[dict[str, Any]]:
        if step.action == "side_pick":
            return [{"item_id": 0}]
        sizes = Counter(ctx.group_of(item_id) for item_id in ctx.available_item_ids)
        items: list[dict[str, Any]] = []
        for item_id in sorted(
            pbr.eligible_items(step, actor, ctx).item_ids, key=lambda item_id: rank(step.action, item_id, sizes, ctx)
        ):
            if len(items) == step.count:
                break
            if not pbr.validate_items(step, actor, [*items, {"item_id": item_id}], ctx):
                items.append({"item_id": item_id})
        return items

    return choose


class _Unsearched(Exception):
    """The slots were not searched to the end: the rules limit who bans what, or the work ran out."""


@dataclass(slots=True)
class _Work:
    """What is left of a budget, in units of about 10 microseconds."""

    left: int

    def take(self, amount: int) -> bool:
        self.left -= amount
        return self.left >= 0


@dataclass(frozen=True, slots=True)
class _Take:
    """One step of a slot's round: anybody takes anything still on offer."""

    action: str
    #: How many different items it can come to, fewest and most: a blind step's drafts may overlap.
    fewest: int
    most: int
    #: Unique in the series.
    index: int
    #: The last map its bans cover.
    until: float


def _takes(phase: pbr.Phase | None, number: int, candidates: int) -> list[_Take]:
    """The round map ``number`` plays on ``candidates``; :class:`_Unsearched` when its steps limit the choice."""
    if phase is None:
        return []
    if phase.generator:
        return [
            _Take("ban", max(candidates - 1, 0), max(candidates - 1, 0), number * 1000, number),
            _Take("decider", 1, 1, number * 1000 + 1, number),
        ]
    takes: list[_Take] = []
    for index, step in enumerate(phase.steps, start=number * 1000):
        if step.action == "side_pick":
            continue
        picks = step.action in ("pick", "decider")
        if step.eligible or step.constraints or (step.blind and picks):
            raise _Unsearched
        most = step.count * (2 if step.actors == "both" else 1)
        fewest = most if not step.blind else step.count if step.min is None else step.min
        until = float("inf") if step.lifetime is None else number + step.lifetime - 1
        takes.append(_Take(step.action, fewest, most, index, until if step.action == "ban" else number))
    return takes


@dataclass(frozen=True, slots=True)
class _Memory:
    """What the pool filters and the lasting bans of a slot table still read of a map once it is over."""

    #: History leaf -> whether it also asks how long ago.
    leaves: dict[str, bool]
    groups: Mapping[int, str | None]
    #: Step index -> the last map its bans cover.
    until: dict[int, float] = field(default_factory=dict)

    def fact(self, applied: pbr.AppliedItem, later: set[int]) -> tuple[Any, ...] | None:
        """``applied`` as the maps offering ``later`` can tell it from another; ``None`` when they cannot."""
        by_item, by_group = (
            ("banned_by", "group_banned_by") if applied.action == "ban" else ("picked_by", "group_picked_by")
        )
        until = self.until.get(applied.step_index, 0)
        lasts = until if until > (applied.round or 0) else 0
        facts: list[Any] = []
        if applied.item_id in later and (by_item in self.leaves or lasts):
            facts += [applied.item_id, lasts, applied.round if self.leaves.get(by_item) else None]
        if by_group in self.leaves:
            facts += [self.groups.get(applied.item_id), applied.round if self.leaves[by_group] else None]
        return (applied.action, *facts) if facts else None


def _history_leaves(ruleset: pbr.Ruleset) -> dict[str, bool]:
    leaves: dict[str, bool] = {}
    nodes: list[Any] = [phase.pool_filter for phase in ruleset.phases]
    while nodes:
        node = nodes.pop()
        if not node:
            continue
        params = node.get("params") or {}
        if "scope" in params:
            leaves[node["type"]] = leaves.get(node["type"], False) or params["scope"] == "previous_round"
        nodes += [*node.get("AND", ()), *node.get("OR", ()), node.get("NOT")]
    return leaves


def _search_slots(
    config: PickBanConfig, ruleset: pbr.Ruleset, best_of: int, *, groups: Mapping[int, str | None], work: _Work
) -> _Stop | None:
    """The first map the captains can leave with too few candidates, at its fewest; ``None`` when there is none.

    Exhaustive: map by map, over every set of facts the maps before can leave behind. Only what a later slot offers
    too is ever read again, so most ways to play a map leave the same facts and the sets stay few. Past
    :data:`SEARCH_WORK`, or where a step limits who takes what, it gives up with :class:`_Unsearched`: the caller then
    tries the few targeted plays of :func:`_attacks`, which can miss a dead end but never invent one.
    """
    budget = _Work(SEARCH_WORK)

    def spend(amount: int) -> None:
        if not budget.take(amount) or not work.take(amount):
            raise _Unsearched

    loads = {
        id(phase): pbr.rules_load(raw) for phase, raw in zip(ruleset.phases, config.ruleset_json["phases"], strict=True)
    }
    cells = [[item.item_id for item in slot.items] for slot in sorted(config.slots, key=lambda slot: slot.position)]
    cells = cells[:best_of]
    kind = PickBanKind.MAP.value
    memory = _Memory(_history_leaves(ruleset), groups)
    settled = 0
    pasts: list[tuple[pbr.AppliedItem, ...]] = [()]
    for number, cell in enumerate(cells, start=1):
        phase = pbr.select_phase(ruleset, pbr.RoundCtx(round=number, best_of=best_of, kind=kind))
        later = {item_id for after in cells[number:] for item_id in after}
        worst: _Stop | None = None
        kept: dict[frozenset[Any], tuple[pbr.AppliedItem, ...]] = {}
        for past in pasts:
            spend(1 + len(cell) * loads.get(id(phase), 0) // 10)
            lasting = {row.item_id for row in past if memory.until[row.step_index] >= number}
            ctx = pbr.RuntimeCtx(
                kind=kind, round=number, best_of=best_of, groups=groups, history=pbr.History(items=past)
            )
            offered = pbr.filter_pool(phase.pool_filter, cell, ctx) if phase is not None else cell
            candidates = [item_id for item_id in offered if item_id not in lasting]
            have = len(candidates)
            takes = _takes(phase, number, have)
            named = settled + sum(take.most for take in takes if take.action in ("pick", "decider"))
            if have < max(SLOT_CANDIDATE_FLOOR, sum(take.most for take in takes)) or named < number:
                if worst is None or have < worst.have:
                    worst = _Stop(_slot_code(have, cell, past, ctx, phase), number, have)
            if worst is not None:
                continue
            memory.until.update({take.index: take.until for take in takes})
            for played in _slot_outcomes(takes, candidates, number, memory, later, spend):
                facts = {fact: row for row in (*past, *played) if (fact := memory.fact(row, later)) is not None}
                kept.setdefault(frozenset(facts), tuple(facts.values()))
        if worst is not None:
            return worst
        settled = named
        pasts = list(kept.values())
    return None


def _slot_outcomes(
    takes: Sequence[_Take],
    candidates: Sequence[int],
    number: int,
    memory: _Memory,
    later: set[int],
    spend: Callable[[int], None],
) -> Iterable[tuple[pbr.AppliedItem, ...]]:
    """Every way one map can go, as what it leaves on record; ways the later maps cannot tell apart come once."""
    ways: dict[Any, tuple[tuple[pbr.AppliedItem, ...], frozenset[int]]] = {None: ((), frozenset(candidates))}
    for take in takes:
        grown: dict[Any, tuple[tuple[pbr.AppliedItem, ...], frozenset[int]]] = {}
        for played, left in ways.values():
            for size in range(take.fewest, take.most + 1):
                for drawn in itertools.combinations(sorted(left), size):
                    spend(1)
                    rows = [pbr.AppliedItem(take.index, number, None, take.action, item_id) for item_id in drawn]
                    told = tuple(row for row in rows if memory.fact(row, later) is not None)
                    rest = left.difference(drawn)
                    key = rest, frozenset(memory.fact(row, later) for row in (*played, *told))
                    grown.setdefault(key, ((*played, *told), rest))
        ways = grown
    return (played for played, _ in ways.values())


def _attacks(config: PickBanConfig, ruleset: pbr.Ruleset, best_of: int) -> Iterator[tuple[Chooser, int]]:
    """The plays that can leave a map of the series without maps, each with the last map it is after, in order."""
    if config.mode == MapVetoMode.SLOTS:
        cells = [
            {item.item_id for item in slot.items} for slot in sorted(config.slots, key=lambda slot: slot.position)
        ][:best_of]
        # Without a filter or a ban that outlives its map nothing crosses from one slot to the next.
        remembers = any(
            phase.pool_filter or any(step.action == "ban" and step.lifetime != 1 for step in phase.steps)
            for phase in ruleset.phases
        )
        for index, cell in enumerate(cells):
            if not remembers or not any(cell & earlier for earlier in cells[:index]):
                continue
            # A map to be banned out goes first while its last earlier slot is the nearest: later it cannot be.
            last_chance = {item_id: number for number, earlier in enumerate(cells[:index]) for item_id in earlier}
            rank = partial(_out_of_slot, cell, last_chance)
            yield _preferring(rank), index + 1
        # Rules can also stop with every slot untouched: a phase that covers no map, more steps than candidates.
        yield _preferring(lambda action, item_id, sizes, ctx: 0), best_of
        return

    def by_mode(picks_smallest: bool) -> Chooser:
        def rank(action: str, item_id: int, sizes: Counter[str | None], ctx: pbr.RuntimeCtx) -> tuple[bool, int, str]:
            group = ctx.group_of(item_id)
            smallest = picks_smallest or action != "pick"
            return group is None, sizes[group] if smallest else -sizes[group], group or ""

        return _preferring(rank)

    # Bans wipe out the smallest mode; which mode a pick should burn depends on the rules, so both ends are tried.
    yield by_mode(True), best_of
    if config.mode == MapVetoMode.PROGRESSIVE:
        yield by_mode(False), best_of


def _out_of_slot(
    cell: set[int],
    last_chance: Mapping[int, int],
    action: str,
    item_id: int,
    sizes: Counter[str | None],
    ctx: pbr.RuntimeCtx,
) -> tuple[bool, int]:
    return item_id not in cell, last_chance.get(item_id, 0)


# ── the check and the trial ──────────────────────────────────────────────────


def _governing(configs: Iterable[PickBanConfig], entry: Mapping[str, Any]) -> dict[PickBanKind, PickBanConfig | None]:
    """The row of each kind the cascade gives the round."""
    rows = list(configs)
    return {
        kind: pick_config(
            [config for config in rows if config.kind == kind],
            stage_id=entry["stage_id"],
            round=entry["round"],
            third_place=entry["third_place"],
        )
        for kind in KINDS
    }


def _is_refused(config: PickBanConfig, discipline: str, vocabulary: Mapping[PickBanKind, Sequence[str]]) -> bool:
    """Whether a save would refuse the row's rules: a row without a pool may have no phase (it is closed), and that is
    all it is excused from."""
    pooled = bool(config.items or config.slots)
    return any(
        issue.severity == "error" and (pooled or issue.code != "phases_empty")
        for issue in pbr.validate_ruleset(
            config.ruleset_json,
            kind=str(config.kind),
            mode=str(config.mode),
            discipline=discipline,
            groups=vocabulary.get(config.kind),
        )
    )


def _problem(entry: Mapping[str, Any], code: str, *, kind: PickBanKind = PickBanKind.MAP) -> dict[str, Any]:
    return {
        "code": code,
        "kind": kind.value,
        "stage_id": entry["stage_id"],
        "round": entry["round"],
        "third_place": entry["third_place"],
        "map": None,
        "have": None,
    }


def _stopped(entry: Mapping[str, Any], stop: _Stop) -> dict[str, Any]:
    return {**_problem(entry, stop.code, kind=stop.kind), "map": stop.map, "have": stop.have}


def _empty_slots(config: PickBanConfig, best_of: int) -> list[_Stop]:
    """The maps of the series a slot table holds too little for, up to :data:`LISTED_MAPS`."""
    if config.mode != MapVetoMode.SLOTS:
        return []
    filled = [len(slot.items) for slot in sorted(config.slots, key=lambda slot: slot.position)]
    counts = [*filled, *[0] * LISTED_MAPS][: min(best_of, max(len(filled), LISTED_MAPS))]
    return [
        _Stop("maps_missing", number, have, PickBanKind(config.kind))
        for number, have in enumerate(counts, start=1)
        if have < SLOT_CANDIDATE_FLOOR
    ]


def _series_steps(configs: Iterable[PickBanConfig], best_of: int) -> int:
    """At least as many steps as a series under ``configs`` resolves, known before any is played."""
    rows = list(configs)
    maps = best_of
    for config in rows:
        if config.kind == PickBanKind.MAP:
            # No map is played twice out of a shared pool, nor past the last slot: the series stops on the next one.
            maps = min(maps, 1 + (len(config.slots) if config.mode == MapVetoMode.SLOTS else len(config.items)))
    total = maps
    for config in rows:
        ruleset = pbr.parse_ruleset(config.ruleset_json)
        longest = max([len(config.items), *(len(slot.items) for slot in config.slots)], default=0)
        progressive = rounds_are_progressive(config, PickBanKind(config.kind))
        for number in range(1, maps + 1 if progressive else 2):
            phase = pbr.select_phase(ruleset, pbr.RoundCtx(round=number, best_of=best_of, kind=str(config.kind)))
            if phase is not None:
                total += longest if phase.generator else len(phase.steps)
    return total


def _short_pool(config: PickBanConfig, ruleset: pbr.Ruleset, best_of: int) -> _Stop | None:
    """What arithmetic alone says of a shared list."""
    pool = len(config.items)
    if config.mode == MapVetoMode.PROGRESSIVE:
        unserved = pbr.first_unserved_map(ruleset, pool_size=pool, best_of=best_of)
        return _Stop("maps_short", unserved[0], pool) if unserved is not None else None
    return _Stop("maps_short", pool + 1, pool) if pool < best_of else None


def _map_stops(
    config: PickBanConfig, best_of: int, *, discipline: str, groups: Mapping[int, str | None], work: _Work
) -> list[_Stop]:
    """Every empty map of a slot table, else the first map the rules can be driven out of maps on."""
    if missing := _empty_slots(config, best_of):
        return missing
    ruleset = pbr.parse_ruleset(config.ruleset_json)
    if config.mode == MapVetoMode.SLOTS:
        try:
            stop = _search_slots(config, ruleset, best_of, groups=groups, work=work)
        except _Unsearched:
            pass
        else:
            return [stop] if stop is not None else []
    steps = _series_steps([config], best_of)
    first: _Stop | None = None
    for choose, last in _attacks(config, ruleset, best_of):
        if first is not None and first.map <= last and config.mode == MapVetoMode.SLOTS:
            break  # the attacks come in order: a later one finds no earlier map
        if not work.take(steps * PLAYED_STEP):
            if first is None and config.mode != MapVetoMode.SLOTS:
                first = _short_pool(config, ruleset, best_of)
            break
        match = _Match({PickBanKind.MAP: config}, best_of=best_of, discipline=discipline, groups=groups, choose=choose)
        _play_out(match, (), last=last)
        if match.stop is not None and (first is None or match.stop.map < first.map):
            first = match.stop
    return [first] if first is not None else []


def plan_problems(
    configs: Iterable[PickBanConfig],
    rounds: Iterable[Mapping[str, Any]],
    *,
    discipline: str,
    groups: Mapping[int, str | None],
    vocabulary: Mapping[PickBanKind, Sequence[str]] | None = None,
) -> list[dict[str, Any]]:
    """Why the pre-game room of any of ``rounds`` would not open, or would stop midway.

    ``configs`` are the tournament's rows, saved or drafted, with their pools loaded as a room reads them; ``rounds``
    are ``{stage_id, round, third_place, best_of}``; ``groups`` is ``{item_id: group}`` of the map pools.
    ``vocabulary`` is what a condition may name per kind; without it a map condition's modes are not checked.
    Each distinct (row, series length) is played once, not once per round, and all of them on one budget
    (:data:`PLAN_WORK`, far above any real tournament). Past it a series is no longer played, and only what shows at a
    glance is reported: refused rules, empty slots, fewer maps than the series.
    """
    rows = list(configs)
    work = _Work(PLAN_WORK)
    refused: dict[int, bool] = {}
    stops: dict[tuple[int, int], list[_Stop]] = {}
    problems: list[dict[str, Any]] = []

    def is_refused(config: PickBanConfig | None) -> bool:
        if config is None:
            return False
        if id(config) not in refused:
            refused[id(config)] = _is_refused(config, discipline, vocabulary or {})
        return refused[id(config)]

    for entry in rounds:
        governing = _governing(rows, entry)
        maps, heroes = governing[PickBanKind.MAP], governing[PickBanKind.HERO]
        if maps is None and (heroes is None or not has_pool(heroes)):
            problems.append(_problem(entry, "not_configured"))
        problems += [
            _problem(entry, "ruleset_invalid", kind=kind) for kind, config in governing.items() if is_refused(config)
        ]
        if maps is not None and not closes(maps) and not is_refused(maps):
            key = id(maps), entry["best_of"]
            if key not in stops:
                stops[key] = _map_stops(maps, entry["best_of"], discipline=discipline, groups=groups, work=work)
            problems += [_stopped(entry, stop) for stop in stops[key]]
        # Without a table a hero row is a template and opens no room; with one, a thin slot keeps the room shut.
        if heroes is not None and has_pool(heroes) and not is_refused(heroes):
            problems += [_stopped(entry, stop) for stop in _empty_slots(heroes, entry["best_of"])]
    return problems


def _line_ups(slots: Mapping[str, int] | None, discipline: str) -> dict[int, list[RosterlessTarget]]:
    """Two made-up teams of the tournament's format: what a per-player ban names."""
    dimension = discipline_spec(discipline).rated_dimension.code
    seats = [
        (role if role != FLEX_SLOT_CODE else None, number)
        for role, count in (slots or _DEFAULT_ROSTER).items()
        for number in range(1, count + 1)
    ]
    return {
        slot: [
            RosterlessTarget(
                id=slot * 100 + index,
                name=f"{(role or 'player').capitalize()} {number}",
                rank=None,
                is_substitution=False,
                role=role,
                role_ref=RoleRef.of(dimension, role),
            )
            for index, (role, number) in enumerate(seats, start=1)
        ]
        for slot in SLOTS
    }


def play_trial(
    configs: Iterable[PickBanConfig],
    entry: Mapping[str, Any],
    *,
    winners: Sequence[int],
    seed: int,
    moves: Iterable[Mapping[str, Any]] | None,
    discipline: str,
    groups: Mapping[int, str | None],
    roster: Mapping[str, int] | None,
    vocabulary: Mapping[PickBanKind, Sequence[str]] | None = None,
) -> dict[str, Any]:
    """The round ``entry`` played under ``configs``: ``{map, hero, dead_end}``, both rooms as a captain's screen reads
    them. Arguments shared with :func:`plan_problems` mean the same; ``groups`` covers the hero pools too.

    ``moves=None`` plays it all, answers drawn from ``seed`` and results from ``winners``; a list is replayed and the
    match waits for the next answer. A kind with no rules, closed rules or rules the engine refuses sits out. Longer
    than :data:`TRIAL_STEPS`, the match is a 422 ``trial_too_long``.
    """
    governing = {
        kind: config
        for kind, config in _governing(configs, entry).items()
        if config is not None
        and not closes(config)
        and (kind == PickBanKind.MAP or has_pool(config))
        and not _is_refused(config, discipline, vocabulary or {})
    }
    if _series_steps(governing.values(), entry["best_of"]) > TRIAL_STEPS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=[
                ApiExc(code="trial_too_long", msg=f"A best-of-{entry['best_of']} under these rules is too long to play")
            ],
        )
    match = _Match(
        governing,
        best_of=entry["best_of"],
        discipline=discipline,
        groups=groups,
        choose=_seeded(seed),
        rosters=_line_ups(roster, discipline),
    )
    if moves is None:
        _play_out(match, winners)
    else:
        _replay(match, moves)
    owing = match.owing() if match.stop is None else None
    viewer = owing[1] if owing is not None else None
    return {
        **{kind.value: match.state(kind, viewer) for kind in KINDS},
        "dead_end": _stopped(entry, match.stop) if match.stop is not None else None,
    }
