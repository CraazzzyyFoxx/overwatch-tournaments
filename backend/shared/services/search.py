"""SQL half of the search rules (:mod:`shared.domain.search_text`): which rows a typed query finds, and how closely.

A *rank* orders what was found, lower is closer. Its tens say how the best reading matched (``EXACT`` ... ``SIMILAR``),
its units which reading that was, so the query as typed goes above its other readings.
"""

from __future__ import annotations

import typing

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on

from shared.core.social import GAME_PROVIDERS, SocialProvider
from shared.domain.search_text import (
    NICK_DROPPED,
    SHAPE_FROM,
    SHAPE_TO,
    nick_readings,
    query_variants,
    words,
)
from shared.models.identity.social import SocialAccount, SocialAccountVisibility
from shared.models.identity.user import User
from shared.models.tenancy.workspace import Workspace, WorkspaceMember
from shared.models.tournament.team import Player, Team
from shared.models.tournament.tournament import Tournament

__all__ = (
    "EXACT",
    "INSIDE",
    "PREFIX",
    "SIMILAR",
    "WORD",
    "WordMatch",
    "match_tournaments",
    "match_words",
    "matching_players",
    "team_has_own_name",
)

EXACT: typing.Final = 0
PREFIX: typing.Final = 10
#: Every word starts a word of the name; for a player, another account's handle starts with the query.
WORD: typing.Final = 20
INSIDE: typing.Final = 30
#: Nothing matched, this only looks alike.
SIMILAR: typing.Final = 40

#: Providers whose publicly visible handles find a player, besides the profile name.
_PROVIDERS: typing.Final = (*GAME_PROVIDERS, SocialProvider.DISCORD, SocialProvider.TWITCH)
#: Shorter nicknames are found by their beginning only, or two letters would find half of the players.
_MIN_INSIDE: typing.Final = 3
_MIN_SIMILAR: typing.Final = 4
#: Trigram similarity of one typo in a short nickname; higher loses a third of them.
_SIMILARITY: typing.Final = 0.25
_SIMILAR_LIMIT: typing.Final = 5


def _shape(text: sa.ColumnElement[str], dropped: str = "") -> sa.ColumnElement[str]:
    # `translate` deletes the letters its second argument has no pair for.
    return sa.func.translate(sa.func.lower(text), SHAPE_FROM + dropped, SHAPE_TO)


def _nick(handle: sa.ColumnElement[str]) -> sa.ColumnElement[str]:
    return _shape(sa.func.ltrim(handle, "#"), NICK_DROPPED)


def _nick_key(handle: sa.ColumnElement[str]) -> sa.ColumnElement[str]:
    return sa.func.split_part(_nick(handle), "#", 1)


def _is_public() -> sa.ColumnElement[bool]:
    """The account is on the public profile. A hidden one neither finds its player nor explains anything."""
    return (
        sa.exists()
        .where(SocialAccountVisibility.account_id == SocialAccount.id, SocialAccountVisibility.workspace_id.is_(None))
        .correlate(SocialAccount)
    )


def matching_players(
    query: str, *, workspace_id: int | None = None, leave_out: sa.Select[tuple[int]] | None = None
) -> sa.CTE:
    """The players ``query`` finds by nickname, one row each: ``user_id``, ``rank``, the ``handle`` that matched, its
    ``provider`` (NULL for the profile name) and the ``key`` it matched by. ``workspace_id`` keeps its members only,
    ``leave_out`` selects user ids nobody finds.

    Nicknames are compared without the tag and without spaces, dots, dashes and underscores. When nobody matches,
    up to five players whose nicknames look alike come back instead, ranked ``SIMILAR`` and further.
    """
    typed = sa.values(
        sa.column("key", sa.String), sa.column("tag", sa.String), sa.column("variant", sa.Integer), name="typed"
    ).data(nick_readings(query) or [(None, None, 0)])  # NULL equals nothing: no reading, no players

    handles = sa.union_all(
        sa.select(User.id.label("user_id"), sa.cast(sa.null(), sa.String).label("provider"), User.name.label("handle")),
        sa.select(SocialAccount.user_id, SocialAccount.provider, SocialAccount.username).where(
            SocialAccount.provider.in_(_PROVIDERS), _is_public()
        ),
        sa.select(SocialAccount.user_id, SocialAccount.provider, SocialAccount.display_name).where(
            SocialAccount.display_name.is_not(None), _is_public()
        ),
    ).subquery("handles")
    shaped = sa.select(handles, _nick(handles.c.handle).label("nick"))
    if workspace_id is not None:
        members = sa.select(WorkspaceMember.player_id).where(WorkspaceMember.workspace_id == workspace_id)
        shaped = shaped.where(handles.c.user_id.in_(members))
    if leave_out is not None:
        shaped = shaped.where(handles.c.user_id.not_in(leave_out))
    # Read twice below, so Postgres keeps the rows: shaping every handle is most of the work.
    nicks = shaped.cte("nicks")
    key, tag = sa.func.split_part(nicks.c.nick, "#", 1), sa.func.split_part(nicks.c.nick, "#", 2)
    alias = nicks.c.provider.is_not(None)
    # Of a player's equally close handles: their own nickname, then the one the query is most of.
    clearest = (alias, sa.func.length(key), nicks.c.handle)

    rank = (
        sa.case(
            (key == typed.c.key, EXACT),
            (sa.func.starts_with(key, typed.c.key), sa.case((alias, WORD), else_=PREFIX)),
            else_=INSIDE,
        )
        + typed.c.variant
    ).label("rank")
    found = (
        sa.select(nicks.c.user_id, rank, nicks.c.provider, nicks.c.handle, typed.c.key)
        .join(
            typed,
            sa.case(
                (
                    typed.c.tag.is_not(None),
                    sa.and_(key == typed.c.key, sa.func.starts_with(tag, typed.c.tag)),
                ),
                (sa.func.length(typed.c.key) < _MIN_INSIDE, sa.func.starts_with(key, typed.c.key)),
                else_=sa.func.strpos(key, typed.c.key) > 0,
            ),
        )
        .ext(distinct_on(nicks.c.user_id))
        .order_by(nicks.c.user_id, rank, *clearest)
        .cte("found_players")
    )

    closeness = sa.func.similarity(key, typed.c.key)
    nearest = (
        sa.select(nicks.c.user_id, closeness.label("closeness"), nicks.c.provider, nicks.c.handle, typed.c.key)
        .join(typed, sa.and_(sa.func.length(typed.c.key) >= _MIN_SIMILAR, closeness >= _SIMILARITY))
        .where(~sa.exists(sa.select(found.c.user_id)))
        .ext(distinct_on(nicks.c.user_id))
        .order_by(nicks.c.user_id, closeness.desc(), *clearest)
        .subquery("nearest")
    )
    similar = (
        sa.select(
            nearest.c.user_id,
            (SIMILAR + sa.cast((1 - nearest.c.closeness) * 100, sa.Integer)).label("rank"),
            nearest.c.provider,
            nearest.c.handle,
            nearest.c.key,
        )
        .order_by(nearest.c.closeness.desc(), nearest.c.user_id)
        .limit(_SIMILAR_LIMIT)
        .subquery("similar")
    )
    return sa.union_all(sa.select(found), sa.select(similar)).cte("matching_players")


def team_has_own_name() -> sa.ColumnElement[bool]:
    """The team is not called by the nickname of its captain or of another of its players, as a balanced team is."""

    def is_the_teams(handle: sa.ColumnElement[str], *where: sa.ColumnElement[bool]) -> sa.ColumnElement[bool]:
        return sa.exists().where(*where, _nick_key(handle) == _nick_key(Team.name)).correlate(Team)

    return ~sa.or_(
        is_the_teams(Player.name, Player.team_id == Team.id),
        is_the_teams(User.name, User.id == Team.captain_id),
        is_the_teams(SocialAccount.username, SocialAccount.user_id == Team.captain_id, _is_public()),
    )


class WordMatch(typing.NamedTuple):
    """``found`` filters the rows, ``rank`` orders them; ``rank`` is read on found rows only."""

    found: sa.ColumnElement[bool]
    rank: sa.ColumnElement[int]


def match_words(query: str, name: sa.ColumnElement[str], *more: sa.ColumnElement[str]) -> WordMatch:
    """Rows where every word of ``query`` is somewhere in ``name`` or ``more``; a number matches from its first digit."""
    shaped = _shape(name)
    text = _shape(sa.func.concat_ws(" ", name, *more))
    # Every word of the text after a space, so that a word's beginning is a plain substring.
    spaced = " " + sa.func.regexp_replace(text, "[^[:alnum:]]+", " ", "g")

    found: list[sa.ColumnElement[bool]] = []
    ranks: list[tuple[int, sa.ColumnElement[bool]]] = []
    for variant, phrase in enumerate(query_variants(query)):
        typed = words(phrase)
        if not typed:
            continue
        inside = sa.and_(
            *(text.regexp_match(rf"(^|\D){w}") if w.isdecimal() else sa.func.strpos(text, w) > 0 for w in typed)
        )
        found.append(inside)
        ranks += [
            (EXACT + variant, shaped == phrase),
            (PREFIX + variant, sa.func.starts_with(shaped, phrase)),
            (
                WORD + variant,
                sa.and_(
                    *(
                        text.regexp_match(rf"(^|\D){w}(\D|$)") if w.isdecimal() else sa.func.strpos(spaced, f" {w}") > 0
                        for w in typed
                    )
                ),
            ),
            (INSIDE + variant, inside),
        ]
    if not found:
        return WordMatch(sa.false(), sa.literal(INSIDE))
    ranks.sort(key=lambda item: item[0])
    return WordMatch(sa.or_(*found), sa.case(*((condition, rank) for rank, condition in ranks)))


def match_tournaments(query: str) -> WordMatch:
    """:func:`match_words` over a tournament's name, address and community."""
    community = (
        sa.select(Workspace.name).where(Workspace.id == Tournament.workspace_id).correlate(Tournament).scalar_subquery()
    )
    return match_words(query, Tournament.name, Tournament.slug, community)
