"""Request/response models of a community's broadcast: what is on air, and the caster's controls.

The hand-written frontend mirror is ``frontend/src/types/cast.types.ts``.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from src.schemas.cast_style import CastSceneKey, CastThemeKey

__all__ = (
    "KILL_PAUSE_SECONDS",
    "CastBannerRead",
    "CastBannerWrite",
    "CastCasterRead",
    "CastCasterWrite",
    "CastControlRead",
    "CastCrewRead",
    "CastInviteRead",
    "CastLiveKill",
    "CastLiveKills",
    "CastLiveReport",
    "CastLiveState",
    "CastLobbyPlayerRead",
    "CastLobbyWrite",
    "CastMark",
    "CastMarkWrite",
    "CastMomentWrite",
    "CastObsRead",
    "CastObsReport",
    "CastStateRead",
    "CastUpdate",
    "LiveMatchKill",
    "LiveMatchRead",
    "LiveMatchSide",
    "LiveMatchState",
)


class CastMark(BaseModel):
    """A map the caster scored before its official result exists."""

    position: int
    #: Tournament team id (``EncounterTeam.team_id``) of the map's winner.
    team_id: int


#: What the caster tells the teams of a picked match: he is in their game lobby, or they start without him.
CastLobbyState = Literal["joined", "released"]

#: A line people read. PostgreSQL text and JSONB cannot hold a NUL character.
_Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, pattern=r"^[^\x00]*$")]


class CastBannerRead(BaseModel):
    """The plate over the scenes, on screen until ``until``."""

    #: Another plate is another id, even with the same words.
    id: int
    #: What the caster put there, or the player of a kill streak.
    title: str
    detail: str | None
    #: A kill streak: the scene writes the line about it itself, in its own language.
    kills: int | None
    seconds: float | None
    #: Tournament team id of the team it is about.
    team_id: int | None
    #: Catalog id of the hero on the portrait.
    character_id: int | None
    until: datetime


class CastCasterRead(BaseModel):
    """Somebody who casts, as the scenes name him."""

    name: str
    avatar_url: str | None


class CastStateRead(BaseModel):
    """What the scenes show. Public, and the payload of ``cast.updated`` on ``workspace:{id}:cast``.

    A client keeps the state with the highest ``revision``: a read that started
    before a change may land after the event that announced it.
    """

    workspace_id: int
    #: 0 until a caster uses the panel for the first time.
    revision: int
    tournament_id: int | None
    encounter_id: int | None
    next_encounter_id: int | None
    #: The scene last asked for from the panel, and the number of that request.
    scene: CastSceneKey | None
    scene_command: int
    scene_at: datetime | None
    pause_until: datetime | None
    swapped: bool
    marks: list[CastMark]
    #: The caster's answer to the teams on air, and to the next ones; ``None``: they wait for him.
    lobby: CastLobbyState | None
    next_lobby: CastLobbyState | None
    #: When they stop waiting by themselves. It counts for the match on air, and for the next one while nothing is.
    wait_until: datetime | None
    #: The caster makes the game lobby and invites the teams, not the other way round.
    caster_hosts: bool
    banner: CastBannerRead | None
    #: Who casts now, in the order they are shown.
    casters: list[CastCasterRead]
    #: Grows with every request to save OBS's replay buffer.
    replay_command: int
    #: The theme the tournament wears as it is; it has no style of its own then.
    theme: CastThemeKey | None
    #: The style the scenes render; ``None`` is the theme, and without one the platform's template.
    style_id: int | None
    style_revision: int | None
    #: The server's clock at the moment of the answer: a broadcasting PC's own may be minutes off.
    server_time: datetime


class CastObsReport(BaseModel):
    """What a scene page sees in the OBS it runs in."""

    model_config = ConfigDict(extra="forbid")

    #: The current scene, when it is one of ours.
    scene: CastSceneKey | None
    #: Which of our scenes this OBS has.
    scenes: list[CastSceneKey] = Field(max_length=10)
    streaming: bool
    #: The replay buffer is on, so a moment is saved on the caster's disk. A page from before it does not say.
    replay: bool = False
    #: Page permission level obs-browser granted (0..5); switching scenes needs 4.
    level: int = Field(ge=0, le=5)
    #: One layer with every scene in it: it changes them itself, whatever OBS lets it do. A page from before it does
    #: not say.
    live: bool = False


class CastObsRead(CastObsReport):
    """The last report. Absent when no scene page has reported for a minute."""

    seen_at: datetime


class CastLobbyPlayerRead(BaseModel):
    """One player the caster invites to the lobby he makes."""

    team_id: int
    name: str
    #: ``None`` when the player has linked no Battle.net account.
    battletag: str | None


class CastCrewRead(CastCasterRead):
    """Somebody of the community who may run its broadcast."""

    #: His account.
    user_id: int


class CastControlRead(BaseModel):
    """The caster's panel: the public state plus what OBS last reported."""

    state: CastStateRead
    obs: CastObsRead | None
    #: Whom the teams of a picked match are told to invite.
    invite_tag: str | None
    #: The matches of this tournament that have been on air, in that order.
    aired: list[int]
    #: Both rosters of the match on air, else of the next one; empty unless the caster makes the lobby himself.
    players: list[CastLobbyPlayerRead]
    #: Whom the caster can name as casting: the accounts that hold ``cast.control`` in the community, by name.
    crew: list[CastCrewRead]


class CastInviteRead(BaseModel):
    """For the players of a picked match: whom to invite to their game lobby."""

    #: ``None`` when the caster has not said.
    invite_tag: str | None


class CastLobbyWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: The match the caster was looking at; 409 when it is neither on air nor next by the time the press arrives.
    encounter_id: int
    #: ``None`` takes the answer back.
    state: CastLobbyState | None


class CastMarkWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: The match the caster was looking at; 409 when another one is on air by the time the press arrives.
    encounter_id: int
    position: int = Field(ge=1, le=15)
    #: ``None`` takes the mark back.
    team_id: int | None


class CastBannerWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[_Line, Field(max_length=80)]
    detail: Annotated[_Line, Field(max_length=120)] | None = None
    #: One of the two teams on air (422 ``cast_banner_team``): the plate wears its colour.
    team_id: int | None = None
    character_id: int | None = None


class CastCasterWrite(BaseModel):
    """One of the crew by his account, or a guest who is only a name."""

    model_config = ConfigDict(extra="forbid")

    user_id: int | None = None
    name: Annotated[_Line, Field(max_length=40)] | None = None

    @model_validator(mode="after")
    def _account_or_name(self) -> CastCasterWrite:
        if (self.user_id is None) == (self.name is None):
            raise ValueError("A caster is either an account or a name")
        return self


class CastMomentWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: The match the caster was looking at; 409 when another one is on air by the time the press arrives.
    encounter_id: int


class CastUpdate(BaseModel):
    """One press of a panel button. Only the fields that are sent change; ``null`` clears."""

    model_config = ConfigDict(extra="forbid")

    #: The match that was on air when the caster pressed; 409 when it is another one by the time the press arrives.
    seen_encounter_id: int | None = None
    #: Another tournament clears the match on air, the next match, the marks, the swap and the break.
    tournament_id: int | None = None
    #: Warns both teams that their match will be shown.
    next_encounter_id: int | None = None
    #: On air. Clears the marks, the swap and, when it is the same match, the next one.
    encounter_id: int | None = None
    #: ``null`` takes the scene off the screen.
    scene: CastSceneKey | None = None
    #: Length of the break from now; 0 ends it.
    pause_minutes: int | None = Field(default=None, ge=0, le=120)
    #: When the clock runs out, instead of ``pause_minutes``: within a day from now (422 ``cast_pause_until``).
    pause_until: AwareDatetime | None = None
    #: Who casts from now on, whatever tournament or match is on. An account outside the crew is 422
    #: ``cast_caster_unknown``.
    casters: list[CastCasterWrite] | None = Field(default=None, max_length=4)
    swapped: bool | None = None
    mark: CastMarkWrite | None = None
    #: The answer to the teams that wait for the caster.
    lobby: CastLobbyWrite | None = None
    #: Whom the teams invite to the game lobby. The first match picked fills it with the caster's own BattleTag.
    invite_tag: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=64), AfterValidator(lambda tag: tag or None)]
        | None
    ) = None
    caster_hosts: bool | None = None
    #: Puts a plate over the scenes for a few seconds; ``null`` takes it off at once.
    banner: CastBannerWrite | None = None
    #: Remembers this second of the match on air and has OBS save its replay buffer.
    moment: CastMomentWrite | None = None

    @model_validator(mode="after")
    def _one_clock(self) -> CastUpdate:
        if {"pause_minutes", "pause_until"} <= self.model_fields_set:
            raise ValueError("Send either pause_minutes or pause_until")
        return self


#: The longest pause between two kills of one streak.
KILL_PAUSE_SECONDS = 6


class CastLiveKills(BaseModel):
    """Several kills in a row by one player."""

    model_config = ConfigDict(extra="forbid")

    player: Annotated[_Line, Field(max_length=64)]
    #: The hero as the game names it, in the language of that PC.
    hero: Annotated[_Line, Field(max_length=64)] | None
    #: Match time of the first kill, in seconds. With the log and the player it says which streak this is.
    at: float = Field(ge=0, le=36000)
    count: int = Field(ge=3, le=30)
    #: From the first kill to the last.
    seconds: float = Field(ge=0)

    @model_validator(mode="after")
    def _in_a_row(self) -> CastLiveKills:
        if self.seconds > KILL_PAUSE_SECONDS * (self.count - 1):
            raise ValueError("Kills so far apart are not a streak")
        return self


class CastLiveKill(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: Match time, in seconds.
    at: float = Field(ge=0, le=36000)
    player: Annotated[_Line, Field(max_length=64)]
    victim: Annotated[_Line, Field(max_length=64)]


_Count = Annotated[int, Field(ge=0, le=999)]


class CastLiveState(BaseModel):
    """Where the map stands. Pairs are ``team`` of the report, then ``opponents``."""

    model_config = ConfigDict(extra="forbid")

    #: Match time of the log's last row, in seconds.
    time: float = Field(ge=0, le=36000)
    #: 0 before the first one.
    round: _Count
    finished: bool
    score: tuple[_Count, _Count]
    #: Without those of one's own team.
    kills: tuple[_Count, _Count]
    #: Players with a full ultimate.
    ready: list[Annotated[_Line, Field(max_length=64)]] = Field(max_length=24)
    #: The last kills, the newest one last.
    feed: list[CastLiveKill] = Field(max_length=8)


class CastLiveReport(BaseModel):
    """What the log of the map in play has just told, sent by a browser on the PC that made the game lobby.

    Names are as the game writes them: a BattleTag without its number. The server finds the team by its players.
    """

    model_config = ConfigDict(extra="forbid")

    #: The log's file name: one file is one map.
    log: Annotated[_Line, Field(max_length=120)]
    #: The map as the game names it. It says which map of the series this is; without it the server goes by the order.
    map: Annotated[_Line, Field(max_length=64)] | None
    #: Everybody on the side the report is about: the killer's team, the winners, or the first team of the log.
    team: list[Annotated[_Line, Field(max_length=64)]] = Field(min_length=1, max_length=12)
    #: Everybody on the other side: a log of these two teams against each other is of this match.
    opponents: list[Annotated[_Line, Field(max_length=64)]] = Field(min_length=1, max_length=12)
    kills: CastLiveKills | None = None
    #: The map is over and ``team`` has won it. A draw is not reported: a mark cannot say it.
    won: bool = False
    #: Where the map stands: for the match page, after the delay, whether or not the match is on air.
    state: CastLiveState | None = None

    @model_validator(mode="after")
    def _one_event(self) -> CastLiveReport:
        if [self.kills is not None, self.won, self.state is not None].count(True) != 1:
            raise ValueError("A report tells either kills, a win or a state")
        return self


class LiveMatchSide(BaseModel):
    #: Tournament team id (``EncounterTeam.team_id``).
    team_id: int
    score: int
    #: Without those of one's own team; 0 on both sides when the log has no kills.
    kills: int
    #: Players with a full ultimate, as the site names them.
    ready: list[str]


class LiveMatchKill(BaseModel):
    #: Match time, in seconds.
    at: float
    #: The killer's team.
    team_id: int
    player: str
    victim: str


class LiveMatchState(BaseModel):
    """A map in play, as the match page shows it."""

    #: Catalog name; ``None`` when the site knows no such map.
    map: str | None
    #: Match time of the report, in seconds.
    time: float
    #: 0 before the first one.
    round: int
    finished: bool
    #: Both teams, in the order of the log.
    sides: list[LiveMatchSide]
    #: The last kills, the newest one last.
    feed: list[LiveMatchKill]


class LiveMatchRead(BaseModel):
    #: How late the state is shown, to everybody.
    delay_s: int
    #: Seconds between the shown report and the delay: how long the lobby had been silent by then.
    silent_s: int | None
    #: ``None`` while nobody has told anything, or not long enough ago.
    state: LiveMatchState | None
