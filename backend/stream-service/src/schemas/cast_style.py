"""The broadcast style document: what a community drew in the scene editor.

A style is a set of scenes on a 1920x1080 canvas, each a stack of layers listed bottom to top. The frontend renders
the same document in OBS, in the editor and in the previews (``frontend/src/components/cast``); the hand-written
mirror of these models is ``frontend/src/types/cast.types.ts``.

Every model forbids unknown keys, and colours, fonts and files are closed vocabularies: a scene URL is public and the
document ends up in inline styles, so a style can name an uploaded file by id but never an outside address.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from shared.schemas.base import LookupItem
from src.schemas.base import BaseRead

__all__ = (
    "CastAssetKind",
    "CastAssetRead",
    "CastBackdrop",
    "CastBannerLayer",
    "CastBansLayer",
    "CastBoardLayer",
    "CastBox",
    "CastBracketLayer",
    "CastCastersLayer",
    "CastColors",
    "CastLayer",
    "CastMediaLayer",
    "CastMvpLayer",
    "CastPicksLayer",
    "CastPictureLayer",
    "CastResultLayer",
    "CastRosterLayer",
    "CastScene",
    "CastSceneKey",
    "CastScenes",
    "CastSeriesLayer",
    "CastShapeLayer",
    "CastSponsorsLayer",
    "CastStyleCreate",
    "CastStyleDocument",
    "CastStyleRead",
    "CastStyleSummaryRead",
    "CastStyleUpdate",
    "CastTeamsLayer",
    "CastTextLayer",
    "CastTextStyle",
    "CastThemeKey",
    "CastTournamentStyleRead",
    "CastTournamentStyleWrite",
    "CastTransition",
)

#: The scenes a style has, in the order the panel and the editor list them.
CastSceneKey = Literal["match", "rosters", "bans", "result", "bracket", "draft", "casters", "teams", "soon", "pause"]
#: A look the platform has ready for every scene. The frontend draws it; here it is only a name.
CastThemeKey = Literal["sunset", "poster", "arena"]
#: Side of the screen, not a team: ``a`` is left, ``b`` is right. The caster may swap which team is where.
CastSide = Literal["a", "b"]
CastAssetKind = Literal["image", "video", "font"]

#: ``#rrggbb``, ``#rrggbbaa`` or a shade of one of the document's three colours (``CastColors``). ``focus`` is the team
#: the scene is about: who won on "Results", who has just picked on "Draft"; elsewhere it is ``event``. ``-ink`` is dark
#: or white, whatever reads on the same colour's ``-fill``.
CastColor = Annotated[
    str,
    Field(
        pattern=r"^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|(a|b|event|focus)(-(body|soft|fill|dark|plate|ink))?|transparent)$"
    ),
]
CastHex = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
#: A font of the site, one of the themes' (``wide``, ``slim``: one weight each) or an uploaded one, by asset id.
CastFont = Annotated[str, Field(pattern=r"^(onest|inter|wide|slim|asset:[1-9][0-9]{0,15})$")]

#: PostgreSQL text and JSONB cannot hold a NUL character.
_Text = Annotated[str, Field(pattern=r"^[^\x00]*$")]
_MAX_ID = 2**63 - 1


class _Part(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CastBox(_Part):
    """What is behind a layer's content, and the outline the content is cut to."""

    fill: CastColor | None = None
    #: The second stop turns the fill into a gradient along ``angle`` (CSS degrees: 90 runs left to right).
    fill_to: CastColor | None = None
    angle: int = Field(default=90, ge=0, le=360)
    radius: int = Field(default=0, ge=0, le=960)
    #: Which sides follow the site's ``/`` diagonal: one unit across for every five down.
    lean: Literal["none", "left", "right", "both"] = "none"
    #: The side the layer dissolves towards, over ``fade_size`` percent of its width or height.
    fade: Literal["none", "left", "right", "top", "bottom"] = "none"
    fade_size: int = Field(default=45, ge=1, le=100)
    #: The layer stands on a glossy floor: a fading reflection under it.
    mirror: bool = False


class CastTextStyle(_Part):
    font: CastFont = "onest"
    size: int = Field(default=40, ge=8, le=1200)
    weight: Literal[400, 600, 700, 900] = 700
    color: CastColor = "#ffffff"
    align: Literal["left", "center", "right"] = "left"
    uppercase: bool = False
    #: Letter spacing in pixels.
    spacing: int = Field(default=0, ge=-20, le=60)
    #: Slant the glyphs along the same diagonal as ``CastBox.lean``.
    lean: bool = False
    shadow: bool = False
    #: A halo in the event's colour.
    glow: bool = False
    #: What happens to a value that is wider than its box.
    fit: Literal["shrink", "cut"] = "shrink"


class _Layer(_Part):
    id: str = Field(pattern=r"^[a-z0-9-]{1,40}$")
    #: The organizer's own name for the layer in the editor's list.
    name: _Text | None = Field(default=None, max_length=80)
    x: int = Field(ge=-3840, le=3840)
    y: int = Field(ge=-3840, le=3840)
    w: int = Field(ge=1, le=3840)
    h: int = Field(ge=1, le=3840)
    opacity: float = Field(default=1, ge=0, le=1)
    hidden: bool = False
    #: Editor only: a locked layer is not picked up by the mouse.
    locked: bool = False
    box: CastBox = Field(default_factory=CastBox)


class _Image(_Layer):
    fit: Literal["cover", "contain"] = "cover"
    #: Which part of a cropped picture stays visible, in percent.
    focus_x: int = Field(default=50, ge=0, le=100)
    focus_y: int = Field(default=50, ge=0, le=100)
    gray: bool = False
    flip: bool = False


class CastTextLayer(_Layer):
    """A caption. ``{placeholders}`` are filled from the match on air; the list lives in the frontend."""

    type: Literal["text"]
    text: _Text = Field(max_length=300)
    wrap: bool = False
    style: CastTextStyle = Field(default_factory=CastTextStyle)


class CastShapeLayer(_Layer):
    type: Literal["shape"]


class CastMediaLayer(_Image):
    """An uploaded picture or loop."""

    type: Literal["media"]
    asset_id: int = Field(ge=1, le=_MAX_ID)


class CastPictureLayer(_Image):
    """A picture the platform already has. ``hero_*`` is the captain's most played hero, ``result_map`` the map the
    results are about, ``pick_hero_*`` the two most played heroes of the player just drafted and ``pick_role`` his
    role."""

    type: Literal["picture"]
    source: Literal[
        "cover",
        "tournament_logo",
        "community_logo",
        "map",
        "hero_a",
        "hero_b",
        "team_a",
        "team_b",
        "result_map",
        "pick_hero_1",
        "pick_hero_2",
        "pick_role",
    ]


class CastBansLayer(_Layer):
    """Heroes one side banned on the current map."""

    type: Literal["bans"]
    side: CastSide
    gap: int = Field(default=6, ge=-100, le=200)
    lean: bool = False
    #: The strike through a banned portrait.
    color: CastColor = "a"


class CastSeriesLayer(_Layer):
    """The series as a strip of maps, each coloured by its winner."""

    type: Literal["series"]
    gap: int = Field(default=4, ge=-100, le=200)
    lean: bool = False
    style: CastTextStyle = Field(default_factory=CastTextStyle)


class CastRosterLayer(_Layer):
    type: Literal["roster"]
    side: CastSide
    #: A row per player, or a portrait of his hero for each: side by side, or cut along the diagonal.
    look: Literal["rows", "tiles", "slants"] = "rows"
    #: Between the portraits.
    gap: int = Field(default=6, ge=-200, le=200)
    #: Behind a name under a portrait; ``None`` for none.
    row: CastColor | None = None
    #: Portraits as a black and white print.
    gray: bool = False
    style: CastTextStyle = Field(default_factory=CastTextStyle)
    captain_color: CastColor = "a"
    show_role: bool = True
    show_rank: bool = True
    show_heroes: bool = True


class CastBoardLayer(_Layer):
    """Every map of the series with its score and both sides' bans."""

    type: Literal["board"]
    gap: int = Field(default=10, ge=-100, le=200)
    lean: bool = False
    style: CastTextStyle = Field(default_factory=CastTextStyle)


class CastBracketLayer(_Layer):
    """The stage of the match on air: the site's own bracket, or its table when the stage has no bracket.

    A table row takes its look from the same fields.
    """

    type: Literal["bracket"]
    #: Names and scores. ``size`` is measured on a card of the site's size, before the bracket is scaled to its box.
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=19, weight=600))
    #: Fill of a match card.
    card: CastColor = "#14161e"
    #: An uploaded picture over that fill, and the one the match on air wears instead of its teams' colours.
    card_asset_id: int | None = Field(default=None, ge=1, le=_MAX_ID)
    live_asset_id: int | None = Field(default=None, ge=1, le=_MAX_ID)
    #: Names and scores on ``live_asset_id``'s picture.
    live_color: CastColor = "#ffffff"
    #: The strip with the match's number; ``None`` hides it.
    strip: CastColor | None = "event-soft"
    #: Behind a score, and behind the winner's.
    score: CastColor = "transparent"
    winner: CastColor = "event"
    #: Opacity of the team that lost.
    loser_opacity: float = Field(default=0.42, ge=0, le=1)
    #: The line under the teams: "Bo3", "Third place".
    footer: bool = True
    #: Lines between the matches.
    lines: CastColor = "#ffffff5c"
    #: Draw the way of the two teams on air in their colours.
    paths: bool = True
    #: Behind the names of the rounds; ``None`` hides them.
    rounds: CastColor | None = "transparent"
    #: Names of the rounds.
    rounds_color: CastColor = "#ffffff"


class CastSponsorsLayer(_Layer):
    type: Literal["sponsors"]
    gap: int = Field(default=40, ge=0, le=400)
    align: Literal["left", "center", "right"] = "center"


class CastBannerLayer(_Layer):
    """The plate the caster or the log puts over a scene for a few seconds. Empty the rest of the time."""

    type: Literal["banner"]
    #: The title; the line under it is a little over half its size.
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=68, weight=900))
    #: ``None`` is the colour of the team the plate is about (``event`` without one), with the text dark or white by
    #: itself. A fill of its own is written on in ``style.color``.
    fill: CastColor | None = None


class CastResultLayer(_Layer):
    """The players of the last map, the winners first. Without its log, the maps of the series with their scores;
    after the final, the champion's roster."""

    type: Literal["result"]
    gap: int = Field(default=6, ge=-100, le=200)
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=32, weight=600))
    #: Behind a player; the best one stands on ``focus``.
    row: CastColor = "#171922"


class CastMvpLayer(_Layer):
    """The best player of the last map: a portrait and what he did. Nothing without the map's log."""

    type: Literal["mvp"]
    #: The player's name; the lines under it are smaller.
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=64, weight=900))
    #: ``None`` is the colour of his team, written on in dark or white by itself.
    fill: CastColor | None = None


class CastPicksLayer(_Layer):
    """The latest picks of the draft, the newest at the top."""

    type: Literal["picks"]
    rows: int = Field(default=5, ge=1, le=12)
    gap: int = Field(default=8, ge=-100, le=200)
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=34))
    row: CastColor = "#171922"


class CastCastersLayer(_Layer):
    """Who casts, a frame for each: the avatar until somebody puts a camera over it in OBS."""

    type: Literal["casters"]
    look: Literal["frames", "print", "slants"] = "frames"
    gap: int = Field(default=40, ge=-200, le=400)
    #: The name.
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=44, weight=900))
    #: Behind the name; ``None`` for none.
    row: CastColor | None = None


class CastTeamsLayer(_Layer):
    """Every team of the tournament with its players. What does not fit comes page after page."""

    type: Literal["teams"]
    #: Cards with a row per player, large names with the players in a line, hanging flags, or the names alone in a
    #: running line.
    look: Literal["cards", "list", "flags", "ticker"] = "cards"
    gap: int = Field(default=28, ge=-200, le=400)
    #: The team's name.
    style: CastTextStyle = Field(default_factory=lambda: CastTextStyle(size=30, weight=900))
    #: Behind a player on a card, or the flag itself; ``None`` for none.
    row: CastColor | None = None
    #: The players' names.
    row_color: CastColor = "#ffffff"


# A plain union, not ``Field(discriminator=...)``: the schema export prefixes ``$ref`` but not a discriminator's
# mapping, so the manifest would carry dangling names.
CastLayer = (
    CastTextLayer
    | CastShapeLayer
    | CastMediaLayer
    | CastPictureLayer
    | CastBansLayer
    | CastSeriesLayer
    | CastRosterLayer
    | CastBoardLayer
    | CastBracketLayer
    | CastSponsorsLayer
    | CastBannerLayer
    | CastResultLayer
    | CastMvpLayer
    | CastPicksLayer
    | CastCastersLayer
    | CastTeamsLayer
)

#: A background that moves, drawn by the graphics card in the scene's colours: a sun behind smoke (``dusk`` is a dimmer
#: one), printed dots, or stage lights.
CastBackdrop = Literal["sun", "dusk", "dots", "dots-ink", "dots-paper", "dots-split", "beams", "beams-teams"]


class CastScene(_Part):
    #: ``None`` leaves the scene see-through, so the game stays visible under it.
    background: CastColor | None = None
    #: Over the background, which is all there is where the graphics card cannot draw it.
    backdrop: CastBackdrop | None = None
    #: Bottom to top.
    layers: list[CastLayer] = Field(max_length=80)

    @model_validator(mode="after")
    def _unique_ids(self) -> CastScene:
        if len({layer.id for layer in self.layers}) != len(self.layers):
            raise ValueError("Layer ids must be unique within a scene")
        return self


class CastScenes(_Part):
    """``None`` is drawn as the document's theme has it, and without a theme as the platform's sample has it."""

    match: CastScene | None = None
    rosters: CastScene | None = None
    bans: CastScene | None = None
    result: CastScene | None = None
    bracket: CastScene | None = None
    draft: CastScene | None = None
    casters: CastScene | None = None
    teams: CastScene | None = None
    soon: CastScene | None = None
    pause: CastScene | None = None


class CastColors(_Part):
    """The three colours the shades are made of. ``None`` picks one from the match: a side takes the colour of its
    captain's hero, the event the community's brand colour."""

    a: CastHex | None = None
    b: CastHex | None = None
    event: CastHex | None = None


class CastTransition(_Part):
    """How OBS gets from one scene to the next: two doors in the event's colour, or the community's own video."""

    #: A picture for the middle of the doors, or a video that is the whole transition. ``None`` is the community's logo.
    asset_id: int | None = Field(default=None, ge=1, le=_MAX_ID)
    #: When OBS changes the scene under such a video, in milliseconds from its start.
    switch_ms: int = Field(default=750, ge=0, le=10_000)


class CastStyleDocument(_Part):
    version: Literal[1] = 1
    #: Whose scenes stand in for the ones left out, and whose transition; ``None`` is the platform's sample.
    theme: CastThemeKey | None = None
    colors: CastColors = Field(default_factory=CastColors)
    #: Whatever changes on a scene moves into place instead of being swapped at once.
    motion: bool = True
    transition: CastTransition = Field(default_factory=CastTransition)
    scenes: CastScenes


class CastAssetRead(BaseRead):
    kind: CastAssetKind
    name: str
    url: str
    content_type: str
    size_bytes: int
    created_at: datetime


class CastStyleRead(BaseRead):
    """``id`` and ``revision`` are 0 for a theme a tournament wears as it is: nobody saved it."""

    workspace_id: int
    name: str
    revision: int
    document: CastStyleDocument
    #: The uploaded files the document uses, so a scene needs no second request to draw them.
    assets: list[CastAssetRead]


class CastStyleSummaryRead(BaseRead):
    name: str
    revision: int
    updated_at: datetime
    #: Tournaments this style was chosen for, newest first.
    tournaments: list[LookupItem]
    #: The style of the tournament the community's broadcast is set to.
    on_air: bool


class CastStyleCreate(_Part):
    name: _Text = Field(min_length=1, max_length=80)
    document: CastStyleDocument


class CastStyleUpdate(_Part):
    #: The revision the edit started from; a newer stored one answers 409.
    revision: int
    name: _Text | None = Field(default=None, min_length=1, max_length=80)
    document: CastStyleDocument | None = None


class CastTournamentStyleRead(BaseModel):
    #: ``inherit`` is the style of the community's previous tournament; ``template`` the platform's own look.
    choice: Literal["inherit", "template", "theme", "style"]
    #: The chosen style; ``None`` unless ``choice`` is ``style``.
    style_id: int | None
    #: The chosen theme; ``None`` unless ``choice`` is ``theme``.
    theme: CastThemeKey | None
    #: What the scenes render; both ``None`` is the platform's template.
    effective_style_id: int | None
    effective_theme: CastThemeKey | None


class CastTournamentStyleWrite(_Part):
    choice: Literal["inherit", "template", "theme", "style"]
    style_id: int | None = Field(default=None, ge=1, le=_MAX_ID)
    theme: CastThemeKey | None = None

    @model_validator(mode="after")
    def _look_matches_choice(self) -> CastTournamentStyleWrite:
        if (self.choice == "style") != (self.style_id is not None):
            raise ValueError("style_id belongs to choice='style', and only to it")
        if (self.choice == "theme") != (self.theme is not None):
            raise ValueError("theme belongs to choice='theme', and only to it")
        return self
