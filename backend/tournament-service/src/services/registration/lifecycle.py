"""Registration lifecycle CRUD for the admin surface.

Listing, manual creation, profile edits, review transitions
(approve/reject/withdraw/restore), soft delete, balancer inclusion/status and
check-in.

Collaborators are constructor-injected attributes of ``lifecycle_service``
(``registration_repo``, ``common``, ``registrations``): tests patch those, not
module globals.

Participation is per registration node: every entry-scoped method takes the
``registration_node_id`` right after the session and an ``entry=`` when the caller
already holds the entry loaded by ``get_entry`` (the admin handlers read it for the
audit row first), so one request loads the registration graph once. Only the profile
edit (``update_registration_profile``) and ``get_registration_by_id`` work on the
registration itself.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import noload, selectinload

from shared import models
from shared.core import http_status as status
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.errors import Refusal
from shared.disciplines import identity_provider
from shared.domain.forms import FormSchema, default_schema, schema_from_form
from shared.domain.roster import flex_role_mode
from shared.hero_catalog import HeroCatalog
from shared.registration_statuses import (
    balancer_pool_excluded_clause,
    balancer_pool_included_clause,
    get_status_metas_map,
)
from shared.repository import (
    AuthUserRepository,
    CatalogRoleRepository,
    RegistrationEntryRepository,
    RegistrationRepository,
    RegistrationStatusRepository,
    TournamentRepository,
)
from shared.services.roster import registration_load_options, roster_engine
from src import schemas
from src.services.registration._common import (
    AUTO_MANAGED_BALANCER_STATUSES,
    EXCLUDED_BALANCER_STATUS,
    NOT_ADDED_BALANCER_STATUS,
    VALID_BALANCER_STATUSES,
    VALID_REGISTRATION_STATUSES,
    RegistrationCommonService,
    _common_service,
    included_balancer_status,
    replace_registration_roles,
    resolve_roster,
    status_reason_after,
    sync_included_balancer_status,
)
from src.services.registration.answers import answer_service
from src.services.registration.rank_sources import native_ranks_by_registration
from src.services.registration.read_model import (
    AdmissionChips,
    _build_tournament_history,
    _resolve_top_heroes_config,
    registration_read_loaders,
)
from src.services.registration.self_edit import submitted_late
from src.services.registration.serializers import serialize_registration
from src.services.registration.service import RegistrationService, registration_service
from src.services.registration.windows import node_config, windows_service
from src.services.tournament.events import (
    enqueue_registration_approved,
    enqueue_registrations_approved,
    notify_registration_incomplete,
    notify_registration_rejected,
)

__all__ = ("RegistrationLifecycleService", "lifecycle_service")


def _reject_auto_managed_status(balancer_status: str) -> None:
    """`ready`/`incomplete` are derived from role ranks -- reject any write
    path that tries to set them as a literal, explicit value. The only writer
    of these two values is `sync_included_balancer_status`.
    """
    if balancer_status in AUTO_MANAGED_BALANCER_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=Refusal(
                "balancer_status_automatic",
                f"'{balancer_status}' is computed automatically from role ranks and cannot be set directly; "
                "add the registration to the balancer pool instead.",
            ),
        )


# Reviewer / checked-in-by accounts are read for their username only: their
# ``selectin`` roles and OAuth connections (sealed tokens included) would be two
# statements of nothing.
_USERNAME_ONLY = (noload(models.AuthUser.roles), noload(models.AuthUser.oauth_connections))


def _registration_read_options() -> list[Any]:
    """Eager loads every admin serializer of a registration needs: the shared
    read loaders plus the admin-only relationships."""
    return [*registration_read_loaders(), selectinload(models.Registration.google_sheet_binding)]


def _entry_read_options() -> list[Any]:
    """The same for a registration ENTRY: its registration's loaders plus the entry's reviewer and check-in account."""
    return [
        selectinload(models.RegistrationEntry.registration).options(*_registration_read_options()),
        selectinload(models.RegistrationEntry.reviewer).options(*_USERNAME_ONLY),
        selectinload(models.RegistrationEntry.checked_in_by_user).options(*_USERNAME_ONLY),
    ]


async def _username_user(session: AsyncSession, user_id: int | None) -> models.AuthUser | None:
    """The account a reviewer / checked-in-by FK names, loaded for its username only."""
    return None if user_id is None else await AuthUserRepository().get(session, user_id, options=_USERNAME_ONLY)


async def _workspace_id_for(session: AsyncSession, registration: Any) -> int | None:
    """The registration's tenancy, which every inherited rank layer is scoped by.

    Read as a scalar unless ``tournament`` is already in the instance dict:
    several callers here load only ``roles``, and touching an unloaded
    relationship on an async session raises instead of lazy-loading.
    """
    tournament = registration.__dict__.get("tournament")
    if tournament is not None:
        return tournament.workspace_id
    return await session.scalar(
        sa.select(models.Tournament.workspace_id).where(models.Tournament.id == registration.tournament_id)
    )


class RegistrationLifecycleService:
    """Admin-side registration lifecycle: listing, creation, edits, review
    transitions, balancer status and check-in."""

    def __init__(
        self,
        *,
        registration_repo: RegistrationRepository = RegistrationRepository(),
        entry_repo: RegistrationEntryRepository = RegistrationEntryRepository(),
        status_repo: RegistrationStatusRepository = RegistrationStatusRepository(),
        tournament_repo: TournamentRepository = TournamentRepository(),
        common: RegistrationCommonService = _common_service,
        registrations: RegistrationService = registration_service,
    ) -> None:
        self.registration_repo = registration_repo
        self.entry_repo = entry_repo
        self.status_repo = status_repo
        self.tournament_repo = tournament_repo
        self.common = common
        self.registrations = registrations

    async def list_registrations(
        self,
        session: AsyncSession,
        registration_node_id: int,
        *,
        status_filter: str | None = None,
        inclusion_filter: str | None = None,
        source_filter: str | None = None,
        include_deleted: bool = False,
    ) -> list[models.RegistrationEntry]:
        """The node's entries (each with its registration loaded), newest first."""
        entry = models.RegistrationEntry
        # Analytical: the admin table's filter matrix, including a correlated
        # workspace subquery for the balancer-pool clauses.
        query = (
            self.entry_repo.select()
            .join(models.Registration, models.Registration.id == entry.registration_id)
            .where(entry.registration_node_id == registration_node_id)
            .options(*_entry_read_options())
            .order_by(entry.created_at.desc(), entry.id.desc())
        )
        if not include_deleted:
            query = query.where(entry.deleted_at.is_(None), models.Registration.deleted_at.is_(None))
        if status_filter and status_filter != "all":
            query = query.where(entry.status == status_filter)
        if inclusion_filter in ("reserve", "not_reserve"):
            # Separate axis from the pool clauses below: a reserve is a player's
            # declaration, not a balancer status, and "who agreed to sub in" is
            # unanswerable by eye at a few hundred rows.
            query = query.where(entry.is_reserve.is_(inclusion_filter == "reserve"))
        if inclusion_filter in ("included", "excluded"):
            workspace_id_expr = (
                sa.select(models.Tournament.workspace_id)
                .join(models.FlowNode, models.FlowNode.tournament_id == models.Tournament.id)
                .where(models.FlowNode.id == registration_node_id)
                .scalar_subquery()
            )
            clause = balancer_pool_included_clause if inclusion_filter == "included" else balancer_pool_excluded_clause
            query = query.where(clause(entry.balancer_status, workspace_id_expr))
        if source_filter == "google_sheets":
            query = query.where(models.Registration.google_sheet_binding.has())
        elif source_filter == "manual":
            query = query.where(~models.Registration.google_sheet_binding.has())
        result = await session.execute(query)
        return list(result.scalars().all())

    async def list_registration_reads(
        self,
        session: AsyncSession,
        registration_node_id: int,
        *,
        workspace_id: int,
        status_filter: str | None = None,
        inclusion_filter: str | None = None,
        source_filter: str | None = None,
        include_deleted: bool = False,
    ) -> schemas.BalancerRegistrationListResponse:
        """The admin registrations table of ONE node: each filtered entry with its status meta, native ranks, roster,
        admission and past tournaments, plus the grid versions that history references."""
        entries = await self.list_registrations(
            session,
            registration_node_id,
            status_filter=status_filter,
            inclusion_filter=inclusion_filter,
            source_filter=source_filter,
            include_deleted=include_deleted,
        )
        registrations = [entry.registration for entry in entries]
        # Newest wins: with ``include_deleted`` a re-registered profile lists its deleted entry too, and the roster and
        # admission must come from the live (newest) one, not whichever row came last.
        entry_by_registration = {entry.registration_id: entry for entry in reversed(entries)}
        tournament_id = await self.common.tournament_id_of_node(session, registration_node_id)
        status_meta_map = await get_status_metas_map(session, workspace_id=workspace_id) if entries else None
        tournament = await self.common.ensure_tournament_exists(session, tournament_id)
        grid = await self.common.get_tournament_grid(session, tournament_id)
        ow_ranks = await native_ranks_by_registration(
            session, registrations, discipline_code=tournament.discipline, grid=grid
        )
        # The form and the grid are already in hand, so the engine reuses them
        # instead of re-reading either; this is the same roster the balancer
        # payload and the draft pool are built from.
        form = await self.common.get_registration_form(session, tournament_id)
        rosters = await roster_engine.resolve(
            session,
            registrations,
            workspace_id=workspace_id,
            tournament_id=tournament_id,
            form=form,
            grid=grid,
            entries=entry_by_registration,
        )
        # Same resolution the public participants list uses, so the admin
        # Admission / Subscription / Profile columns are byte-identical to what
        # the player sees on their own card.
        node = await self.common.ensure_registration_node(session, tournament_id, registration_node_id)
        schedule = await windows_service.load_schedule(session, registration_node_id)
        admissions = await self.registrations.resolve_admission_list(
            session, registrations, entry_by_registration, form=form, node_config=node_config(node)
        )
        # Same past-tournaments read the public participants list carries, grids deduplicated the same way.
        history_map, history_count_map, division_grids = await _build_tournament_history(
            session, registrations, tournament_id, workspace_id
        )
        provider = identity_provider(tournament.discipline)
        reads = []
        for entry in entries:
            registration = entry.registration
            chips = AdmissionChips.of(admissions.get(registration.id))
            reads.append(
                serialize_registration(
                    registration,
                    entry,
                    workspace_id=workspace_id,
                    provider=provider,
                    status_meta_map=status_meta_map,
                    ow_ranks_for_user=ow_ranks.get(registration.id),
                    admission=chips.admission,
                    profiles_open=chips.profiles_open,
                    subscription_outcome=chips.subscription_outcome,
                    current_form_version_id=form.current_version_id if form is not None else None,
                    roster=rosters.get(registration.id),
                    submitted_late=submitted_late(entry, schedule),
                    tournament_history=history_map.get(registration.id),
                    tournament_history_count=history_count_map.get(registration.id, 0),
                )
            )
        return schemas.BalancerRegistrationListResponse(registrations=reads, division_grids=division_grids)

    async def get_registration_by_id(self, session: AsyncSession, registration_id: int) -> models.Registration:
        # ``populate_existing``: the post-write refetches (a created row, an edit of
        # roles or account) go through here, and a row already in the identity map
        # otherwise keeps the relationships it was first loaded with, not the ones
        # just written.
        registration = await self.registration_repo.get(
            session, registration_id, options=_registration_read_options(), populate_existing=True
        )
        if registration is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Registration not found")
        return registration

    async def get_entry(
        self, session: AsyncSession, registration_node_id: int, registration_id: int
    ) -> models.RegistrationEntry:
        """The registration's live entry in the node with everything the admin serializers read; 404 without one.

        Every write of one entry reads it here, and holds it until its commit: two organizers acting at once must each
        see what the other did before the audit row, the transition and the notification are decided.
        """
        return await self.entry_repo.require_for(
            session,
            registration_node_id,
            registration_id,
            options=_entry_read_options(),
            for_update=True,
        )

    async def validate_registration_status_value(
        self,
        session: AsyncSession,
        *,
        workspace_id: int,
        scope: str,
        value: str,
    ) -> None:
        builtin_values = VALID_REGISTRATION_STATUSES if scope == "registration" else VALID_BALANCER_STATUSES
        if value in builtin_values:
            return

        if await self.status_repo.get_by_slug(session, workspace_id=workspace_id, scope=scope, slug=value) is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=Refusal("registration_status_unknown", f"Invalid {scope} status: {value}"),
            )

    async def _validated_answers(
        self,
        session: AsyncSession,
        *,
        form: models.RegistrationForm | None,
        answers: Mapping[str, Any],
        workspace_id: int,
        discipline: str,
        registration: models.Registration | None = None,
        entry: models.RegistrationEntry | None = None,
    ) -> tuple[FormSchema, dict[str, Any], HeroCatalog | None, int | None]:
        """Validate an ORGANIZER's answers: partial, and requirements off.

        An organizer enters what they know about a player, so a blank required
        question is not an error here — but a malformed handle or an unknown
        role still is. ``player_id=None`` is deliberate: nobody's OAuth proves an
        organizer's typing, which is why ``enforce_required=False`` also switches
        the ``require_verified`` gate off.

        A tournament with no form (or no version yet) is validated against
        ``default_schema(identity_provider(discipline))``, the same fallback the
        sheet-sync feed uses: refusing the input would silently drop every battle
        tag, handle and note an organizer types on such a tournament. THE resolver
        for both callers, so the fallback cannot apply to one and not the other.
        """
        schema = schema_from_form(form) or default_schema(identity_provider(discipline))
        # ``_resolve_top_heroes_config`` reads a real form; no form means no
        # top-characters ask to resolve, which is also what the default schema says.
        hero_catalog, max_heroes = (
            await _resolve_top_heroes_config(session, form, discipline=discipline) if form is not None else (None, None)
        )
        values = await answer_service.validate(
            session,
            schema=schema,
            answers=answers,
            partial=True,
            enforce_required=False,
            player_id=None,
            workspace_id=workspace_id,
            discipline=discipline,
            hero_catalog=hero_catalog,
            registration=registration,
            entry=entry,
        )
        return schema, values, hero_catalog, max_heroes

    async def create_manual_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        *,
        display_name: str | None,
        admin_notes: str | None,
        answers: Mapping[str, Any] | None = None,
        status_value: str | None = None,
        balancer_status_value: str | None = None,
        roles: list[dict[str, Any]],
        auth_user_id: int | None = None,
    ) -> models.RegistrationEntry:
        """An organizer-authored registration (profile + its entry in the node).

        ``answers`` is the same flat document the public form submits; it is
        validated with ``enforce_required=False`` and ``partial=True`` because an
        organizer is entering what they know, not filling in a sign-up. ``roles``
        (admin rows, with ranks) wins over ``answers["roles"]`` when both arrive.
        """
        answers = answers or {}
        tournament_id = await self.common.tournament_id_of_node(session, registration_node_id)
        tournament = await self.common.ensure_tournament_exists(session, tournament_id)
        workspace_id = tournament.workspace_id
        catalog_roles = await CatalogRoleRepository().rated_rows(
            session, discipline=tournament.discipline, workspace_id=workspace_id
        )
        resolved_status = status_value or "approved"
        if status_value is not None:
            await self.validate_registration_status_value(
                session, workspace_id=workspace_id, scope="registration", value=status_value
            )
        if balancer_status_value is not None:
            await self.validate_registration_status_value(
                session, workspace_id=workspace_id, scope="balancer", value=balancer_status_value
            )

        form = await self.common.get_registration_form(session, tournament_id)
        schema, values, hero_catalog, max_heroes = await self._validated_answers(
            session, form=form, answers=answers, workspace_id=workspace_id, discipline=tournament.discipline
        )
        if roles:
            # The admin rows carry ranks an answer document cannot express, so
            # they win outright over a ``roles`` answer sent alongside them.
            values.pop("roles", None)

        provider = identity_provider(tournament.discipline)
        auto_managed = balancer_status_value is None or balancer_status_value in AUTO_MANAGED_BALANCER_STATUSES
        registration = await self.registrations.live_profile_by_primary_handle(
            session, tournament_id=tournament_id, values=values
        )
        if registration is not None:
            # The person already has a profile in this tournament (another intake, or an entry an admin deleted):
            # the organizer adds an entry in this node; the profile and its answers stay as they are.
            if await self.entry_repo.get_for(session, registration_node_id, registration.id) is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=Refusal("registration_handle_taken", "A registration with this handle already exists"),
                )
            entry = models.RegistrationEntry(
                registration_node_id=registration_node_id,
                status=resolved_status,
                balancer_status=NOT_ADDED_BALANCER_STATUS,
            )
            entry.registration = registration
            await self.entry_repo.create(session, entry)
        else:
            await self.registrations.ensure_unique_primary_game_handles(
                session, tournament_id=tournament_id, values=values
            )

            registration = models.Registration(
                tournament_id=tournament_id,
                form_version_id=form.current_version_id if form is not None else None,
                admin_notes=admin_notes,
                # Explicitly initialize even an empty collection before the first flush.
                identities=[],
            )
            entry = models.RegistrationEntry(
                registration_node_id=registration_node_id,
                status=resolved_status,
                balancer_status=NOT_ADDED_BALANCER_STATUS,
            )
            entry.registration = registration
            answer_service.apply(
                registration,
                values,
                schema=schema,
                hero_catalog=hero_catalog,
                catalog_roles=catalog_roles,
                entry=entry,
            )
            primary_identity = registration.primary_game_identity(provider=provider)
            registration.display_name = display_name or (primary_identity.handle if primary_identity else None)
            if roles:
                replace_registration_roles(
                    registration,
                    roles,
                    catalog_roles=catalog_roles,
                    hero_catalog=hero_catalog,
                    max_heroes=max_heroes,
                    mode=flex_role_mode(form),
                )
            await self.registration_repo.create(session, registration)
            # Unconditional, and with the workspace: a manual registration has no auth
            # account, but its game handle is still the identity every inherited rank
            # layer is read through. Gating this on ``auth_user_id`` would leave
            # admin-created rows with no ``workspace_member``, hence no canon to inherit.
            await self.registrations.ensure_player_identity(
                session, registration, provider=provider, auth_user_id=auth_user_id, workspace_id=workspace_id
            )
        if not auto_managed:
            entry.balancer_status = balancer_status_value
        await session.flush()
        if auto_managed:
            # Resolved only now: the member anchor above is what the inherited rank
            # layers hang off, so a roster read before it would rate every blank
            # role as unranked.
            entry.balancer_status = (
                included_balancer_status(await resolve_roster(session, registration_node_id, registration))
                if resolved_status == "approved"
                else NOT_ADDED_BALANCER_STATUS
            )
        if resolved_status == "approved":
            await enqueue_registration_approved(session, registration, registration_node_id=registration_node_id)
        elif resolved_status == "insufficient_data":
            await notify_registration_incomplete(session, registration, registration_node_id=registration_node_id)
        else:
            await self.common._register_registration_changed(session, registration)
        await session.commit()
        return await self.get_entry(session, registration_node_id, registration.id)

    async def update_registration_profile(
        self,
        session: AsyncSession,
        registration_id: int,
        *,
        display_name: str | None,
        admin_notes: str | None,
        answers: Mapping[str, Any] | None = None,
        status_value: str | None,
        balancer_status_value: str | None,
        roles: list[dict[str, Any]] | None,
        auth_user_id: int | None = None,
        exclude_reason: str | None = None,
        status_reason: str | None = None,
        pin: bool | None = None,
        clear_pin: bool = False,
        registration: models.Registration | None = None,
        entry: models.RegistrationEntry | None = None,
    ) -> models.Registration:
        """An organizer's edit of one registration.

        The questions travel as ``answers`` and go through the same validate/apply
        pipeline the player's own PATCH uses (partial, requirements not enforced);
        everything else here is admin state the form never asks about. ``roles``
        (admin rows, with ranks) wins over ``answers["roles"]``.

        ``status_value``, ``balancer_status_value``, ``exclude_reason``, ``status_reason`` and the ``reserve`` answer
        are the registration's participation: they are written on ``entry`` (the node being edited) and need one.
        """
        answers = answers or {}
        if entry is None and (
            status_value is not None
            or balancer_status_value is not None
            or exclude_reason is not None
            or status_reason is not None
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="registration_node_id is required to change a status",
            )
        registration = registration or await self.get_registration_by_id(session, registration_id)
        catalog_roles = await CatalogRoleRepository().rated_rows(
            session, discipline=registration.tournament.discipline, workspace_id=registration.tournament.workspace_id
        )
        previous_status = entry.status if entry is not None else None
        previous_reason = entry.status_reason if entry is not None else None
        next_reason = (
            status_reason_after(entry, status=status_value, reason=status_reason) if entry is not None else None
        )

        form = await self.common.get_registration_form(session, registration.tournament_id)
        schema, values, hero_catalog, max_heroes = await self._validated_answers(
            session,
            form=form,
            answers=answers,
            workspace_id=registration.tournament.workspace_id,
            discipline=registration.tournament.discipline,
            registration=registration,
            entry=entry,
        )
        if roles is not None:
            values.pop("roles", None)
        await self.registrations.ensure_unique_primary_game_handles(
            session,
            tournament_id=registration.tournament_id,
            values=values,
            exclude_registration_id=registration.id,
        )
        answer_service.apply(
            registration,
            values,
            schema=schema,
            hero_catalog=hero_catalog,
            catalog_roles=catalog_roles,
            entry=entry,
        )
        if form is not None:
            registration.form_version_id = form.current_version_id
        if display_name is not None:
            primary_identity = registration.primary_game_identity(
                provider=identity_provider(registration.tournament.discipline)
            )
            registration.display_name = display_name or (primary_identity.handle if primary_identity else None)
        if admin_notes is not None:
            registration.admin_notes = admin_notes
        if status_value is not None:
            await self.validate_registration_status_value(
                session,
                workspace_id=registration.tournament.workspace_id,
                scope="registration",
                value=status_value,
            )
            entry.status = status_value
        if entry is not None:
            entry.status_reason = next_reason
        if balancer_status_value is not None:
            auto_managed = balancer_status_value in AUTO_MANAGED_BALANCER_STATUSES
            if not auto_managed:
                await self.validate_registration_status_value(
                    session,
                    workspace_id=registration.tournament.workspace_id,
                    scope="balancer",
                    value=balancer_status_value,
                )
            # Checked after ``status_value`` is applied, so approve + add in one edit works.
            if balancer_status_value != NOT_ADDED_BALANCER_STATUS and entry.status != "approved":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=Refusal(
                        "registration_not_approved", "Registration must be approved before adding to balancer"
                    ),
                )
            if auto_managed:
                # ready/incomplete means "put in the pool" (add_to_balancer): the verdict comes from the roles.
                entry.exclude_reason = None
                entry.balancer_status = included_balancer_status(
                    await resolve_roster(session, entry.registration_node_id, registration)
                )
            else:
                entry.balancer_status = balancer_status_value
                entry.exclude_reason = exclude_reason if balancer_status_value == EXCLUDED_BALANCER_STATUS else None

        unpin = clear_pin or (pin is False and roles is None)
        if roles is not None:
            for r_obj in registration.roles:
                r_obj.hero_entries.clear()
            await session.flush()
            replace_registration_roles(
                registration,
                roles,
                catalog_roles=catalog_roles,
                hero_catalog=hero_catalog,
                max_heroes=max_heroes,
                mode=flex_role_mode(form),
            )

        if pin:
            registration.balancer_profile_overridden_at = datetime.now(UTC)
        elif unpin:
            registration.balancer_profile_overridden_at = None

        workspace_id = await _workspace_id_for(session, registration)
        # Same reason as create_manual_registration: the anchor must not depend on
        # whoever is editing being signed in as the registrant.
        await self.registrations.ensure_player_identity(
            session,
            registration,
            provider=identity_provider(registration.tournament.discipline),
            auth_user_id=auth_user_id,
            workspace_id=workspace_id,
        )
        if entry is not None and (roles is not None or unpin):
            sync_included_balancer_status(
                entry, await resolve_roster(session, entry.registration_node_id, registration)
            )

        if status_value == "approved" and previous_status != "approved":
            # An approval by editing is a review too: fans are told of an approval by its time.
            entry.reviewed_at = datetime.now(UTC)
            await enqueue_registration_approved(session, registration, registration_node_id=entry.registration_node_id)
        elif status_value == "rejected" and previous_status != "rejected":
            await notify_registration_rejected(
                session, registration, registration_node_id=entry.registration_node_id, reason=next_reason
            )
        elif (
            entry is not None
            and entry.status == "insufficient_data"
            and (previous_status != "insufficient_data" or next_reason not in (None, previous_reason))
        ):
            await notify_registration_incomplete(
                session, registration, registration_node_id=entry.registration_node_id, reason=next_reason
            )
        else:
            await self.common._register_registration_changed(session, registration)

        await session.commit()
        if roles is not None or auth_user_id is not None:
            return await self.get_registration_by_id(session, registration.id)
        return registration

    async def approve_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        reviewed_by: int | None,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        decided = entry.status != "approved"
        entry.status = "approved"
        entry.reviewed_at = datetime.now(UTC)
        entry.reviewed_by = reviewed_by
        # The FK moved, so the serializer's .reviewer must too; one account read, not a refetch.
        entry.reviewer = await _username_user(session, reviewed_by)
        # A pending entry's balancer_status is always not_in_balancer with
        # no exclude_reason -- every write path that could set anything else
        # requires status == "approved" already (see set_balancer_status /
        # update_registration_profile). Nothing to reset here.
        if decided:
            await enqueue_registration_approved(session, entry.registration, registration_node_id=registration_node_id)
        else:
            await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return entry

    async def reject_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        reviewed_by: int | None,
        reason: str | None = None,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        next_reason = status_reason_after(entry, status="rejected", reason=reason)
        decided = entry.status != "rejected" or entry.status_reason != next_reason
        entry.status = "rejected"
        entry.status_reason = next_reason
        entry.reviewed_at = datetime.now(UTC)
        entry.reviewed_by = reviewed_by
        # The FK moved, so the serializer's .reviewer must too; one account read, not a refetch.
        entry.reviewer = await _username_user(session, reviewed_by)
        if decided:
            await notify_registration_rejected(
                session, entry.registration, registration_node_id=registration_node_id, reason=next_reason
            )
        else:
            await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return entry

    async def bulk_approve_registrations(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_ids: list[int],
        *,
        reviewed_by: int | None,
    ) -> tuple[int, int]:
        result = await session.execute(
            self.entry_repo.select()
            .join(models.Registration, models.Registration.id == models.RegistrationEntry.registration_id)
            .where(
                models.RegistrationEntry.registration_node_id == registration_node_id,
                models.RegistrationEntry.deleted_at.is_(None),
                models.Registration.deleted_at.is_(None),
                models.RegistrationEntry.registration_id.in_(registration_ids),
                models.RegistrationEntry.status == "pending",
            )
            # enqueue_registrations_approved reads primary_game_identity() -> identities;
            # an unloaded collection raises MissingGreenlet on an async session.
            .options(selectinload(models.RegistrationEntry.registration).selectinload(models.Registration.identities))
            # Whoever decided one of them first wins: it is no longer pending once the lock is had.
            .order_by(models.RegistrationEntry.id)
            .with_for_update(of=models.RegistrationEntry)
        )
        entries = list(result.scalars().all())
        now = datetime.now(UTC)
        for entry in entries:
            entry.status = "approved"
            entry.reviewed_at = now
            entry.reviewed_by = reviewed_by
        await enqueue_registrations_approved(
            session, [entry.registration for entry in entries], registration_node_id=registration_node_id
        )
        await session.commit()
        return len(entries), len(registration_ids) - len(entries)

    async def add_to_balancer(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        """Put an approved entry into the pool, rating it from its resolved
        roster (`ready` if every declared role carries a rank, else `incomplete`).
        """
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        if entry.status != "approved":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=Refusal("registration_not_approved", "Registration must be approved before adding to balancer"),
            )
        entry.exclude_reason = None
        entry.balancer_status = included_balancer_status(
            await resolve_roster(session, registration_node_id, entry.registration)
        )
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        # Scalar-only mutation; the eagerly-loaded object stays valid after
        # commit (expire_on_commit=False), so no refetch is needed.
        return entry

    async def withdraw_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        entry.status = "withdrawn"
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        # Scalar-only mutation; no refetch needed (expire_on_commit=False).
        return entry

    async def restore_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        entry.status = "approved"
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        # Scalar-only mutation; no refetch needed (expire_on_commit=False).
        return entry

    async def soft_delete_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        deleted_by: int | None,
    ) -> models.RegistrationEntry:
        """Remove the registration from the node: the ENTRY is soft-deleted, the profile stays (plan Decision 11)."""
        entry = await self.get_entry(session, registration_node_id, registration_id)
        entry.deleted_at = datetime.now(UTC)
        entry.deleted_by = deleted_by
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return entry

    async def set_balancer_status(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        balancer_status: str,
        exclude_reason: str | None = None,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        """Explicitly pin an entry to a balancer status: `not_in_balancer`,
        `excluded` (with an optional `exclude_reason`), or a workspace custom
        slug. `ready`/`incomplete` are rejected -- those two are exclusively
        derived from role ranks; use `add_to_balancer` to (re)compute one of them.
        """
        _reject_auto_managed_status(balancer_status)
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        await self.validate_registration_status_value(
            session,
            workspace_id=entry.registration.tournament.workspace_id,
            scope="balancer",
            value=balancer_status,
        )
        if balancer_status != NOT_ADDED_BALANCER_STATUS and entry.status != "approved":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=Refusal("registration_not_approved", "Registration must be approved before adding to balancer"),
            )
        entry.balancer_status = balancer_status
        entry.exclude_reason = exclude_reason if balancer_status == EXCLUDED_BALANCER_STATUS else None
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        # Scalar-only mutation; no refetch needed (expire_on_commit=False).
        return entry

    async def check_in_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        checked_in_by: int | None,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        """Admin check-in. Deliberately ungated by the CHECK_IN phase window --
        organizers check people in before the phase opens, after it closes, and
        during LIVE when someone shows up late. The window gate belongs to the
        self-service path only (``registration_service.check_in_registration``);
        undo (``uncheck_in_registration``) is ungated too.
        """
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        entry.checked_in = True
        entry.checked_in_at = datetime.now(UTC)
        entry.checked_in_by = checked_in_by
        # The FK moved, so the serializer's .checked_in_by_user must too; one account read, not a refetch.
        entry.checked_in_by_user = await _username_user(session, checked_in_by)
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return entry

    async def uncheck_in_registration(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_id: int,
        *,
        entry: models.RegistrationEntry | None = None,
    ) -> models.RegistrationEntry:
        entry = entry or await self.get_entry(session, registration_node_id, registration_id)
        entry.checked_in = False
        entry.checked_in_at = None
        entry.checked_in_by = None
        # Also clear the loaded relationship so the serializer does not report a
        # stale username: assigning the FK column alone leaves .checked_in_by_user
        # populated (and we skip the refetch — expire_on_commit=False keeps the
        # object valid after commit).
        entry.checked_in_by_user = None
        await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return entry

    async def bulk_add_to_balancer(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_ids: list[int],
    ) -> tuple[int, int]:
        """Bulk version of `add_to_balancer` -- only approved entries
        qualify; every other id is silently skipped (counted, not errored).

        The ``reserve`` answer is not a qualifier: it says the registrant is
        happy to be called in, not that they are waiting outside the field, so a
        sweep enrols them like anybody else.
        """
        result = await session.execute(
            self.entry_repo.select()
            .join(models.Registration, models.Registration.id == models.RegistrationEntry.registration_id)
            .where(
                models.RegistrationEntry.registration_node_id == registration_node_id,
                models.RegistrationEntry.deleted_at.is_(None),
                models.Registration.deleted_at.is_(None),
                models.RegistrationEntry.registration_id.in_(registration_ids),
                models.RegistrationEntry.status == "approved",
            )
            # The engine reads roles, their heroes and the member anchor; none of
            # them may lazy-load on an async session.
            .options(selectinload(models.RegistrationEntry.registration).options(*registration_load_options()))
        )
        entries = list(result.scalars().all())
        registrations = [entry.registration for entry in entries]
        tournament_id = await self.common.tournament_id_of_node(session, registration_node_id)
        workspace_id = await session.scalar(
            sa.select(models.Tournament.workspace_id).where(models.Tournament.id == tournament_id)
        )
        rosters = await roster_engine.resolve(
            session,
            registrations,
            workspace_id=workspace_id,
            tournament_id=tournament_id,
            entries={entry.registration_id: entry for entry in entries},
        )
        for entry in entries:
            entry.exclude_reason = None
            entry.balancer_status = included_balancer_status(rosters.get(entry.registration_id))
            await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return len(entries), len(registration_ids) - len(entries)

    async def bulk_set_balancer_status(
        self,
        session: AsyncSession,
        registration_node_id: int,
        registration_ids: list[int],
        *,
        balancer_status: str,
        exclude_reason: str | None = None,
    ) -> tuple[int, int]:
        """Bulk version of `set_balancer_status`. Rejects the request outright
        for the auto-managed ready/incomplete pair (structural error, not a
        per-row skip); rows that aren't approved are silently skipped when
        `balancer_status` isn't `not_in_balancer`, mirroring the single-row 409.
        """
        _reject_auto_managed_status(balancer_status)
        tournament_id = await self.common.tournament_id_of_node(session, registration_node_id)
        tournament = await self.common.ensure_tournament_exists(session, tournament_id)
        await self.validate_registration_status_value(
            session,
            workspace_id=tournament.workspace_id,
            scope="balancer",
            value=balancer_status,
        )
        query = (
            self.entry_repo.select()
            .join(models.Registration, models.Registration.id == models.RegistrationEntry.registration_id)
            .where(
                models.RegistrationEntry.registration_node_id == registration_node_id,
                models.RegistrationEntry.deleted_at.is_(None),
                models.Registration.deleted_at.is_(None),
                models.RegistrationEntry.registration_id.in_(registration_ids),
            )
            .options(selectinload(models.RegistrationEntry.registration))
        )
        if balancer_status != NOT_ADDED_BALANCER_STATUS:
            query = query.where(models.RegistrationEntry.status == "approved")
        result = await session.execute(query)
        entries = list(result.scalars().all())
        for entry in entries:
            entry.balancer_status = balancer_status
            entry.exclude_reason = exclude_reason if balancer_status == EXCLUDED_BALANCER_STATUS else None
            await self.common._register_registration_changed(session, entry.registration)
        await session.commit()
        return len(entries), len(registration_ids) - len(entries)


lifecycle_service = RegistrationLifecycleService()
