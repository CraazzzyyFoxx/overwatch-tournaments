"""A player on the wire, as app-service (``/me/social``, the admin dialog) and stats-service (the profile) send it."""

from pydantic import Field

from shared.schemas.base import BaseRead

__all__ = ("SocialAccountRead", "UserRead")


class SocialAccountRead(BaseRead):
    """Unified player social identity (battlenet/discord/twitch/boosty/vk/youtube/…)."""

    user_id: int
    provider: str
    username: str
    # The provider's display name where ``username`` is an opaque id (Steam persona name).
    display_name: str | None = None
    url: str | None = None
    is_verified: bool = False
    is_primary: bool = False
    # Display visibility (populated only when the visibilities relationship is
    # loaded — e.g. the admin profile dialog). ``visible_global`` = shown on the
    # public profile; ``visible_workspace_ids`` = workspaces it is shown in.
    visible_global: bool = True
    visible_workspace_ids: list[int] = Field(default_factory=list)


class UserRead(BaseRead):
    name: str
    avatar_url: str | None = None
    # Owner's veto on having their live stream surfaced on tournament pages.
    # Defaults to True for the same reason the column does: nothing that fails to
    # populate it may read as "this player asked to be hidden".
    stream_visible: bool = True
    # Owner's veto on others seeing their play sessions; True by default for the same reason.
    sessions_visible: bool = True
    social_accounts: list[SocialAccountRead] = []
