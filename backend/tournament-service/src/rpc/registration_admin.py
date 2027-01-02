"""Admin registration + registration-status methods over typed RPC.

Responses are plain ``model_dump(mode="json")``; a read with nothing to return
(e.g. the form GET without a form) and every delete return ``None``.

The gateway passes path params as ``data["<name>"]`` (and the primary id as
``data["id"]`` when the RouteSpec sets IDParam), query params as
``data["query"][key] = [values]``, and the JSON body as ``data["payload"]``.

Permission model — one preamble per gate, each
returning the ``_Ctx`` (user, primary id, authorized workspace) the rest of the
handler works from. The workspace is threaded, never re-resolved, so what a
handler serializes for, broadcasts on and audits under is by construction the
workspace it was authorized against:
  * ``require_tournament_permission(res, act)`` -> ``_tournament_ctx``.
  * ``require_registration_permission(res, act)`` -> ``_registration_ctx``.
  * ``require_workspace_permission(res, act)`` -> ``_workspace_ctx`` (sync: the
    workspace IS the path param, so there is nothing to resolve).
  * ``reg_user_rank_history`` is the one exception — its workspace comes from a
    QUERY param, so it keeps the check inline.

Every per-registration mutation ends in ``_registration_response`` (status metas
-> realtime broadcast -> serialize) and stages its audit row through
``_stage_transition`` / ``_stage_bulk`` — see ``services/registration/audit.py``
for why staging happens before the service call.

Commit semantics: every registration mutation service called here commits
internally (create_manual_registration / update_registration_profile /
approve / reject / bulk_approve / set_exclusion / withdraw / restore /
soft_delete / set_balancer_status / bulk_add_to_balancer / check_in /
uncheck_in) and so do all status_catalog
mutations (create/update/delete custom, upsert/reset builtin override) and
``form_service.upsert``. The rank-autofill service commits internally on
``apply=True`` when something changed (preview never writes), except for ``ranks``
the organizer typed: those the handler commits, with their audit row. The one other commit a
handler adds is ``_registration_response``'s, which releases the staged
realtime event.
"""

from __future__ import annotations

from typing import Any, NamedTuple

from faststream.rabbit.annotations import RabbitMessage

from shared import models
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from shared.disciplines import DISCIPLINES, identity_provider, rated_role_codes
from shared.registration_statuses import get_status_metas_map
from shared.rpc.identity import ensure_workspace_permission
from shared.rpc.query import build_query_model
from shared.schemas.discipline_filter import DisciplineFilterQuery
from shared.services.roster import roster_engine
from src import schemas
from src.core import auth
from src.rpc._helpers import (
    _bool,
    _dump,
    _identity,
    _path_int,
    _payload,
    _q1,
    _registration_node_id,
    _require_id,
    _run,
)
from src.schemas.registration import (
    SubscriptionProviderConfigUpsert,
    WorkspaceSubscriptionRequirementUpsert,
)
from src.schemas.registration_form import (
    RegistrationFormTemplateApply,
    RegistrationFormTemplateSave,
    RegistrationFormTemplateUpsert,
    RegistrationFormUpsert,
)
from src.schemas.registration_team import (
    RegistrationTeamAdmissionRequest,
    RegistrationTeamAttachAdminRequest,
    RegistrationTeamListResponse,
    RegistrationTeamNotesRequest,
    RegistrationTeamPlaceMemberRequest,
    RegistrationTeamRejectRequest,
    RegistrationTeamRenameRequest,
)
from src.services.registration import _common as reg_common
from src.services.registration import audit as reg_audit
from src.services.registration import (
    lifecycle,
    rank_autofill,
    rank_sources,
    status_catalog,
    subscription_config,
)
from src.services.registration import teams as team_service
from src.services.registration.form_service import form_service, parse_form_schema
from src.services.registration.realtime import emit_balancer_registrations_changed
from src.services.registration.serializers import (
    serialize_registration,
    serialize_registration_form,
    serialize_registration_form_template,
    serialize_status,
)
from src.services.registration.templates import template_service

# --- helpers -----------------------------------------------------------------

# Cap on bulk id lists — bulk operations must not
# accept unbounded id lists.
_MAX_BULK_IDS = 500


def _bulk_ids(payload: dict[str, Any], key: str = "registration_ids") -> list[int]:
    try:
        ids = [int(value) for value in payload.get(key) or []]
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"{key} must be a list of integers") from exc
    if len(ids) > _MAX_BULK_IDS:
        raise HTTPException(
            status_code=422,
            detail=Refusal("too_many_registrations", f"{key} accepts at most {_MAX_BULK_IDS} items", max=_MAX_BULK_IDS),
        )
    return ids


def _require_scope(data: dict[str, Any]) -> str:
    """Validate the {scope} path param against the StatusScope literal (422 on mismatch)."""
    scope = data.get("scope")
    if scope not in ("registration", "balancer"):
        raise HTTPException(status_code=422, detail="scope must be 'registration' or 'balancer'")
    return str(scope)


def _require_slug(data: dict[str, Any]) -> str:
    slug = data.get("slug")
    if slug is None:
        raise HTTPException(status_code=422, detail="slug is required")
    return str(slug)


class _Ctx(NamedTuple):
    """What the authz preamble resolved: who, which row, and the workspace the
    permission was actually checked against.

    ``ws_id`` is threaded downstream rather than re-resolved, so the workspace a
    handler serializes for, broadcasts on and files its audit row under can never
    disagree with the one it was authorized against. ``id`` is the request's
    primary id -- a registration, a tournament or the workspace itself, depending
    on which of the three preambles below produced the context.
    """

    user: models.AuthUser
    id: int
    ws_id: int


async def _registration_ctx(session: Any, data: dict[str, Any], action: str, resource: str = "registration") -> _Ctx:
    """``require_registration_permission(resource, action)``: workspace resolved
    from the registration in ``data["id"]`` (404s on a missing row)."""
    user = _identity(data)
    registration_id = _require_id(data)
    ws_id = await auth.get_registration_workspace_id(session, registration_id)
    ensure_workspace_permission(user, ws_id, resource, action)
    return _Ctx(user, registration_id, ws_id)


class _NodeCtx(NamedTuple):
    """A per-registration authz context plus the registration node the request names."""

    ctx: _Ctx
    node_id: int


async def _registration_node_ctx(session: Any, data: dict[str, Any], action: str) -> _NodeCtx:
    """:func:`_registration_ctx` plus the registration node the request names, checked against the registration's
    own tournament."""
    ctx = await _registration_ctx(session, data, action)
    tournament_id = await reg_common._common_service.tournament_id_of_registration(session, ctx.id)
    return _NodeCtx(ctx, await _registration_node_id(session, data, tournament_id))


async def _tournament_ctx(session: Any, data: dict[str, Any], action: str, resource: str = "team") -> _Ctx:
    """``require_tournament_permission(resource, action)``: workspace resolved
    from the tournament in ``data["id"]`` (404s on a missing tournament)."""
    user = _identity(data)
    tournament_id = _require_id(data)
    ws_id = await auth.get_tournament_workspace_id(session, tournament_id)
    ensure_workspace_permission(user, ws_id, resource, action)
    return _Ctx(user, tournament_id, ws_id)


def _workspace_ctx(data: dict[str, Any], action: str, resource: str = "team") -> _Ctx:
    """``require_workspace_permission(resource, action)``: the workspace IS the
    path param, so there is nothing to resolve and no session to resolve it with
    -- hence sync, and ``id``/``ws_id`` are the same value by definition."""
    user = _identity(data)
    workspace_id = _path_int(data, "workspace_id")
    ensure_workspace_permission(user, workspace_id, resource, action)
    return _Ctx(user, workspace_id, workspace_id)


def _touches_roles(body: schemas.BalancerRegistrationUpdateRequest) -> bool:
    """Whether an admin edit writes roles, the ranks on them, or the pin guarding both.

    Presence, not difference: the editor leaves these keys out for staff without
    ``registration.roles``, so a resent unchanged list is still a write of it.
    ``pin=False`` unpins, so any non-null ``pin`` counts.
    """
    return body.roles is not None or "roles" in body.answers or body.pin is not None or body.clear_pin


#: The statuses that admit or refuse a player. Setting one through a profile edit
#: or a manual create takes the action the dedicated ``reg_approve`` /
#: ``reg_reject`` subjects take; ``banned`` is a refusal too. Every other status
#: (pending, withdrawn, insufficient_data, workspace custom ones) stays with
#: ``update`` / ``create``, as ``reg_withdraw`` does.
_STATUS_ACTIONS = {"approved": "approve", "rejected": "reject", "banned": "reject"}


def _ensure_status_permission(ctx: _Ctx, status: str | None, *, current: str) -> None:
    """403 unless the caller may move a registration from ``current`` to ``status``.

    Only a change is gated: the editor round-trips its whole form, so a resent
    status that is already the row's decides nothing.
    """
    if status is not None and status != current and (action := _STATUS_ACTIONS.get(status)) is not None:
        ensure_workspace_permission(ctx.user, ctx.ws_id, "registration", action)


async def _owner_tournament(session: Any, registration: Any) -> Any:
    """The owning tournament, read off the loaded ``tournament`` when the row carries it.

    An async session cannot lazy-load it, so a row loaded without it costs one lookup.
    """
    tournament = registration.__dict__.get("tournament")
    if tournament is None:
        tournament = await reg_common._common_service.ensure_tournament_exists(session, registration.tournament_id)
    return tournament


async def _owner_provider(session: Any, registration: Any) -> str:
    """The owning tournament's identity provider, the one game this registration's identity is read for."""
    return identity_provider((await _owner_tournament(session, registration)).discipline)


async def _registration_response(session: Any, ctx: _Ctx, entry: models.RegistrationEntry) -> Any:
    """The response every per-registration admin mutation returns (the registration as read through its ``entry``).

    The signal is STAGED here, not published: the caller's own commit is what
    releases it, so a response body can never describe a broadcast that outlived
    a failed transaction.
    """
    registration = entry.registration
    status_meta_map = await get_status_metas_map(session, workspace_id=ctx.ws_id)
    await emit_balancer_registrations_changed(
        session,
        registration.tournament_id,
        actor_user_id=ctx.user.id,
    )
    # The lifecycle services commit their own writes, so this session is clean
    # by now: the commit here is what releases the staged event (the rail stages
    # on before_commit precisely so a clean session still publishes).
    await session.commit()
    # The game comes off the row's tournament, so the engine does not read it again.
    discipline = (await _owner_tournament(session, registration)).discipline
    form = await form_service.get_form(session, registration.tournament_id)
    rosters = await roster_engine.resolve(
        session,
        [registration],
        workspace_id=ctx.ws_id,
        form=form,
        discipline=discipline,
        role_codes=rated_role_codes(discipline),
        entries={registration.id: entry},
    )
    return _dump(
        serialize_registration(
            registration,
            entry,
            workspace_id=ctx.ws_id,
            provider=identity_provider(discipline),
            status_meta_map=status_meta_map,
            current_form_version_id=form.current_version_id if form is not None else None,
            roster=rosters.get(registration.id),
        )
    )


async def _stage_transition(
    session: Any,
    data: dict[str, Any],
    node: _NodeCtx,
    *,
    action: str,
    after: dict[str, Any],
) -> models.RegistrationEntry:
    """Stage the audit row for a lifecycle transition on one registration's entry in the node.

    Reads the entry first, so ``before`` is the state actually being left and the
    feed carries the registration's name rather than only its id. ``before`` is
    narrowed to the same keys ``after`` names (the node always among them): the journal records a
    transition, not a snapshot of the row. Staged before the service runs -- see
    ``services/registration/audit.py`` on call order.

    Returns the entry it read, which the caller hands the service as
    ``entry=``: the transition then loads the registration graph once.

    A transition that names a ``status`` passes the same status rule as
    ``reg_update`` before anything is staged: ``reg_restore`` lands ``approved``,
    so it needs ``registration.approve`` unless the row already is approved.
    """
    ctx = node.ctx
    current = await lifecycle.lifecycle_service.get_entry(session, node.node_id, ctx.id)
    if "status" in after:
        _ensure_status_permission(ctx, after["status"], current=current.status)
        if current.status_reason is not None and after["status"] != current.status:
            # The reason belongs to the status being left: the transition drops it unless it brings its own.
            after = {"status_reason": None, **after}
    after = {**after, "registration_node_id": node.node_id}
    await reg_audit.audit_service.stage(
        session,
        action=action,
        actor=ctx.user,
        workspace_id=ctx.ws_id,
        data=data,
        entity_id=ctx.id,
        entity_label=reg_audit.label(
            current.registration, provider=await _owner_provider(session, current.registration)
        ),
        before={field: getattr(current, field) for field in after},
        after=after,
    )
    return current


async def _stage_bulk(
    session: Any,
    data: dict[str, Any],
    ctx: _Ctx,
    *,
    action: str,
    after: dict[str, Any],
    before: dict[str, Any] | None = None,
) -> None:
    """Stage the audit row for a request that touches many registrations at once.

    Filed on the TOURNAMENT (``ctx.id``), never fanned out per registration: it is
    one request over many rows, and a row each would bury every single-registration
    edit in the same feed. ``after`` names what was REQUESTED -- which ids actually
    qualified is only known once the service has committed, and by then the row can
    no longer ride its transaction.
    """
    await reg_audit.audit_service.stage(
        session,
        action=action,
        actor=ctx.user,
        workspace_id=ctx.ws_id,
        data=data,
        entity_id=ctx.id,
        entity_type="tournament",
        before=before,
        after=after,
    )


def register(broker: Any, logger: Any) -> None:
    # ══════════════════════════════════════════════════════════════════════
    #  registrations, forms and teams
    # ══════════════════════════════════════════════════════════════════════

    # require_tournament_permission("registration_form", "read")
    @broker.subscriber("rpc.tournament.reg_form_get")
    async def _reg_form_get(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "read", resource="registration_form")
            form = await form_service.get_form(session, ctx.id)
            if form is None:
                return None
            # The rule is the workspace's; one scalar read feeds the sync serializer.
            requirement = await subscription_config.subscription_config_service.load_workspace_requirement_blob(
                session, ctx.ws_id
            )
            return _dump(
                serialize_registration_form(
                    form,
                    discipline=await reg_common._common_service.get_tournament_discipline(session, ctx.id),
                    subscription_requirement=requirement,
                    stale_registrations=await form_service.stale_count(session, form),
                )
            )

        return await _run(logger, op)

    # require_tournament_permission("registration_form", "update")
    @broker.subscriber("rpc.tournament.reg_form_upsert")
    async def _reg_form_upsert(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update", resource="registration_form")
            payload = _payload(data)
            # The schema is validated first and on its own so a malformed question
            # set answers with per-path ``schema_invalid`` field errors rather than
            # one English sentence about the whole body.
            schema = parse_form_schema(payload.get("form_schema"))
            body = RegistrationFormUpsert.model_validate({**payload, "form_schema": schema})
            # _tournament_ctx already 404s on a missing tournament;
            # form_service.upsert commits internally.
            form = await form_service.upsert(session, ctx.id, body, workspace_id=ctx.ws_id, actor_user_id=ctx.user.id)
            requirement = await subscription_config.subscription_config_service.load_workspace_requirement_blob(
                session, ctx.ws_id
            )
            return _dump(
                serialize_registration_form(
                    form,
                    discipline=await reg_common._common_service.get_tournament_discipline(session, ctx.id),
                    subscription_requirement=requirement,
                    stale_registrations=await form_service.stale_count(session, form),
                )
            )

        return await _run(logger, op)

    # ── workspace form templates ──────────────────────────────────────────
    #
    # Workspace-level named question sets, copied onto a tournament's form on
    # apply. The two tournament-scoped ops below authorize against the
    # TOURNAMENT and then scope the template lookup by the workspace that
    # resolved to — a template id is global, this permission is not.

    # require_workspace_permission("registration_form", "read")
    @broker.subscriber("rpc.tournament.regform_template_list")
    async def _regform_template_list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "read", resource="registration_form")
            discipline = build_query_model(DisciplineFilterQuery, data.get("query")).discipline
            templates = await template_service.list(session, workspace_id=ctx.ws_id, discipline=discipline)
            return [_dump(serialize_registration_form_template(template)) for template in templates]

        return await _run(logger, op)

    # require_workspace_permission("registration_form", "update")
    @broker.subscriber("rpc.tournament.regform_template_create")
    async def _regform_template_create(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="registration_form")
            payload = _payload(data)
            # Schema first and on its own, exactly as the form upsert does: a
            # malformed question set answers per-path ``schema_invalid`` field
            # errors rather than one English sentence about the whole body.
            schema = parse_form_schema(payload.get("form_schema"))
            body = RegistrationFormTemplateUpsert.model_validate({**payload, "form_schema": schema})
            template = await template_service.create(
                session,
                workspace_id=ctx.ws_id,
                body=body,
                actor_user_id=ctx.user.id,
            )
            return _dump(serialize_registration_form_template(template))

        return await _run(logger, op)

    # require_workspace_permission("registration_form", "update")
    @broker.subscriber("rpc.tournament.regform_template_update")
    async def _regform_template_update(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="registration_form")
            template_id = _path_int(data, "template_id")
            payload = _payload(data)
            schema = parse_form_schema(payload.get("form_schema"))
            body = RegistrationFormTemplateUpsert.model_validate({**payload, "form_schema": schema})
            template = await template_service.update(
                session,
                workspace_id=ctx.ws_id,
                template_id=template_id,
                body=body,
                actor_user_id=ctx.user.id,
            )
            return _dump(serialize_registration_form_template(template))

        return await _run(logger, op)

    # require_workspace_permission("registration_form", "update")
    @broker.subscriber("rpc.tournament.regform_template_delete")
    async def _regform_template_delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="registration_form")
            await template_service.delete(
                session,
                workspace_id=ctx.ws_id,
                template_id=_path_int(data, "template_id"),
            )
            return None

        return await _run(logger, op)

    # require_tournament_permission("registration_form", "update")
    @broker.subscriber("rpc.tournament.regform_template_apply")
    async def _regform_template_apply(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update", resource="registration_form")
            body = RegistrationFormTemplateApply.model_validate(_payload(data))
            # Copy-on-apply: this is an ordinary schema save (a new version by the
            # common rule), and the form does not remember where it came from.
            form = await template_service.apply(
                session,
                workspace_id=ctx.ws_id,
                tournament_id=ctx.id,
                template_id=body.template_id,
                actor_user_id=ctx.user.id,
            )
            requirement = await subscription_config.subscription_config_service.load_workspace_requirement_blob(
                session, ctx.ws_id
            )
            return _dump(
                serialize_registration_form(
                    form,
                    discipline=await reg_common._common_service.get_tournament_discipline(session, ctx.id),
                    subscription_requirement=requirement,
                    stale_registrations=await form_service.stale_count(session, form),
                )
            )

        return await _run(logger, op)

    # require_tournament_permission("registration_form", "update")
    @broker.subscriber("rpc.tournament.regform_template_save_from_form")
    async def _regform_template_save_from_form(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update", resource="registration_form")
            body = RegistrationFormTemplateSave.model_validate(_payload(data))
            template = await template_service.save_from_form(
                session,
                workspace_id=ctx.ws_id,
                tournament_id=ctx.id,
                name=body.name,
                actor_user_id=ctx.user.id,
            )
            return _dump(serialize_registration_form_template(template))

        return await _run(logger, op)

    # require_tournament_permission("team", "read")
    #
    # The organizer's answer to "who is incomplete, and what are they
    # missing?". Occupancy is recomputed rather than read off the denormalized
    # ``status`` column, because the per-slot shortfall is what is actionable.
    @broker.subscriber("rpc.tournament.regteam_list")
    async def _regteam_list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "read")
            node_id = await _registration_node_id(session, data, ctx.id)
            # `_q1`, not `data.get`: `AllQuery` nests the query string, so a direct
            # lookup would silently read `False` for every request.
            include_terminal = _q1(data, "include_terminal", _bool, default=False)
            teams = await team_service.teams_service.list_teams(
                session,
                tournament_id=ctx.id,
                registration_node_id=node_id,
                include_terminal=include_terminal,
            )
            items = await team_service.teams_service.describe_teams(
                session, teams, private_team_ids={team.id for team in teams}, include_staff=True
            )
            # The number the organizer must see before pressing export: these
            # players are on no team, so the export cannot place them.
            return _dump(
                RegistrationTeamListResponse(
                    items=items,
                    total=len(items),
                    unassigned_players=await team_service.teams_service.count_unassigned_players(session, node_id),
                )
            )

        return await _run(logger, op)

    # require_tournament_permission("team", "update")
    @broker.subscriber("rpc.tournament.regteam_reject")
    async def _regteam_reject(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            body = RegistrationTeamRejectRequest.model_validate(_payload(data) or {})
            team_id = _path_int(data, "team_id")
            # Staged before the service, as everywhere else here: reject_team owns
            # its commit, so a row added after it would ride a second transaction.
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.reject",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={
                    "status": "rejected",
                    "tournament_id": ctx.id,
                    "withdraw_members": body.withdraw_members,
                    "reason": body.reason,
                },
            )
            team = await team_service.teams_service.reject_team(
                session,
                tournament_id=ctx.id,
                team_id=team_id,
                auth_user=ctx.user,
                withdraw_members=body.withdraw_members,
                reason=body.reason,
            )
            return _dump(
                await team_service.teams_service.describe_team(session, team, include_invites=True, include_staff=True)
            )

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_invite_revoke_admin")
    async def _regteam_invite_revoke_admin(data: dict, msg: RabbitMessage) -> dict:
        """An organizer withdraws an offer from a team they do not captain.

        A genuinely new privilege over someone else's roster, so the write records
        who did it. ``"update"`` rather than a bespoke action: it is the same power
        as rejecting a team, one rung smaller.

        The service re-checks that the invite belongs to THIS tournament. An invite
        id is global while this permission is not, so without that an organizer of
        any tournament could pass any id.
        """

        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            invite_id = _path_int(data, "invite_id")
            # Filed on the TOURNAMENT: an invite id is all this request carries, and
            # resolving its team would cost a read the service is about to do anyway
            # (and would 404 on the same row). The invite is named in `after`.
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.invite_revoke",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=ctx.id,
                entity_type="tournament",
                after={"invite_id": invite_id, "state": "revoked", "by_organizer": True},
            )
            await team_service.teams_service.revoke_invite_as_organizer(
                session,
                invite_id=invite_id,
                tournament_id=ctx.id,
                auth_user=ctx.user,
            )
            return None

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_invite_cap_reset")
    async def _regteam_invite_cap_reset(data: dict, msg: RabbitMessage) -> dict:
        """Forgive a team's cumulative invite count.

        The recourse the cap's own error message names: a captain at the ceiling
        is sent to the organizer, and this is what the organizer can do.
        """

        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            team_id = _path_int(data, "team_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.invite_cap_reset",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={"tournament_id": ctx.id},
            )
            await team_service.teams_service.reset_invite_cap(
                session,
                team_id=team_id,
                tournament_id=ctx.id,
                auth_user=ctx.user,
            )
            return None

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_invite_history")
    async def _regteam_invite_history(data: dict, msg: RabbitMessage) -> dict:
        """Every invite a team ever issued, with its cap standing.

        Read-scoped to organizers here; the captain reads the same history through
        the public handler, which authorizes by captaincy instead.
        """

        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "read")
            return _dump(
                await team_service.teams_service.list_invite_history(
                    session, team_id=_path_int(data, "team_id"), tournament_id=ctx.id
                )
            )

        return await _run(logger, op)

    async def _staff_team_dump(session: Any, team: Any) -> Any:
        return _dump(
            await team_service.teams_service.describe_team(session, team, include_invites=True, include_staff=True)
        )

    @broker.subscriber("rpc.tournament.regteam_rename_admin")
    async def _regteam_rename_admin(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            body = RegistrationTeamRenameRequest.model_validate(_payload(data))
            team_id = _path_int(data, "team_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.rename",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={"tournament_id": ctx.id, "name": body.name},
            )
            team = await team_service.teams_service.rename_team(
                session,
                team_id=team_id,
                auth_user=ctx.user,
                name=body.name,
                as_organizer=True,
                tournament_id=ctx.id,
            )
            return await _staff_team_dump(session, team)

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_unlock")
    async def _regteam_unlock(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            team_id = _path_int(data, "team_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.unlock",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={"tournament_id": ctx.id},
            )
            team = await team_service.teams_service.unlock_roster(
                session,
                tournament_id=ctx.id,
                team_id=team_id,
                auth_user=ctx.user,
            )
            return await _staff_team_dump(session, team)

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_admission")
    async def _regteam_admission(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            body = RegistrationTeamAdmissionRequest.model_validate(_payload(data))
            team_id = _path_int(data, "team_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.admission",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={"tournament_id": ctx.id, "admission": body.admission},
            )
            team = await team_service.teams_service.set_admission(
                session,
                tournament_id=ctx.id,
                team_id=team_id,
                admission=body.admission,
                auth_user=ctx.user,
            )
            return await _staff_team_dump(session, team)

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_notes")
    async def _regteam_notes(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            body = RegistrationTeamNotesRequest.model_validate(_payload(data) or {})
            team_id = _path_int(data, "team_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.notes",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={"tournament_id": ctx.id},
            )
            team = await team_service.teams_service.set_organizer_notes(
                session,
                tournament_id=ctx.id,
                team_id=team_id,
                notes=body.notes,
            )
            return await _staff_team_dump(session, team)

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_place_admin")
    async def _regteam_place_admin(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            body = RegistrationTeamPlaceMemberRequest.model_validate(_payload(data) or {})
            team_id = _path_int(data, "team_id")
            registration_id = _path_int(data, "registration_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.place",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={
                    "tournament_id": ctx.id,
                    "registration_id": registration_id,
                    "slot_code": body.slot_code,
                    "is_substitute": body.is_substitute,
                },
            )
            team = await team_service.teams_service.place_member_as_organizer(
                session,
                tournament_id=ctx.id,
                team_id=team_id,
                registration_id=registration_id,
                slot_code=body.slot_code,
                is_substitute=body.is_substitute,
            )
            return await _staff_team_dump(session, team)

        return await _run(logger, op)

    @broker.subscriber("rpc.tournament.regteam_attach_admin")
    async def _regteam_attach_admin(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update")
            body = RegistrationTeamAttachAdminRequest.model_validate(_payload(data) or {})
            team_id = _path_int(data, "team_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_team.attach",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=team_id,
                entity_type="registration_team",
                after={
                    "tournament_id": ctx.id,
                    "handle": body.handle,
                    "slot_code": body.slot_code,
                    "is_substitute": body.is_substitute,
                },
            )
            team = await team_service.teams_service.attach_member_as_organizer(
                session,
                tournament_id=ctx.id,
                team_id=team_id,
                handle=body.handle,
                slot_code=body.slot_code,
                is_substitute=body.is_substitute,
            )
            return await _staff_team_dump(session, team)

        return await _run(logger, op)

    # require_tournament_permission("registration", "read")
    @broker.subscriber("rpc.tournament.reg_list")
    async def _reg_list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "read", resource="registration")
            return _dump(
                await lifecycle.lifecycle_service.list_registration_reads(
                    session,
                    await _registration_node_id(session, data, ctx.id),
                    workspace_id=ctx.ws_id,
                    status_filter=_q1(data, "status_filter"),
                    inclusion_filter=_q1(data, "inclusion_filter"),
                    source_filter=_q1(data, "source_filter"),
                    include_deleted=_q1(data, "include_deleted", _bool, default=False),
                )
            )

        return await _run(logger, op)

    # require_tournament_permission("registration", "create"), plus the
    #   _STATUS_ACTIONS action when the body sets a status other than the default
    @broker.subscriber("rpc.tournament.reg_create_manual")
    async def _reg_create_manual(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "create", resource="registration")
            body = schemas.BalancerRegistrationCreateRequest.model_validate(_payload(data))
            # A manual row lands approved unless told otherwise: that default is what creating it means.
            _ensure_status_permission(ctx, body.status, current="approved")

            await reg_common._common_service.ensure_tournament_exists(session, ctx.id)
            entry = await lifecycle.lifecycle_service.create_manual_registration(
                session,
                await _registration_node_id(session, data, ctx.id),
                display_name=body.display_name,
                admin_notes=body.admin_notes,
                answers=body.answers,
                status_value=body.status,
                balancer_status_value=body.balancer_status,
                roles=[role.model_dump() for role in body.roles],
                auth_user_id=body.auth_user_id,
            )
            # ponytail: this row lands in a second transaction, unlike every other
            # call in this module. The id it names does not exist until the service
            # has run, and the service owns its commit, so there is no moment that
            # is both after the id and inside the write's transaction (same
            # trade-off as shared.rpc.crud's service-backed create). Ceiling: a
            # crash between the two commits loses the trail, never the other way
            # round.
            registration = entry.registration
            provider = await _owner_provider(session, registration)
            primary_identity = registration.primary_game_identity(provider=provider)
            await reg_audit.audit_service.stage(
                session,
                action="registration.create",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=registration.id,
                entity_label=reg_audit.label(registration, provider=provider),
                after={
                    "primary_handle": primary_identity.handle if primary_identity else None,
                    "registration_node_id": entry.registration_node_id,
                    "status": entry.status,
                    "balancer_status": entry.balancer_status,
                    "roles": reg_audit.role_snapshot(registration),
                },
            )
            await session.commit()
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "update"), plus
    #   "registration"/"roles" when the body writes roles, ranks or the pin, and
    #   the _STATUS_ACTIONS action when it changes the status
    @broker.subscriber("rpc.tournament.reg_update")
    async def _reg_update(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "update")
            ctx = node.ctx
            body = schemas.BalancerRegistrationUpdateRequest.model_validate(_payload(data))
            if _touches_roles(body):
                ensure_workspace_permission(ctx.user, ctx.ws_id, "registration", "roles")
            # Staged before the service so the row rides the transaction it
            # commits. A save that changes nothing writes no row: the editor
            # round-trips its whole form, and a journal of no-ops is a journal
            # nobody reads.
            current = await lifecycle.lifecycle_service.get_registration_by_id(session, ctx.id)
            entry = await lifecycle.lifecycle_service.get_entry(session, node.node_id, ctx.id)
            _ensure_status_permission(ctx, body.status, current=entry.status)
            before, after = reg_audit.profile_changes(current, body.model_dump(), entry)
            if before or after:
                await reg_audit.audit_service.stage(
                    session,
                    action="registration.update",
                    actor=ctx.user,
                    workspace_id=ctx.ws_id,
                    data=data,
                    entity_id=ctx.id,
                    entity_label=reg_audit.label(current, provider=await _owner_provider(session, current)),
                    before=before,
                    after=after,
                )

            await lifecycle.lifecycle_service.update_registration_profile(
                session,
                ctx.id,
                display_name=body.display_name,
                admin_notes=body.admin_notes,
                answers=body.answers,
                status_value=body.status,
                balancer_status_value=body.balancer_status,
                roles=[role.model_dump() for role in body.roles] if body.roles is not None else None,
                auth_user_id=body.auth_user_id,
                exclude_reason=body.exclude_reason,
                status_reason=body.status_reason,
                pin=body.pin,
                clear_pin=body.clear_pin,
                registration=current,
                entry=entry,
            )
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "approve")
    @broker.subscriber("rpc.tournament.reg_approve")
    async def _reg_approve(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "approve")
            ctx = node.ctx
            current = await _stage_transition(
                session, data, node, action="registration.approve", after={"status": "approved"}
            )
            entry = await lifecycle.lifecycle_service.approve_registration(
                session,
                node.node_id,
                ctx.id,
                reviewed_by=ctx.user.id,
                entry=current,
            )
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "reject")
    @broker.subscriber("rpc.tournament.reg_reject")
    async def _reg_reject(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "reject")
            ctx = node.ctx
            body = schemas.RegistrationRejectRequest.model_validate(_payload(data) or {})
            reason = body.reason or None
            current = await _stage_transition(
                session,
                data,
                node,
                action="registration.reject",
                after={"status": "rejected", **({"status_reason": reason} if reason else {})},
            )
            entry = await lifecycle.lifecycle_service.reject_registration(
                session,
                node.node_id,
                ctx.id,
                reviewed_by=ctx.user.id,
                reason=reason,
                entry=current,
            )
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "update")
    @broker.subscriber("rpc.tournament.reg_include_balancer")
    async def _reg_include_balancer(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "update")
            ctx = node.ctx
            # The balancer status this lands on is derived from the resolved
            # roster, so the after-image reuses the very function the service
            # applies. Hence the explicit stage instead of _stage_transition: the
            # after-value is computed, not a literal.
            current = await lifecycle.lifecycle_service.get_entry(session, node.node_id, ctx.id)
            await reg_audit.audit_service.stage(
                session,
                action="registration.balancer_include",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=ctx.id,
                entity_label=reg_audit.label(
                    current.registration, provider=await _owner_provider(session, current.registration)
                ),
                before={
                    "registration_node_id": node.node_id,
                    "balancer_status": current.balancer_status,
                    "exclude_reason": current.exclude_reason,
                },
                after={
                    "registration_node_id": node.node_id,
                    "balancer_status": reg_common.included_balancer_status(
                        await reg_common.resolve_roster(session, node.node_id, current.registration)
                    ),
                    "exclude_reason": None,
                },
            )
            entry = await lifecycle.lifecycle_service.add_to_balancer(session, node.node_id, ctx.id, entry=current)
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "update")
    @broker.subscriber("rpc.tournament.reg_withdraw")
    async def _reg_withdraw(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "update")
            ctx = node.ctx
            current = await _stage_transition(
                session, data, node, action="registration.withdraw", after={"status": "withdrawn"}
            )
            entry = await lifecycle.lifecycle_service.withdraw_registration(
                session, node.node_id, ctx.id, entry=current
            )
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "update"), plus "approve":
    #   a restore lands ``approved`` (enforced in _stage_transition)
    @broker.subscriber("rpc.tournament.reg_restore")
    async def _reg_restore(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "update")
            ctx = node.ctx
            current = await _stage_transition(
                session, data, node, action="registration.restore", after={"status": "approved"}
            )
            entry = await lifecycle.lifecycle_service.restore_registration(session, node.node_id, ctx.id, entry=current)
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_registration_permission("registration", "delete")
    @broker.subscriber("rpc.tournament.reg_delete")
    async def _reg_delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "delete")
            ctx = node.ctx
            # One read instead of a tournament_id-only scalar select: the audit row
            # needs the name and status being removed anyway, and
            # soft_delete_registration 404s on a missing entry either way. The ENTRY goes (plan
            # Decision 11), the profile stays.
            current = await lifecycle.lifecycle_service.get_entry(session, node.node_id, ctx.id)
            await reg_audit.audit_service.stage(
                session,
                action="registration.delete",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=ctx.id,
                entity_label=reg_audit.label(
                    current.registration, provider=await _owner_provider(session, current.registration)
                ),
                before={
                    "registration_node_id": node.node_id,
                    "status": current.status,
                    "balancer_status": current.balancer_status,
                },
            )
            tournament_id = current.registration.tournament_id
            await lifecycle.lifecycle_service.soft_delete_registration(
                session,
                node.node_id,
                ctx.id,
                deleted_by=ctx.user.id,
            )
            await emit_balancer_registrations_changed(session, tournament_id, actor_user_id=ctx.user.id)
            await session.commit()
            return None

        return await _run(logger, op)

    # require_tournament_permission("registration", "approve")
    @broker.subscriber("rpc.tournament.reg_bulk_approve")
    async def _reg_bulk_approve(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "approve", resource="registration")
            node_id = await _registration_node_id(session, data, ctx.id)
            registration_ids = _bulk_ids(_payload(data))
            await _stage_bulk(
                session,
                data,
                ctx,
                action="registration.bulk_approve",
                after={"status": "approved", "registration_node_id": node_id, "registration_ids": registration_ids},
            )
            approved, skipped = await lifecycle.lifecycle_service.bulk_approve_registrations(
                session,
                node_id,
                registration_ids,
                reviewed_by=ctx.user.id,
            )
            if approved:
                await emit_balancer_registrations_changed(session, ctx.id, actor_user_id=ctx.user.id)
                await session.commit()
            return _dump(schemas.BulkApproveResponse(approved=approved, skipped=skipped))

        return await _run(logger, op)

    # require_registration_permission("registration", "update")
    @broker.subscriber("rpc.tournament.reg_set_balancer_status")
    async def _reg_set_balancer_status(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "update")
            ctx = node.ctx
            body = schemas.SetBalancerStatusRequest.model_validate(_payload(data))
            current = await _stage_transition(
                session,
                data,
                node,
                action="registration.balancer_status",
                after={
                    "balancer_status": body.balancer_status,
                    "exclude_reason": body.exclude_reason,
                },
            )
            entry = await lifecycle.lifecycle_service.set_balancer_status(
                session,
                node.node_id,
                ctx.id,
                balancer_status=body.balancer_status,
                exclude_reason=body.exclude_reason,
                entry=current,
            )
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # require_tournament_permission("registration", "update")
    @broker.subscriber("rpc.tournament.reg_bulk_add_balancer")
    async def _reg_bulk_add_balancer(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update", resource="registration")
            node_id = await _registration_node_id(session, data, ctx.id)
            registration_ids = _bulk_ids(_payload(data))
            await _stage_bulk(
                session,
                data,
                ctx,
                action="registration.bulk_balancer_include",
                after={"registration_node_id": node_id, "registration_ids": registration_ids},
            )
            updated, skipped = await lifecycle.lifecycle_service.bulk_add_to_balancer(
                session,
                node_id,
                registration_ids,
            )
            if updated:
                await emit_balancer_registrations_changed(session, ctx.id, actor_user_id=ctx.user.id)
                await session.commit()
            return _dump(schemas.BulkBalancerStatusResponse(updated=updated, skipped=skipped))

        return await _run(logger, op)

    # require_tournament_permission("registration", "update")
    @broker.subscriber("rpc.tournament.reg_bulk_set_balancer_status")
    async def _reg_bulk_set_balancer_status(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update", resource="registration")
            node_id = await _registration_node_id(session, data, ctx.id)
            body = schemas.BulkSetBalancerStatusRequest.model_validate(_payload(data))
            await _stage_bulk(
                session,
                data,
                ctx,
                action="registration.bulk_balancer_status",
                after={
                    "registration_node_id": node_id,
                    "balancer_status": body.balancer_status,
                    "exclude_reason": body.exclude_reason,
                    "registration_ids": body.registration_ids,
                },
            )
            updated, skipped = await lifecycle.lifecycle_service.bulk_set_balancer_status(
                session,
                node_id,
                body.registration_ids,
                balancer_status=body.balancer_status,
                exclude_reason=body.exclude_reason,
            )
            if updated:
                await emit_balancer_registrations_changed(session, ctx.id, actor_user_id=ctx.user.id)
                await session.commit()
            return _dump(schemas.BulkBalancerStatusResponse(updated=updated, skipped=skipped))

        return await _run(logger, op)

    # require_tournament_permission("registration", "read")
    @broker.subscriber("rpc.tournament.reg_rank_autofill_preview")
    async def _reg_rank_autofill_preview(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "read", resource="registration")
            node_id = await _registration_node_id(session, data, ctx.id)
            body = schemas.BalancerRegistrationRankAutofillRequest.model_validate(_payload(data))
            result = await rank_autofill.rank_autofill_service.autofill_registration_ranks_from_parsed(
                session,
                ctx.id,
                node_id,
                registration_ids=body.registration_ids,
                overwrite_existing=body.overwrite_existing,
                add_to_balancer=body.add_to_balancer,
                allow_partial=body.allow_partial,
                mode=body.mode,
                stages=body.stages,
                apply=False,
                viewer=ctx.user,
            )
            return _dump(schemas.BalancerRegistrationRankAutofillResponse(**result))

        return await _run(logger, op)

    # require_tournament_permission("registration", "update") + ("registration", "roles")
    @broker.subscriber("rpc.tournament.reg_rank_autofill_apply")
    async def _reg_rank_autofill_apply(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = await _tournament_ctx(session, data, "update", resource="registration")
            # Rewrites the ranks themselves, so it needs the roles/ranks grant too.
            ensure_workspace_permission(ctx.user, ctx.ws_id, "registration", "roles")
            node_id = await _registration_node_id(session, data, ctx.id)
            body = schemas.BalancerRegistrationRankAutofillRequest.model_validate(_payload(data))
            # Rank autofill rewrites the numbers the balancer sorts on, across as
            # many registrations as the request names, so the parameters it ran
            # with are the audit. `registration_ids: None` means every
            # registration in the tournament (the service's own default).
            if body.ranks is None:
                await _stage_bulk(
                    session,
                    data,
                    ctx,
                    action="registration.rank_autofill",
                    after={
                        "registration_node_id": node_id,
                        "registration_ids": body.registration_ids,
                        "overwrite_existing": body.overwrite_existing,
                        "add_to_balancer": body.add_to_balancer,
                        "mode": body.mode,
                        "stages": [stage.model_dump() for stage in body.stages] if body.stages else None,
                    },
                )
            result = await rank_autofill.rank_autofill_service.autofill_registration_ranks_from_parsed(
                session,
                ctx.id,
                node_id,
                registration_ids=body.registration_ids,
                overwrite_existing=body.overwrite_existing,
                add_to_balancer=body.add_to_balancer,
                allow_partial=body.allow_partial,
                mode=body.mode,
                stages=body.stages,
                ranks=body.ranks,
                apply=True,
            )
            if body.ranks is not None:
                # Typed ranks are audited value by value. The service knows the old ones and leaves the commit to us.
                changes = result["rank_changes"]
                discipline = await reg_common._common_service.get_tournament_discipline(session, ctx.id)
                before, after = reg_audit.rank_changes(changes, provider=identity_provider(discipline))
                await _stage_bulk(
                    session,
                    data,
                    ctx,
                    action="registration.rank_autofill",
                    before={"ranks": before},
                    after={
                        "registration_node_id": node_id,
                        "registration_ids": body.registration_ids,
                        "add_to_balancer": body.add_to_balancer,
                        "balancer_additions": result["balancer_additions"],
                        "ranks_written": len(changes),
                        "ranks": after,
                    },
                )
            await emit_balancer_registrations_changed(session, ctx.id, actor_user_id=ctx.user.id)
            await session.commit()
            return _dump(schemas.BalancerRegistrationRankAutofillResponse(**result))

        return await _run(logger, op)

    # require_workspace_permission("registration", "read")  -> ws from query workspace_id
    @broker.subscriber("rpc.tournament.reg_user_rank_history")
    async def _reg_user_rank_history(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            user = _identity(data)
            user_id = _path_int(data, "user_id")
            workspace_id = _q1(data, "workspace_id", int)
            if workspace_id is None:
                raise HTTPException(status_code=422, detail="workspace_id is required")
            ensure_workspace_permission(user, workspace_id, "registration", "read")
            # A history is one game's: another game's rank under the same role code is not this one's, so the game
            # is named by the caller (never implied) and must be installed (a disabled game's history still reads).
            discipline_code = _q1(data, "discipline")
            if not discipline_code:
                raise HTTPException(status_code=422, detail="discipline is required")
            if discipline_code not in DISCIPLINES:
                raise HTTPException(
                    status_code=422,
                    detail=Refusal("discipline_not_installed", f"discipline_not_installed: {discipline_code!r}"),
                )
            entries = await rank_sources.rank_sources_service.load_user_balancer_rank_history(
                session,
                user_id=user_id,
                workspace_id=workspace_id,
                discipline_code=discipline_code,
            )
            return _dump(schemas.BalancerRegistrationRankHistoryResponse(entries=entries))

        return await _run(logger, op)

    # require_registration_permission("registration", "check_in")
    @broker.subscriber("rpc.tournament.reg_check_in")
    async def _reg_check_in(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            node = await _registration_node_ctx(session, data, "check_in")
            ctx = node.ctx
            body = schemas.CheckInRequest.model_validate(_payload(data))
            current = await _stage_transition(
                session,
                data,
                node,
                action="registration.check_in" if body.checked_in else "registration.check_in_undo",
                after={"checked_in": body.checked_in},
            )
            if body.checked_in:
                entry = await lifecycle.lifecycle_service.check_in_registration(
                    session,
                    node.node_id,
                    ctx.id,
                    checked_in_by=ctx.user.id,
                    entry=current,
                )
            else:
                entry = await lifecycle.lifecycle_service.uncheck_in_registration(
                    session, node.node_id, ctx.id, entry=current
                )
            return await _registration_response(session, ctx, entry)

        return await _run(logger, op)

    # ══════════════════════════════════════════════════════════════════════
    #  balancer statuses — every gate is require_workspace_permission(...) on
    #  the path workspace_id
    # ══════════════════════════════════════════════════════════════════════

    # require_workspace_permission("registration_status", "read")
    @broker.subscriber("rpc.tournament.regstatus_catalog")
    async def _regstatus_catalog(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "read", resource="registration_status")
            statuses = await status_catalog.status_catalog_service.list_status_catalog(session, ctx.ws_id)
            return [_dump(serialize_status(status_row)) for status_row in statuses]

        return await _run(logger, op)

    # require_workspace_permission("registration_status", "read")
    @broker.subscriber("rpc.tournament.regstatus_list")
    async def _regstatus_list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "read", resource="registration_status")
            statuses = await status_catalog.status_catalog_service.list_custom_statuses(session, ctx.ws_id)
            return [_dump(serialize_status(status_row)) for status_row in statuses]

        return await _run(logger, op)

    # require_workspace_permission("registration_status", "create")
    @broker.subscriber("rpc.tournament.regstatus_create")
    async def _regstatus_create(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "create", resource="registration_status")
            body = schemas.BalancerRegistrationStatusCreate.model_validate(_payload(data))
            # Staged before the service, like every other write here: the service
            # owns its commit, so the row rides that transaction. The trade-off is
            # `entity_id`: the id does not exist yet, so the row carries the name
            # instead rather than landing in a second transaction to learn it.
            await reg_audit.audit_service.stage(
                session,
                action="registration_status.create",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=None,
                entity_type="registration_status",
                entity_label=body.name,
                after={
                    "scope": body.scope,
                    "name": body.name,
                    "excludes_from_balancer": body.excludes_from_balancer,
                    "excludes_from_ready": body.excludes_from_ready,
                },
            )
            status_row = await status_catalog.status_catalog_service.create_custom_status(
                session,
                workspace_id=ctx.ws_id,
                scope=body.scope,
                icon_slug=body.icon_slug,
                icon_color=body.icon_color,
                name=body.name,
                description=body.description,
                excludes_from_balancer=body.excludes_from_balancer,
                excludes_from_ready=body.excludes_from_ready,
            )
            return _dump(serialize_status(status_row))

        return await _run(logger, op)

    # require_workspace_permission("registration_status", "update")
    @broker.subscriber("rpc.tournament.regstatus_update")
    async def _regstatus_update(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="registration_status")
            status_id = _path_int(data, "status_id")
            body = schemas.BalancerRegistrationStatusUpdate.model_validate(_payload(data))
            # `exclude_none` is the change set, not a shortcut: the service treats a
            # None as "leave this field alone", so dumping them would file fields the
            # request never touched as if it had set them to null.
            await reg_audit.audit_service.stage(
                session,
                action="registration_status.update",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=status_id,
                entity_type="registration_status",
                after=body.model_dump(exclude_none=True),
            )
            status_row = await status_catalog.status_catalog_service.update_custom_status(
                session,
                workspace_id=ctx.ws_id,
                status_id=status_id,
                icon_slug=body.icon_slug,
                icon_color=body.icon_color,
                name=body.name,
                description=body.description,
                excludes_from_balancer=body.excludes_from_balancer,
                excludes_from_ready=body.excludes_from_ready,
            )
            return _dump(serialize_status(status_row))

        return await _run(logger, op)

    # require_workspace_permission("registration_status", "delete")
    @broker.subscriber("rpc.tournament.regstatus_delete")
    async def _regstatus_delete(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "delete", resource="registration_status")
            status_id = _path_int(data, "status_id")
            await reg_audit.audit_service.stage(
                session,
                action="registration_status.delete",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=status_id,
                entity_type="registration_status",
            )
            await status_catalog.status_catalog_service.delete_custom_status(
                session,
                workspace_id=ctx.ws_id,
                status_id=status_id,
            )
            return None

        return await _run(logger, op)

    # require_workspace_permission("registration_status", "update")
    @broker.subscriber("rpc.tournament.regstatus_builtin_upsert")
    async def _regstatus_builtin_upsert(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="registration_status")
            scope = _require_scope(data)
            slug = _require_slug(data)
            body = schemas.BalancerRegistrationStatusUpdate.model_validate(_payload(data))
            # A builtin override has no id of its own that survives a reset, so the
            # row is keyed by the (scope, slug) pair the request addresses.
            await reg_audit.audit_service.stage(
                session,
                action="registration_status.builtin_upsert",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=None,
                entity_type="registration_status",
                entity_label=slug,
                after={"scope": scope, "slug": slug, **body.model_dump(exclude_none=True)},
            )
            status_row = await status_catalog.status_catalog_service.upsert_builtin_override(
                session,
                workspace_id=ctx.ws_id,
                scope=scope,
                slug=slug,
                icon_slug=body.icon_slug,
                icon_color=body.icon_color,
                name=body.name,
                description=body.description,
            )
            return _dump(serialize_status(status_row))

        return await _run(logger, op)

    # require_workspace_permission("registration_status", "update")
    @broker.subscriber("rpc.tournament.regstatus_builtin_reset")
    async def _regstatus_builtin_reset(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="registration_status")
            scope = _require_scope(data)
            slug = _require_slug(data)
            await reg_audit.audit_service.stage(
                session,
                action="registration_status.builtin_reset",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=None,
                entity_type="registration_status",
                entity_label=slug,
                after={"scope": scope, "slug": slug},
            )
            await status_catalog.status_catalog_service.reset_builtin_override(
                session,
                workspace_id=ctx.ws_id,
                scope=scope,
                slug=slug,
            )
            return None

        return await _run(logger, op)

    # require_workspace_permission("subscription", "read")
    @broker.subscriber("rpc.tournament.sub_config_list")
    async def _sub_config_list(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "read", resource="subscription")
            return _dump(
                await subscription_config.subscription_config_service.list_provider_configs(session, ctx.ws_id)
            )

        return await _run(logger, op)

    # require_workspace_permission("subscription", "update")
    @broker.subscriber("rpc.tournament.sub_config_upsert")
    async def _sub_config_upsert(data: dict, msg: RabbitMessage) -> dict:
        """Create or update one provider's config.

        Plaintext challenge codes are hashed in the service and never persisted;
        omitting a field keeps whatever is stored (see subscription_config).
        """

        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="subscription")
            body = SubscriptionProviderConfigUpsert.model_validate(_payload(data))
            # Named fields only, and deliberately NOT the codes: they are hashed in
            # the service and a digest is still brute-forcible offline, so the trail
            # records only THAT the code set was replaced.
            await reg_audit.audit_service.stage(
                session,
                action="subscription.config_upsert",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=ctx.ws_id,
                entity_type="workspace",
                after={
                    "provider": body.provider,
                    "enabled": body.enabled,
                    "verification_method": body.verification_method,
                    "codes_replaced": body.codes is not None,
                },
            )
            return _dump(
                await subscription_config.subscription_config_service.upsert_provider_config(
                    session, workspace_id=ctx.ws_id, body=body
                )
            )

        return await _run(logger, op)

    # require_workspace_permission("subscription", "read")
    @broker.subscriber("rpc.tournament.sub_requirement_get")
    async def _sub_requirement_get(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "read", resource="subscription")
            return _dump(
                await subscription_config.subscription_config_service.get_workspace_requirement(session, ctx.ws_id)
            )

        return await _run(logger, op)

    # require_workspace_permission("subscription", "update")
    @broker.subscriber("rpc.tournament.sub_requirement_upsert")
    async def _sub_requirement_upsert(data: dict, msg: RabbitMessage) -> dict:
        """Replace the workspace's subscription rule.

        Wholesale, not merged: one edit here changes admission for every tournament in
        the workspace whose toggle is on, and an empty ``requirements`` list disarms
        them all. A malformed rule is rejected here (422) rather than at check-in.
        """

        async def op(session: Any) -> Any:
            ctx = _workspace_ctx(data, "update", resource="subscription")
            body = WorkspaceSubscriptionRequirementUpsert.model_validate(_payload(data))
            # The rule itself is the domain field worth journaling: it is what changed,
            # it is already validated, and an empty blob is the "gate disarmed" event.
            await reg_audit.audit_service.stage(
                session,
                action="subscription.requirement_upsert",
                actor=ctx.user,
                workspace_id=ctx.ws_id,
                data=data,
                entity_id=ctx.ws_id,
                entity_type="workspace",
                after={"requirement": body.requirement},
            )
            return _dump(
                await subscription_config.subscription_config_service.upsert_workspace_requirement(
                    session, workspace_id=ctx.ws_id, body=body
                )
            )

        return await _run(logger, op)
