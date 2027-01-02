"""The single way to append to a user's notification inbox: ``notify()``, and
``notify_users()`` for a fan-out of personal rows of one kind in one go.

Two invariants follow from ``notify()`` never committing:

1. A notification only exists if the mutation that caused it did. The helper
   runs *inside* the caller's transaction, before its ``session.commit()``, the
   same contract ``shared/services/audit.py:record_audit`` has. Notifying about
   a rolled-back invite is worse than not notifying at all.
2. The realtime signal rides that same transaction. ``notify()`` stages it
   through ``shared.services.realtime.emit``, which publishes from the
   session's ``after_commit`` -- so a rolled-back invite signals nothing, and
   no caller has to remember to fire anything afterwards.

No text is stored for system kinds. A row carries ``kind`` plus a
``payload_json`` snapshot of the named domain fields the frontend interpolates
into ``t("notifications.kinds.<kind>", payload)``, so a translation fix reaches
rows written a year ago and a deleted team still renders its name.
``announcement.published`` is the one kind whose payload *is* author-written
text, in every locale the audience requires.

De-duplication is opt-in per call: a producer that can name "the same event"
passes ``dedupe_key`` (``tournament:10``, ``encounter:5:<iso>``) and ``notify()``
returns the existing row for that kind, key and recipient instead of writing a
second one. Kinds with a legitimate repeat ("you were invited to that team
again") pass no key. ``uq_notification_dedupe`` is what holds it: the insert is
``ON CONFLICT DO NOTHING`` and only a row it really wrote is signalled and
delivered, so of two racing transactions one writes and the other goes on in
silence. The SELECT before it only makes a repeat cheap.

Delivery outside the app rides the same transaction: a personal row of a kind in
``NOTIFICATION_KIND_GROUPS`` enqueues a ``NotificationCreatedEvent`` in the
outbox (app-service turns it into a Discord DM), and ``broadcast()`` enqueues a
channel post without writing any row.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import date, datetime
from typing import Any, Literal, NamedTuple, get_args

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared.messaging.config import (
    NOTIFICATION_BROADCAST_ROUTING_KEY,
    NOTIFICATION_CREATED_ROUTING_KEY,
    NOTIFICATIONS_EXCHANGE,
)
from shared.messaging.outbox import enqueue_outbox_event
from shared.models.platform.notification import Notification
from shared.schemas.events import NotificationBroadcastEvent, NotificationCreatedEvent
from shared.services.realtime import DomainEvent, Resource, Scope, emit

__all__ = (
    "BROADCASTABLE_KINDS",
    "INVITE_WORKSPACES_KEY",
    "NOTIFICATION_CREATED_EVENT",
    "NOTIFICATION_GROUPS",
    "NOTIFICATION_KINDS",
    "NOTIFICATION_KIND_GROUPS",
    "STAFF_PERMISSION",
    "STAFF_WORKSPACES_KEY",
    "SUPPORTED_LOCALES",
    "AnnouncementLocale",
    "AnnouncementPayload",
    "AnnouncementText",
    "Audience",
    "CheckInClosingPayload",
    "EncounterDisputeReviewPayload",
    "EncounterLogsMissingPayload",
    "EncounterOnAirPayload",
    "EncounterReportDisputedPayload",
    "EncounterScheduledPayload",
    "EncounterSoonPayload",
    "FAVORITE_PLAYERS_SHOWN",
    "FavoritePlayersPayload",
    "MixRoomOpenedPayload",
    "MixSoonPayload",
    "NotificationGroup",
    "PersonalNotification",
    "PredictionsOpenedPayload",
    "PredictionsSettledPayload",
    "ProfileDuplicatePayload",
    "ProfileMergeConfirmPayload",
    "ProfileMergeRequestedPayload",
    "RecapReadyPayload",
    "RegistrationDecisionPayload",
    "RegistrationInvitePayload",
    "TeamInviteAnsweredPayload",
    "TeamInviteReceivedPayload",
    "TeamRejectedPayload",
    "TeamRosterEventPayload",
    "TournamentFinishedPayload",
    "TournamentPhaseOpenedPayload",
    "TournamentReservePayload",
    "TournamentTomorrowPayload",
    "WorkspaceCreatedPayload",
    "broadcast",
    "effective_discord_dm",
    "notify",
    "notify_users",
    "validate_notification_payload",
    "wants_discord_dm",
    "wants_workspace",
)

Audience = Literal["user", "workspace", "global"]

# The locales an announcement can be written in. Declared once, as the key type
# of ``AnnouncementPayload.locales``: adding a third locale here is the whole
# change, both the "which keys are accepted" and the "which are required for a
# global announcement" rules read from it.
AnnouncementLocale = Literal["ru", "en"]
SUPPORTED_LOCALES: tuple[AnnouncementLocale, ...] = get_args(AnnouncementLocale)

# The realtime event type the inbox client matches on to refetch.
NOTIFICATION_CREATED_EVENT = "notification.created"


class _Payload(BaseModel):
    """Snapshot schemas reject unknown fields on purpose.

    A producer that renames a field it passes would otherwise write a row the
    frontend renders with a hole in the sentence, and nothing would fail until
    a user looked at their inbox.
    """

    model_config = ConfigDict(extra="forbid")


class TeamInviteReceivedPayload(_Payload):
    team_id: int
    team_name: str
    tournament_id: int
    tournament_name: str
    slot_code: str
    is_substitute: bool
    invite_id: int


class TeamInviteAnsweredPayload(_Payload):
    team_id: int
    team_name: str
    #: Not rendered -- the team is pre-formation and has no page. Carried so
    #: delivery can honour the tournament's DM mute like every other kind.
    tournament_id: int
    invite_id: int
    answer: Literal["accepted", "declined"]
    responder_name: str


class RegistrationDecisionPayload(_Payload):
    """Shared by ``registration.approved``, ``registration.rejected`` and
    ``registration.incomplete`` -- the decision is carried by the ``kind``, not
    by a field, so the frontend picks the message without branching on the payload."""

    tournament_id: int
    tournament_name: str
    registration_id: int
    #: The intake the decision is about; ``node_name`` only when the tournament has several (see
    #: ``TournamentPhaseOpenedPayload``). Absent on rows written before P3.
    registration_node_id: int | None = None
    node_name: str | None = None
    #: The organizer's own words, for a rejected or incomplete entry; absent when they gave none.
    reason: str | None = None


class EncounterReportDisputedPayload(_Payload):
    encounter_id: int
    tournament_id: int
    #: The series position the contradiction is about. A series may play one map
    #: twice, so the GAME identifies it; ``map_id``/``position`` are the labels
    #: the inbox renders.
    game_id: int
    position: int
    #: ``None`` for a game nobody has picked a map for (no pick-ban ran); the row then omits it.
    map_id: int | None = None


class EncounterDisputeReviewPayload(_Payload):
    """Staff-facing twin of ``encounter.report_disputed``.

    The captains get told their claims contradict; the organizers get told a
    decision is owed. Same event, different sentence, different audience, so a
    separate kind rather than a flag the renderer would have to branch on.

    ``position`` is ``0`` for a series-level dispute (the two FINAL scores
    disagree) and the 1-based map position for a per-map one -- the sentinel the
    inbox's ``plural`` already selects on, because an absent key is not an ICU
    argument. ``game_id`` is simply absent when there is no game.

    The team names are snapshotted: the inbox renders the payload verbatim and
    never resolves an id, and a staff member reading "a match is disputed" with
    no teams in it has to open the room just to learn whether it is theirs.
    """

    encounter_id: int
    tournament_id: int
    game_id: int | None = None
    position: int = 0
    #: Every participation's name in slot order.
    team_names: list[str]


class TeamRosterEventPayload(_Payload):
    """Shared by ``team.kicked`` and ``team.disbanded`` — the kind is the verb."""

    team_id: int
    team_name: str
    tournament_id: int
    tournament_name: str


class TeamRejectedPayload(TeamRosterEventPayload):
    #: Empty when the organizer gave no written reason. The inbox still renders.
    reason: str = ""


class TournamentPhaseOpenedPayload(_Payload):
    """Shared by ``registration.opened`` and ``check_in.opened`` -- the kind is
    the phase. ``closes_at`` is the phase row's ``ends_at``; absent when the
    window has no end (or late registration lifts it). ``node_name`` and
    ``registration_node_id`` name the registration node whose phase opened
    ("Day 3"); the check-in button needs the id to find the entry. The
    workspace is named on the personal ``registration.opened`` rows alone: they
    also reach people outside it."""

    tournament_id: int
    tournament_name: str
    node_name: str | None = None
    registration_node_id: int | None = None
    closes_at: datetime | None = None
    workspace_id: int | None = None
    workspace_name: str | None = None


class RegistrationInvitePayload(TournamentPhaseOpenedPayload):
    """``registration.invite``: ``registration.opened`` for somebody who played in that workspace in the last year, or
    who asked to hear of tournaments: ``asked`` marks the latter when they did not play there, so the message must not
    say they did."""

    registration_node_id: int
    workspace_id: int
    workspace_name: str
    asked: bool | None = None


class WorkspaceCreatedPayload(_Payload):
    """``workspace.created``: tells the platform's superusers of a new workspace, which starts unverified."""

    workspace_id: int
    workspace_name: str
    workspace_slug: str
    owner_name: str


class ProfileDuplicatePayload(_Payload):
    """``profile.duplicate``: asks somebody who proved a BattleTag whether the other profile it is typed into is theirs
    too. The figures count only tournaments anybody may see."""

    player_id: int
    player_name: str
    battle_tag: str
    tournaments: int = Field(ge=1)
    #: A UTC calendar day, like every tournament date; absent when none of the tournaments has one.
    last_played: date | None = None


class ProfileMergeConfirmPayload(_Payload):
    """``profile.merge_confirm``: somebody said yes to ``profile.duplicate`` about the reader's profile, which has a
    sign-in of its own, so the reader has to say yes too. The player is the asker, the BattleTag the one they proved."""

    player_id: int
    player_name: str
    battle_tag: str


class ProfileMergeRequestedPayload(_Payload):
    """``profile.merge_requested``: everybody whose sign-in the merge touches said yes; a superuser decides and merges.
    ``player_id`` is the asker's own profile, ``other_player_id`` the one that keeps its history. The account ids are of
    those who said yes, not of whoever holds the profiles later: the approval is worth nothing once they differ."""

    player_id: int
    player_name: str
    other_player_id: int
    other_player_name: str
    battle_tag: str
    #: False: the other profile had no sign-in account to ask, so the merge gives nobody's sign-in away.
    confirmed_by_both: bool
    auth_user_id: int
    #: Absent exactly when ``confirmed_by_both`` is False.
    other_auth_user_id: int | None = None


class TournamentReservePayload(_Payload):
    """``tournament.reserve``: the teams are formed and the reader is on none. ``node_name`` as in
    :class:`TournamentPhaseOpenedPayload`."""

    tournament_id: int
    tournament_name: str
    registration_node_id: int
    node_name: str | None = None


class EncounterScheduledPayload(_Payload):
    """A match both rosters can now prepare for. ``scheduled_at`` is absent
    while the organizer has not given the match a time -- "you play X, time
    TBD" is still the news -- and ``pick_ban`` says whether the room the
    message links to runs a pick-ban."""

    encounter_id: int
    tournament_id: int
    tournament_name: str
    #: Every seat's name in slot order.
    team_names: list[str]
    scheduled_at: datetime | None = None
    pick_ban: bool = False


class TournamentTomorrowPayload(_Payload):
    """``tournament.tomorrow``: the evening before the tournament's start date."""

    tournament_id: int
    tournament_name: str


class CheckInClosingPayload(TournamentPhaseOpenedPayload):
    """``check_in.closing``: ``check_in.opened`` for somebody who still has not checked in, so it always has an end."""

    closes_at: datetime


class EncounterSoonPayload(EncounterScheduledPayload):
    """``encounter.soon``: the match is about to start. ``delayed`` says the 15-minute mark had passed when this was
    written (the team was still in its previous match), so the message must not promise "in 15 minutes"."""

    scheduled_at: datetime
    delayed: bool = False


class EncounterLogsMissingPayload(_Payload):
    """``encounter.logs_missing``: both captains are asked for the logs of a match that is over."""

    encounter_id: int
    tournament_id: int
    tournament_name: str
    #: Both teams' names in slot order.
    team_names: list[str]
    #: How many played maps have no statistics.
    missing: int = Field(ge=1)
    #: Names of those that are known: fewer than ``missing`` when the series score was entered as a whole.
    maps: list[str]
    #: The tournament's log channel, when it has one. A string: a JSON number does not hold a snowflake.
    log_channel_id: str | None = Field(default=None, pattern=r"^\d+$")


#: How many players a favourites message names; ``count`` says how many there are.
FAVORITE_PLAYERS_SHOWN = 10


class FavoritePlayersPayload(_Payload):
    """Shared by the four ``favorite.*`` kinds -- the kind is what the players did. One message per fan, tournament and
    kind, however many of their starred players did it together."""

    tournament_id: int
    tournament_name: str
    #: ``players.user.id``; ``player_names`` (the canonical ``players.user.name``) and ``places`` follow its order.
    player_ids: list[int] = Field(min_length=1, max_length=FAVORITE_PLAYERS_SHOWN)
    player_names: list[str]
    count: int
    #: ``favorite.playing``: the match, when it is the same one for everybody.
    encounter_id: int | None = None
    #: ``favorite.live``: the Twitch login, when one player is live.
    channel: str | None = None
    #: ``favorite.placed``: the final places.
    places: list[int] | None = None


class EncounterOnAirPayload(_Payload):
    """``encounter.on_air``: a caster picked this match to show next, so both rosters wait for them in the lobby.
    Personal only; the link is the pregame room."""

    encounter_id: int
    tournament_id: int
    tournament_name: str
    #: Both teams' names in slot order.
    team_names: list[str]


class MixRoomOpenedPayload(_Payload):
    """Shared by ``mix.ban_room_opened`` and ``mix.draft_started`` -- the kind is the room (spec §12.1 R3-3). Sent to
    a mix lobby's captain; ``lobby`` is the lobby's letter, which both the sentence and the link
    (``/balancer/mix/{custom_game_id}/lobby/{lobby}``) use."""

    custom_game_id: int
    mix_name: str
    lobby: str = Field(pattern=r"^[A-F]$")


class MixSoonPayload(_Payload):
    """``mix.soon``: half an hour before a mix somebody signed up for. Named ``scheduled_at`` like a match's time, so the
    bell and the bot print it as one; the link is ``/balancer/mix/{custom_game_id}``."""

    custom_game_id: int
    mix_name: str
    scheduled_at: datetime


class PredictionsOpenedPayload(_Payload):
    """``predictions.opened``: the channel post that the podium may be predicted. ``teams`` is how many there are;
    ``playoff`` marks the second prediction, made between the group and the playoff."""

    tournament_id: int
    tournament_name: str
    teams: int
    playoff: bool | None = None


class PredictionsSettledPayload(_Payload):
    """``predictions.settled``: what a prediction earned, as counted when the tournament finished; a later correction
    of the results moves the table, not this row. In-app only -- the kind is in no DM group."""

    tournament_id: int
    tournament_name: str
    points: int
    rank: int
    #: How many people the rank is out of.
    total: int


class TournamentFinishedPayload(_Payload):
    """``tournament.finished``: the channel post of who won. ``champion`` is a team, or a person where the final table
    ranks people. ``runner_up`` and ``score`` (the champion's side first) are absent without a final, the MVP pair
    while too few logs are in, the ``turning_*`` fields unless one series is known to have raised its winner's title
    chance the most."""

    tournament_id: int
    tournament_name: str
    champion: str
    runner_up: str | None = None
    score: str | None = None
    mvp: str | None = None
    #: Their average place on a map, two decimals.
    mvp_place: float | None = None
    #: The winner of that series, its rival, the score from the winner's side, and the chances (0 to 1) around it.
    turning_team: str | None = None
    turning_opponent: str | None = None
    turning_score: str | None = None
    turning_before: float | None = None
    turning_after: float | None = None


class RecapReadyPayload(_Payload):
    """``recap.ready``: the player's annual recap is open. In-app only -- the kind is in no DM group, so it is never
    DMed. The counts are the player's own all-communities totals when the notice was written; the link is
    ``/recap/{year}``."""

    year: int
    tournaments: int
    series: int
    mixes: int
    rounds: int


class AnnouncementText(_Payload):
    title: str = Field(min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=4000)


class AnnouncementPayload(_Payload):
    """Operator-written text, one entry per locale it was written in.

    The locale rules depend on who will see the announcement, and ``audience``
    is an argument of ``notify()`` rather than a payload field, so it arrives
    through the validation context -- see ``validate_notification_payload``,
    which is the only sanctioned way to build this model. Constructing it
    directly skips the audience-dependent half of the rules.
    """

    locales: dict[AnnouncementLocale, AnnouncementText]
    default_locale: AnnouncementLocale
    href: str | None = Field(default=None, max_length=512)

    @field_validator("href")
    @classmethod
    def _href_is_safe(cls, value: str | None) -> str | None:
        """Operator text becomes an anchor target in the banner; a ``javascript:``
        or ``data:`` URL there is stored XSS against every visitor, and a
        protocol-relative ``//evil.com`` (or its ``/\\evil.com`` twin, which
        browsers normalise to the same thing) reads as a site path while landing
        on somebody else's domain -- an open redirect wearing the platform's own
        banner. A site path is a single slash followed by something that is not
        another separator.

        Whitespace is rejected outright, before that shape check, because a
        browser *deletes* tab/CR/LF from a URL before resolving it: ``/\\t/evil.com``
        would otherwise read as a one-slash site path here and navigate to
        ``//evil.com`` there. Nothing legitimate needs a raw space either -- a
        real URL carries ``%20``."""
        if value is None:
            return value
        if any(character.isspace() or ord(character) < 0x20 or ord(character) == 0x7F for character in value):
            raise ValueError("href must not contain whitespace or control characters")
        if value.startswith("https://"):
            return value
        if value.startswith("/") and value[1:2] not in ("/", "\\"):
            return value
        raise ValueError("href must be a site-relative path or an https:// URL")

    @model_validator(mode="after")
    def _locales_cover_the_audience(self, info: ValidationInfo) -> AnnouncementPayload:
        filled = set(self.locales)
        if not filled:
            raise ValueError("an announcement needs text in at least one locale")
        if self.default_locale not in filled:
            raise ValueError(f"default_locale {self.default_locale!r} has no text")
        audience = (info.context or {}).get("audience")
        if audience == "global":
            missing = [locale for locale in SUPPORTED_LOCALES if locale not in filled]
            if missing:
                raise ValueError(f"a platform-wide announcement needs every locale; missing: {', '.join(missing)}")
        return self


NOTIFICATION_KINDS: dict[str, type[BaseModel]] = {
    "team_invite.received": TeamInviteReceivedPayload,
    "team_invite.answered": TeamInviteAnsweredPayload,
    "registration.approved": RegistrationDecisionPayload,
    "registration.rejected": RegistrationDecisionPayload,
    "registration.incomplete": RegistrationDecisionPayload,
    "tournament.reserve": TournamentReservePayload,
    "encounter.report_disputed": EncounterReportDisputedPayload,
    "encounter.dispute_review": EncounterDisputeReviewPayload,
    "announcement.published": AnnouncementPayload,
    "team.kicked": TeamRosterEventPayload,
    "team.disbanded": TeamRosterEventPayload,
    "team.rejected": TeamRejectedPayload,
    "registration.opened": TournamentPhaseOpenedPayload,
    "registration.invite": RegistrationInvitePayload,
    "check_in.opened": TournamentPhaseOpenedPayload,
    "encounter.scheduled": EncounterScheduledPayload,
    "tournament.tomorrow": TournamentTomorrowPayload,
    "check_in.closing": CheckInClosingPayload,
    "encounter.soon": EncounterSoonPayload,
    "encounter.logs_missing": EncounterLogsMissingPayload,
    "favorite.registered": FavoritePlayersPayload,
    "favorite.playing": FavoritePlayersPayload,
    "favorite.live": FavoritePlayersPayload,
    "favorite.placed": FavoritePlayersPayload,
    "encounter.on_air": EncounterOnAirPayload,
    "mix.ban_room_opened": MixRoomOpenedPayload,
    "mix.draft_started": MixRoomOpenedPayload,
    "mix.soon": MixSoonPayload,
    "recap.ready": RecapReadyPayload,
    "predictions.opened": PredictionsOpenedPayload,
    "predictions.settled": PredictionsSettledPayload,
    "tournament.finished": TournamentFinishedPayload,
    "workspace.created": WorkspaceCreatedPayload,
    "profile.duplicate": ProfileDuplicatePayload,
    "profile.merge_confirm": ProfileMergeConfirmPayload,
    "profile.merge_requested": ProfileMergeRequestedPayload,
}

#: Kinds ``broadcast()`` may post to a workspace channel. Everything else is
#: either personal (a channel post would name one person's business) or an
#: announcement (operator text that already has its own banner).
BROADCASTABLE_KINDS: frozenset[str] = frozenset(
    {"registration.opened", "check_in.opened", "encounter.scheduled", "predictions.opened", "tournament.finished"}
)

#: The switches a user sees for Discord DMs. Groups rather than one toggle per
#: kind: twelve checkboxes is a settings page nobody reads. ``staff`` is the
#: organizer's pager; it and ``invites`` are split further, per workspace -- see
#: ``_WORKSPACE_SWITCHES``. ``platform`` only ever reaches superusers.
NotificationGroup = Literal["tournament", "matches", "team", "staff", "favorites", "invites", "platform"]
NOTIFICATION_GROUPS: tuple[NotificationGroup, ...] = get_args(NotificationGroup)

#: Groups a user has to switch on: news about other people, which nobody asked to have in their DMs by starring them.
_OPT_IN_GROUPS: frozenset[NotificationGroup] = frozenset({"favorites"})

#: Every DMed kind -> its DM group. ``announcement.published`` is never personal
#: (``predictions.opened`` and ``tournament.finished`` are not even a row), and
#: ``registration.opened``, ``recap.ready`` and ``predictions.settled`` are
#: personal but in-app only, so they are absent: a kind missing here is never
#: DMed and gets no delivery event.
NOTIFICATION_KIND_GROUPS: dict[str, NotificationGroup] = {
    "tournament.tomorrow": "tournament",
    "check_in.opened": "tournament",
    "check_in.closing": "tournament",
    "registration.approved": "tournament",
    "registration.rejected": "tournament",
    "registration.incomplete": "tournament",
    "tournament.reserve": "tournament",
    # Both are about whose tournament history that is.
    "profile.duplicate": "tournament",
    "profile.merge_confirm": "tournament",
    "encounter.scheduled": "matches",
    "encounter.soon": "matches",
    "encounter.logs_missing": "matches",
    "encounter.on_air": "matches",
    "encounter.report_disputed": "matches",
    "mix.ban_room_opened": "matches",
    "mix.draft_started": "matches",
    "mix.soon": "matches",
    "encounter.dispute_review": "staff",
    "team_invite.received": "team",
    "team_invite.answered": "team",
    "team.kicked": "team",
    "team.disbanded": "team",
    "team.rejected": "team",
    "favorite.registered": "favorites",
    "favorite.playing": "favorites",
    "favorite.live": "favorites",
    "favorite.placed": "favorites",
    "registration.invite": "invites",
    "workspace.created": "platform",
    "profile.merge_requested": "platform",
}

#: The permission that makes somebody an organizer of a workspace for the
#: ``staff`` group: it is what ending a dispute needs, and the settings page
#: offers a per-workspace switch exactly where this is held.
#: ``ponytail:`` one permission while ``encounter.dispute_review`` is the only
#: staff kind; a staff kind gated on something else turns this into a set.
STAFF_PERMISSION: tuple[str, str] = ("match", "result")

#: Key inside ``notification_preference.discord_dm`` holding the per-workspace
#: staff opt-outs, ``{"<workspace_id>": false}``. String keys because JSON has
#: no other kind; like the groups, only what the user changed is stored.
STAFF_WORKSPACES_KEY = "staff_workspaces"

#: The same for invites: the workspaces whose new tournaments the user does not want to be written about.
INVITE_WORKSPACES_KEY = "invite_workspaces"

#: DM group -> the key of its per-workspace switches.
_WORKSPACE_SWITCHES: dict[NotificationGroup, str] = {"staff": STAFF_WORKSPACES_KEY, "invites": INVITE_WORKSPACES_KEY}


def effective_discord_dm(stored: Mapping[str, Any]) -> dict[NotificationGroup, bool]:
    """A user's DM switches with the defaults filled in: on, except the groups a user has to opt in to.

    ``stored`` is ``notification_preference.discord_dm``: only what the user
    changed, so a group added later gets its default for everyone without a
    backfill. Unknown keys and non-bool values are ignored rather than trusted.
    """
    return {
        group: value if isinstance(value := stored.get(group), bool) else group not in _OPT_IN_GROUPS
        for group in NOTIFICATION_GROUPS
    }


def wants_workspace(stored: Mapping[str, Any], key: str, workspace_id: int) -> bool:
    """One workspace's switch under ``key`` alone, default on; the group switch is separate."""
    overrides = stored.get(key)
    return not isinstance(overrides, Mapping) or overrides.get(str(workspace_id)) is not False


def wants_discord_dm(stored: Mapping[str, Any], kind: str, *, workspace_id: int | None) -> bool:
    """Whether a personal row of ``kind`` should also reach the user's Discord DMs.

    ``workspace_id`` is the row's source workspace; it only matters for a
    ``staff`` or ``invites`` kind, where the group switch and that workspace's
    switch must both be on.
    """
    group = NOTIFICATION_KIND_GROUPS.get(kind)
    if group is None or not effective_discord_dm(stored)[group]:
        return False
    key = _WORKSPACE_SWITCHES.get(group)
    return key is None or workspace_id is None or wants_workspace(stored, key, workspace_id)


def validate_notification_payload(
    kind: str,
    payload: dict[str, Any],
    *,
    audience: Audience,
) -> BaseModel:
    """Parse one payload against its kind's schema, with the audience in context.

    The single place the announcement locale rules live: an RPC that validates
    an operator's draft before it is stored calls this with the audience the
    operator chose and reports the ``ValidationError`` as a 422, exactly as
    ``notify()`` does for the write itself.

    Raises ``ValueError`` for an unregistered kind and ``pydantic.ValidationError``
    for a payload the kind's schema rejects.
    """
    schema = NOTIFICATION_KINDS.get(kind)
    if schema is None:
        raise ValueError(f"unknown notification kind: {kind!r}")
    return schema.model_validate(payload, context={"audience": audience})


def _check_audience(
    audience: Audience,
    recipient_auth_user_id: int | None,
    workspace_id: int | None,
) -> None:
    """Fail the way the CHECK constraints would, but with a usable message.

    The database enforces this in both directions already; reaching it would
    surface as an ``IntegrityError`` on someone else's ``commit()``, far from
    the call that got it wrong.
    """
    if (audience == "user") != (recipient_auth_user_id is not None):
        raise ValueError("audience='user' requires a recipient_auth_user_id, and only it may have one")
    if (audience == "workspace") != (workspace_id is not None):
        raise ValueError("audience='workspace' requires a workspace_id, and only it may have one")


async def notify(
    session: AsyncSession,
    *,
    kind: str,
    payload: dict[str, Any],
    audience: Audience = "user",
    recipient_auth_user_id: int | None = None,
    workspace_id: int | None = None,
    source_workspace_id: int | None = None,
    actor_auth_user_id: int | None = None,
    published_at: datetime | None = None,
    expires_at: datetime | None = None,
    dedupe_key: str | None = None,
) -> Notification:
    """Append one notification row. ``actor_auth_user_id=None`` means a machine actor.

    Never commits -- see the module docstring for the two invariants that follow
    from it, including why this must run before the flow's own ``commit()``.

    ``recipient_auth_user_id`` must be resolved server-side from the flow's own
    domain objects, never taken from a client-supplied id: it decides who can
    read the row.

    ``source_workspace_id`` is the tenant whose activity produced the row, and is
    what lets an operator find (and retire) the notifications their own
    tournaments emitted -- ``workspace_id`` cannot serve that purpose because a
    personal row is forbidden to carry one. A workspace announcement is its own
    source, so it defaults rather than making every caller repeat the id.

    ``dedupe_key`` names "the same event" for this kind: if a row with the same
    kind, key and recipient (or workspace) already exists -- retired or not, or
    committed by somebody else while this call was writing its own -- it is
    returned and nothing is written, signalled or delivered.

    A personal row is flushed (the delivery event needs its id) and, unless its
    kind is in-app only, enqueues a ``NotificationCreatedEvent`` in the outbox,
    so app-service can DM it.
    Workspace and global rows stay in the app: channel posts go through
    ``broadcast()``.
    """
    validated = validate_notification_payload(kind, payload, audience=audience)
    _check_audience(audience, recipient_auth_user_id, workspace_id)

    values: dict[str, Any] = {
        "audience": audience,
        "recipient_auth_user_id": recipient_auth_user_id,
        "workspace_id": workspace_id,
        "source_workspace_id": source_workspace_id if source_workspace_id is not None else workspace_id,
        "kind": kind,
        "dedupe_key": dedupe_key,
        # ``mode="json"`` so a datetime in a future payload lands as a string
        # JSONB can hold; absent optionals stay out of the snapshot instead of
        # storing a null the frontend would have to skip.
        "payload_json": validated.model_dump(mode="json", exclude_none=True),
        "actor_auth_user_id": actor_auth_user_id,
        "expires_at": expires_at,
    }
    if published_at is not None:
        # Left unset otherwise, so the column's server default stamps it.
        values["published_at"] = published_at

    if dedupe_key is None:
        row = Notification(**values)
        session.add(row)
    else:
        event = {
            "kind": kind,
            "dedupe_key": dedupe_key,
            "audience": audience,
            "recipient_auth_user_id": recipient_auth_user_id,
            "workspace_id": workspace_id,
        }
        if (existing := await _find_duplicate(session, **event)) is not None:
            return existing
        written = await _insert_once(session, [values])
        if not written:
            # Another transaction committed the same event between the two statements; its row is visible now.
            existing = await _find_duplicate(session, **event)
            assert existing is not None
            return existing
        row = written[0]

    if recipient_auth_user_id is not None:
        # Only a personal row has an inbox to signal. A workspace or global
        # announcement is read from the banner query, which has no user-scoped
        # topic and no per-recipient staleness to announce.
        await _deliver_personal(session, [row], actor_auth_user_id)
    return row


class PersonalNotification(NamedTuple):
    """One recipient's row for :func:`notify_users`; each field means what ``notify()``'s does."""

    recipient_auth_user_id: int
    payload: dict[str, Any]
    dedupe_key: str | None = None
    source_workspace_id: int | None = None


async def notify_users(
    session: AsyncSession,
    *,
    kind: str,
    notifications: Iterable[PersonalNotification],
    actor_auth_user_id: int | None = None,
) -> list[Notification]:
    """``notify()`` for many personal rows of one kind, in a constant number of statements.

    Same contract per row -- payload validated against the kind, a repeat of
    (kind, ``dedupe_key``, recipient) writes nothing, never commits -- but one
    SELECT finds the existing duplicates (repeats inside the batch included),
    and the rows and their delivery events are written in batches, instead of a
    lookup and two flushes per recipient. Returns the rows written: one that a
    racing transaction got to first is neither returned nor delivered.
    """
    items = list(notifications)
    validated = [validate_notification_payload(kind, item.payload, audience="user") for item in items]
    keys = sorted({item.dedupe_key for item in items if item.dedupe_key is not None})
    seen: set[tuple[int, str]] = set()
    if keys:
        # Keyed on (kind, dedupe_key) alone -- the index there -- so the lookup is
        # one pass over the rows these events already wrote, and a fan-out to
        # thousands of recipients never becomes thousands of bind parameters.
        existing = await session.execute(
            select(Notification.recipient_auth_user_id, Notification.dedupe_key).where(
                Notification.kind == kind,
                Notification.audience == "user",
                Notification.dedupe_key.in_(keys),
            )
        )
        seen = {(int(recipient), key) for recipient, key in existing.all()}

    values: list[dict[str, Any]] = []
    for item, snapshot in zip(items, validated, strict=True):
        if item.dedupe_key is not None:
            if (item.recipient_auth_user_id, item.dedupe_key) in seen:
                continue
            seen.add((item.recipient_auth_user_id, item.dedupe_key))
        values.append(
            {
                "audience": "user",
                "recipient_auth_user_id": item.recipient_auth_user_id,
                "source_workspace_id": item.source_workspace_id,
                "kind": kind,
                "dedupe_key": item.dedupe_key,
                "payload_json": snapshot.model_dump(mode="json", exclude_none=True),
                "actor_auth_user_id": actor_auth_user_id,
            }
        )
    rows = await _insert_once(session, values) if values else []
    if rows:
        await _deliver_personal(session, rows, actor_auth_user_id)
    return rows


async def _insert_once(session: AsyncSession, values: list[dict[str, Any]]) -> list[Notification]:
    """Insert the rows ``uq_notification_dedupe`` lets through and return exactly those; the rest are skipped."""
    statement = pg_insert(Notification).on_conflict_do_nothing().returning(Notification)
    return list((await session.scalars(statement, values)).all())


async def _deliver_personal(
    session: AsyncSession,
    rows: Sequence[Notification],
    actor_auth_user_id: int | None,
) -> None:
    """Signal each recipient's inbox once, then enqueue one delivery event per row; ``rows`` share a kind, and an
    in-app only one gets no event: Discord is all its consumer does.

    One flush gives a row still pending its id (the delivery event carries it),
    a second writes every outbox row.
    """
    for recipient_auth_user_id in dict.fromkeys(row.recipient_auth_user_id for row in rows):
        await emit(
            session,
            scope=Scope.user(recipient_auth_user_id),
            invalidates=[Resource.USER_NOTIFICATIONS],
            # Non-durable and payload-free: the inbox read is the authorized
            # channel, and a reconnecting client refetches it anyway, so a
            # replay cursor for "go refetch" would buy nothing.
            data=DomainEvent(
                domain="notifications",
                event_type=NOTIFICATION_CREATED_EVENT,
                durable=False,
            ),
            actor_user_id=actor_auth_user_id,
        )
    await session.flush()
    if rows[0].kind not in NOTIFICATION_KIND_GROUPS:
        return
    for row in rows:
        await enqueue_outbox_event(
            session,
            NotificationCreatedEvent(notification_id=row.id),
            exchange=NOTIFICATIONS_EXCHANGE,
            routing_key=NOTIFICATION_CREATED_ROUTING_KEY,
            flush=False,
        )
    await session.flush()


async def _find_duplicate(
    session: AsyncSession,
    *,
    kind: str,
    dedupe_key: str,
    audience: Audience,
    recipient_auth_user_id: int | None,
    workspace_id: int | None,
) -> Notification | None:
    """The row ``notify()`` already wrote for this event and recipient, if any.

    No ``expires_at`` filter on purpose: an operator retiring the first row must
    not make the next repeat of the same event write a fresh one.
    """
    statement = select(Notification).where(
        Notification.kind == kind,
        Notification.dedupe_key == dedupe_key,
        Notification.audience == audience,
    )
    if audience == "user":
        statement = statement.where(Notification.recipient_auth_user_id == recipient_auth_user_id)
    elif audience == "workspace":
        statement = statement.where(Notification.workspace_id == workspace_id)
    return await session.scalar(statement.limit(1))


async def broadcast(
    session: AsyncSession,
    *,
    kind: str,
    payload: dict[str, Any],
    workspace_id: int,
    dedupe_key: str,
) -> None:
    """Queue one post to the workspace's notification channel. Never commits.

    Writes no notification row: whether and where it is posted is the
    workspace's delivery config, read by app-service when the event arrives.
    ``dedupe_key`` is the ledger key there, so repeating the call for the same
    event posts once.
    """
    if kind not in BROADCASTABLE_KINDS:
        raise ValueError(f"kind {kind!r} cannot be broadcast")
    validated = validate_notification_payload(kind, payload, audience="workspace")
    await enqueue_outbox_event(
        session,
        NotificationBroadcastEvent(
            workspace_id=workspace_id,
            kind=kind,
            payload=validated.model_dump(mode="json", exclude_none=True),
            dedupe_key=dedupe_key,
        ),
        exchange=NOTIFICATIONS_EXCHANGE,
        routing_key=NOTIFICATION_BROADCAST_ROUTING_KEY,
    )
