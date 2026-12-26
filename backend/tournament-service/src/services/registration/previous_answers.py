"""What a new sign-up opens with: the answers of the registrant's last entry in the same game.

The new form's own validator is the only judge of what may travel. A part it refuses is cut and the rest of the
answer stays, so a specialization another community does not have never costs the player the role itself.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.core.social import normalize_social_handle
from shared.domain.forms import (
    IDENTITY_PROVIDERS,
    ErrorCode,
    FieldError,
    FormSchema,
    IdentityParams,
    identity_key,
    identity_provider,
    schema_from_form,
)
from shared.domain.player_sub_roles import workspace_sub_role_slug
from shared.hero_catalog import HeroCatalog
from shared.repository import RegistrationEntryRepository, RegistrationRepository
from shared.services.roster import registration_load_options
from src.schemas.registration import PreviousAnswersRead
from src.services.registration._common import _common_service
from src.services.registration.answers import _verified_provider, answer_service
from src.services.registration.read_model import _resolve_top_heroes_config
from src.services.registration.serializers import _role_top_characters
from src.services.registration.service import _owned_by

__all__ = ("PreviousAnswersService", "previous_answers_service")

#: Facts about the player. Notes and the organizer's own questions were answered for that one tournament.
_CARRIED = frozenset({"roles", "stream_pov", "reserve", *(identity_key(provider) for provider in IDENTITY_PROVIDERS)})

#: Verdicts on an answer still to be finished, or shaped for another flex mode: the form's role step settles both
#: with the player, so they cost no role. ``not_verified`` is left only where the main account alone is gated (see
#: ``_provable``): that main is the linked account's old name, which the form replaces.
_LEFT_TO_THE_FORM = frozenset(
    {
        ErrorCode.REQUIRED.value,
        ErrorCode.NOT_VERIFIED.value,
        "roles.primary_required",
        "roles.additional_required",
        "roles.one_priority_or_flex",
        "roles.flex_unavailable",
        "roles.too_many_roles",
    }
)


def _roles_answer(registration: models.Registration, *, with_heroes: bool) -> list[dict[str, Any]]:
    """The stored role rows in the shape the ``roles`` answer has; ranks are organizer state and stay behind."""
    answer: list[dict[str, Any]] = []
    for role in sorted(registration.roles, key=lambda role: role.priority):
        row: dict[str, Any] = {"role": role.role, "is_primary": role.is_primary}
        if role.subrole:
            row["subrole"] = workspace_sub_role_slug(role.role, role.subrole)
        if with_heroes and (heroes := _role_top_characters(role)):
            row["top_heroes"] = heroes
        answer.append(row)
    return answer


def _cut_roles(rows: list[dict[str, Any]], error: FieldError) -> list[dict[str, Any]]:
    """``rows`` without the part ``error`` refuses; nothing for a verdict that names no part."""
    code = error.params.get("role")
    if error.code == "roles.unknown_role":
        return [row for row in rows if row["role"] != code]
    if error.code == "roles.subrole_not_allowed":
        return [
            {key: value for key, value in row.items() if key != "subrole"} if row["role"] == code else row
            for row in rows
        ]
    if error.code == "roles.too_many_heroes":
        limit = error.params["max"]
        return [{**row, "top_heroes": row["top_heroes"][:limit]} if row["role"] == code else row for row in rows]
    return []


def _cut(key: str, value: Any, error: FieldError) -> Any:
    """``value`` without the part ``error`` refuses; ``None`` when that is all of it."""
    if key == "roles":
        return _cut_roles(value, error)
    provider = identity_provider(key)
    if provider is not None and error.code == ErrorCode.TOO_MANY.value:
        return value[: error.params["max"]]
    if provider is not None and error.code == ErrorCode.INVALID_FORMAT.value:
        return [handle for handle in value if normalize_social_handle(provider, handle) != error.params["value"]]
    return None


class PreviousAnswersService:
    """Read-only: finds the last entry and fits its answers to another tournament's form."""

    def __init__(
        self,
        *,
        registration_repo: RegistrationRepository = RegistrationRepository(),
        entry_repo: RegistrationEntryRepository = RegistrationEntryRepository(),
    ) -> None:
        self.registration_repo = registration_repo
        self.entry_repo = entry_repo

    async def read(self, session: AsyncSession, *, tournament_id: int, auth_user_id: int) -> PreviousAnswersRead | None:
        """The carried answers for a sign-up into ``tournament_id``; ``None`` when there are none."""
        form = await _common_service.get_registration_form(session, tournament_id)
        schema = schema_from_form(form)
        if form is None or schema is None:
            return None
        discipline = await _common_service.get_tournament_discipline(session, tournament_id)
        registration = await session.scalar(
            self.registration_repo.select()
            .where(
                models.Registration.tournament_id != tournament_id,
                models.Registration.deleted_at.is_(None),
                models.Registration.tournament.has(models.Tournament.discipline == discipline),
                _owned_by(auth_user_id),
            )
            .order_by(models.Registration.submitted_at.desc(), models.Registration.id.desc())
            .limit(1)
            .options(*registration_load_options(), selectinload(models.Registration.tournament))
        )
        if registration is None:
            return None

        hero_catalog, _ = await _resolve_top_heroes_config(session, form, discipline=discipline)
        stored = await self._stored_answers(session, registration, with_heroes=hero_catalog is not None)
        # An unticked box is what the form opens with anyway.
        asked = {key: value for key, value in stored.items() if key in _CARRIED and value and schema.field(key)}
        answers = await self._accepted(
            session,
            asked,
            schema=schema,
            player_id=registration.workspace_member.player_id,
            workspace_id=form.workspace_id,
            discipline=discipline,
            hero_catalog=hero_catalog,
        )
        if not answers:
            return None
        return PreviousAnswersRead(
            tournament_name=registration.tournament.name, submitted_at=registration.submitted_at, answers=answers
        )

    async def _stored_answers(
        self, session: AsyncSession, registration: models.Registration, *, with_heroes: bool
    ) -> dict[str, Any]:
        entries = await self.entry_repo.live_for_registration(session, registration.id)
        entry = max(entries, key=lambda row: row.id, default=None)
        return {
            **answer_service.answers_of(registration, entry),
            "roles": _roles_answer(registration, with_heroes=with_heroes),
        }

    async def _accepted(
        self,
        session: AsyncSession,
        answers: dict[str, Any],
        *,
        schema: FormSchema,
        player_id: int,
        workspace_id: int,
        discipline: str,
        hero_catalog: HeroCatalog | None,
    ) -> dict[str, Any]:
        """``answers`` cut down until the form's validator has nothing left to refuse."""
        kept = await self._provable(session, answers, schema=schema, player_id=player_id)
        while kept:
            values, errors = await answer_service.check(
                session,
                schema=schema,
                answers=kept,
                partial=True,
                enforce_required=True,
                player_id=player_id,
                workspace_id=workspace_id,
                discipline=discipline,
                hero_catalog=hero_catalog,
            )
            refused = [error for error in errors if error.code not in _LEFT_TO_THE_FORM and error.field in kept]
            if not refused:
                return values
            before = dict(kept)
            for error in refused:
                kept[error.field] = _cut(error.field, kept[error.field], error)
            if kept == before:
                # Nobody here knows how to cut these; without them the next pass still gets somewhere.
                kept = {key: value for key, value in kept.items() if key not in {error.field for error in refused}}
            kept = {key: value for key, value in kept.items() if value}
        return {}

    async def _provable(
        self, session: AsyncSession, answers: dict[str, Any], *, schema: FormSchema, player_id: int
    ) -> dict[str, Any]:
        """``answers`` without the handles a ``require_verified`` question would refuse.

        Before the validator, which counts first: a cut to ``max_count`` would keep an unproven handle over a proven one.
        """
        gated = {
            key: provider
            for key in answers
            if (field := schema.field(key)) is not None and (provider := _verified_provider(field)) is not None
        }
        if not gated:
            return answers
        verified = await answer_service.verified_handles(session, player_id=player_id, providers=set(gated.values()))
        kept = dict(answers)
        for key, provider in gated.items():
            owned = verified[provider]
            if owned and IdentityParams.model_validate(schema.field(key).params).verify_primary_only:
                # Only the first handle is gated, and the form puts the linked account there itself.
                continue
            kept[key] = [handle for handle in kept[key] if normalize_social_handle(provider, handle) in owned]
        return {key: value for key, value in kept.items() if value}


previous_answers_service = PreviousAnswersService()
