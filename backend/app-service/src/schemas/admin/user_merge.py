from __future__ import annotations

import typing

from pydantic import BaseModel, Field

from shared.schemas.user_merge_auth import AuthMergePolicy, AuthMergePreview, AuthMergeResult

__all__ = (
    "UserMergePreviewRequest",
    "UserMergeFieldPolicy",
    "UserMergeIdentitySelection",
    "UserMergeExecuteRequest",
    "UserMergeIdentityOption",
    "UserMergeUserSummary",
    "UserMergeConflictSummary",
    "UserMergeFieldOptions",
    "UserMergeRequestSummary",
    "UserMergePreviewResponse",
    "UserMergeIdentityResult",
    "UserMergeExecuteResponse",
)

MergeFieldChoice = typing.Literal["source", "target"]


class UserMergePreviewRequest(BaseModel):
    source_user_id: int = Field(ge=1)
    target_user_id: int = Field(ge=1)
    auth_policy: AuthMergePolicy | None = None
    #: The operator's own ``profile.merge_requested`` notification this merge carries out; None is a merge by hand.
    request_id: int | None = Field(default=None, ge=1)


class UserMergeFieldPolicy(BaseModel):
    name: MergeFieldChoice = "target"
    avatar_url: MergeFieldChoice = "target"


class UserMergeIdentitySelection(BaseModel):
    # social_account ids on the source profile to move to the target (others are
    # dropped with the deleted source).
    social_account_ids: list[int] = Field(default_factory=list)


class UserMergeExecuteRequest(UserMergePreviewRequest):
    preview_fingerprint: str = Field(min_length=1)
    field_policy: UserMergeFieldPolicy
    identity_selection: UserMergeIdentitySelection
    confirm_auth_changes: bool = False
    confirm_auth_deletion: bool = False
    confirm_permission_changes: bool = False


class UserMergeIdentityOption(BaseModel):
    id: int
    provider: str
    value: str
    duplicate_on_target: bool = False
    #: Rank records of this game account on the source: they move with it, or are deleted when it is left behind.
    rank_snapshots: int = 0


class UserMergeUserSummary(BaseModel):
    id: int
    name: str
    avatar_url: str | None = None
    social_accounts: list[UserMergeIdentityOption]
    auth_links: int = 0
    auth_user_id: int | None = None


class UserMergeConflictSummary(BaseModel):
    has_auth_conflict: bool = False
    summary: str | None = None
    stats_member_history_conflicts: list[dict[str, int]] = Field(default_factory=list)


class UserMergeFieldOptions(BaseModel):
    name: dict[MergeFieldChoice, str | None]
    avatar_url: dict[MergeFieldChoice, str | None]


class UserMergeRequestSummary(BaseModel):
    """The players' request behind the merge, checked against whose the two profiles are now."""

    id: int
    #: False: the target had, and has, no sign-in account to ask.
    confirmed_by_both: bool


class UserMergePreviewResponse(BaseModel):
    source: UserMergeUserSummary
    target: UserMergeUserSummary
    conflicts: UserMergeConflictSummary
    affected_counts: dict[str, int]
    field_options: UserMergeFieldOptions
    preview_fingerprint: str
    auth_merge: AuthMergePreview | None = None
    request: UserMergeRequestSummary | None = None


class UserMergeIdentityResult(BaseModel):
    moved: list[int]
    deduped: list[int]


class UserMergeExecuteResponse(BaseModel):
    deleted_source_user_id: int
    surviving_target_user_id: int
    affected_counts: dict[str, int]
    identity_results: UserMergeIdentityResult
    audit_id: int
    auth_merge: AuthMergeResult | None = None
