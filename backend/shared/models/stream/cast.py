from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Index, Integer, String, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from shared.core import db

__all__ = ("CastAsset", "CastMatch", "CastMoment", "CastState", "CastStyle", "CastTournamentStyle")


class CastState(db.TimeStampIntegerMixin):
    """The one broadcast a community runs: what its OBS scenes show right now.

    One row per workspace, created by the first press in the panel or the first
    style, and never deleted. Every write takes the row ``FOR UPDATE`` and bumps ``revision``:
    a client keeps the state with the highest revision, whatever order the read
    and the realtime event arrive in.
    """

    __tablename__ = "cast_state"
    __table_args__ = (
        CheckConstraint("lobby IN ('joined', 'released')", name="ck_stream_cast_state_lobby"),
        CheckConstraint("next_lobby IN ('joined', 'released')", name="ck_stream_cast_state_next_lobby"),
        {"schema": "stream"},
    )

    workspace_id: Mapped[int] = mapped_column(ForeignKey("workspace.id", ondelete="CASCADE"), unique=True)
    tournament_id: Mapped[int | None] = mapped_column(
        ForeignKey("tournament.tournament.id", ondelete="SET NULL"), nullable=True, index=True
    )
    #: The match on air.
    encounter_id: Mapped[int | None] = mapped_column(
        ForeignKey("encounter.encounter.id", ondelete="SET NULL"), nullable=True, index=True
    )
    #: The match the caster picked to show next; its teams were told to wait.
    next_encounter_id: Mapped[int | None] = mapped_column(
        ForeignKey("encounter.encounter.id", ondelete="SET NULL"), nullable=True, index=True
    )
    #: The last scene the panel asked OBS for (``CastSceneKey``). What OBS shows lives in Redis, not here.
    scene: Mapped[str | None] = mapped_column(String(16), nullable=True)
    #: Bumped by every scene button, so asking for the same scene twice is still a command.
    scene_command: Mapped[int] = mapped_column(Integer(), server_default="0", default=0)
    scene_at: Mapped[datetime | None] = mapped_column(db.DateTime(timezone=True), nullable=True)
    #: End of the break the pause scene counts down to.
    pause_until: Mapped[datetime | None] = mapped_column(db.DateTime(timezone=True), nullable=True)
    #: The caster put the second team on the left.
    swapped: Mapped[bool] = mapped_column(Boolean(), server_default="false", default=False)
    #: ``{"<map position>": <tournament team id>}``: maps the caster scored before the captains confirmed them.
    #: Shown only until the official result of that map exists. JSONB does not track mutation: always reassign.
    marks: Mapped[dict[str, int]] = mapped_column(JSONB(), server_default=text("'{}'::jsonb"), default=dict)
    #: What the caster told the teams of the match on air, and those of the next one: ``joined`` (he is in their game
    #: lobby) or ``released`` (start without him). ``None``: they wait for him.
    lobby: Mapped[str | None] = mapped_column(String(8), nullable=True)
    next_lobby: Mapped[str | None] = mapped_column(String(8), nullable=True)
    #: When the teams stop waiting by themselves; ``src.domain.cast`` says for which match.
    wait_until: Mapped[datetime | None] = mapped_column(db.DateTime(timezone=True), nullable=True)
    #: Whom the teams invite to the game lobby. Only the two rosters read it: never part of the public state.
    invite_tag: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: The caster makes the game lobby himself and invites the teams. The game writes its log only on the PC of
    #: whoever made the lobby, so this also says whose browser can follow the map.
    caster_hosts: Mapped[bool] = mapped_column(Boolean(), server_default="false", default=False)
    #: The plate over the scenes (``CastBannerRead``), on screen until its own ``until``; ``None`` once taken off.
    banner: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    #: ``[{"name", "avatar_url"}]``: who casts, as they were named when the caster chose them. Outlives the tournament.
    casters: Mapped[list[dict[str, Any]]] = mapped_column(JSONB(), server_default=text("'[]'::jsonb"), default=list)
    #: ``{"<log file>": <map position>}`` of the match on air: a log reported twice is still the same map.
    live_logs: Mapped[dict[str, int]] = mapped_column(JSONB(), server_default=text("'{}'::jsonb"), default=dict)
    #: Bumped by every moment: tells the scene pages to have OBS save its replay buffer.
    replay_command: Mapped[int] = mapped_column(Integer(), server_default="0", default=0)
    revision: Mapped[int] = mapped_column(Integer(), server_default="0", default=0)


class CastMatch(db.TimeStampIntegerMixin):
    """Which match was on air and when: the log stream timestamps will be cut from."""

    __tablename__ = "cast_match"
    __table_args__ = (
        Index("ix_stream_cast_match_tournament_started", "tournament_id", "started_at"),
        # At most one match on air per community, whatever two panels do at once.
        Index(
            "uq_stream_cast_match_on_air",
            "workspace_id",
            unique=True,
            postgresql_where=text("ended_at IS NULL"),
        ),
        {"schema": "stream"},
    )

    workspace_id: Mapped[int] = mapped_column(ForeignKey("workspace.id", ondelete="CASCADE"), index=True)
    tournament_id: Mapped[int] = mapped_column(ForeignKey("tournament.tournament.id", ondelete="CASCADE"))
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounter.encounter.id", ondelete="CASCADE"), index=True)
    started_at: Mapped[datetime] = mapped_column(db.DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(db.DateTime(timezone=True), nullable=True)
    #: When OBS went live, as its scene pages told: the zero of a recording nobody polls (YouTube).
    broadcast_started_at: Mapped[datetime | None] = mapped_column(db.DateTime(timezone=True), nullable=True)


class CastMoment(db.TimeStampIntegerMixin):
    """A second worth watching again: the caster pressed the button, or the log told of a kill streak."""

    __tablename__ = "cast_moment"
    __table_args__ = (
        CheckConstraint("kind IN ('caster', 'kills')", name="ck_stream_cast_moment_kind"),
        UniqueConstraint("encounter_id", "streak", name="uq_stream_cast_moment_streak"),
        Index("ix_stream_cast_moment_encounter_at", "encounter_id", "at"),
        {"schema": "stream"},
    )

    workspace_id: Mapped[int] = mapped_column(ForeignKey("workspace.id", ondelete="CASCADE"), index=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounter.encounter.id", ondelete="CASCADE"))
    at: Mapped[datetime] = mapped_column(db.DateTime(timezone=True))
    kind: Mapped[str] = mapped_column(String(8))
    #: The player of a kill streak, and how many he killed.
    player: Mapped[str | None] = mapped_column(String(64), nullable=True)
    kills: Mapped[int | None] = mapped_column(Integer(), nullable=True)
    #: Which streak it is (``src.domain.cast_live.streak_key``): told again, or grown, it is still the same moment.
    streak: Mapped[str | None] = mapped_column(String(200), nullable=True)


class CastStyle(db.TimeStampIntegerMixin):
    """A community's own look for all the scenes, drawn in the editor.

    ``document`` is a ``CastStyleDocument`` (stream-service ``schemas/cast_style.py``),
    validated on write and stored whole. The platform's default look is not a
    row: a tournament without a style renders the frontend's template.
    """

    __tablename__ = "cast_style"
    __table_args__ = ({"schema": "stream"},)

    workspace_id: Mapped[int] = mapped_column(ForeignKey("workspace.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    document: Mapped[dict[str, Any]] = mapped_column(JSONB())
    #: Optimistic lock of the editor, and what tells an open scene its style changed.
    revision: Mapped[int] = mapped_column(Integer(), server_default="1", default=1)


class CastTournamentStyle(db.TimeStampIntegerMixin):
    """The style, or the platform's theme as it is, that an organizer chose for one tournament.

    No row means "as in the previous tournament"; a row with neither ``style_id``
    nor ``theme`` means the platform's template was chosen on purpose.
    """

    __tablename__ = "cast_tournament_style"
    __table_args__ = (
        CheckConstraint("theme IS NULL OR style_id IS NULL", name="ck_stream_cast_tournament_style_one_look"),
        {"schema": "stream"},
    )

    tournament_id: Mapped[int] = mapped_column(ForeignKey("tournament.tournament.id", ondelete="CASCADE"), unique=True)
    style_id: Mapped[int | None] = mapped_column(
        ForeignKey("stream.cast_style.id", ondelete="CASCADE"), nullable=True, index=True
    )
    #: ``CastThemeKey``.
    theme: Mapped[str | None] = mapped_column(String(16), nullable=True)


class CastAsset(db.TimeStampIntegerMixin):
    """A picture, a loop or a font a community uploaded for its styles."""

    __tablename__ = "cast_asset"
    __table_args__ = (
        CheckConstraint("kind IN ('image', 'video', 'font')", name="ck_stream_cast_asset_kind"),
        {"schema": "stream"},
    )

    workspace_id: Mapped[int] = mapped_column(ForeignKey("workspace.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(8))
    #: The uploaded file's name, shown in the editor's library.
    name: Mapped[str] = mapped_column(String(200))
    #: S3 key; the public URL is built on read (the public base may move).
    key: Mapped[str] = mapped_column(String(300))
    content_type: Mapped[str] = mapped_column(String(64))
    size_bytes: Mapped[int] = mapped_column(Integer())
