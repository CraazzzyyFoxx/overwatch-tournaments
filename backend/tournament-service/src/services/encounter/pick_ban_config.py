"""``PickBanConfig`` CRUD, validation and serialization for both kinds.

The organizer-facing half of the pick-ban domain: the list/get/upsert/delete of
the config rows that :mod:`pick_ban_session` later cascade-resolves onto an
encounter, plus the body validation and the wire shape those rows are written
and read through.

The rules themselves are a document validated by the pure engine
(:mod:`shared.domain.pick_ban_rules`); what stays here is everything the engine
cannot know -- the POOL the rules will be played out of, the cascade
coordinates, and the DB vocabulary of item groups.

The cascade RESOLUTION (which of these configs applies to a given encounter)
is the session's question, not this module's, and stays in
``pick_ban_session.resolve_config_at_level``.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from collections.abc import Collection, Iterable, Sequence
from copy import deepcopy
from dataclasses import dataclass, field, replace
from typing import Any

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core import http_status as status
from shared.core.enums import (
    FirstBanRotation,
    FirstPickRule,
    MapVetoMode,
    PickBanKind,
    StageType,
)
from shared.core.errors import ApiExc, Refusal
from shared.core.errors import BaseAPIException as HTTPException
from shared.disciplines import DISCIPLINES, DisciplineSpec
from shared.domain import pick_ban_rules as pbr
from shared.domain.bracket_roles import third_place_condition
from shared.domain.pick_ban_config import ends_cascade, pick_config
from shared.models.catalog.entity import CatalogEntity
from shared.models.encounter.encounter import Encounter
from shared.models.identity.auth_user import AuthUser
from shared.models.tournament.bracket_encounter import BracketEncounter
from shared.models.tournament.pick_ban import (
    PickBanConfig,
    PickBanConfigItem,
    PickBanConfigSlot,
    PickBanConfigSlotItem,
)
from shared.models.tournament.stage import Stage
from shared.models.tournament.tournament import Tournament
from shared.repository import PickBanConfigRepository, StageRepository, TournamentRepository
from shared.repository.pick_ban import CONFIG_POOL_LOAD
from shared.services.scrim_scope import is_scrim_container
from shared.services.team_format import tournament_slot_shape
from src.services.encounter.veto_session import SLOT_CANDIDATE_FLOOR
from src.services.tournament.sources import list_past_tournaments

#: ``detail["code"]`` of the 422 a ruleset with validation errors raises. The
#: constructor branches on it to paint the offending fields.
RULESET_INVALID = "ruleset_invalid"


@dataclass(frozen=True)
class SlotSpec:
    """One slot of a slot-mode upsert, as plain data.

    A value type rather than the transport's pydantic body model: the service
    must not import from ``rpc/``, and every caller of the upsert agrees on
    "candidates + optional reserve" and nothing else. ``position`` is absent on
    purpose -- list order IS the position, assigned 1-based by
    :func:`_new_config`.
    """

    candidates: list[int] = field(default_factory=list)
    reserve_item_id: int | None = None


@dataclass(frozen=True)
class ConfigSpec:
    """One config row as a save states it: its cascade level, its rules and its pool, as plain data."""

    kind: PickBanKind
    mode: MapVetoMode
    ruleset: Any
    stage_id: int | None = None
    round: int | None = None
    third_place: bool = False
    first_pick_rule: FirstPickRule = FirstPickRule.HIGHER_SEED
    first_ban_rotation: FirstBanRotation = FirstBanRotation.FIXED
    item_ids: list[int] = field(default_factory=list)
    slots: Sequence[SlotSpec] = ()


# ── item groups (the DB half of the engine's vocabulary) ─────────────────────


def installed_discipline(discipline: str) -> DisciplineSpec:
    """The module behind ``discipline``; 404 ``discipline_not_installed`` for a code nobody declares.

    Never the registry's side-less stand-in: a catalog, vocabulary or save for a game that is not installed must fail,
    not quietly answer with an empty vocabulary."""
    spec = DISCIPLINES.get(discipline)
    if spec is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=[ApiExc(code="discipline_not_installed", msg=f"Discipline {discipline!r} is not installed")],
        )
    return spec


async def tournament_discipline(session: AsyncSession, tournament_id: int) -> str:
    """The tournament's discipline code: the owner scope every rule, group and pool of its configs is read in."""
    code = await session.scalar(select(Tournament.discipline).where(Tournament.id == tournament_id))
    if code is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tournament not found")
    return str(code)


async def group_vocabulary(session: AsyncSession, kind: PickBanKind, discipline: str) -> list[str]:
    """Every ``item_group`` value a condition of this kind may name in ``discipline``.

    The engine is pure and cannot know them: a character's group is its class, which is the discipline module's
    declared ``character_classes`` (never an assigned player role), but a map's group is its gamemode slug, which is
    catalog data an admin edits -- and a game that declares no ``mode`` kind (League) has none. Both the catalog op
    (what the constructor offers) and the upsert validation (what it accepts) read the vocabulary from here so the
    editor can never author a group the validator then refuses.
    """
    spec = installed_discipline(discipline)
    if kind == PickBanKind.HERO:
        return [group for group in (pbr.normalize_group(name) for name in spec.character_classes) if group]
    if "mode" not in spec.kinds:
        return []
    slugs = await session.scalars(
        select(CatalogEntity.slug)
        .where(CatalogEntity.kind == "mode", CatalogEntity.discipline == discipline)
        .order_by(CatalogEntity.slug)
    )
    return [group for group in (pbr.normalize_group(slug) for slug in slugs) if group]


async def assert_pool_in_discipline(
    session: AsyncSession,
    *,
    kind: PickBanKind,
    discipline: str,
    item_ids: Sequence[int],
    slots: Sequence[tuple[Sequence[int], int | None]],
) -> set[int]:
    """Every pool id (flat items, slot candidates and reserves) is a catalog row of ``discipline`` and of the
    kind's catalog (a character for the hero kind, a map for the map kind); 422 ``pool_item_not_in_catalog``
    otherwise. A map pool's flat items may also name the discipline's modes when it declares the ``mode`` kind: ingest
    then admits only logs of those modes, and a room never offers a mode as a map (``CONFIG_ROOM_LOAD``). Returns
    those mode items. The shared save boundary: the admin upsert and the scrim custom pool both go through it."""
    wanted = set(item_ids)
    for candidates, reserve in slots:
        wanted.update(candidates)
        if reserve is not None:
            wanted.add(reserve)
    if not wanted:
        return set()
    found = set(
        await session.scalars(
            select(CatalogEntity.id).where(
                CatalogEntity.id.in_(wanted),
                CatalogEntity.kind == ("character" if kind == PickBanKind.HERO else "map"),
                CatalogEntity.discipline == discipline,
            )
        )
    )
    modes: set[int] = set()
    flat = set(item_ids) - found
    if kind == PickBanKind.MAP and flat and "mode" in installed_discipline(discipline).kinds:
        modes = set(
            await session.scalars(
                select(CatalogEntity.id).where(
                    CatalogEntity.id.in_(flat),
                    CatalogEntity.kind == "mode",
                    CatalogEntity.discipline == discipline,
                )
            )
        )
    if missing := sorted(wanted - found - modes):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=[
                ApiExc(
                    code="pool_item_not_in_catalog",
                    msg=f"Not a {discipline} {kind.value} catalog item: {', '.join(str(item) for item in missing)}",
                )
            ],
        )
    return modes


async def scope_best_of(
    session: AsyncSession,
    *,
    tournament_id: int,
    kind: PickBanKind,
    stage_id: int | None,
    round: int | None,
    third_place: bool = False,
) -> int | None:
    """The longest series a config saved at this cascade level would play.

    Read off the generated bracket: every encounter the level covers, minus those a narrower pooled or closed config
    takes away (they never reach this one). ``None`` before the bracket exists -- the editor's preview is the check then.
    """
    query = (
        select(
            BracketEncounter.stage_id,
            BracketEncounter.round,
            Encounter.best_of,
            third_place_condition(BracketEncounter.encounter_id, BracketEncounter.round),
        )
        .join(Encounter, Encounter.id == BracketEncounter.encounter_id)
        .where(BracketEncounter.tournament_id == tournament_id)
    )
    if stage_id is not None:
        query = query.where(BracketEncounter.stage_id == stage_id)
    if round is not None:
        query = query.where(
            BracketEncounter.round == round,
            third_place_condition(BracketEncounter.encounter_id, BracketEncounter.round) == third_place,
        )
    level = 0 if stage_id is None else 1 if round is None else 2
    narrower = [
        config
        for config in await pick_ban_config_service.list_configs(session, tournament_id=tournament_id, kind=kind)
        if ends_cascade(config) and (0 if config.stage_id is None else 1 if config.round is None else 2) > level
    ]
    lengths = [
        best_of
        for encounter_stage, encounter_round, best_of, encounter_third_place in (await session.execute(query)).all()
        if pick_config(narrower, stage_id=encounter_stage, round=encounter_round, third_place=encounter_third_place)
        is None
    ]
    return max(lengths, default=None)


async def validate_config(
    session: AsyncSession,
    *,
    kind: PickBanKind,
    mode: MapVetoMode,
    ruleset: Any,
    item_ids: Sequence[int],
    slots: Sequence[tuple[Sequence[int], int | None]],
    stage_id: int | None,
    round: int | None,
    discipline: str,
    third_place: bool = False,
    tournament_id: int | None = None,
    complete: bool = True,
) -> None:
    """The whole save gate of a config body: the pool's and the rules' playable heroes' membership in the discipline's
    catalog, the ruleset against the discipline's group vocabulary, and the pool's shape (its mode items do not count
    toward a room's demand).
    ``tournament_id`` lets a progressive pool be sized against the series its bracket actually plays. ``complete`` is
    :func:`validate_config_payload`'s."""
    modes = await assert_pool_in_discipline(session, kind=kind, discipline=discipline, item_ids=item_ids, slots=slots)
    best_of = None
    if complete and mode == MapVetoMode.PROGRESSIVE and tournament_id is not None:
        best_of = await scope_best_of(
            session, tournament_id=tournament_id, kind=kind, stage_id=stage_id, round=round, third_place=third_place
        )
    validate_config_payload(
        kind=kind,
        mode=mode,
        ruleset=ruleset,
        item_ids=item_ids,
        slots=slots,
        stage_id=stage_id,
        round=round,
        discipline=discipline,
        third_place=third_place,
        groups=await group_vocabulary(session, kind, discipline),
        modes=modes,
        best_of=best_of,
        complete=complete,
    )
    playable = [item_id for phase in pbr.parse_ruleset(ruleset).phases for item_id in phase.playable or ()]
    await assert_pool_in_discipline(session, kind=kind, discipline=discipline, item_ids=playable, slots=())


async def roster_slot_counts(session: AsyncSession, tournament_id: int) -> dict[str, int] | None:
    """``{role: players per team}``: the opponents a trial match's per-player bans name.

    The tournament owns its frozen format; its projection is also what the
    organizer's editor displays. ``flex`` is a role-less player: every hero
    matches them under ``target_role_match``.
    """
    return (await tournament_slot_shape(session, tournament_id)).slots


# ── upsert validation ────────────────────────────────────────────────────────


def validate_pick_ban_slot_config(slots: list[list[int]], *, reserves: list[int | None], complete: bool = True) -> None:
    """Validate the slot POOL of a slot-mode :class:`PickBanConfig` upsert.

    A slot is a pool partition, not a rule -- the steps that ban a slot down to
    its survivor are the ``slot_veto`` generator's business. Items are map or
    hero ids, per the config's ``kind``. An incomplete pool may still have slots
    with nothing to ban from."""
    if not slots:
        raise HTTPException(status_code=422, detail="slots must not be empty")
    if len(reserves) != len(slots):
        raise HTTPException(status_code=422, detail="reserves must have one entry per slot")
    for index, (candidates, reserve) in enumerate(zip(slots, reserves, strict=True), start=1):
        if complete and len(candidates) < SLOT_CANDIDATE_FLOOR:
            raise HTTPException(
                status_code=422,
                detail=Refusal("slot_items_short", f"slot {index} must have at least two candidate items", slot=index),
            )
        if len(set(candidates)) != len(candidates):
            repeated = ", ".join(str(m) for m in sorted({m for m in candidates if candidates.count(m) > 1}))
            raise HTTPException(
                status_code=422,
                detail=Refusal(
                    "slot_items_repeated", f"slot {index} must not repeat candidate item(s): {repeated}", slot=index
                ),
            )
        if reserve is not None and reserve in candidates:
            raise HTTPException(
                status_code=422,
                detail=Refusal(
                    "slot_reserve_repeated", f"slot {index} reserve must not be one of its own candidates", slot=index
                ),
            )


#: Stand-in seats: only HOW MANY participations an actor token resolves to
#: matters to the demand, never which.
_DEMAND_SEATS = (1, 2)


def _phase_demand(phase: pbr.Phase) -> int:
    """How many pool items one round of ``phase`` consumes, worst case.

    Each item-spending step spends ``count`` per acting participation
    (``both`` is everyone); a decider settles exactly one, and a side pick
    spends nothing from the pool. Actors come from the engine's own resolver so
    the two never drift.
    """

    def _spend(step: pbr.Step) -> int:
        if step.action == "decider":
            return 1
        if step.action == "side_pick":
            return 0
        try:
            actors = pbr.resolve_actors(step.actors, participants=_DEMAND_SEATS, opener=_DEMAND_SEATS[0])
        except pbr.UnassignedSide:
            # ``side:<code>`` only resolves once the round's ``side_pick`` is
            # played, and it always names exactly ONE participation -- which is
            # all the demand arithmetic needs, so it is counted rather than
            # raising a 500 on a perfectly valid sided ruleset.
            actors = [_DEMAND_SEATS[0]]
        return step.count * len(actors)

    return sum(_spend(step) for step in phase.steps)


def validate_config_payload(
    *,
    kind: PickBanKind,
    mode: MapVetoMode,
    ruleset: Any,
    item_ids: Sequence[int],
    slots: Sequence[tuple[Sequence[int], int | None]],
    stage_id: int | None,
    round: int | None,
    discipline: str,
    third_place: bool = False,
    groups: Sequence[str] | None = None,
    modes: Collection[int] = (),
    best_of: int | None = None,
    complete: bool = True,
) -> None:
    """Everything an upsert body must satisfy before it becomes a config row.

    Two halves that cannot be merged: the RULES are validated by the pure
    engine (``pbr.validate_ruleset``), which knows nothing about the pool; the
    POOL is validated here, because only the transport layer knows whether the
    caller sent slots or a flat list and how big it is.

    A pool-less row is a rules TEMPLATE -- authored at a wide cascade scope so
    narrower ones inherit its rotation and steps. It plays nothing
    (``ensure_pick_ban_session`` refuses to open a room on a config with no
    pool), so the pool-shaped rules have nothing to hold and are not checked.
    Except a hero template that picks sides: 422 ``pool_required``, because
    ``side_pick_required`` reads its side step all the same and would hold every
    game's result behind a room that never opens. A pool-less row without a
    single phase is a CLOSED row (``shared.domain.pick_ban_config.closes``):
    nothing is picked here on purpose. With a pool that is a mistake, refused.

    ``groups`` is the kind's item-group vocabulary (see :func:`group_vocabulary`);
    ``None`` skips map-group name checks. ``discipline`` decides what the actor
    vocabulary may say -- whether the game has sides to pick at all. ``modes``
    are the flat items that are modes, not maps: they restrict logs, never a
    room, so a pool of only modes is a template to the room. ``best_of`` is the
    longest series the scope plays (progressive mode only): every map of it has
    to find its maps in what the earlier ones left. ``complete=False`` lets a
    pool be saved half-filled: how many items it holds is not checked.
    """
    if round is not None and stage_id is None:
        raise HTTPException(status_code=422, detail="round requires stage_id")
    if third_place and round is None:
        raise HTTPException(status_code=422, detail="third_place requires round")

    issues = pbr.validate_ruleset(ruleset, kind=kind.value, mode=mode.value, discipline=discipline, groups=groups)
    if not item_ids and not slots:
        issues = [issue for issue in issues if issue.code != "phases_empty"]
    errors = [issue for issue in issues if issue.severity == "error"]
    if errors:
        # A dict detail WITHOUT ``msg``: ``shared.rpc.common.http_error``'s
        # attribute-bag branch is the only one that carries extra keys through
        # to the client untouched (the ``msg`` branch flattens to field/msg/code
        # and would drop ``issues``). Warnings ride along so the editor can show
        # them next to the blockers it must fix.
        raise HTTPException(
            status_code=422,
            detail={
                "code": RULESET_INVALID,
                "message": f"ruleset has {len(errors)} validation error(s)",
                "issues": [issue.to_json() for issue in issues],
            },
        )

    if (
        kind == PickBanKind.HERO
        and not item_ids
        and not slots
        and any(step.action == "side_pick" for phase in pbr.parse_ruleset(ruleset).phases for step in phase.steps)
    ):
        label = installed_discipline(discipline).kinds.get("character", "character").lower()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=[
                ApiExc(
                    code="pool_required",
                    msg=(
                        f"These rules pick sides, so the {label} pool has to be saved first: "
                        "without a pool the room never opens and every game waits on its side pick"
                    ),
                )
            ],
        )

    if mode == MapVetoMode.SLOTS:
        if item_ids:
            raise HTTPException(status_code=422, detail="item_ids must be empty in slots mode")
        if slots:
            validate_pick_ban_slot_config(
                [list(candidates) for candidates, _ in slots],
                reserves=[reserve for _, reserve in slots],
                complete=complete,
            )
        return

    if slots:
        raise HTTPException(status_code=422, detail="slots must be empty in pool mode")
    if not item_ids:
        return
    if len(set(item_ids)) != len(item_ids):
        raise HTTPException(status_code=422, detail=Refusal("pool_items_repeated", "item_ids must be unique"))
    # Only the map kind can run out: a hero phase bans out of a pool that stays
    # playable and is replayed per map, so its steps are not "spent" items.
    if kind != PickBanKind.MAP or not complete:
        return
    maps = len([item for item in item_ids if item not in modes])
    if not maps:
        return
    for index, phase in enumerate(pbr.parse_ruleset(ruleset).phases):
        if phase.generator is not None:
            # A generator sizes itself to the pool it is given.
            continue
        demand = _phase_demand(phase)
        if demand > maps:
            raise HTTPException(
                status_code=422,
                detail=Refusal(
                    "pool_too_small",
                    f"phase {index} ({phase.id}) consumes {demand} items per map but the pool has only {maps}",
                ),
            )
    if mode == MapVetoMode.PROGRESSIVE and best_of is not None:
        unserved = pbr.first_unserved_map(pbr.parse_ruleset(ruleset), pool_size=maps, best_of=best_of)
        if unserved is not None:
            number, needed, left = unserved
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=[
                    ApiExc(
                        code="pool_too_small",
                        msg=(
                            f"This bracket plays up to best-of-{best_of}: map {number} needs {needed} map(s) but only "
                            f"{max(left, 0)} are left in the pool. Add maps or ban fewer."
                        ),
                    )
                ],
            )


def serialize_pick_ban_config(config: PickBanConfig) -> dict:
    return {
        "id": config.id,
        "tournament_id": config.tournament_id,
        "kind": config.kind,
        "stage_id": config.stage_id,
        "round": config.round,
        "third_place": config.third_place,
        "stage_type": config.stage_type,
        "mode": config.mode,
        "first_pick_rule": config.first_pick_rule,
        "first_ban_rotation": config.first_ban_rotation,
        "ruleset": config.ruleset_json,
        # Ties broken by id: `rules_revision` must not depend on the order equal rows were read in.
        "item_ids": [item.item_id for item in sorted(config.items, key=lambda item: (item.sort_order, item.item_id))],
        "slots": [
            {
                "position": slot.position,
                "reserve_item_id": slot.reserve_item_id,
                "candidates": [
                    item.item_id for item in sorted(slot.items, key=lambda item: (item.sort_order, item.item_id))
                ],
            }
            # Play order, not row order -- the relationship's own order_by
            # already sorts a DB-loaded config, but this must not depend on
            # that: a transient/in-memory config (stage-merge copier, tests)
            # is not guaranteed sorted.
            for slot in sorted(config.slots, key=lambda s: s.position)
        ],
    }


def normalized_ruleset(ruleset: Any) -> dict:
    """The ruleset as the database stores it: parsed, defaulted, re-dumped.

    Storing the raw body would let two configs that mean the same thing differ
    byte-wise, which the stage-merge signature and the session snapshot both
    compare. ``parse_ruleset`` raises ``RulesetError`` on a malformed document;
    every write path validates first, so reaching it here is a bug, not a user
    error.
    """
    return pbr.parse_ruleset(ruleset).to_json()


def _level(config: PickBanConfig | ConfigSpec) -> tuple[PickBanKind, int | None, int | None, bool]:
    """The upsert key within one tournament: one config per cascade level and kind."""
    return config.kind, config.stage_id, config.round, bool(config.third_place)


def _content(config: PickBanConfig) -> dict:
    """What a config says, whichever row says it and whichever format it was said for."""
    return {
        name: value
        for name, value in serialize_pick_ban_config(config).items()
        if name not in ("id", "tournament_id", "stage_type")
    }


def rules_revision(configs: Iterable[PickBanConfig]) -> str:
    """Fingerprint of a tournament's whole rule set: equal for equal content, whatever the rows' ids or read order."""
    ordered = sorted(
        configs,
        key=lambda config: (
            config.kind,
            config.stage_id is not None,
            config.stage_id or 0,
            config.round is not None,
            config.round or 0,
            bool(config.third_place),
        ),
    )
    document = json.dumps([_content(config) for config in ordered], sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(document.encode()).hexdigest()[:16]


def _new_config(tournament_id: int, spec: ConfigSpec, stage_type: StageType | None = None) -> PickBanConfig:
    """``spec`` as a row not in any session. Both collections are set, so a flush never leaves them to lazy-load.
    ``stage_type`` is its stage's format, which only a round's row keeps."""
    return PickBanConfig(
        tournament_id=tournament_id,
        kind=spec.kind,
        stage_id=spec.stage_id,
        round=spec.round,
        third_place=spec.third_place,
        stage_type=stage_type if spec.round is not None else None,
        mode=spec.mode,
        first_pick_rule=spec.first_pick_rule,
        first_ban_rotation=spec.first_ban_rotation,
        ruleset_json=normalized_ruleset(spec.ruleset),
        items=[PickBanConfigItem(item_id=item_id, sort_order=idx) for idx, item_id in enumerate(spec.item_ids)],
        slots=[
            PickBanConfigSlot(
                position=position,
                reserve_item_id=slot.reserve_item_id,
                items=[
                    PickBanConfigSlotItem(item_id=item_id, sort_order=order)
                    for order, item_id in enumerate(slot.candidates)
                ],
            )
            for position, slot in enumerate(spec.slots, start=1)
        ],
    )


def clone_config(
    source: PickBanConfig,
    *,
    tournament_id: int,
    stage_id: int | None,
    round: int | None = None,
    third_place: bool = False,
) -> PickBanConfig:
    """A copy of ``source`` (pool loaded) for another place, not in any session.

    Its level is the caller's, never the source's: a scrim room plays the rules of a round as its stage's, so an
    omitted ``round`` is none. The ruleset document is deep-copied: two rows pointing at one dict would let an edit to
    either rewrite both.
    """
    return PickBanConfig(
        tournament_id=tournament_id,
        kind=source.kind,
        stage_id=stage_id,
        round=round,
        third_place=third_place,
        stage_type=source.stage_type if round is not None else None,
        mode=source.mode,
        first_pick_rule=source.first_pick_rule,
        first_ban_rotation=source.first_ban_rotation,
        ruleset_json=deepcopy(source.ruleset_json),
        items=[
            PickBanConfigItem(item_id=item.item_id, sort_order=item.sort_order)
            for item in sorted(source.items, key=lambda item: item.sort_order)
        ],
        slots=[
            PickBanConfigSlot(
                position=slot.position,
                reserve_item_id=slot.reserve_item_id,
                items=[
                    PickBanConfigSlotItem(item_id=item.item_id, sort_order=item.sort_order)
                    for item in sorted(slot.items, key=lambda item: item.sort_order)
                ],
            )
            for slot in sorted(source.slots, key=lambda slot: slot.position)
        ],
    )


def draft_config(spec: ConfigSpec, *, known: Collection[int]) -> PickBanConfig:
    """``spec`` as an unsaved row the preview can play: only its ``known`` items, as a room reads them (a map pool's
    mode items are no maps), and its ruleset as sent, since one the engine refuses is a problem to report."""
    row = _new_config(
        0,
        replace(
            spec,
            ruleset={},
            item_ids=[item_id for item_id in dict.fromkeys(spec.item_ids) if item_id in known],
            slots=[
                replace(slot, candidates=[item_id for item_id in dict.fromkeys(slot.candidates) if item_id in known])
                for slot in spec.slots
            ],
        ),
    )
    row.ruleset_json = spec.ruleset
    return row


async def _refuse_scrim_container(session: AsyncSession, tournament_id: int) -> None:
    """Its configs are the pools of single rooms, so replacing them as one set would wipe every scrim's rules."""
    if await is_scrim_container(session, tournament_id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=[
                ApiExc(
                    code="pick_ban_rules_tournament_only",
                    msg="Scrim rooms keep their own rules: only a tournament's are edited as a whole",
                )
            ],
        )


class PickBanConfigService:
    def __init__(
        self,
        *,
        config_repo: PickBanConfigRepository = PickBanConfigRepository(),
        stage_repo: StageRepository = StageRepository(),
        tournament_repo: TournamentRepository = TournamentRepository(),
    ) -> None:
        self.config_repo = config_repo
        self.stage_repo = stage_repo
        self.tournament_repo = tournament_repo

    async def list_configs(
        self,
        session: AsyncSession,
        *,
        tournament_id: int,
        kind: PickBanKind | None = None,
    ) -> Sequence[PickBanConfig]:
        """Every config in a tournament, cascade order, pool eagerly loaded.

        ``kind=None`` lists both kinds (the admin editor's view); a kind narrows
        it to one (the public map-config read).

        Ordered here rather than in the repository: the ordering IS the cascade
        the resolver applies -- most general first, ``NULL`` stage before a
        stage, ``NULL`` round before a round -- so it is a domain rule, not a
        CRUD default. Leading with ``kind`` groups the two rulebooks in the
        admin view and is a no-op once ``kind`` is given.
        """
        query = self.config_repo.select().where(PickBanConfig.tournament_id == tournament_id)
        if kind is not None:
            query = query.where(PickBanConfig.kind == kind)
        query = query.options(*CONFIG_POOL_LOAD).order_by(
            PickBanConfig.kind.asc(),
            PickBanConfig.stage_id.asc().nulls_first(),
            PickBanConfig.round.asc().nulls_first(),
            PickBanConfig.third_place.asc(),
            PickBanConfig.id.asc(),
        )
        result = await session.execute(query)
        return result.unique().scalars().all()

    async def get_config(self, session: AsyncSession, config_id: int) -> PickBanConfig:
        """One config by id, or 404. The pool is NOT loaded: the only caller
        needs the row's ``tournament_id`` to gate on and then deletes it."""
        config = await self.config_repo.get(session, config_id)
        if config is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pick-ban config not found")
        return config

    async def list_sources(
        self,
        session: AsyncSession,
        *,
        tournament_id: int,
        workspace_id: int,
        discipline: str,
        viewer: AuthUser | None,
    ) -> list[dict]:
        """The workspace's other tournaments of this game with rules to copy, newest first, as far as ``viewer`` may
        list them."""
        rows = await list_past_tournaments(
            session,
            Tournament.id != tournament_id,
            exists().where(PickBanConfig.tournament_id == Tournament.id),
            workspace_id=workspace_id,
            discipline=discipline,
            viewer=viewer,
        )
        return [
            {
                "tournament_id": row.id,
                "name": row.name,
                "start_date": row.start_date.isoformat() if row.start_date is not None else None,
            }
            for row in rows
        ]

    async def rules_document(
        self,
        session: AsyncSession,
        *,
        tournament_id: int,
        workspace_id: int,
        discipline: str,
        viewer: AuthUser | None,
    ) -> dict:
        """All of a tournament's pre-game rules, the revision a save of them names, and where to copy others from."""
        await _refuse_scrim_container(session, tournament_id)
        configs = await self.list_configs(session, tournament_id=tournament_id)
        return {
            "configs": [serialize_pick_ban_config(config) for config in configs],
            "revision": rules_revision(configs),
            "sources": await self.list_sources(
                session,
                tournament_id=tournament_id,
                workspace_id=workspace_id,
                discipline=discipline,
                viewer=viewer,
            ),
        }

    async def upsert_config(self, session: AsyncSession, *, tournament_id: int, spec: ConfigSpec) -> PickBanConfig:
        """Create or update the config at the ``(tournament, kind, stage, round, third_place)``
        cascade level, replacing its pool wholesale.

        Does NOT commit: the caller owns the unit of work (and, for the admin
        route, the ``refresh`` + serialization that follows it). Body-shape
        validation is the caller's too -- :func:`validate_config_payload` --
        because it depends only on the payload, never on the database.
        """
        if spec.stage_id is not None:
            stage_tournament_id = await self.stage_repo.get_tournament_id(session, spec.stage_id)
            if stage_tournament_id is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Stage not found")
            if stage_tournament_id != tournament_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=Refusal("stage_wrong_tournament", "Stage does not belong to this tournament"),
                )

        await self._lock_rules(session, tournament_id)
        config = await self.config_repo.find_for_stage_round(
            session,
            tournament_id=tournament_id,
            kind=spec.kind,
            stage_id=spec.stage_id,
            round=spec.round,
            third_place=spec.third_place,
            options=CONFIG_POOL_LOAD,
            # `scope_best_of` may have loaded the row before the lock.
            populate_existing=True,
        )
        stage_type = None
        if spec.round is not None:
            stage_type = await session.scalar(select(Stage.stage_type).where(Stage.id == spec.stage_id))
        return await self._write(session, config, _new_config(tournament_id, spec, stage_type))

    async def _lock_rules(self, session: AsyncSession, tournament_id: int) -> None:
        """Every config write of one tournament in turn, held to commit; take it before reading the rows to write.

        The mode excludes only those who take it too (and writers of the tournament row), not the ``FOR KEY SHARE``
        of a config insert's foreign key, so a write that skips this is not serialized.
        """
        await self.tournament_repo.lock_for_computation(session, tournament_id)

    async def _write(self, session: AsyncSession, config: PickBanConfig | None, new: PickBanConfig) -> PickBanConfig:
        """Store ``new`` at its level: as the row there, or over ``config``, the one already in place (pool loaded)."""
        if config is None:
            return await self.config_repo.create(session, new)
        config.stage_type = new.stage_type
        config.mode = new.mode
        config.first_pick_rule = new.first_pick_rule
        config.first_ban_rotation = new.first_ban_rotation
        config.ruleset_json = new.ruleset_json
        # Taken off `new` first: a child still naming it as its parent would cascade it into the session as a second row.
        items, slots = list(new.items), list(new.slots)
        new.items, new.slots = [], []
        # Wholesale replace, cleared+flushed first: SQLAlchemy would otherwise
        # emit the new children's INSERTs before the old ones' DELETEs and trip
        # the plain UNIQUE constraints on position/item_id. The clear rides the
        # `delete-orphan` cascade, so the loaded collection stays in step.
        config.items, config.slots = [], []
        await session.flush()
        config.items, config.slots = items, slots
        return config

    async def replace_configs(
        self, session: AsyncSession, *, tournament_id: int, specs: Sequence[ConfigSpec], revision: str
    ) -> Counter[PickBanKind]:
        """Make ``specs`` the tournament's whole rule set: write the levels they name, delete every other row.

        ``revision`` is the :func:`rules_revision` the caller edited from; 409 ``pick_ban_rules_changed`` once the
        stored set moved on. A row that already says the same is left alone. The rules of a stage deleted since are
        dropped: they went with it, and nothing could play them. Flushes, does not commit; body validation is the
        caller's, as for :meth:`upsert_config`. Returns how many rows of each kind there were before.
        """
        await _refuse_scrim_container(session, tournament_id)
        repeated = next((level for level, count in Counter(map(_level, specs)).items() if count > 1), None)
        if repeated is not None:
            kind, stage_id, round, third_place = repeated
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=[
                    ApiExc(
                        code="duplicate_scope",
                        msg=(
                            f"More than one {kind.value} config for "
                            f"stage={stage_id}, round={round}, third_place={third_place}"
                        ),
                    )
                ],
            )

        # Before the rows are read: two saves of one revision must not both find it current.
        await self._lock_rules(session, tournament_id)
        stored = await self.list_configs(session, tournament_id=tournament_id)
        if rules_revision(stored) != revision:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=[
                    ApiExc(
                        code="pick_ban_rules_changed",
                        msg="The pre-game rules were changed since you opened them: reload and try again",
                    )
                ],
            )

        formats: dict[int | None, StageType] = {}
        if stage_ids := {spec.stage_id for spec in specs if spec.stage_id is not None}:
            stages = (
                await session.execute(
                    select(Stage.id, Stage.tournament_id, Stage.stage_type).where(Stage.id.in_(stage_ids))
                )
            ).all()
            if any(stage.tournament_id != tournament_id for stage in stages):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=Refusal("stage_wrong_tournament", "Stage does not belong to this tournament"),
                )
            formats = {stage.id: stage.stage_type for stage in stages}

        left = {_level(config): config for config in stored}
        for spec in specs:
            if spec.stage_id is not None and spec.stage_id not in formats:
                continue
            new = _new_config(tournament_id, spec, formats.get(spec.stage_id))
            config = left.pop(_level(spec), None)
            if config is None or _content(config) != _content(new):
                await self._write(session, config, new)
            else:
                # Saved as it was: the organizer keeps it for the format the stage has now.
                config.stage_type = new.stage_type
        await self.config_repo.delete_many(session, left.values())
        return Counter(config.kind for config in stored)

    async def delete_config(self, session: AsyncSession, config_id: int) -> None:
        """Delete one config, or 404. Its items/slots go with it through the
        same ``delete-orphan`` cascade the upsert's replacement rides."""
        config = await self.get_config(session, config_id)
        await self._lock_rules(session, config.tournament_id)
        # Again under the lock: a save that held it may have deleted the row.
        config = await self.get_config(session, config_id)
        await self.config_repo.delete(session, config)


pick_ban_config_service = PickBanConfigService()

__all__ = (
    "RULESET_INVALID",
    "ConfigSpec",
    "PickBanConfigService",
    "SlotSpec",
    "assert_pool_in_discipline",
    "clone_config",
    "draft_config",
    "group_vocabulary",
    "normalized_ruleset",
    "pick_ban_config_service",
    "roster_slot_counts",
    "rules_revision",
    "serialize_pick_ban_config",
    "validate_config",
    "validate_config_payload",
    "validate_pick_ban_slot_config",
)
