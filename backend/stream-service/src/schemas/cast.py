"""Request/response models of a community's broadcast: what is on air, and the caster's controls.

The hand-written frontend mirror is ``frontend/src/types/cast.types.ts``.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from src.schemas.cast_style import CastSceneKey

__all__ = (
    "CastControlRead",
    "CastInviteRead",
    "CastLobbyWrite",
    "CastMark",
    "CastMarkWrite",
    "CastObsRead",
    "CastObsReport",
    "CastStateRead",
    "CastUpdate",
)


class CastMark(BaseModel):
    """A map the caster scored before its official result exists."""

    position: int
    #: Tournament team id (``EncounterTeam.team_id``) of the map's winner.
    team_id: int


#: What the caster tells the teams of a picked match: he is in their game lobby, or they start without him.
CastLobbyState = Literal["joined", "released"]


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
    #: The style the scenes render; ``None`` is the platform's template.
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
    scenes: list[CastSceneKey] = Field(max_length=5)
    streaming: bool
    #: Page permission level obs-browser granted (0..5); switching scenes needs 4.
    level: int = Field(ge=0, le=5)


class CastObsRead(CastObsReport):
    """The last report. Absent when no scene page has reported for a minute."""

    seen_at: datetime


class CastControlRead(BaseModel):
    """The caster's panel: the public state plus what OBS last reported."""

    state: CastStateRead
    obs: CastObsRead | None
    #: Whom the teams of a picked match are told to invite.
    invite_tag: str | None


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


class CastUpdate(BaseModel):
    """One press of a panel button. Only the fields that are sent change; ``null`` clears."""

    model_config = ConfigDict(extra="forbid")

    #: Another tournament clears the match on air, the next match, the marks, the swap and the break.
    tournament_id: int | None = None
    #: Warns both teams that their match will be shown.
    next_encounter_id: int | None = None
    #: On air. Clears the marks, the swap and, when it is the same match, the next one.
    encounter_id: int | None = None
    scene: CastSceneKey | None = None
    #: Length of the break from now; 0 ends it.
    pause_minutes: int | None = Field(default=None, ge=0, le=120)
    swapped: bool | None = None
    mark: CastMarkWrite | None = None
    #: The answer to the teams that wait for the caster.
    lobby: CastLobbyWrite | None = None
    #: Whom the teams invite to the game lobby. The first match picked fills it with the caster's own BattleTag.
    invite_tag: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=64), AfterValidator(lambda tag: tag or None)]
        | None
    ) = None
