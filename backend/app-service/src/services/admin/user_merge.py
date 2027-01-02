"""Admin profile merge: preview, execute, and the reference repointing it implies.

``get_or_create_workspace_member`` is imported at module level and called
unqualified on purpose — the repoint methods resolve a member per *distinct
workspace*, and the tests patch this name to assert exactly that call pattern.

The four repoint/merge loops issue **one set-based statement per resolved target
member** rather than one per row: a source with 400 roster rows across two
workspaces costs 1 SELECT + 2 UPDATEs, not 400 UPDATEs. Those bulk UPDATEs are
deliberately not CRUD (no repository covers "repoint an arbitrary reference
table"), which is why they live on the service instead of behind a
``BaseRepository``.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Any

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, selectinload

from shared import models
from shared.core import enums
from shared.core import http_status as status
from shared.core.errors import ApiExc, ApiHTTPException, Refusal
from shared.core.errors import BaseAPIException as HTTPException
from shared.core.social import normalize_social_handle
from shared.messaging.config import WORKSPACE_MEMBER_CHANGED_QUEUE
from shared.messaging.outbox import enqueue_outbox_event
from shared.models.encounter import (
    EncounterGameClaim,
    EncounterReadiness,
    EncounterResultAudit,
    EncounterTeamReport,
)
from shared.models.mix import CustomGameLobby, CustomGameRoundMember
from shared.repository import SocialAccountRepository, UserMergeAuditRepository, get_or_create_workspace_member
from shared.repository.draft import ACTIVE_DRAFT_STATUSES
from shared.repository.notification import NotificationRepository
from shared.repository.stats import StatsMatchRepository
from shared.schemas.events import WorkspaceMemberChangedEvent
from shared.schemas.user_merge_auth import AuthMergeResult
from shared.services import user_cache
from shared.services.participant_result import write_participant_results
from src import schemas
from src.services.admin.auth_merge import apply_auth_merge, preview_auth_merge

__all__ = ("UserMergeService", "merges")

PLAYER_WORKSPACE_MEMBER_REFERENCE_KEY = "tournament.player.workspace_member_id"
EVALUATION_RESULT_MEMBER_REFERENCE_KEY = "achievements.evaluation_result.workspace_member_id"
OVERRIDE_MEMBER_REFERENCE_KEY = "achievements.override.workspace_member_id"
REGISTRATION_MEMBER_REFERENCE_KEY = "registration.registration.workspace_member_id"

# What moves row by row: the column that names the person, and the rest of the unique key that column is part of
# (``None`` when it is in none). Where the survivor already has a row under that key theirs stays and the source's goes.
# ``app-service/tests/test_user_merge_coverage.py`` fails for a foreign key to a player or a member that is in no list.
type Reference = tuple[InstrumentedAttribute, tuple[str, ...] | None]
PLAYER_REFERENCES: tuple[Reference, ...] = (
    (models.Team.captain_id, None),
    (models.IngestJob.uploader_user_id, None),
    (models.UserRankSnapshot.user_id, None),
    (models.StreamSession.user_id, None),
    (models.RecapShare.player_id, None),
    # Not a foreign key, but a finished year is sealed and never built again.
    (models.RecapProfile.player_id, ("year",)),
    # Other people's bookmarks. The auth merge has already moved them when either player has a login.
    (models.FavoritePlayer.player_id, ("auth_user_id",)),
    (EncounterReadiness.ready_user_id, None),
    (EncounterResultAudit.actor_user_id, None),
    (EncounterTeamReport.reporter_user_id, None),
    (EncounterGameClaim.reporter_user_id, None),
)
#: The same for ``workspace_member`` ids, where both players are members of one workspace.
MEMBER_REFERENCES: tuple[Reference, ...] = (
    # Derived from the recorded mix rounds and only approximate until the workspace's next rebuild, but a role the
    # survivor never played keeps its rating instead of starting over.
    (models.MemberHiddenRating.workspace_member_id, ("role_id",)),
    # With a login the auth merge has already settled the ranks, asking the operator about each difference.
    (models.MemberRank.workspace_member_id, ("author_user_id", "role_id")),
    (models.CustomGamePlayer.workspace_member_id, ("custom_game_id",)),
    # Left on the source, the player drops out of an individual stage and every later round of it stops pairing.
    (models.PlayerStanding.workspace_member_id, ("stage_id",)),
    (models.PlayerStandingPin.workspace_member_id, ("stage_id",)),
    (models.FlowNodeResult.workspace_member_id, ("node_id", "port", "role")),
    (models.ParticipantResult.workspace_member_id, ("tournament_id",)),
    # A seat is moved, never dropped, because picks name it. Two seats of one person in a running draft were refused
    # up front (``_running_draft_seat_conflicts``).
    (models.DraftPlayer.workspace_member_id, None),
    (models.DraftTeam.captain_workspace_member_id, None),
    (models.DraftPick.picked_by_workspace_member_id, None),
)
#: What hangs on a game account that is dropped because the survivor has the same one. The third is when a row was read:
#: both are reads of one game account, so the later one stays, above all its verdict that the career is open or closed.
SOCIAL_ACCOUNT_REFERENCES: tuple[tuple[InstrumentedAttribute, tuple[str, ...] | None, str | None], ...] = (
    (models.UserRankSnapshot.social_account_id, None, None),
    (models.RankFetchLog.social_account_id, None, None),
    (models.CareerSnapshot.social_account_id, ("platform", "queue", "character", "season"), "captured_at"),
    (models.PlaySession.social_account_id, ("ended_at", "platform", "queue", "season"), None),
    (models.RankAccountState.social_account_id, (), "last_checked_at"),
    (models.GameAccountProfile.social_account_id, (), "fetched_at"),
)
#: PostgreSQL's ``lock_not_available``: a ``NOWAIT`` lock somebody else holds.
_LOCK_NOT_AVAILABLE = "55P03"
RANK_HISTORY_KEY = "rank.rank_snapshot.user_id"
#: Rank records of the game accounts the operator left behind: they go with the source, so they are not in the count above.
DISCARDED_RANK_HISTORY_KEY = "rank.rank_snapshot.discarded"
#: Foreign keys with a step of their own below.
MOVED_BY_A_STEP = frozenset(
    {
        "workspace_member.player_id",
        "players.favorite_event.player_id",
        "players.social_account.user_id",
        "tournament.player.workspace_member_id",
        "registration.registration.workspace_member_id",
        "achievements.evaluation_result.workspace_member_id",
        "achievements.override.workspace_member_id",
        "encounter.team_member.workspace_member_id",
        "mix.round_member.workspace_member_id",
        "stats.match_player.workspace_member_id",
    }
)
#: Foreign keys a merge lets go of, each with its reason.
DROPPED_ON_PURPOSE = {
    "players.user_merge_audit.source_user_id": "always NULL: the merge that writes the row deletes the player",
    "players.user_merge_audit.target_user_id": "an earlier merge's record; its snapshot keeps both player ids",
}


RUNNING_MIX_STATUSES = (enums.MixStatus.DRAFT, enums.MixStatus.BALANCED)


def reference_key(column: InstrumentedAttribute) -> str:
    return f"{column.class_.__table__.fullname}.{column.key}"


@dataclass
class MergeContext:
    source: models.User
    target: models.User
    source_auth_links: int
    target_auth_links: int
    affected_counts: dict[str, int]
    #: The source's rank records by game account.
    rank_snapshots: dict[int, int]


def empty_affected_counts() -> dict[str, int]:
    counts = {reference_key(column): 0 for column, _ in (*PLAYER_REFERENCES, *MEMBER_REFERENCES)}
    counts[PLAYER_WORKSPACE_MEMBER_REFERENCE_KEY] = 0
    counts[EVALUATION_RESULT_MEMBER_REFERENCE_KEY] = 0
    counts[OVERRIDE_MEMBER_REFERENCE_KEY] = 0
    counts[REGISTRATION_MEMBER_REFERENCE_KEY] = 0
    counts["players.user.auth_user_id"] = 0
    counts.update(stats_matches=0, stats_players=0, stats_facts=0, stats_events=0)
    return counts


def _build_preview_from_context(
    context: MergeContext,
    request: schemas.UserMergePreviewRequest,
) -> schemas.UserMergePreviewResponse:
    target_dup_keys = {
        (account.provider, normalize_social_handle(account.provider, account.username))
        for account in context.target.social_accounts
    }
    source_summary = _build_user_summary(
        context.source,
        auth_links=context.source_auth_links,
        target_dup_keys=target_dup_keys,
        rank_snapshots=context.rank_snapshots,
    )
    target_summary = _build_user_summary(
        context.target,
        auth_links=context.target_auth_links,
        target_dup_keys=None,
        rank_snapshots={},
    )

    summary = None
    if context.source_auth_links > 0 and context.target_auth_links > 0:
        summary = "Both profiles have sign-in accounts. Review the auth merge plan and confirm account changes."

    preview = schemas.UserMergePreviewResponse(
        source=source_summary,
        target=target_summary,
        conflicts=schemas.UserMergeConflictSummary(
            has_auth_conflict=False,
            summary=summary,
        ),
        affected_counts=dict(context.affected_counts),
        field_options=schemas.UserMergeFieldOptions(
            name={"source": context.source.name, "target": context.target.name},
            avatar_url={
                "source": context.source.avatar_url,
                "target": context.target.avatar_url,
            },
        ),
        preview_fingerprint="",
    )
    preview.preview_fingerprint = _build_preview_fingerprint(preview)
    return preview


def _build_user_summary(
    user: models.User,
    *,
    auth_links: int,
    target_dup_keys: set[tuple[str, str]] | None,
    rank_snapshots: dict[int, int],
) -> schemas.UserMergeUserSummary:
    return schemas.UserMergeUserSummary(
        id=user.id,
        name=user.name,
        avatar_url=user.avatar_url,
        social_accounts=_build_identity_options(user, target_dup_keys, rank_snapshots),
        auth_links=auth_links,
        auth_user_id=user.auth_user_id,
    )


def _build_identity_options(
    user: models.User,
    duplicate_keys: set[tuple[str, str]] | None,
    rank_snapshots: dict[int, int],
) -> list[schemas.UserMergeIdentityOption]:
    items = []
    for account in sorted(user.social_accounts, key=lambda a: (a.provider, not a.is_primary, a.id)):
        key = (account.provider, normalize_social_handle(account.provider, account.username))
        items.append(
            schemas.UserMergeIdentityOption(
                id=account.id,
                provider=account.provider,
                value=account.username,
                duplicate_on_target=duplicate_keys is not None and key in duplicate_keys,
                rank_snapshots=rank_snapshots.get(account.id, 0),
            )
        )
    return items


def _pick_field_value(choice: str, source_value: str | None, target_value: str | None) -> str | None:
    return source_value if choice == "source" else target_value


def _validate_merge_pair(source_user_id: int, target_user_id: int) -> None:
    if source_user_id == target_user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=Refusal("merge_same_player", "Source and target user must be different."),
        )


def _build_preview_fingerprint(preview: schemas.UserMergePreviewResponse) -> str:
    payload = preview.model_dump(mode="json")
    payload.pop("preview_fingerprint", None)
    serialized = json.dumps(payload, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def _names_member(document: Any, member_id: Any) -> sa.ColumnElement[bool]:
    """Whether a mix lobby's stored lineup names this member, in either form the balancer reads (``as_lobby_document``):
    a key of ``players``, or, in a document older than that map, the ``uuid`` inside each seat."""
    return sa.or_(
        func.coalesce(document["players"].has_key(sa.cast(member_id, sa.Text)), sa.false()),
        func.coalesce(
            func.jsonb_path_exists(
                document,
                sa.literal_column("'$.**.uuid ? (@ == $text || @ == $number)'::jsonpath"),
                func.jsonb_build_object(
                    sa.literal_column("'text'"),
                    sa.cast(member_id, sa.Text),
                    sa.literal_column("'number'"),
                    sa.cast(member_id, sa.BigInteger),
                ),
            ),
            sa.false(),
        ),
    )


def _reseat(document: Any, source_member_id: int, target_member_id: int) -> Any:
    """A copy of a mix lobby's stored lineup with the target member wherever it names the source.

    The ids are its ``players`` keys, the entries of its rosters, bench and lane groups, and ``captain_member_id``; in
    the older form, the ``uuid`` inside each seat.
    """
    if isinstance(document, dict):
        reseated = {
            str(target_member_id) if key == str(source_member_id) else key: _reseat(
                value, source_member_id, target_member_id
            )
            for key, value in document.items()
        }
        if document.get("captain_member_id") == source_member_id:
            reseated["captain_member_id"] = target_member_id
        if str(document.get("uuid")) == str(source_member_id):
            reseated["uuid"] = str(target_member_id)
        return reseated
    if isinstance(document, list):
        return [
            str(target_member_id)
            if item == str(source_member_id)
            else _reseat(item, source_member_id, target_member_id)
            for item in document
        ]
    return document


def _group_by_workspace(rows: Sequence[Sequence[int]]) -> dict[int, list[int]]:
    """``{workspace_id: [row_id, …]}`` from rows shaped ``(row_id, …, workspace_id)``.

    Every repoint SELECT below puts the row's own id first and the workspace it
    resolves to last, so one grouping serves all four. Insertion order is
    preserved: it keeps the ``get_or_create_workspace_member`` call sequence
    identical to the row order the SELECT returned, and each workspace's whole
    batch then moves in one statement.
    """
    grouped: dict[int, list[int]] = {}
    for row in rows:
        grouped.setdefault(row[-1], []).append(row[0])
    return grouped


class UserMergeService:
    def __init__(
        self,
        *,
        audits: UserMergeAuditRepository = UserMergeAuditRepository(),
        socials: SocialAccountRepository = SocialAccountRepository(),
        notifications: NotificationRepository = NotificationRepository(),
    ) -> None:
        self.audits = audits
        self.socials = socials
        self.notifications = notifications

    # ─── Preview / execute ───────────────────────────────────────────────────

    async def preview_merge(
        self,
        session: AsyncSession,
        request: schemas.UserMergePreviewRequest,
        *,
        operator_auth_user_id: int | None = None,
    ) -> schemas.UserMergePreviewResponse:
        _validate_merge_pair(request.source_user_id, request.target_user_id)
        context = await self._load_merge_context(session, request.source_user_id, request.target_user_id)
        preview = _build_preview_from_context(context=context, request=request)
        if request.request_id is not None:
            preview.request = await self._check_request(
                session, request.request_id, context.source, context.target, operator_auth_user_id
            )
        preview.auth_merge = await preview_auth_merge(
            session,
            context.source,
            context.target,
            request.auth_policy,
            operator_auth_user_id=operator_auth_user_id,
        )
        preview.conflicts.has_auth_conflict = bool(preview.auth_merge and preview.auth_merge.issues)
        preview.conflicts.stats_member_history_conflicts = await self._stats_conflicts(
            session,
            request.source_user_id,
            request.target_user_id,
        )
        preview.preview_fingerprint = _build_preview_fingerprint(preview)
        return preview

    async def _check_request(
        self,
        session: AsyncSession,
        request_id: int,
        source: models.User,
        target: models.User,
        operator_auth_user_id: int | None,
    ) -> schemas.UserMergeRequestSummary:
        """The operator's own merge request, still in their inbox, about these two players in this order and the very
        accounts that hold them now. Execute gets here under its row locks, and the answer is in the fingerprint."""
        notification = self.notifications.model
        payload = await session.scalar(
            select(notification.payload_json).where(
                notification.id == request_id,
                notification.kind == "profile.merge_requested",
                notification.recipient_auth_user_id == operator_auth_user_id,
                self.notifications.audience_clause(auth_user_id=operator_auth_user_id),
            )
        )
        if payload is None or (
            payload["player_id"],
            payload["other_player_id"],
            payload["auth_user_id"],
            payload.get("other_auth_user_id"),
        ) != (source.id, target.id, source.auth_user_id, target.auth_user_id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=Refusal(
                    "merge_request_void",
                    "This merge request is gone, or one of the profiles has changed its sign-in account since.",
                ),
            )
        return schemas.UserMergeRequestSummary(id=request_id, confirmed_by_both=payload["confirmed_by_both"])

    async def _lock_for_merge(self, session: AsyncSession, source_id: int, target_id: int) -> Sequence[int]:
        """Every lock a merge takes before it writes, in this order, each kind by id; returns the matches the source is
        observed in.

        1. Running mixes of the communities both are in. A host's write holds its mix while it references the members,
           and the lobby documents rewritten later must not be overwritten by one that read them earlier.
        2. Tournaments the source played or was placed in, then their teams and any team the source captains,
           ``FOR NO KEY UPDATE``. The merge rewrites results there, as another merge and the standings worker do: the
           lock all of them take first makes them queue (the worker hands its job back) instead of meeting at the
           result rows and the members. A delete of either row holds it and then waits for the logs and matches below,
           so it is settled here, while nothing a delete or an ingest needs is held.
        3. Both players.
        4. Logs the source uploaded, then the matches the source is observed in, without waiting: an ingest holds them
           while it adds a membership, which waits for the player locked above. Held, no match can lose an observation
           between the two counts of ``execute_merge`` but by the merge.
        5. Members of both.
        6. Favorite events about them, before ``notification``: the reminders tick holds these rows while it writes
           there.

        The auth merge locks its own rows after all of these (``load_auth_merge_state``).
        """
        game, member = models.CustomGame, models.WorkspaceMember
        tournament, team, roster = models.Tournament, models.Team, models.Player
        node, node_result = models.FlowNode, models.FlowNodeResult
        job, match, observed = models.IngestJob, models.StatsMatch, models.StatsMatchPlayer

        async def lock(model: Any, *conditions: sa.ColumnElement[bool], **strength: bool) -> Sequence[int]:
            query = select(model.id).where(*conditions).order_by(model.id).with_for_update(**strength)
            return (await session.scalars(query)).all()

        await lock(
            game,
            game.status.in_(RUNNING_MIX_STATUSES),
            *(
                game.workspace_id.in_(select(member.workspace_id).where(member.player_id == player_id))
                for player_id in (source_id, target_id)
            ),
        )
        played = (
            select(roster.tournament_id)
            .join(member, member.id == roster.workspace_member_id)
            .where(member.player_id == source_id)
        )
        placed = (
            select(node.tournament_id)
            .join(node_result, node_result.node_id == node.id)
            .join(member, member.id == node_result.workspace_member_id)
            .where(member.player_id == source_id)
        )
        affected = await lock(tournament, tournament.id.in_(played.union(placed)), key_share=True)
        await lock(team, sa.or_(team.tournament_id.in_(affected), team.captain_id == source_id), key_share=True)
        await lock(models.User, models.User.id.in_((source_id, target_id)))
        try:
            await lock(job, job.uploader_user_id == source_id, nowait=True)
            matches = await lock(
                match,
                match.id.in_(
                    select(observed.match_id)
                    .join(member, member.id == observed.workspace_member_id)
                    .where(member.player_id == source_id)
                ),
                nowait=True,
            )
        except sa.exc.DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) != _LOCK_NOT_AVAILABLE:
                raise
            raise ApiHTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=[
                    ApiExc(
                        code="merge_logs_busy",
                        msg="A log or a match of the source player is being processed right now. Nothing was merged: "
                        "try again in a minute.",
                    )
                ],
            ) from exc
        await lock(member, member.player_id.in_((source_id, target_id)))
        await lock(models.FavoriteEvent, models.FavoriteEvent.player_id.in_((source_id, target_id)))
        return matches

    async def execute_merge(
        self,
        session: AsyncSession,
        request: schemas.UserMergeExecuteRequest,
        *,
        operator_auth_user_id: int | None,
        auth_finalizer: Callable[[AuthMergeResult], Awaitable[None]] | None = None,
    ) -> schemas.UserMergeExecuteResponse:
        _validate_merge_pair(request.source_user_id, request.target_user_id)
        auth_result = None
        try:
            matches = await self._lock_for_merge(session, request.source_user_id, request.target_user_id)
            preview = await self.preview_merge(
                session,
                schemas.UserMergePreviewRequest(
                    source_user_id=request.source_user_id,
                    target_user_id=request.target_user_id,
                    auth_policy=request.auth_policy,
                    request_id=request.request_id,
                ),
                operator_auth_user_id=operator_auth_user_id,
            )
            if preview.conflicts.stats_member_history_conflicts:
                raise HTTPException(
                    status_code=409, detail=Refusal("stats_member_history_conflict", "stats_member_history_conflict")
                )
            if running := await self._running_draft_seat_conflicts(
                session, request.source_user_id, request.target_user_id
            ):
                raise ApiHTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=[
                        ApiExc(
                            code="merge_draft_seat_conflict",
                            msg=f"Both players hold a seat in running draft session(s) {running}: the merge would "
                            "make one person two seats there. Cancel the draft or remove one seat, then merge.",
                        )
                    ],
                )
            if seated := await self._running_mix_seat_conflicts(
                session, request.source_user_id, request.target_user_id
            ):
                raise ApiHTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=[
                        ApiExc(
                            code="merge_mix_seat_conflict",
                            msg=f"Both players are in the lobbies of running mix(es) {seated}, in a lineup or a draft: the "
                            "merge would seat one person twice there. Form the teams again without one of them or "
                            "close the mix, then merge.",
                        )
                    ],
                )
            if preview.preview_fingerprint != request.preview_fingerprint:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=Refusal("merge_preview_stale", "Merge preview is stale. Refresh preview and try again."),
                )
            context = await self._load_merge_context(session, request.source_user_id, request.target_user_id)
            members = await self._member_map(session, context.source.id, context.target.id)
            desired_name = _pick_field_value(request.field_policy.name, context.source.name, context.target.name)
            desired_avatar_url = _pick_field_value(
                request.field_policy.avatar_url, context.source.avatar_url, context.target.avatar_url
            )
            if preview.auth_merge is not None:
                if auth_finalizer is None:
                    raise RuntimeError("Auth merge requires identity session finalization.")
                auth_result = await apply_auth_merge(
                    session,
                    context.source,
                    context.target,
                    preview.auth_merge,
                    confirm_auth_changes=request.confirm_auth_changes,
                    confirm_auth_deletion=request.confirm_auth_deletion,
                    confirm_permission_changes=request.confirm_permission_changes,
                    operator_auth_user_id=operator_auth_user_id,
                )

            observed = await self._count_observations(session, matches, (context.source.id, context.target.id))
            identity_result_raw = await self.apply_identity_selection(
                session, context.source, context.target, request.identity_selection
            )
            # Counted under the locks taken above; the steps that count their own rows overwrite theirs below.
            affected_counts = dict(preview.affected_counts)
            discarded = sum(
                account.rank_snapshots
                for account in preview.source.social_accounts
                if account.id not in request.identity_selection.social_account_ids
            )
            affected_counts[RANK_HISTORY_KEY] -= discarded
            affected_counts[DISCARDED_RANK_HISTORY_KEY] = discarded
            # Move unshared member ids before generic repoint helpers can fabricate
            # target memberships. Existing target members remain a disjoint merge.
            await self._move_source_members(session, source_user_id=context.source.id, target_user_id=context.target.id)
            await self._move_favorite_events(
                session, source_user_id=context.source.id, target_user_id=context.target.id
            )
            await session.flush()
            affected_counts[PLAYER_WORKSPACE_MEMBER_REFERENCE_KEY] = await self._repoint_player_workspace_members(
                session, source_user_id=context.source.id, target_user_id=context.target.id
            )
            affected_counts[EVALUATION_RESULT_MEMBER_REFERENCE_KEY] = await self._merge_achievement_evaluation_results(
                session, source_user_id=context.source.id, target_user_id=context.target.id
            )
            affected_counts[OVERRIDE_MEMBER_REFERENCE_KEY] = await self._repoint_achievement_override_workspace_members(
                session, source_user_id=context.source.id, target_user_id=context.target.id
            )
            await self._readdress_recaps(session, context.source.id, context.target.id)
            for column, unique_with in PLAYER_REFERENCES:
                await self._move_rows(session, column, context.source.id, context.target.id, unique_with)
            affected_counts[REGISTRATION_MEMBER_REFERENCE_KEY] = await self._repoint_registration_workspace_members(
                session, source_user_id=context.source.id, target_user_id=context.target.id
            )
            affected_counts["players.user.auth_user_id"] = int(preview.source.auth_user_id is not None)
            if auth_result is not None:
                affected_counts.update(auth_result.transferred_counts)

            # Only duplicate memberships nothing observed refers to are left: the key of ``stats.match_player`` refuses
            # the rest.
            await session.execute(
                sa.delete(models.WorkspaceMember).where(
                    models.WorkspaceMember.player_id == context.source.id,
                )
            )
            await session.flush()
            await self._delete_source_user_row(session, context.source.id)
            # Names are unique: the source's is free only now.
            context.target.name = desired_name
            context.target.avatar_url = desired_avatar_url
            # A veto outranks every opt-in: what one of the two hid comes along and must not become public.
            context.target.sessions_visible &= context.source.sessions_visible
            context.target.stream_visible &= context.source.stream_visible
            await session.flush()
            if (kept := await self._count_observations(session, matches, (context.target.id,))) != observed:
                raise RuntimeError(f"player merge changed the observed statistics: {observed} became {kept}")

            snapshot = preview.model_dump(mode="json")
            snapshot["members"] = members
            if auth_result is not None:
                snapshot["auth_execution"] = {
                    "confirm_auth_changes": request.confirm_auth_changes,
                    "confirm_auth_deletion": request.confirm_auth_deletion,
                    "confirm_permission_changes": request.confirm_permission_changes,
                    "result": auth_result.model_dump(mode="json"),
                    "affected_auth_user_ids": auth_result.affected_auth_user_ids,
                    "revoked_session_ids": auth_result.revoked_session_ids,
                }
            audit = models.UserMergeAudit(
                source_user_id=None,
                target_user_id=request.target_user_id,
                operator_auth_user_id=operator_auth_user_id,
                field_policy_json=request.field_policy.model_dump(mode="json"),
                moved_identity_ids_json=identity_result_raw["moved"],
                deduped_identity_ids_json=identity_result_raw["deduped"],
                affected_counts_json=affected_counts,
                preview_snapshot_json=snapshot,
            )
            await self.audits.create(session, audit)
            if auth_result is not None:
                if auth_result.affected_auth_user_ids:
                    # identity drops these users' cached RBAC once the relay
                    # delivers it, i.e. only after this commit.
                    await enqueue_outbox_event(
                        session,
                        WorkspaceMemberChangedEvent(
                            auth_user_ids=auth_result.affected_auth_user_ids,
                            change="merged",
                            source_service="app-service",
                        ),
                        exchange="",
                        routing_key=WORKSPACE_MEMBER_CHANGED_QUEUE.name,
                    )
                # Fail closed before committing when identity cannot retire the old sessions.
                await auth_finalizer(auth_result)
            await session.commit()
        except Exception:
            await session.rollback()
            raise

        # Both users' read caches, and every compare cache (global/cohort baselines move even when the merged user is
        # not the subject).
        await user_cache.invalidate_user_caches(request.source_user_id, request.target_user_id)
        return schemas.UserMergeExecuteResponse(
            deleted_source_user_id=request.source_user_id,
            surviving_target_user_id=request.target_user_id,
            affected_counts=affected_counts,
            identity_results=schemas.UserMergeIdentityResult(**identity_result_raw),
            audit_id=audit.id,
            auth_merge=auth_result,
        )

    # ─── Identities ──────────────────────────────────────────────────────────

    async def apply_identity_selection(
        self,
        session: AsyncSession,
        source: models.User,
        target: models.User,
        identity_selection: schemas.UserMergeIdentitySelection,
    ) -> dict[str, list[int]]:
        """Move the selected source social accounts to the target, deduping on
        (provider, normalized handle). Moved accounts arrive non-primary; a single
        primary per affected provider is then ensured. When a selected source account
        is dropped as a duplicate of an unverified target account, its verification
        (and provider_user_id) is promoted onto the surviving target row so merging
        never regresses a verified identity to unverified. Unselected source accounts
        are left on the source (and dropped when it is deleted)."""
        target_user_id = target.id
        selected_ids = set(identity_selection.social_account_ids)
        moved: list[int] = []
        deduped: list[int] = []
        target_keys = {
            (account.provider, normalize_social_handle(account.provider, account.username))
            for account in target.social_accounts
        }
        affected_providers: set[str] = set()

        for account in list(source.social_accounts):
            if account.id not in selected_ids:
                continue
            key = (account.provider, normalize_social_handle(account.provider, account.username))
            if key in target_keys:
                # ``None`` when the twin is another of the source's own accounts, moved a step earlier.
                existing = next(
                    (
                        candidate
                        for candidate in target.social_accounts
                        if (candidate.provider, normalize_social_handle(candidate.provider, candidate.username)) == key
                    ),
                    None,
                )
                was_verified = account.is_verified
                if existing is not None:
                    for column, unique_with, read_at in SOCIAL_ACCOUNT_REFERENCES:
                        await self._move_rows(session, column, account.id, existing.id, unique_with, read_at)
                # Read the losing row's identity out before handing it to the
                # repository: ``delete`` flushes, which is also exactly the flush
                # the promotion below needs — the partial unique index on
                # (provider, provider_user_id) never sees both rows holding the
                # same value at once.
                account_id = account.id
                account_provider_user_id = account.provider_user_id
                await self.socials.delete(session, account)
                deduped.append(account_id)
                if existing is not None and was_verified and not existing.is_verified:
                    # The pre-existing target duplicate wins the row, but the source's
                    # proof of ownership must not be discarded just because it lost the
                    # dedup.
                    existing.is_verified = True
                    existing.provider_user_id = account_provider_user_id
                continue
            account.user_id = target_user_id
            account.is_primary = False
            target_keys.add(key)
            affected_providers.add(account.provider)
            moved.append(account.id)

        await session.flush()
        for provider in affected_providers:
            await self._ensure_single_primary(session, target_user_id, provider)
        return {"moved": moved, "deduped": deduped}

    async def _ensure_single_primary(self, session: AsyncSession, user_id: int, provider: str) -> None:
        rows = (
            (
                await session.execute(
                    select(models.SocialAccount)
                    .where(models.SocialAccount.user_id == user_id, models.SocialAccount.provider == provider)
                    .order_by(models.SocialAccount.created_at, models.SocialAccount.id)
                )
            )
            .scalars()
            .all()
        )
        if not rows:
            return
        primaries = [row for row in rows if row.is_primary]
        if len(primaries) == 1:
            return
        keep = primaries[0] if primaries else rows[0]
        for row in rows:
            row.is_primary = row is keep
        await session.flush()

    # ─── Context + counts ────────────────────────────────────────────────────

    async def _load_merge_context(
        self,
        session: AsyncSession,
        source_user_id: int,
        target_user_id: int,
    ) -> MergeContext:
        source = await self._get_user_for_merge(session, source_user_id)
        target = await self._get_user_for_merge(session, target_user_id)
        source_auth_links = await self._count_auth_links(session, source_user_id)
        target_auth_links = await self._count_auth_links(session, target_user_id)
        affected_counts = await self._count_affected_rows(session, source_user_id)
        snapshot = models.UserRankSnapshot
        rank_snapshots = await session.execute(
            select(snapshot.social_account_id, func.count())
            .where(snapshot.user_id == source_user_id)
            .group_by(snapshot.social_account_id)
        )
        return MergeContext(
            source=source,
            target=target,
            source_auth_links=source_auth_links,
            target_auth_links=target_auth_links,
            affected_counts=affected_counts,
            rank_snapshots={row[0]: row[1] for row in rank_snapshots},
        )

    async def _get_user_for_merge(self, session: AsyncSession, user_id: int) -> models.User:
        result = await session.execute(
            select(models.User)
            .where(models.User.id == user_id)
            .options(selectinload(models.User.social_accounts))
            .execution_options(populate_existing=True)
        )
        user = result.scalar_one_or_none()
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"User {user_id} not found.",
            )
        return user

    async def _count_auth_links(self, session: AsyncSession, user_id: int) -> int:
        """0 or 1 — a player links to at most one auth user via ``auth_user_id``."""
        result = await session.execute(
            select(func.count())
            .select_from(models.User)
            .where(
                models.User.id == user_id,
                models.User.auth_user_id.is_not(None),
            )
        )
        return int(result.scalar_one())

    async def _count_affected_rows(self, session: AsyncSession, source_user_id: int) -> dict[str, int]:
        counts = empty_affected_counts()
        counts[PLAYER_WORKSPACE_MEMBER_REFERENCE_KEY] = await self._count_player_rows_for_source(
            session, source_user_id
        )
        counts[EVALUATION_RESULT_MEMBER_REFERENCE_KEY] = await self._count_workspace_member_rows_for_source(
            session, models.AchievementEvaluationResult, source_user_id
        )
        counts[OVERRIDE_MEMBER_REFERENCE_KEY] = await self._count_workspace_member_rows_for_source(
            session, models.AchievementOverride, source_user_id
        )
        counts[REGISTRATION_MEMBER_REFERENCE_KEY] = await self._count_workspace_member_rows_for_source(
            session, models.Registration, source_user_id
        )
        members = select(models.WorkspaceMember.id).where(models.WorkspaceMember.player_id == source_user_id)
        for column, predicate in (
            *((column, column == source_user_id) for column, _ in PLAYER_REFERENCES),
            *((column, column.in_(members)) for column, _ in MEMBER_REFERENCES),
        ):
            counts[reference_key(column)] = int(
                await session.scalar(select(func.count()).select_from(column.class_).where(predicate)) or 0
            )
        counts["players.user.auth_user_id"] = await self._count_auth_links(session, source_user_id)
        player, event = models.StatsMatchPlayer, models.StatsEvent
        counts["stats_matches"] = int(
            await session.scalar(
                select(func.count(sa.distinct(player.match_id))).where(
                    player.workspace_member_id.in_(members),
                )
            )
            or 0
        )
        for key, model, predicate in (
            ("stats_players", player, player.workspace_member_id.in_(members)),
            ("stats_events", event, sa.or_(event.actor_member_id.in_(members), event.target_member_id.in_(members))),
        ):
            counts[key] = int(await session.scalar(select(func.count()).select_from(model).where(predicate)) or 0)
        # One per observed stat, rounds included. Through the player's matches: ``round_line`` has no index by member.
        for line in (models.StatsMatchLine, models.StatsRoundLine):
            observed = func.sum(func.cardinality(func.array_remove(line.values, sa.null())))
            counts["stats_facts"] += int(
                await session.scalar(
                    select(observed)
                    .select_from(player)
                    .join(
                        line,
                        sa.and_(
                            line.match_id == player.match_id, line.workspace_member_id == player.workspace_member_id
                        ),
                    )
                    .where(player.workspace_member_id.in_(members))
                )
                or 0
            )
        return counts

    async def _count_workspace_member_rows_for_source(
        self,
        session: AsyncSession,
        model: type,
        source_user_id: int,
    ) -> int:
        """Count rows of a ``workspace_member_id``-anchored model currently owned
        by ``source_user_id`` (joining through ``WorkspaceMember.player_id``)."""
        result = await session.execute(
            select(func.count())
            .select_from(model)
            .join(
                models.WorkspaceMember,
                models.WorkspaceMember.id == model.workspace_member_id,
            )
            .where(models.WorkspaceMember.player_id == source_user_id)
        )
        return int(result.scalar_one())

    async def _count_player_rows_for_source(self, session: AsyncSession, source_user_id: int) -> int:
        """Count ``tournament.player`` roster rows currently anchored on
        ``source_user_id``'s ``workspace_member`` (i.e. the rows a merge would move)."""
        result = await session.execute(
            select(func.count())
            .select_from(models.Player)
            .join(
                models.WorkspaceMember,
                models.WorkspaceMember.id == models.Player.workspace_member_id,
            )
            .where(models.WorkspaceMember.player_id == source_user_id)
        )
        return int(result.scalar_one())

    # ─── Reference repointing ────────────────────────────────────────────────

    async def _move_rows(
        self,
        session: AsyncSession,
        column: InstrumentedAttribute,
        source_id: int,
        target_id: int,
        unique_with: tuple[str, ...] | None,
        read_at: str | None = None,
    ) -> None:
        """Hand every row that names ``source_id`` in ``column`` to ``target_id``.

        ``unique_with`` is the rest of the unique key ``column`` is part of: where the survivor has a row under the same
        key, theirs stays and the source's goes, unless the source's is the later by its ``read_at`` column. ``None``
        when nothing can collide.
        """
        model = column.class_
        if unique_with is not None:
            other = sa.orm.aliased(model)
            same_key = [getattr(other, name).is_not_distinct_from(getattr(model, name)) for name in unique_with]
            losers = [(source_id, target_id, same_key)]
            if read_at is not None:
                losers.insert(0, (target_id, source_id, [*same_key, getattr(other, read_at) > getattr(model, read_at)]))
            for loser_id, winner_id, conditions in losers:
                await session.execute(
                    sa.delete(model)
                    .where(
                        column == loser_id,
                        sa.exists().where(getattr(other, column.key) == winner_id, *conditions).correlate(model),
                    )
                    .execution_options(synchronize_session=False)
                )
        values = {column.key: target_id}
        if hasattr(model, "updated_at"):
            # Whose the row is has changed, not what it says.
            values["updated_at"] = model.updated_at
        await session.execute(
            sa.update(model).where(column == source_id).values(values).execution_options(synchronize_session=False)
        )

    async def _readdress_recaps(self, session: AsyncSession, source_id: int, target_id: int) -> None:
        """Name the survivor in the source's yearly stories: publishing one and finding its shares read the id there."""
        profile = models.RecapProfile
        rows = await session.execute(select(profile.year, profile.stories).where(profile.player_id == source_id))
        for year, stories in rows.all():
            await session.execute(
                sa.update(profile)
                .where(profile.year == year, profile.player_id == source_id)
                .values(stories={scope: {**story, "id": str(target_id)} for scope, story in stories.items()})
                .execution_options(synchronize_session=False)
            )

    async def _repoint_player_workspace_members(
        self,
        session: AsyncSession,
        *,
        source_user_id: int,
        target_user_id: int,
    ) -> int:
        """Move every ``tournament.player`` roster row owned by ``source_user_id`` to
        ``target_user_id`` and return the number of rows moved.

        Contract step (iwrefac07) dropped ``tournament.player.user_id``, so
        ``workspace_member_id`` is a roster row's only identity anchor and this is
        the sole mechanism that moves ``Player`` rows during a merge (previously
        split between a generic ``user_id`` reassign and a workspace_member
        follow-up). A row is found by joining to the ``workspace_member`` it
        currently points at and checking that member's ``player_id`` against the
        source; each row's workspace is that row's own tournament's workspace
        (``tournament.workspace_id``), and it is repointed at the target's
        ``workspace_member`` in that same workspace — idempotently created if it
        doesn't exist yet.

        One UPDATE per distinct workspace, not per row. The moved rows' tournaments get their results rewritten: the
        source member's would cascade away with its membership.
        """
        rows = (
            await session.execute(
                select(models.Player.id, models.Player.tournament_id, models.Tournament.workspace_id)
                .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
                .join(
                    models.WorkspaceMember,
                    models.WorkspaceMember.id == models.Player.workspace_member_id,
                )
                .where(models.WorkspaceMember.player_id == source_user_id)
            )
        ).all()

        moved = 0
        for workspace_id, player_ids in _group_by_workspace(rows).items():
            member = await get_or_create_workspace_member(session, workspace_id=workspace_id, player_id=target_user_id)
            result = await session.execute(
                sa.update(models.Player).where(models.Player.id.in_(player_ids)).values(workspace_member_id=member.id)
            )
            moved += int(result.rowcount or 0)

        for tournament_id in sorted({int(row[1]) for row in rows}):
            await write_participant_results(session, tournament_id)

        return moved

    async def _member_map(self, session: AsyncSession, source_id: int, target_id: int) -> list[dict[str, int]]:
        """Which member each of the source's becomes, for the merge's record: itself where the survivor has none."""
        source, target = sa.orm.aliased(models.WorkspaceMember), sa.orm.aliased(models.WorkspaceMember)
        rows = await session.execute(
            select(
                source.workspace_id,
                source.id.label("source_member_id"),
                func.coalesce(target.id, source.id).label("target_member_id"),
            )
            .outerjoin(target, sa.and_(target.workspace_id == source.workspace_id, target.player_id == target_id))
            .where(source.player_id == source_id)
            .order_by(source.workspace_id)
        )
        return [dict(row) for row in rows.mappings()]

    async def _count_observations(
        self, session: AsyncSession, match_ids: Sequence[int], player_ids: tuple[int, ...]
    ) -> tuple[int, ...]:
        """How often these matches observe these players: as a participant, in their stat lines and in the events they
        act in or suffer."""
        event = models.StatsEvent
        members = select(models.WorkspaceMember.id).where(models.WorkspaceMember.player_id.in_(player_ids))
        row = await session.execute(
            select(
                *(
                    select(func.count())
                    .where(column.class_.match_id.in_(match_ids), column.in_(members))
                    .scalar_subquery()
                    for column in (
                        models.StatsMatchPlayer.workspace_member_id,
                        models.StatsMatchLine.workspace_member_id,
                        models.StatsRoundLine.workspace_member_id,
                        event.actor_member_id,
                        event.target_member_id,
                    )
                )
            )
        )
        return tuple(row.one())

    async def _stats_conflicts(self, session: AsyncSession, source_id: int, target_id: int) -> list[dict]:
        source = sa.orm.aliased(models.WorkspaceMember)
        target = sa.orm.aliased(models.WorkspaceMember)
        observed = sa.orm.aliased(models.StatsMatchPlayer)
        other = sa.orm.aliased(models.StatsMatchPlayer)
        rows = await session.execute(
            select(
                source.workspace_id,
                source.id.label("source_member_id"),
                target.id.label("target_member_id"),
                observed.match_id,
            )
            .select_from(source)
            .join(target, target.workspace_id == source.workspace_id)
            .join(observed, observed.workspace_member_id == source.id)
            .join(other, sa.and_(other.match_id == observed.match_id, other.workspace_member_id == target.id))
            .where(source.player_id == source_id, target.player_id == target_id)
            .order_by(source.workspace_id, observed.match_id)
        )
        return [dict(row) for row in rows.mappings()]

    async def _running_draft_seat_conflicts(self, session: AsyncSession, source_id: int, target_id: int) -> list[int]:
        """Draft sessions still running (setup to paused) that seat both players.

        ``_move_source_members`` moves the source's seats onto the survivor's member, so there they would become one
        person with two usable seats. A finished draft's two seats are history and move as they are.
        """
        source_seat = sa.orm.aliased(models.DraftPlayer)
        target_seat = sa.orm.aliased(models.DraftPlayer)
        source_member = sa.orm.aliased(models.WorkspaceMember)
        target_member = sa.orm.aliased(models.WorkspaceMember)
        return list(
            (
                await session.scalars(
                    select(models.DraftSession.id)
                    .join(source_seat, source_seat.session_id == models.DraftSession.id)
                    .join(source_member, source_member.id == source_seat.workspace_member_id)
                    .join(target_seat, target_seat.session_id == models.DraftSession.id)
                    .join(target_member, target_member.id == target_seat.workspace_member_id)
                    .where(
                        source_member.player_id == source_id,
                        target_member.player_id == target_id,
                        models.DraftSession.status.in_(ACTIVE_DRAFT_STATUSES),
                    )
                    .distinct()
                    .order_by(models.DraftSession.id)
                )
            ).all()
        )

    async def _running_mix_seat_conflicts(self, session: AsyncSession, source_id: int, target_id: int) -> list[int]:
        """Running mixes where both players are in a lobby: in its stored lineup or its running draft.

        On the roster alone they collapse into one row; otherwise the merge would seat one person twice, in one lobby or
        in two.
        """
        game, member, lobby = models.CustomGame, models.WorkspaceMember, CustomGameLobby
        draft, seat = models.DraftSession, models.DraftPlayer

        def mixes_with(player_id: int) -> sa.CompoundSelect:
            return sa.union(
                select(lobby.custom_game_id)
                .join(game, game.id == lobby.custom_game_id)
                .join(member, member.workspace_id == game.workspace_id)
                .where(member.player_id == player_id, _names_member(lobby.balance_result_json, member.id)),
                select(draft.custom_game_id)
                .join(seat, seat.session_id == draft.id)
                .join(member, member.id == seat.workspace_member_id)
                .where(
                    member.player_id == player_id,
                    draft.custom_game_id.is_not(None),
                    draft.status.in_(ACTIVE_DRAFT_STATUSES),
                ),
            )

        query = select(game.id).where(
            game.status.in_(RUNNING_MIX_STATUSES),
            game.id.in_(mixes_with(source_id)),
            game.id.in_(mixes_with(target_id)),
        )
        return list((await session.scalars(query.order_by(game.id))).all())

    async def _move_source_members(self, session: AsyncSession, *, source_user_id: int, target_user_id: int) -> None:
        """Hand the source player's ``workspace_member`` rows to the survivor.

        Roster snapshots (``encounter.team_member``) hang on a member row with no
        cascade, so the source row cannot simply vanish with the player. Per
        workspace: when the survivor has no member row there, the source row is
        re-pointed at the survivor (``player_id``) and keeps its history. When
        the survivor already has one, the source's roster seats move onto it;
        a seat that would duplicate a seat the survivor already holds (same
        participation, or both active in the same encounter) is dropped, since
        it is the same person twice. The now seat-free source row is the one
        duplicate-identity row the user delete cascades away. The same holds for
        ``mix.round_member`` rows (one per round and member) and for everything in
        ``MEMBER_REFERENCES``, most of which would cascade with the member.
        """
        source_rows = (
            await session.execute(
                select(models.WorkspaceMember.id, models.WorkspaceMember.workspace_id).where(
                    models.WorkspaceMember.player_id == source_user_id
                )
            )
        ).all()
        if not source_rows:
            return
        target_members = dict(
            (
                await session.execute(
                    select(models.WorkspaceMember.workspace_id, models.WorkspaceMember.id).where(
                        models.WorkspaceMember.player_id == target_user_id,
                        models.WorkspaceMember.workspace_id.in_([workspace_id for _id, workspace_id in source_rows]),
                    )
                )
            ).all()
        )
        seat = models.EncounterTeamMember
        survivor_seat = sa.orm.aliased(models.EncounterTeamMember)
        for source_member_id, workspace_id in source_rows:
            target_member_id = target_members.get(workspace_id)
            if target_member_id is None:
                await session.execute(
                    sa.update(models.WorkspaceMember)
                    .where(models.WorkspaceMember.id == source_member_id)
                    .values(player_id=target_user_id)
                    .execution_options(synchronize_session=False)
                )
                continue
            await StatsMatchRepository().merge_member_history(
                session,
                source_member_id=source_member_id,
                target_member_id=target_member_id,
            )
            duplicate = (
                sa.exists()
                .where(
                    survivor_seat.workspace_member_id == target_member_id,
                    sa.or_(
                        survivor_seat.encounter_team_id == seat.encounter_team_id,
                        sa.and_(
                            survivor_seat.active.is_(True),
                            seat.active.is_(True),
                            survivor_seat.encounter_id == seat.encounter_id,
                        ),
                    ),
                )
                .correlate(seat)
            )
            await session.execute(
                sa.delete(seat)
                .where(seat.workspace_member_id == source_member_id, duplicate)
                .execution_options(synchronize_session=False)
            )
            await session.execute(
                sa.update(seat)
                .where(seat.workspace_member_id == source_member_id)
                .values(workspace_member_id=target_member_id)
                .execution_options(synchronize_session=False)
            )
            # Mix-round rows hang on the member the same way: one per (round, member). On a collision
            # the seated (non-busy) row wins, so the seat the survivor keeps never pairs with a busy row; on
            # a tie (both busy or both seated) the survivor's row wins.
            round_member = CustomGameRoundMember
            other_round = sa.orm.aliased(CustomGameRoundMember)
            await session.execute(
                sa.delete(round_member)
                .where(
                    round_member.workspace_member_id == target_member_id,
                    round_member.busy.is_(True),
                    sa.exists()
                    .where(
                        other_round.workspace_member_id == source_member_id,
                        other_round.encounter_id == round_member.encounter_id,
                        other_round.busy.is_(False),
                    )
                    .correlate(round_member),
                )
                .execution_options(synchronize_session=False)
            )
            await session.execute(
                sa.delete(round_member)
                .where(
                    round_member.workspace_member_id == source_member_id,
                    sa.exists()
                    .where(
                        other_round.workspace_member_id == target_member_id,
                        other_round.encounter_id == round_member.encounter_id,
                    )
                    .correlate(round_member),
                )
                .execution_options(synchronize_session=False)
            )
            await session.execute(
                sa.update(round_member)
                .where(round_member.workspace_member_id == source_member_id)
                .values(workspace_member_id=target_member_id)
                .execution_options(synchronize_session=False)
            )
            await self._reseat_mix_lobbies(session, source_member_id, target_member_id)
            for column, unique_with in MEMBER_REFERENCES:
                await self._move_rows(session, column, source_member_id, target_member_id, unique_with)
            # The survivor's own nickname stays, and an admitted source member makes the survivor's row a real
            # membership. An auth merge has done the same by now.
            kept, gone = models.WorkspaceMember, sa.orm.aliased(models.WorkspaceMember)
            admitted = sa.and_(gone.removed_at.is_(None), gone.observed_only.is_(False))
            await session.execute(
                sa.update(kept)
                .where(
                    kept.id == target_member_id,
                    gone.id == source_member_id,
                    gone.workspace_id == kept.workspace_id,
                )
                .values(
                    display_name=func.coalesce(kept.display_name, gone.display_name),
                    removed_at=sa.case((admitted, None), else_=kept.removed_at),
                    observed_only=sa.and_(kept.observed_only, sa.not_(admitted)),
                )
                .execution_options(synchronize_session=False)
            )

    async def _reseat_mix_lobbies(self, session: AsyncSession, source_member_id: int, target_member_id: int) -> None:
        """Put the survivor where a mix lobby's stored lineup names the source: a seat there is the bare member id, and
        recording the match of a seat whose member is gone fails.

        A finished mix that seated both keeps its lineup as it was played; a running one was refused up front
        (``_running_mix_seat_conflicts``). Runs before the roster rows move: they say which finished mixes to read.
        """
        document = CustomGameLobby.balance_result_json
        roster = models.CustomGamePlayer
        lobbies = (
            await session.execute(
                select(CustomGameLobby.custom_game_id, CustomGameLobby.lobby_index, CustomGameLobby.balance_result_json)
                .join(models.CustomGame, models.CustomGame.id == CustomGameLobby.custom_game_id)
                .join(models.WorkspaceMember, models.WorkspaceMember.workspace_id == models.CustomGame.workspace_id)
                .where(
                    models.WorkspaceMember.id == source_member_id,
                    sa.or_(
                        models.CustomGame.status.in_(RUNNING_MIX_STATUSES),
                        sa.exists().where(
                            roster.custom_game_id == models.CustomGame.id,
                            roster.workspace_member_id == source_member_id,
                        ),
                    ),
                    _names_member(document, source_member_id),
                    sa.not_(_names_member(document, target_member_id)),
                )
            )
        ).all()
        for custom_game_id, lobby_index, lineup in lobbies:
            await session.execute(
                sa.update(CustomGameLobby)
                .where(CustomGameLobby.custom_game_id == custom_game_id, CustomGameLobby.lobby_index == lobby_index)
                .values(balance_result_json=_reseat(lineup, source_member_id, target_member_id))
                .execution_options(synchronize_session=False)
            )

    async def _move_favorite_events(self, session: AsyncSession, *, source_user_id: int, target_user_id: int) -> None:
        """Hand over what the source player's fans were or will be told (``players.favorite_event``).

        Lost with the source row, the reminders tick would tell it again about the survivor. An event the survivor has
        too is the same one: the survivor's row stays, and counts as told if either was.
        """
        event = models.FavoriteEvent
        kept = sa.orm.aliased(event)
        same = sa.and_(
            event.player_id == source_user_id,
            kept.player_id == target_user_id,
            kept.tournament_id == event.tournament_id,
            kept.kind == event.kind,
            kept.day == event.day,
        )
        await session.execute(
            sa.update(kept)
            .where(same, kept.announced_at.is_(None), event.announced_at.is_not(None))
            .values(announced_at=event.announced_at)
            .execution_options(synchronize_session=False)
        )
        await session.execute(
            sa.delete(event)
            .where(sa.exists(sa.select(kept.id).where(same).correlate(event)))
            .execution_options(synchronize_session=False)
        )
        await session.execute(
            sa.update(event)
            .where(event.player_id == source_user_id)
            .values(player_id=target_user_id)
            .execution_options(synchronize_session=False)
        )

    async def _delete_source_user_row(self, session: AsyncSession, source_user_id: int) -> None:
        # A set-based DELETE rather than an ORM instance delete: the row's dependents
        # are removed by the database's own ON DELETE rules, whereas an ORM cascade
        # would load and delete every loaded collection one row at a time.
        await session.execute(sa.delete(models.User).where(models.User.id == source_user_id))

    async def _merge_achievement_evaluation_results(
        self,
        session: AsyncSession,
        *,
        source_user_id: int,
        target_user_id: int,
    ) -> int:
        """Repoint every ``achievements.evaluation_result`` row owned by
        ``source_user_id`` onto the target's ``workspace_member`` and return the
        number of rows moved (deletes + updates).

        P6 moved this table onto ``workspace_member_id``: a row's workspace is
        its own rule's workspace (``AchievementRule.workspace_id``), so — like
        ``_repoint_player_workspace_members`` — the target's member is
        resolved/created per workspace rather than assumed global. Rows that
        would collide with an existing target row on the unique key
        ``(achievement_rule_id, workspace_member_id, tournament_id, encounter_id, match_id)``
        are dropped instead of updated (the target already qualified).

        Per workspace: one existence probe, one DELETE, one UPDATE — not three
        statements per row.
        """
        result_model = models.AchievementEvaluationResult
        source_member = sa.orm.aliased(models.WorkspaceMember, name="source_member")
        rows = (
            await session.execute(
                select(
                    result_model.id,
                    result_model.achievement_rule_id,
                    result_model.tournament_id,
                    result_model.encounter_id,
                    result_model.match_id,
                    models.AchievementRule.workspace_id,
                )
                .select_from(result_model)
                .join(
                    source_member,
                    source_member.id == result_model.workspace_member_id,
                )
                .join(
                    models.AchievementRule,
                    models.AchievementRule.id == result_model.achievement_rule_id,
                )
                .where(source_member.player_id == source_user_id)
            )
        ).all()

        existing = sa.orm.aliased(result_model, name="existing_result")
        moved = 0
        for workspace_id, row_ids in _group_by_workspace(rows).items():
            member = await get_or_create_workspace_member(session, workspace_id=workspace_id, player_id=target_user_id)
            target_member_id = member.id

            # One set-based probe for the whole batch instead of an EXISTS scalar
            # per row. A candidate collides iff the target member already holds a
            # row with the same (rule, tournament, encounter, match). Computing every
            # collision up front is safe because the candidates all still sit on
            # the *source* member, so no candidate can be its own — or another
            # candidate's — collision partner (the unique key includes
            # workspace_member_id).
            colliding = set(
                (
                    await session.execute(
                        select(result_model.id)
                        .select_from(result_model)
                        .join(
                            existing,
                            sa.and_(
                                existing.workspace_member_id == target_member_id,
                                existing.achievement_rule_id == result_model.achievement_rule_id,
                                existing.tournament_id.is_not_distinct_from(result_model.tournament_id),
                                existing.encounter_id.is_not_distinct_from(result_model.encounter_id),
                                existing.match_id.is_not_distinct_from(result_model.match_id),
                            ),
                        )
                        .where(result_model.id.in_(row_ids))
                    )
                )
                .scalars()
                .all()
            )

            to_drop = [row_id for row_id in row_ids if row_id in colliding]
            to_repoint = [row_id for row_id in row_ids if row_id not in colliding]

            if to_drop:
                result = await session.execute(sa.delete(result_model).where(result_model.id.in_(to_drop)))
                moved += int(result.rowcount or 0)
            if to_repoint:
                result = await session.execute(
                    sa.update(result_model)
                    .where(result_model.id.in_(to_repoint))
                    .values(workspace_member_id=target_member_id)
                )
                moved += int(result.rowcount or 0)

        return moved

    async def _repoint_achievement_override_workspace_members(
        self,
        session: AsyncSession,
        *,
        source_user_id: int,
        target_user_id: int,
    ) -> int:
        """Move every ``achievements.override`` row owned by ``source_user_id``
        onto the target's ``workspace_member`` and return the number of rows
        moved.

        Mirrors ``_merge_achievement_evaluation_results`` (each row's workspace
        comes from its own rule), but ``AchievementOverride`` carries no unique
        constraint on ``(rule, workspace_member, tournament, match)``, so rows
        are simply repointed — no dedupe/delete branch is needed, which makes
        this one bulk UPDATE per distinct workspace.
        """
        source_member = sa.orm.aliased(models.WorkspaceMember, name="source_override_member")
        rows = (
            await session.execute(
                select(models.AchievementOverride.id, models.AchievementRule.workspace_id)
                .select_from(models.AchievementOverride)
                .join(
                    source_member,
                    source_member.id == models.AchievementOverride.workspace_member_id,
                )
                .join(
                    models.AchievementRule,
                    models.AchievementRule.id == models.AchievementOverride.achievement_rule_id,
                )
                .where(source_member.player_id == source_user_id)
            )
        ).all()

        moved = 0
        for workspace_id, row_ids in _group_by_workspace(rows).items():
            member = await get_or_create_workspace_member(session, workspace_id=workspace_id, player_id=target_user_id)
            result = await session.execute(
                sa.update(models.AchievementOverride)
                .where(models.AchievementOverride.id.in_(row_ids))
                .values(workspace_member_id=member.id)
            )
            moved += int(result.rowcount or 0)

        return moved

    async def _repoint_registration_workspace_members(
        self,
        session: AsyncSession,
        *,
        source_user_id: int,
        target_user_id: int,
    ) -> int:
        """Move every ``registration.registration`` row anchored on ``source_user_id``'s
        ``workspace_member`` onto the target's ``workspace_member`` and return the
        number of rows moved.

        Mirrors ``_repoint_player_workspace_members`` (each row's workspace comes
        from its own tournament, via ``Tournament.workspace_id``, so the target's
        member is resolved/created per workspace). Registrations that are not
        member-anchored (``workspace_member_id IS NULL`` -- sheet-import rows) are
        excluded by the join and are correctly left untouched/NULL.

        ``registration.registration.workspace_member_id`` has a live unique constraint
        on ``(tournament_id, workspace_member_id)``, so a row is skipped (left
        pointed at the source's member) if the target already has a live
        registration in that same tournament -- repointing it would collide. Such
        a row loses its member anchor when the source's ``User`` row is deleted
        afterwards (``workspace_member`` cascades, and this FK is
        ``ON DELETE SET NULL``), degrading to an unlinked registration rather than
        raising an ``IntegrityError`` or silently dropping the target's row.

        Per workspace: one collision probe and one UPDATE. Candidates cannot
        collide with *each other* — the same unique constraint allows the source
        member at most one live row per tournament, and soft-deleted rows are
        outside the partial index.
        """
        registration = models.Registration
        rows = (
            await session.execute(
                select(
                    registration.id,
                    registration.tournament_id,
                    models.Tournament.workspace_id,
                )
                .select_from(registration)
                .join(
                    models.Tournament,
                    models.Tournament.id == registration.tournament_id,
                )
                .join(
                    models.WorkspaceMember,
                    models.WorkspaceMember.id == registration.workspace_member_id,
                )
                .where(models.WorkspaceMember.player_id == source_user_id)
            )
        ).all()

        existing = sa.orm.aliased(registration, name="existing_registration")
        moved = 0
        for workspace_id, registration_ids in _group_by_workspace(rows).items():
            member = await get_or_create_workspace_member(session, workspace_id=workspace_id, player_id=target_user_id)
            target_member_id = member.id

            colliding = set(
                (
                    await session.execute(
                        select(registration.id)
                        .select_from(registration)
                        .join(
                            existing,
                            sa.and_(
                                existing.tournament_id == registration.tournament_id,
                                existing.workspace_member_id == target_member_id,
                                existing.deleted_at.is_(None),
                                existing.id != registration.id,
                            ),
                        )
                        .where(registration.id.in_(registration_ids))
                    )
                )
                .scalars()
                .all()
            )

            to_repoint = [row_id for row_id in registration_ids if row_id not in colliding]
            if not to_repoint:
                continue

            result = await session.execute(
                sa.update(registration)
                .where(registration.id.in_(to_repoint))
                .values(workspace_member_id=target_member_id)
            )
            moved += int(result.rowcount or 0)

        return moved


merges = UserMergeService()
