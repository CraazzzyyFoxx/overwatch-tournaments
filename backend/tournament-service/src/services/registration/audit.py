"""Platform-audit rows for the registration admin surface.

Registrations sit outside the shared CRUD dispatcher -- ``rpc/registration_admin.py``
drives bespoke lifecycle services instead of ``EntityConfig`` hooks -- so the
dispatcher's audit staging never runs for them. This module is the one place
those handlers stage a row from, so ``entity_type``/``action`` stay spelled the
same way across every call site.

Call order follows ``shared.rpc.crud``'s service-backed branches: the lifecycle
services own their ``commit()``, so a row is staged BEFORE the service runs and
rides that same transaction -- a rejected edit rolls back and leaves no trail of
having happened. The price is that ``after`` carries the *requested* values, not
the stored ones, wherever the service normalises input.

``profile_changes`` narrows the edit row to fields whose requested value actually
differs from the stored one: the admin editor round-trips its whole form, so
recording everything it submitted would make a no-op save indistinguishable from
a real change.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.social import display_social_handle
from shared.domain.forms import IDENTITY_PROVIDERS, identity_key
from shared.domain.player_sub_roles import workspace_sub_role_slug
from shared.schemas.role import RoleRef
from shared.services.audit import AuditSource, record_audit
from src.services.registration._common import status_reason_after
from src.services.registration.answers import custom_answers, merge_custom_answers

__all__ = ("ENTITY", "audit_service", "label", "profile_changes", "rank_changes", "role_snapshot")

ENTITY = "registration"

# Admin-only request fields -> model attribute. These are not questions the form
# asks; they are the organizer's own state. ``None`` means "left alone".
_ADMIN_FIELDS: dict[str, str] = {
    "display_name": "display_name",
    "admin_notes": "admin_notes",
}

# The same, for the fields that live on the registration ENTRY (the node being edited).
_ENTRY_FIELDS: dict[str, str] = {
    "status": "status",
    "balancer_status": "balancer_status",
    "exclude_reason": "exclude_reason",
}

# Answer key -> model attribute for the builtin questions that land in a column.
# Keyed by the ANSWER key, which is what the feed should name. ``roles`` and
# ``identity_*`` are rows, handled below.
_ANSWER_FIELDS: dict[str, str] = {
    "stream_pov": "stream_pov",
    "public_notes": "public_notes",
    "organizer_notes": "organizer_notes",
}

# Answer key -> ``RegistrationEntry`` attribute.
_ENTRY_ANSWER_FIELDS: dict[str, str] = {"reserve": "is_reserve"}

# Columns the service persists as NULL when handed an empty container, so an
# empty request value and a stored NULL are the same state -- not a change.
_EMPTY_IS_NULL = frozenset({"custom_fields_json"})


def label(registration: models.Registration, *, provider: str) -> str | None:
    """Snapshot name for the row, so the feed stays readable after a delete.

    ``provider`` is the owning tournament's identity provider: the handle named is
    that game's, never another game's.
    """
    identity = registration.primary_game_identity(provider=provider)
    return registration.display_name or (identity.handle if identity is not None else None)


def rank_changes(
    changes: Iterable[tuple[models.Registration, str, int | None, int]], *, provider: str
) -> tuple[dict[str, dict[str, int | None]], dict[str, dict[str, int]]]:
    """A bulk rank write as before/after images: ``{"#55 Ferz": {"tank": 3000}}``.

    The row is filed on the tournament, so each registration is named here the way a single edit names its own.
    """
    before: dict[str, dict[str, int | None]] = {}
    after: dict[str, dict[str, int]] = {}
    for registration, role, old, new in changes:
        key = f"#{registration.id} {label(registration, provider=provider) or ''}".rstrip()
        before.setdefault(key, {})[role] = old
        after.setdefault(key, {})[role] = new
    return before, after


def _role_key(value: Any) -> dict[str, str]:
    """The submitted leaf identity; parent is output-only and irrelevant to comparison."""
    return RoleRef.model_validate(value).model_dump(exclude={"parent"})


def role_snapshot(registration: models.Registration) -> list[dict[str, Any]]:
    """The role fields the balancer actually reads, ordered so two images compare."""
    return sorted(
        (
            {
                "role": role.role_ref.model_dump(exclude={"parent"}),
                "rank_value": role.rank_value,
                "is_primary": role.is_primary,
                "is_active": role.is_active,
            }
            for role in registration.roles
        ),
        key=lambda entry: (entry["role"]["dimension"], entry["role"]["role"]),
    )


def _answer_roles(roles: list[Any]) -> list[dict[str, Any]]:
    """The role fields a PLAYER's answer can express, from either side.

    Ranks and ``is_active`` are organizer state that no answer carries, so they
    are left out of BOTH images -- otherwise every self-edit of a role would read
    as if the player had also wiped their ranks.
    """
    return sorted(
        (
            {
                "role": role.get("role") if isinstance(role, dict) else role.role,
                "subrole": (
                    role.get("subrole")
                    if isinstance(role, dict)
                    else workspace_sub_role_slug(role.role, role.subrole)
                    if role.subrole
                    else None
                ),
                "is_primary": bool(role.get("is_primary", False) if isinstance(role, dict) else role.is_primary),
            }
            for role in roles
        ),
        key=lambda entry: entry["role"],
    )


def _requested_roles(roles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        (
            {
                "role": _role_key(role.get("role")),
                "rank_value": role.get("rank_value"),
                "is_primary": bool(role.get("is_primary", False)),
                "is_active": bool(role.get("is_active", True)),
            }
            for role in roles
        ),
        key=lambda entry: (entry["role"]["dimension"], entry["role"]["role"]),
    )


def _requested_value(attr: str, value: Any) -> Any:
    if attr in _EMPTY_IS_NULL and not value:
        return None
    return value


def profile_changes(
    registration: models.Registration,
    requested: dict[str, Any],
    entry: models.RegistrationEntry | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Before/after images narrowed to the fields this request really changes.

    ``requested`` is the update request dumped to a dict. On the admin-only
    fields ``None`` means "left alone"; inside ``answers`` ABSENCE means that,
    because an explicit blank there is how the editor CLEARS an answer and the
    feed has to show it.

    ``entry`` is the registration's participation in the node being edited; the fields that live there (status,
    balancer status, ``reserve``) are compared only when there is one.
    """
    before: dict[str, Any] = {}
    after: dict[str, Any] = {}
    answers: dict[str, Any] = requested.get("answers") or {}

    def record(field: str, old: Any, new: Any) -> None:
        if new == old:
            return
        before[field] = old
        after[field] = new

    for field, attr in _ADMIN_FIELDS.items():
        new = requested.get(field)
        if new is None:
            continue
        record(field, getattr(registration, attr), _requested_value(attr, new))

    for key, attr in _ANSWER_FIELDS.items():
        if key not in answers:
            continue
        record(key, getattr(registration, attr), _requested_value(attr, answers[key]))

    if entry is not None:
        for field, attr in _ENTRY_FIELDS.items():
            new = requested.get(field)
            if new is not None:
                record(field, getattr(entry, attr), new)
        record(
            "status_reason",
            entry.status_reason,
            status_reason_after(entry, status=requested.get("status"), reason=requested.get("status_reason")),
        )
        if "status_reason" in after:
            # A person may have an entry in several nodes: whose reason it is.
            before["registration_node_id"] = after["registration_node_id"] = entry.registration_node_id
        for key, attr in _ENTRY_ANSWER_FIELDS.items():
            if key in answers:
                record(key, getattr(entry, attr), answers[key])

    # Identity answers are LISTS (primary first), so the two images are lists too:
    # adding a smurf is a change, and so is promoting one to primary. The
    # requested handles are compared in the DISPLAY form the writer will store
    # them in -- otherwise a resave of the same account in other spacing
    # (``Ferz #2100``) reads as an edit.
    stored_handles: dict[str, list[str]] = {}
    for row in sorted(registration.identities or (), key=lambda row: row.position):
        stored_handles.setdefault(row.provider, []).append(row.handle)
    for provider in IDENTITY_PROVIDERS:
        key = identity_key(provider)
        if key in answers:
            raw = answers[key] or []
            items = raw if isinstance(raw, list) else [raw]
            requested_handles = [display_social_handle(provider, str(item)) for item in items]
            record(key, stored_handles.get(provider) or None, requested_handles or None)

    custom = custom_answers(answers)
    if custom:
        stored_custom = registration.custom_fields_json or None
        record("custom_fields_json", stored_custom, merge_custom_answers(stored_custom, custom) or None)

    # The player's own path: roles arrive INSIDE ``answers``. Projected on both
    # sides so the two images are comparable; the organizer's top-level ``roles``
    # below carries ranks and wins when both are present.
    if "roles" in answers:
        record("roles", _answer_roles(registration.roles), _answer_roles(answers["roles"] or []))

    roles = requested.get("roles")
    if roles is not None:
        old_roles = role_snapshot(registration)
        new_roles = _requested_roles(roles)
        if old_roles != new_roles:
            before["roles"] = old_roles
            after["roles"] = new_roles

    return before, after


class RegistrationAuditService:
    """The one session-taking staging call; every image builder above stays pure."""

    async def stage(
        self,
        session: AsyncSession,
        *,
        action: str,
        actor: models.AuthUser,
        workspace_id: int,
        data: dict[str, Any],
        entity_id: int | None,
        entity_type: str = ENTITY,
        entity_label: str | None = None,
        #: ``player`` for a registrant editing their own row through the public
        #: PATCH; operator writes keep the default.
        source: AuditSource = "admin",
        before: dict[str, Any] | None = None,
        after: dict[str, Any] | None = None,
    ) -> None:
        """Stage one audit row for a registration write.

        ``workspace_id`` is the value ``ensure_workspace_permission`` was checked
        against, passed down rather than resolved again, so the journal's scope is
        the authorisation scope by construction.

        Bulk operations pass ``entity_type="tournament"`` with the tournament id:
        they name one request over many rows, and fanning a row out per registration
        would bury every single-row edit in the same feed.
        """
        await record_audit(
            session,
            action=action,
            source=source,
            actor=actor,
            # Snapshotted for the same reason as in the CRUD engine: nothing points
            # at auth.user, so a reader's join resolves nothing once it is deleted.
            actor_label=actor.username,
            workspace_id=workspace_id,
            entity_type=entity_type,
            entity_id=entity_id,
            entity_label=entity_label,
            before=before,
            after=after,
            ip_address=data.get("ip_address"),
            user_agent=data.get("user_agent"),
        )


audit_service = RegistrationAuditService()
