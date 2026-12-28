"""Generic pick-ban admin methods over typed RPC (``PickBanConfig`` CRUD for
both ``map`` and ``hero`` kinds, plus the live-session organizer overrides).

Configs cascade on ``(tournament_id, stage_id, round)``, partitioned by
``kind``, so one admin surface configures both map veto and hero bans.

Two constructor-support ops -- ``rules_validate`` and ``rules_preview`` --
answer "would this save?" and "how would a match go?" without writing anything. They are gated exactly like the upsert they precede: an organizer
who may not save a config may not probe the engine with one either.
"""

from __future__ import annotations

from collections import Counter
from functools import partial
from typing import Annotated, Any, Literal

from faststream.rabbit.annotations import RabbitMessage
from pydantic import AfterValidator, BaseModel, Field

from shared import models
from shared.core import http_status as status
from shared.core.enums import (
    FirstBanRotation,
    FirstPickRule,
    MapVetoMode,
    PickBanKind,
)
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from shared.domain import pick_ban_rules as pbr
from shared.rpc.identity import ensure_workspace_permission
from shared.services.audit import record_admin_audit
from src.core import auth
from src.rpc import admin_misc
from src.rpc._helpers import _actor_player_id, _dump, _identity, _path_int, _payload, _q1, _require_id, _run
from src.schemas import captain as captain_schemas
from src.services.admin.encounter import encounter_service as admin_encounter_service
from src.services.bracket.usability import assert_encounter_live
from src.services.encounter import pick_ban_action as pick_ban_action
from src.services.encounter import pick_ban_config, pick_ban_trial, room_control, room_journal
from src.services.encounter import pick_ban_session as pick_ban_session
from src.services.encounter.captain import ReportResultIn
from src.services.encounter.game_correction import game_correction_service
from src.services.encounter.games import GameResultIn
from src.services.encounter.pregame_rooms import pregame_rooms_service
from src.services.encounter.room_owner import ensure_room_organizer, load_room_encounter
from src.services.encounter.room_reconcile import request_tournament_reconcile

_serialize_config = pick_ban_config.serialize_pick_ban_config


async def _load_encounter(session: Any, encounter_id: int) -> models.Encounter:
    """Load the encounter under ``FOR UPDATE``.

    Every admin handler here mutates the live session or a game result, and the
    game-result path re-derives the encounter score from its games -- so it takes
    the same Encounter -> Game lock order the captain path uses. Without it a
    concurrent captain claim and an admin correction can each materialise a
    score from a stale read. ``populate_existing`` rides along: a row already in
    the identity map would otherwise be served at the version this session first
    saw, defeating the lock.
    """
    encounter = await admin_encounter_service.get_encounter(session, encounter_id, for_update=True)
    if encounter is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Encounter not found")
    return encounter


class PickBanAdminReset(BaseModel):
    """Body for the admin session-reset route -- which kind's live session to
    drop and re-create (map veto and hero bans reset independently)."""

    kind: PickBanKind


class PickBanAdminAct(BaseModel):
    """Body for the admin act-for-a-participation route: perform one step on
    behalf of an absent captain. ``target_player_id`` names the opponent roster
    player a per-player ban is spent on (target steps); ``null`` everywhere
    else."""

    kind: PickBanKind
    encounter_team_id: int
    #: The catalog item, or the side INDEX on a ``side_pick`` step.
    item_id: int
    action: Literal["pick", "ban", "protect", "side_pick"]
    target_player_id: int | None = None
    #: A mix's member pick (spec §11.6 R4-9): the ``encounter.team_member`` seat the hero is for.
    member_id: int | None = None


class PickBanAdminSubmit(BaseModel):
    """Body for the admin submit-for-a-participation route: replace a BLIND
    step's draft on behalf of a captain who is not there to author it. Items
    reuse the captain schema so the two surfaces cannot drift."""

    kind: PickBanKind
    encounter_team_id: int
    items: list[captain_schemas.PickBanSubmissionItemInput] = Field(default_factory=list)
    lock: bool = False


class PickBanAdminReopen(BaseModel):
    """Body for the admin reopen route: re-open the last revealed step for a
    fresh attempt. The organizer's version of a captain dispute -- no attempt
    budget, no ``dispute.enabled`` requirement."""

    kind: PickBanKind


class PickBanAdminElectOpener(BaseModel):
    """Body for the admin elect-opener route: name who opens the round a
    ``result_loser_choice`` rotation is holding, on behalf of a losing captain
    who is not there to name it themselves."""

    kind: PickBanKind
    first_team_id: int


class PickBanAdminPause(BaseModel):
    """Body for the pause route: freeze (or unfreeze) one kind's clock while the
    organizer sorts out whatever stopped the room."""

    kind: PickBanKind
    paused: bool


class PickBanAdminExtend(BaseModel):
    """Body for the extend route: more time on the open step's timer. Bounded at
    an hour -- an organizer who needs longer than that wants the pause."""

    kind: PickBanKind
    seconds: int = Field(ge=10, le=3600)


class PickBanAdminCancel(BaseModel):
    """Body for the session-cancel route: retire a session the series cannot play
    out, with the reason that goes into the room journal."""

    kind: PickBanKind
    reason: str = Field(min_length=1, max_length=500)


class AdminTechnicalLossInput(BaseModel):
    """Body for the technical-loss route: which PARTICIPATION forfeits,
    optionally the exact scores to record it as (omitted = the default forfeit
    score), and the reason -- a walkover is never anonymous."""

    loser_team_id: int
    results: list[AdminForfeitResult] = Field(default_factory=list)
    reason: str = Field(min_length=1, max_length=500)


class AdminForfeitResult(BaseModel):
    """One participation's score in an explicitly stated forfeit."""

    encounter_team_id: int
    score: float


class AdminReadinessSet(BaseModel):
    """Body for the admin readiness override: force one participation's captain
    readiness on or off.

    ``ready: false`` is only meaningful before a session exists -- readiness
    gates session CREATION and nothing else -- so the service 409s once one
    does (reset the session instead)."""

    encounter_team_id: int
    ready: bool


class AdminGameResultLineInput(BaseModel):
    """One participation's numbers inside an admin game correction."""

    encounter_team_id: int
    score: int | None = Field(default=None, ge=0)
    placement: int | None = Field(default=None, ge=1)
    column_values: dict[str, float] = Field(default_factory=dict)


class AdminGameResultInput(BaseModel):
    """Body for the admin game-result correction: the position's numbers as the
    organizer decides them, one line per live participation, plus the reason
    that goes into the audit journal (a correction is never anonymous)."""

    results: list[AdminGameResultLineInput] = Field(min_length=1)
    reason: str = Field(min_length=1, max_length=500)


class PickBanConfigSlotUpsert(BaseModel):
    """One slot of a slot-mode upsert body. No ``position``: list order IS the
    play order."""

    candidates: list[int]
    reserve_item_id: int | None = None


class PickBanConfigUpsert(BaseModel):
    """Body for the generic pick-ban config upsert route."""

    kind: PickBanKind
    stage_id: int | None = None
    round: int | None = None
    third_place: bool = False
    mode: MapVetoMode
    first_pick_rule: FirstPickRule = FirstPickRule.HIGHER_SEED
    first_ban_rotation: FirstBanRotation = FirstBanRotation.FIXED
    ruleset: dict[str, Any]
    item_ids: list[int] = Field(default_factory=list)
    slots: list[PickBanConfigSlotUpsert] = Field(default_factory=list)


#: What one draft of a tournament's rules may hold. The same for a save and a preview: what is saved can be previewed.
MAX_DRAFT_CONFIGS = 500
#: Two hundred rounds with the heaviest ready-made formats of their own ask about 8,000.
MAX_DRAFT_LOAD = 10_000
MAX_DRAFT_ITEMS = 40_000


def _within_limits(configs: list[PickBanConfigUpsert]) -> list[PickBanConfigUpsert]:
    load = sum(pbr.rules_load(phase) for config in configs for phase in _phases_of(config.ruleset))
    if load > MAX_DRAFT_LOAD:
        raise ValueError(f"the rulesets hold more than {MAX_DRAFT_LOAD} steps, conditions and constraints together")
    items = sum(len(config.item_ids) + sum(1 + len(slot.candidates) for slot in config.slots) for config in configs)
    if items > MAX_DRAFT_ITEMS:
        raise ValueError(f"the pools hold more than {MAX_DRAFT_ITEMS} items together")
    return configs


def _phases_of(ruleset: dict[str, Any]) -> list[Any]:
    phases = ruleset.get("phases")
    return phases if isinstance(phases, list) else []


PickBanDraft = Annotated[list[PickBanConfigUpsert], Field(max_length=MAX_DRAFT_CONFIGS), AfterValidator(_within_limits)]


class PickBanRulesSave(BaseModel):
    """Body for the whole-set save: every config the tournament keeps, and the ``revision`` it was edited from."""

    configs: PickBanDraft
    revision: str


class PickBanRulesValidateInput(BaseModel):
    """Body for the constructor's live validation: a ruleset in the shape it
    would be saved at, without the pool or the cascade coordinates."""

    kind: PickBanKind
    mode: MapVetoMode = MapVetoMode.POOL
    ruleset: dict[str, Any]


class PickBanRoundInput(BaseModel):
    """One round a preview looks at: the scope its pre-game room opens at, and for how many maps."""

    stage_id: int
    round: int
    third_place: bool = False
    best_of: int = Field(ge=1)


TrialSlot = Literal[1, 2]


class PickBanTrialAct(BaseModel):
    """One item onto an open step (a side's index on a ``side_pick``)."""

    type: Literal["act"]
    kind: PickBanKind
    team: TrialSlot
    item_id: int
    target_player_id: int | None = None


class PickBanTrialSubmit(BaseModel):
    """A blind step's whole draft; ``lock: false`` keeps it a draft."""

    type: Literal["submit"]
    kind: PickBanKind
    team: TrialSlot
    items: list[captain_schemas.PickBanSubmissionItemInput]
    lock: bool


class PickBanTrialElectOpener(BaseModel):
    """Who opens the next round, named by the loser of the last one."""

    type: Literal["elect_opener"]
    kind: PickBanKind
    first_team: TrialSlot


class PickBanTrialResult(BaseModel):
    """Who won the map being played."""

    type: Literal["result"]
    winner: TrialSlot


PickBanTrialMove = Annotated[
    PickBanTrialAct | PickBanTrialSubmit | PickBanTrialElectOpener | PickBanTrialResult, Field(discriminator="type")
]


class PickBanTrialInput(BaseModel):
    """The match to play: ``moves: null`` plays it out from ``seed`` and ``winners`` (past the list the sides
    alternate, slot 1 first), a list is replayed and stops at the next answer a captain owes."""

    round: PickBanRoundInput
    winners: list[TrialSlot] = Field(default_factory=list)
    seed: int
    moves: list[PickBanTrialMove] | None = Field(default=None, max_length=400)


class PickBanRulesPreviewInput(BaseModel):
    """Body for the constructor's preview: the whole draft as a save would send it, the rounds to look for problems
    in, and the match to play."""

    configs: PickBanDraft
    rounds: list[PickBanRoundInput] = Field(max_length=200)
    trial: PickBanTrialInput | None = None


def _config_spec(body: PickBanConfigUpsert) -> pick_ban_config.ConfigSpec:
    return pick_ban_config.ConfigSpec(
        kind=body.kind,
        mode=body.mode,
        ruleset=body.ruleset,
        stage_id=body.stage_id,
        round=body.round,
        third_place=body.third_place,
        first_pick_rule=body.first_pick_rule,
        first_ban_rotation=body.first_ban_rotation,
        item_ids=body.item_ids,
        slots=[
            pick_ban_config.SlotSpec(candidates=slot.candidates, reserve_item_id=slot.reserve_item_id)
            for slot in body.slots
        ],
    )


async def _validated_spec(
    session: Any, body: PickBanConfigUpsert, *, tournament_id: int, discipline: str, complete: bool = True
) -> pick_ban_config.ConfigSpec:
    """The config ``body`` describes, once it passes the save gate."""
    await pick_ban_config.validate_config(
        session,
        kind=body.kind,
        mode=body.mode,
        ruleset=body.ruleset,
        item_ids=body.item_ids,
        slots=[(slot.candidates, slot.reserve_item_id) for slot in body.slots],
        stage_id=body.stage_id,
        round=body.round,
        third_place=body.third_place,
        discipline=discipline,
        tournament_id=tournament_id,
        complete=complete,
    )
    return _config_spec(body)


def register(broker: Any, logger: Any) -> None:
    @broker.subscriber("rpc.tournament.admin_pick_ban_config_list")
    async def _admin_pick_ban_config_list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            tournament_id = _require_id(data)
            ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
            ensure_workspace_permission(user, ws_id, "match", "update")
            return await pick_ban_config.pick_ban_config_service.rules_document(
                session,
                tournament_id=tournament_id,
                workspace_id=ws_id,
                discipline=await pick_ban_config.tournament_discipline(session, tournament_id),
                viewer=user,
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_rules_save")
    async def _admin_pick_ban_rules_save(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            tournament_id = _require_id(data)
            ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
            ensure_workspace_permission(user, ws_id, "match", "update")
            body = PickBanRulesSave.model_validate(_payload(data))
            discipline = await pick_ban_config.tournament_discipline(session, tournament_id)
            specs = [
                await _validated_spec(
                    session, config, tournament_id=tournament_id, discipline=discipline, complete=False
                )
                for config in body.configs
            ]
            service = pick_ban_config.pick_ban_config_service
            before = await service.replace_configs(
                session, tournament_id=tournament_id, specs=specs, revision=body.revision
            )
            document = await service.rules_document(
                session, tournament_id=tournament_id, workspace_id=ws_id, discipline=discipline, viewer=user
            )
            after = Counter(config["kind"] for config in document["configs"])
            await record_admin_audit(
                session,
                action="pick_ban.rules_save",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="tournament",
                entity_id=tournament_id,
                before={kind.value: before[kind] for kind in PickBanKind},
                after={kind.value: after[kind] for kind in PickBanKind},
            )
            request_tournament_reconcile(session, tournament_id)
            await session.commit()
            return document

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_config_upsert")
    async def _admin_pick_ban_config_upsert(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            tournament_id = _require_id(data)
            ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
            ensure_workspace_permission(user, ws_id, "match", "update")
            body = PickBanConfigUpsert.model_validate(_payload(data))
            discipline = await pick_ban_config.tournament_discipline(session, tournament_id)
            config = await pick_ban_config.pick_ban_config_service.upsert_config(
                session,
                tournament_id=tournament_id,
                spec=await _validated_spec(session, body, tournament_id=tournament_id, discipline=discipline),
            )
            await record_admin_audit(
                session,
                action="pick_ban.config_upsert",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="tournament",
                entity_id=tournament_id,
                after={
                    "config_id": config.id,
                    "kind": body.kind,
                    "stage_id": body.stage_id,
                    "round": body.round,
                    "third_place": body.third_place,
                    "mode": body.mode,
                    "first_pick_rule": body.first_pick_rule,
                    "first_ban_rotation": body.first_ban_rotation,
                    # Counts, not the documents themselves: a ruleset is a tree
                    # and a slots-mode config can carry hundreds of candidate
                    # ids -- the journal is not a config store.
                    "phase_count": len(body.ruleset.get("phases") or []),
                    "item_count": len(body.item_ids),
                    "slot_count": len(body.slots),
                },
            )
            payload = _serialize_config(config)
            # The cascade this config sits in decides which encounters owe a
            # room; nothing about those encounters is written here for the
            # ordinary per-room trigger to ride on.
            request_tournament_reconcile(session, tournament_id)
            await session.commit()
            return payload

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_config_delete")
    async def _admin_pick_ban_config_delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            config_id = _require_id(data)
            config = await pick_ban_config.pick_ban_config_service.get_config(session, config_id)
            ws_id = await auth.get_tournament_workspace_id(session, config.tournament_id)
            ensure_workspace_permission(user, ws_id, "match", "update")
            # Staged before the delete so ``config``'s scope fields are still
            # loadable off a live row.
            await record_admin_audit(
                session,
                action="pick_ban.config_delete",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="tournament",
                entity_id=config.tournament_id,
                before={
                    "config_id": config.id,
                    "kind": config.kind,
                    "stage_id": config.stage_id,
                    "round": config.round,
                    "mode": config.mode,
                },
            )
            tournament_id = config.tournament_id
            await pick_ban_config.pick_ban_config_service.delete_config(session, config_id)
            # A deleted config can close rooms the cascade now resolves
            # elsewhere -- same reason as the upsert above.
            request_tournament_reconcile(session, tournament_id)
            await session.commit()
            return {"deleted": True}

        return await _run(logger, op)

    # ── constructor support: validate + preview (no writes) ─────────────────

    @broker.subscriber("rpc.tournament.admin_pick_ban_rules_validate")
    async def _admin_pick_ban_rules_validate(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            tournament_id = _require_id(data)
            ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
            ensure_workspace_permission(user, ws_id, "match", "update")
            body = PickBanRulesValidateInput.model_validate(_payload(data))
            # Unlike the upsert this NEVER raises on a bad ruleset: the whole
            # point is to hand the editor the issue list while it is still being
            # typed. Warnings ride along with the errors; only errors decide
            # ``valid``.
            discipline = await pick_ban_config.tournament_discipline(session, tournament_id)
            issues = pbr.validate_ruleset(
                body.ruleset,
                kind=body.kind.value,
                mode=body.mode.value,
                discipline=discipline,
                groups=await pick_ban_config.group_vocabulary(session, body.kind, discipline),
            )
            return {
                "valid": not any(issue.severity == "error" for issue in issues),
                "issues": [issue.to_json() for issue in issues],
            }

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_rules_preview")
    async def _admin_pick_ban_rules_preview(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            tournament_id = _require_id(data)
            ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
            ensure_workspace_permission(user, ws_id, "match", "update")
            body = PickBanRulesPreviewInput.model_validate(_payload(data))
            discipline = await pick_ban_config.tournament_discipline(session, tournament_id)
            groups: dict[PickBanKind, dict[int, str | None]] = {kind: {} for kind in PickBanKind}
            vocabulary: dict[PickBanKind, list[str]] = {}
            for kind in PickBanKind:
                bodies = [config for config in body.configs if config.kind == kind]
                if not bodies:
                    continue
                items = {
                    item
                    for config in bodies
                    for pool in (config.item_ids, *(slot.candidates for slot in config.slots))
                    for item in pool
                }
                groups[kind] = await pick_ban_session.load_item_groups(session, kind, sorted(items), discipline)
                vocabulary[kind] = await pick_ban_config.group_vocabulary(session, kind, discipline)
            # Plain unsaved rows: the preview writes nothing and locks nothing.
            configs = [
                pick_ban_config.draft_config(_config_spec(config), known=groups[config.kind]) for config in body.configs
            ]
            trial = body.trial
            return {
                "problems": pick_ban_trial.plan_problems(
                    configs,
                    [entry.model_dump() for entry in body.rounds],
                    discipline=discipline,
                    groups=groups[PickBanKind.MAP],
                    vocabulary=vocabulary,
                ),
                "trial": None
                if trial is None
                else pick_ban_trial.play_trial(
                    configs,
                    trial.round.model_dump(),
                    winners=trial.winners,
                    seed=trial.seed,
                    moves=None if trial.moves is None else [move.model_dump() for move in trial.moves],
                    discipline=discipline,
                    groups=groups[PickBanKind.MAP] | groups[PickBanKind.HERO],
                    roster=await pick_ban_config.roster_slot_counts(session, tournament_id),
                    vocabulary=vocabulary,
                ),
            }

        return await _run(logger, op)

    # ── live-session admin overrides (map + hero) ───────────────────────────
    # Both kinds share these routes via a ``kind`` body field. Gated on
    # ``match.result``, not ``update``: they run ONE match in progress, the same
    # staff that records its result; the rules they run on stay behind the
    # config routes above.

    @broker.subscriber("rpc.tournament.admin_pick_ban_session_reset")
    async def _admin_pick_ban_session_reset(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminReset.model_validate(_payload(data))
            encounter = await load_room_encounter(session, encounter_id, for_update=True)
            await record_admin_audit(
                session,
                action="pick_ban.session_reset",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter.id,
                after={"kind": body.kind},
            )
            # reset_pick_ban_session commits internally; the response is the
            # same state shape the room polls (viewer stays null for
            # admins).
            await pick_ban_session.pick_ban_session_service.reset_pick_ban_session(
                session, encounter, body.kind, actor_auth_user_id=user.id
            )
            return await pick_ban_action.pick_ban_action_service.get_pick_ban_state(
                session, encounter_id, body.kind, viewer=None
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_act")
    async def _admin_pick_ban_act(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminAct.model_validate(_payload(data))
            await record_admin_audit(
                session,
                action="pick_ban.act",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={
                    "kind": body.kind,
                    "encounter_team_id": body.encounter_team_id,
                    "action": body.action,
                    "item_id": body.item_id,
                    "target_player_id": body.target_player_id,
                    "member_id": body.member_id,
                },
            )
            # Same engine as the captain act route, the acting participation
            # supplied explicitly (bypassing captain resolution); commits
            # internally. ``viewer=None``: an organizer sees the whole board,
            # including an unrevealed draft, which a captain must not.
            return await pick_ban_action.pick_ban_action_service.perform_pick_ban_action(
                session,
                encounter_id,
                body.kind,
                body.encounter_team_id,
                item_id=body.item_id,
                action=body.action,
                target_player_id=body.target_player_id,
                member_id=body.member_id,
                viewer=None,
                actor_auth_user_id=user.id,
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_submit")
    async def _admin_pick_ban_submit(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminSubmit.model_validate(_payload(data))
            await record_admin_audit(
                session,
                action="pick_ban.submit",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={
                    "kind": body.kind,
                    "encounter_team_id": body.encounter_team_id,
                    "lock": body.lock,
                    "item_ids": [item.item_id for item in body.items],
                },
            )
            return await pick_ban_action.pick_ban_action_service.submit_items(
                session,
                encounter_id,
                body.kind,
                body.encounter_team_id,
                items=[item.model_dump() for item in body.items],
                lock=body.lock,
                viewer=None,
                actor_auth_user_id=user.id,
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_reopen")
    async def _admin_pick_ban_reopen(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminReopen.model_validate(_payload(data))
            await record_admin_audit(
                session,
                action="pick_ban.reopen",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={"kind": body.kind},
            )
            return await pick_ban_action.pick_ban_action_service.admin_reopen_step(
                session, encounter_id, body.kind, actor_auth_user_id=user.id
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_elect_opener")
    async def _admin_pick_ban_elect_opener(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminElectOpener.model_validate(_payload(data))
            pick_ban = await pick_ban_session.pick_ban_session_service.get_pick_ban_session(
                session, encounter_id, body.kind
            )
            if pick_ban is None:
                raise HTTPException(
                    status_code=400, detail=Refusal("opener_not_awaited", "No round is awaiting an opener choice")
                )
            await record_admin_audit(
                session,
                action="pick_ban.elect_opener",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={"kind": body.kind, "first_team_id": body.first_team_id},
            )
            # `acting_team_id=None` IS the override: the losing captain's
            # exclusive right to choose does not apply to an organizer
            # unsticking a room they are not playing in. Commits inside
            # `advance_to_next_round`; the response is the state the room polls.
            await pick_ban_session.pick_ban_session_service.elect_round_opener(
                session, pick_ban, first_team_id=body.first_team_id, acting_team_id=None, actor_auth_user_id=user.id
            )
            return await pick_ban_action.pick_ban_action_service.get_pick_ban_state(
                session, encounter_id, body.kind, viewer=None
            )

        return await _run(logger, op)

    # ── bespoke: the room's emergency controls (pause / extend / cancel) ───
    # One step above the overrides: those play the room FOR a captain, these
    # change what the room is allowed to do at all. Same `match.result` gate,
    # and each one journals the reason an organizer gave for it.

    @broker.subscriber("rpc.tournament.admin_pick_ban_pause")
    async def _admin_pick_ban_pause(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminPause.model_validate(_payload(data))
            await record_admin_audit(
                session,
                action="pick_ban.pause",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={"kind": body.kind, "paused": body.paused},
            )
            return await room_control.set_paused(
                session, encounter_id, body.kind, paused=body.paused, actor_auth_user_id=user.id
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_extend")
    async def _admin_pick_ban_extend(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminExtend.model_validate(_payload(data))
            await record_admin_audit(
                session,
                action="pick_ban.extend",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={"kind": body.kind, "seconds": body.seconds},
            )
            return await room_control.extend_step_timer(
                session, encounter_id, body.kind, seconds=body.seconds, actor_auth_user_id=user.id
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pick_ban_cancel")
    async def _admin_pick_ban_cancel(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = PickBanAdminCancel.model_validate(_payload(data))
            await record_admin_audit(
                session,
                action="pick_ban.session_cancel",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter_id,
                after={"kind": body.kind, "reason": body.reason},
            )
            return await room_control.cancel_session(
                session, encounter_id, body.kind, reason=body.reason, actor_auth_user_id=user.id
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_encounter_technical_loss")
    async def _admin_encounter_technical_loss(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await auth.get_encounter_workspace_id(session, encounter_id)
            ensure_workspace_permission(user, ws_id, "match", "result")
            # A forfeit IS a result, so it answers to the same two gates
            # ``encounter_set_result`` does: a preview bracket is look-only, and a
            # result a later stage was seeded from is not rewritten behind its back.
            await admin_misc._assert_bracket_live(session, encounter_id)
            body = AdminTechnicalLossInput.model_validate(_payload(data))
            encounter = await _load_encounter(session, encounter_id)
            await record_admin_audit(
                session,
                action="encounter.technical_loss",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter.id,
                after=body.model_dump(mode="json"),
            )
            await admin_misc._assert_source_correction_allowed(session, encounter_id)
            encounter = await room_control.technical_loss(
                session,
                encounter,
                loser_team_id=body.loser_team_id,
                results=[
                    ReportResultIn(encounter_team_id=line.encounter_team_id, score=line.score) for line in body.results
                ]
                or None,
                reason=body.reason,
                actor_auth_user_id=user.id,
                # The result audit's actor lives in PLAYER space, not auth space
                # (``_actor_player_id`` explains the translation).
                actor_player_id=await _actor_player_id(session, user),
            )
            return await admin_misc._serialize_result(session, encounter)

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_game_result")
    async def _admin_game_result(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await auth.get_encounter_workspace_id(session, encounter_id)
            ensure_workspace_permission(user, ws_id, "match", "result")
            game_id = _path_int(data, "game_id")
            body = AdminGameResultInput.model_validate(_payload(data))
            encounter = await _load_encounter(session, encounter_id)
            # The audit row is written by ``correct_game`` itself, once the
            # dependent-round guard has passed: a refused correction leaves none.
            # One commit lands it with the accepted numbers, the live standing
            # and any rebuilt round.
            return await game_correction_service.correct_game(
                session,
                encounter.id,
                game_id=game_id,
                results=[
                    GameResultIn(
                        encounter_team_id=line.encounter_team_id,
                        score=line.score,
                        placement=line.placement,
                        column_values=dict(line.column_values),
                    )
                    for line in body.results
                ],
                actor_user_id=await _actor_player_id(session, user),
                reason=body.reason,
                audit=partial(
                    record_admin_audit,
                    action="encounter.game_result",
                    actor=user,
                    data=data,
                    workspace_id=ws_id,
                    entity_type="encounter",
                    entity_id=encounter.id,
                    after={
                        "game_id": game_id,
                        "results": [line.model_dump(mode="json") for line in body.results],
                        "reason": body.reason,
                    },
                ),
            )

        return await _run(logger, op)

    # ── bespoke: readiness override + the tournament-wide rooms overview ───

    @broker.subscriber("rpc.tournament.admin_encounter_readiness_set")
    async def _admin_encounter_readiness_set(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await ensure_room_organizer(session, user, encounter_id)
            body = AdminReadinessSet.model_validate(_payload(data))
            encounter = await load_room_encounter(session, encounter_id, for_update=True)
            # Same gate the captain's own ready button applies (public_rpc
            # ``_captain_ready``): a preview bracket's room is look-only for an
            # organizer too, or they would confirm readiness into a matchup the
            # bracket may still re-draw.
            await assert_encounter_live(session, encounter)
            await record_admin_audit(
                session,
                action="encounter.readiness_set",
                actor=user,
                data=data,
                workspace_id=ws_id,
                entity_type="encounter",
                entity_id=encounter.id,
                after={"encounter_team_id": body.encounter_team_id, "ready": body.ready},
            )
            service = pick_ban_session.pick_ban_session_service
            # ``ready_user_id`` is a PLAYER identity (``identity.user``), and an
            # organizer acting here is an auth principal that may own no player
            # row at all -- so the readiness row stays unattributed and the
            # audit entry above is what names who forced it. Both calls commit
            # internally and signal the room.
            if body.ready:
                readiness = await service.mark_ready(
                    session, encounter, body.encounter_team_id, None, actor_auth_user_id=user.id, source="admin"
                )
            else:
                readiness = await service.clear_ready(
                    session, encounter, body.encounter_team_id, actor_auth_user_id=user.id
                )
            return {"readiness": readiness}

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pregame_rooms")
    async def _admin_pregame_rooms(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            tournament_id = _require_id(data)
            ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
            # ``read``, not ``result``: this writes nothing and shows nothing a
            # staff member with match read access may not already open.
            ensure_workspace_permission(user, ws_id, "match", "read")
            return _dump(await pregame_rooms_service.list_rooms(session, tournament_id))

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.admin_pregame_room_history")
    async def _admin_pregame_room_history(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            encounter_id = _require_id(data)
            ws_id = await auth.get_encounter_workspace_id(session, encounter_id)
            # ``read`` like the rooms board above: the journal only replays what
            # already happened in a room this staff member may open.
            ensure_workspace_permission(user, ws_id, "match", "read")
            return _dump(
                await room_journal.room_history_service.list_history(
                    session,
                    encounter_id,
                    limit=_q1(data, "limit", int, room_journal.HISTORY_LIMIT_DEFAULT),
                )
            )

        return await _run(logger, op)
