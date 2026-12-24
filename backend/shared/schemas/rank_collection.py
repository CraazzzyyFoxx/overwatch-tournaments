"""Request/response models of the rank domain: public history and ladder reads and the admin collection RPCs."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict

__all__ = (
    "CareerAccount",
    "CareerHealth",
    "CareerProblem",
    "CareerCharacter",
    "CareerMeta",
    "CareerProfile",
    "CareerQueue",
    "CareerResponse",
    "CareerRole",
    "CareerSignal",
    "CareerSignalsResponse",
    "CareerUserSignals",
    "CollectTriggerRequest",
    "CollectTriggerResponse",
    "CollectionStatusRead",
    "CurrentRank",
    "CurrentRanksResponse",
    "FetchLogRead",
    "PlayAccount",
    "PlayCharacter",
    "PlayDay",
    "PlayDayMark",
    "PlayDaysResponse",
    "PlayHighlight",
    "PlayQueue",
    "PlayRate",
    "PlayRefreshResponse",
    "PlaySession",
    "PlayTier",
    "RankCollectionStats",
    "RankHistoryPoint",
    "RankHistoryResponse",
    "RankSeries",
    "RankStatusCounts",
    "ReenableDisabledRequest",
    "ReenableDisabledResponse",
)


class CareerMeta(BaseModel):
    """The game's own rates of a character in the ladder slice the player plays it in (fractions, 0..1)."""

    division: str | None
    """The player's division in the character's role; ``None``: every division (no rank there, or a queue without)."""
    pickrate: float | None
    winrate: float | None
    banrate: float | None
    """``None`` in a queue without bans."""
    captured_on: date


class CareerCharacter(BaseModel):
    """One character in one queue: time, games and per-10-minute rates from the game's own career."""

    character: str
    role: str | None
    seconds: float
    share: float
    """Of the queue's time."""
    games_played: int | None = None
    games_won: int | None = None
    winrate: float | None = None
    rates: dict[str, float] = {}
    """Per 10 minutes of this character, keyed by the game's stat key."""
    meta: CareerMeta | None = None
    """``None`` when the game publishes no rates for this platform and queue."""


class CareerRole(BaseModel):
    role: str
    seconds: float
    share: float
    pool_size: float
    """Effective number of characters played (exp of the entropy of their time shares): 1 is a one-trick."""
    mains: list[str]
    """The most played characters, in order, covering 80% of the role's time."""


class CareerQueue(BaseModel):
    """One platform and queue of an account as the game shows it now; a seasonal queue covers its current season."""

    platform: str | None
    queue: str | None
    season: int | None
    ruleset: str | None = None
    """The limited-time ruleset these figures are of (``6v6``); ``None`` for the regular one. While Blizzard shows a
    player's mini-season, it shows nothing of their regular competitive games."""
    seconds: float
    games_played: int | None
    games_won: int | None
    games_lost: int | None
    winrate: float | None
    rates: dict[str, float]
    roles: list[CareerRole]
    characters: list[CareerCharacter]
    captured_at: datetime
    """When the newest of these figures was collected."""
    meta_fit: float | None = None
    """How meta the player's pool is: the time-weighted pickrate of their characters at their divisions."""
    ban_exposure: float | None = None
    """Time-weighted banrate of their characters at their divisions: how much of their pool a ban phase can take."""


class CareerProfile(BaseModel):
    display_name: str | None
    avatar_url: str | None
    attrs: dict[str, Any]
    is_public: bool
    """Whether the last poll saw the career; a closed profile shows only its name and avatar."""
    upstream_updated_at: datetime | None
    """The game's own "profile last changed" moment: roughly the last game played."""
    fetched_at: datetime


class CareerAccount(BaseModel):
    """One linked game account. ``queues`` is empty while its profile is closed."""

    social_account_id: int
    handle: str
    is_primary: bool
    status: str | None
    """Collection status of the account (``ok``, ``private``, ``not_found``, ...); ``None`` = never collected."""
    last_success_at: datetime | None
    profile: CareerProfile | None
    queues: list[CareerQueue]


class CareerResponse(BaseModel):
    user_id: int
    accounts: list[CareerAccount]
    generated_at: datetime


class PlayTally(BaseModel):
    """Finished games by their result."""

    won: int
    lost: int
    tied: int


class PlayDayMark(PlayTally):
    """One day with play, for the calendar. A day that is not listed had no games the collector saw, which is not the
    same as no games."""

    day: date
    spread: bool
    """Some of these games may be of earlier days: see ``PlaySession.spread``."""
    ranked_hidden: bool
    """The rank moved in games the profile does not show (see ``PlayDay.ranked_hidden``). With no visible game at all
    this is the only trace of the day: its score of zeros is then unknown, not zero."""


class PlayQueue(PlayTally):
    queue: str | None
    """``competitive`` or ``quickplay``."""
    season: int | None = None
    ruleset: str | None = None
    """As in ``CareerQueue``."""
    games: int
    seconds: int
    """Time in matches."""


class PlaySession(BaseModel):
    """What one account played between two changes of its profile. The upstream tells no single match apart."""

    ended_at: datetime
    """When the profile changed: roughly the end of the session."""
    seconds: int
    handle: str
    queues: list[PlayQueue]
    spread: bool
    """The games cannot all be of this day, or the account went unread for over a day before them."""
    since: datetime | None = None
    """For a ``spread`` session: the read before it, where known. The games are of the time in between."""


class PlayRate(BaseModel):
    """A character's figure per 10 minutes on this day against the player's own."""

    value: float
    usual: float | None = None
    """The player's own figure on this character before the day: the season so far in competitive, all time in quick
    play. ``None`` without enough play on either side to compare."""
    change: float | None = None
    """``value / usual - 1``."""


class PlayCharacter(BaseModel):
    character: str
    name: str
    image_path: str | None
    role: str | None
    queue: str | None
    won: int
    lost: int
    """A game played on two characters counts for both."""
    seconds: int
    rates: dict[str, PlayRate]
    """By the game's stat key: ``eliminations``, ``deaths``, ``hero_damage_done``, ``healing_done``."""


class PlayTier(BaseModel):
    """A rank on the game's own ladder."""

    name: str
    icon_url: str
    rank_value: int


class PlayHighlight(BaseModel):
    """One thing that stood out in a day; ``kind`` says which fields are set.

    - ``rank``: ``role``, ``rank_from``, ``rank_to``;
    - ``record``: ``queue``, ``records`` (best-in-one-game figures beaten, by stat key, the most telling first);
    - ``balance``: ``queue``, ``won``, ``lost``;
    - ``character``: ``character``, ``queue``, ``won``, ``lost``;
    - ``rate``: ``character``, ``queue``, ``stat`` (a key of the character's ``rates``).
    """

    kind: Literal["rank", "record", "balance", "character", "rate"]
    queue: str | None = None
    role: str | None = None
    rank_from: PlayTier | None = None
    rank_to: PlayTier | None = None
    records: dict[str, float] = {}
    won: int | None = None
    lost: int | None = None
    character: str | None = None
    """Always one of the day's ``characters`` in the same ``queue``."""
    stat: str | None = None


class PlayDay(PlayTally):
    """One gaming day of a player: the sum of its sessions. With ``games`` 0 the rank moved and no game is visible."""

    day: date
    games: int
    seconds: int
    spread: bool
    queues: list[PlayQueue]
    good: list[PlayHighlight]
    bad: list[PlayHighlight]
    """What stood out, the most telling first, at most three each. Both empty is an ordinary day, or with fewer than
    three games too little to tell."""
    sessions: list[PlaySession]
    characters: list[PlayCharacter]
    """By time played."""
    ranked_hidden: bool
    """The rank moved, yet the profile showed no competitive game: it shows another ruleset's (``ruleset``), or hides
    them for a reason of its own."""
    ruleset: str | None = None


class PlayAccount(BaseModel):
    """A game account the sessions come from, and how fresh its last read is."""

    social_account_id: int
    handle: str
    status: str | None
    is_public: bool | None
    """``None``: never read."""
    fetched_at: datetime | None


class PlayDaysResponse(BaseModel):
    """A player's play by gaming day. A day starts at ``day_starts_at`` o'clock in ``timezone``."""

    discipline: str
    user_id: int
    user_name: str
    is_visible: bool
    """Whether other people see this too."""
    timezone: str
    day_starts_at: int
    today: date
    date_from: date
    date_to: date
    """The calendar's five weeks, both ends included."""
    earlier: date | None
    """The last day with play before these weeks: ask for it to page back."""
    later: date | None
    """The first day with play after these weeks, ``today`` when there is none; ``None`` in the current weeks."""
    days: list[PlayDayMark]
    """The days with play, oldest first."""
    day: date | None
    """The day asked for, else the last one with play here."""
    selected: PlayDay | None
    """``None`` when nothing of ``day`` was seen."""
    accounts: list[PlayAccount]
    generated_at: datetime


class PlayRefreshResponse(BaseModel):
    enqueued: int
    """Accounts being read again now; an account read within ten minutes is left alone."""


class CareerSignal(BaseModel):
    code: str
    """``profile_not_found``, ``previously_found``, ``profile_private``, ``never_collected``, ``renamed``,
    ``low_hours_high_rank`` (``value`` = hours) or ``inactive``."""
    social_account_id: int | None = None
    """The account it is about; ``None`` for the player as a whole."""
    handle: str | None = None
    """That account's stored handle."""
    value: float | None = None


class CareerUserSignals(BaseModel):
    user_id: int
    user_name: str | None = None
    """The player's name (their public profile's address)."""
    competitive_role_shares: dict[str, float]
    """Each role's share of the player's current-season competitive time, across their accounts."""
    hours: float
    last_played_at: datetime | None
    """The newest "profile last changed" moment among the player's accounts."""
    signals: list[CareerSignal]


class CareerSignalsResponse(BaseModel):
    users: list[CareerUserSignals]
    generated_at: datetime


class CareerProblem(BaseModel):
    """An account whose tag needs an organizer: ``lost`` stopped resolving after it had; ``renamed`` is read by its
    Blizzard id while the game shows another name."""

    kind: str
    social_account_id: int
    user_id: int
    user_name: str
    handle: str
    display_name: str | None
    """The name the game shows now."""
    last_success_at: datetime | None


class CareerHealth(BaseModel):
    """How much of the players' game careers the collector sees."""

    players: int
    """Players with a linked account."""
    players_found: int
    """Players with an account the game resolves now."""
    players_public: int
    """Players with an account whose career is open."""
    accounts: int
    accounts_found: int
    accounts_public: int
    accounts_not_found: int
    accounts_pending: int
    """Never collected yet."""
    lost: int
    renamed: int
    problems: list[CareerProblem]
    """Lost accounts, most recently seen first, then renamed ones; at most ``MAX_CAREER_PROBLEMS``."""
    generated_at: datetime


class RankHistoryPoint(BaseModel):
    captured_at: datetime
    rank_value: int | None
    division: str | None
    tier: int | None
    is_ranked: bool
    season: int | None
    #: League of Legends only (league points, season wins/losses); null for other games.
    lp: int | None = None
    wins: int | None = None
    losses: int | None = None


class RankSeries(BaseModel):
    """One time series of one game account: per (role, platform) for Overwatch, per ``queue`` for League."""

    social_account_id: int
    handle: str
    role: str | None
    platform: str | None
    queue: str | None = None
    points: list[RankHistoryPoint]
    current: RankHistoryPoint | None
    peak_rank_value: int | None
    latest_captured_at: datetime | None


class RankHistoryResponse(BaseModel):
    user_id: int | None
    series: list[RankSeries]
    generated_at: datetime


class CurrentRank(BaseModel):
    social_account_id: int
    handle: str
    role: str | None
    platform: str | None
    queue: str | None = None
    rank_value: int | None
    division: str | None
    tier: int | None
    is_ranked: bool
    season: int | None
    lp: int | None = None
    wins: int | None = None
    losses: int | None = None
    captured_at: datetime


class CurrentRanksResponse(BaseModel):
    user_id: int | None
    ranks: list[CurrentRank]
    generated_at: datetime


class CollectionStatusRead(BaseModel):
    social_account_id: int
    handle: str
    status: str | None = None
    last_checked_at: datetime | None = None
    last_success_at: datetime | None = None
    last_error: str | None = None
    consecutive_failures: int = 0
    next_eligible_at: datetime | None = None
    priority_tier: int = 0


class CollectTriggerRequest(BaseModel):
    user_id: int | None = None
    social_account_ids: list[int] | None = None


class CollectTriggerResponse(BaseModel):
    enqueued: int


class ReenableDisabledRequest(BaseModel):
    # Limit to tags that ever produced a snapshot (skip genuinely-dead handles).
    only_previously_succeeded: bool = False


class ReenableDisabledResponse(BaseModel):
    reenabled: int


class RankStatusCounts(BaseModel):
    """Count per RankCollectionStatus. Statuses absent in a source read stay 0.

    ``extra="ignore"`` so an unexpected status string can never break the read.
    """

    model_config = ConfigDict(extra="ignore")

    ok: int = 0
    pending: int = 0
    not_found: int = 0
    private: int = 0
    error: int = 0
    rate_limited: int = 0
    disabled: int = 0


class RankCollectionStats(BaseModel):
    """Aggregated collection health for the admin dashboard."""

    total: int
    never_checked: int
    by_status: RankStatusCounts
    tier0: int
    tier1: int
    tier2: int
    coverage_24h: int
    coverage_7d: int
    last_success_at: datetime | None
    fetch_24h: RankStatusCounts
    fetch_24h_total: int
    error_rate_24h: float
    enabled: bool
    scope: str
    interval_seconds: int
    rate_limit_per_minute: int
    upstream_base_url: str = ""
    """The upstream the worker fetches from (OverFast instance, Riot API cluster) — named on the dashboard so an outage
    points at a host instead of at "the collector"."""
    upstream_circuit_state: str = "closed"
    """``closed`` / ``half_open`` / ``open``. Open = every fetch is refused before it leaves the process."""
    invalid_handles_24h: int = 0
    """Fetches rejected because the stored handle is malformed for its game."""


class FetchLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    social_account_id: int | None
    # Owning player (resolved via the social account) so a log row is clickable
    # through to the player detail view; null when the account was deleted.
    user_id: int | None = None
    handle: str
    status: str
    source: str
    error: str | None
    snapshots_written: int
    created_at: datetime
