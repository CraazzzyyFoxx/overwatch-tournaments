"""Owner-scoped reads and explicitly shared projections. Never return the season export."""

import secrets
from collections import defaultdict
from datetime import date
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.errors import BaseAPIException as HTTPException
from shared.models import AuthUser, RecapProfile, RecapSeason, RecapShare, User

from . import recap_release as release


def _missing() -> HTTPException:
    return HTTPException(status_code=404, detail="Recap not available")


def _header(season: RecapSeason, today: date) -> dict[str, Any]:
    end = date(season.year, 12, 31)
    return {"year": season.year, "asOf": min(season.built_on, end).isoformat(), "phase": release.phase(season, today)}


async def catalog(session: AsyncSession, user: AuthUser | None) -> dict:
    today = release.today_msk()
    admin = bool(user and user.is_superuser)
    seasons = [
        s
        for s in await session.scalars(select(RecapSeason).order_by(RecapSeason.year.desc()))
        if s.scopes and (admin or release.phase(s, today) != "preview")
    ]
    result: dict[str, Any] = {"years": [], "authenticated": user is not None, "admin": admin}
    if not seasons:
        return result
    public = await release.public_spaces(session)
    memberships: dict[int, set[str]] = defaultdict(set)
    heroes: dict[int, str | None] = {}
    if user:
        own = (
            select(RecapProfile.year).join(User, User.id == RecapProfile.player_id).where(User.auth_user_id == user.id)
        )
        for year, sid in await session.execute(own.add_columns(func.jsonb_object_keys(RecapProfile.stories))):
            memberships[year].add(sid)
        top = RecapProfile.stories["all"]["heroes"][0]["image"].astext
        heroes = dict((await session.execute(own.add_columns(top))).tuples().all())
    for season in seasons:
        year = season.year
        visible = release.visible_scopes(season.scopes, public)
        if not visible:
            continue
        mine = memberships[year] & visible
        scopes = [
            {"id": sid, "name": season.scopes[sid]["name"], "personal": sid in mine}
            for sid in sorted(visible, key=lambda k: (k != "all", season.scopes[k]["name"].casefold()))
        ]
        header = _header(season, today)
        # Only the viewer's own top hero, and only while the aggregate that carries it is public.
        hero = heroes.get(year) if "all" in mine else None
        result["years"].append({**header, "scopes": scopes, "personal": bool(mine), "heroImage": hero})
    return result


async def _season(session: AsyncSession, year: int, scope: str, *, preview: bool) -> RecapSeason:
    season = await session.get(RecapSeason, year)
    if not season or (not preview and release.phase(season, release.today_msk()) == "preview"):
        raise _missing()
    if scope not in release.visible_scopes(season.scopes, await release.public_spaces(session)):
        raise _missing()
    return season


async def read_story(
    session: AsyncSession,
    user: AuthUser | None,
    year: int,
    scope: str,
    *,
    community: bool = False,
    player_id: int | None = None,
) -> dict:
    admin = bool(user and user.is_superuser)
    if player_id is not None and not admin:
        raise HTTPException(status_code=403, detail="Only administrators may preview another player")
    season = await _season(session, year, scope, preview=admin)
    item = season.scopes[scope]
    result = {**_header(season, release.today_msk()), "scope": {"id": scope, "name": item["name"]}}
    if community:
        return {**result, "community": item["community"]}
    if not user:
        raise _missing()
    query = select(RecapProfile.stories[scope]).where(RecapProfile.year == year)
    if player_id is None:
        query = query.join(User, User.id == RecapProfile.player_id).where(User.auth_user_id == user.id)
    else:
        query = query.where(RecapProfile.player_id == player_id)
    player = await session.scalar(query)
    if not player:
        raise _missing()
    shares = {}
    if player_id is None:
        published = select(RecapShare.kind, RecapShare.token).where(
            RecapShare.owner_id == user.id,
            RecapShare.player_id == int(player["id"]),
            RecapShare.year == year,
            RecapShare.scope == scope,
        )
        shares = dict((await session.execute(published)).tuples().all())
    return {**result, "player": player, "playerCount": item["community"]["players"], "shares": shares}


def _map_image(player: dict) -> str | None:
    """Art of the first fact's map that has any, else of the most played map that has any."""
    images = {a["name"]: a["image"] for a in player["arenas"] if a.get("image")}  # arenas come most played first
    named = next((images[f["map"]] for f in player["facts"] if f.get("map") in images), None)
    return named or next(iter(images.values()), None)


def _card(kind: str, year: int, scope_name: str, player: dict, as_of: str) -> dict:
    hero = player["heroes"][0] if player["heroes"] else None
    card = {
        "kind": kind,
        "year": year,
        "scope": scope_name,
        "name": player["name"],
        "asOf": as_of,
        "role": player["role"],
        "hero": {"name": hero["name"], "image": hero.get("image")} if hero else None,
        "mapImage": _map_image(player),
    }
    if kind == "personal":
        keys = ("tournaments", "series", "maps", "rounds", "wins", "mix_wins", "gold", "mvp", "podiums", "mixes")
        card.update(
            title=player["title"]["name"],
            titleDetail=player["title"]["detail"],
            nominations=[{k: a[k] for k in ("name", "rarity")} for a in player["awards"][:3]],
            stats={key: player["stats"][key] for key in keys},
        )
    elif kind == "awards" and player["awards"]:
        card["awards"] = [{k: a[k] for k in ("name", "detail", "recipients", "rarity")} for a in player["awards"]]
    elif kind == "duo" and player["partner"]:
        card["partner"] = {key: player["partner"][key] for key in ("name", "count", "wins")}
    else:
        raise _missing()
    return card


async def publish(session: AsyncSession, user: AuthUser, year: int, scope: str, kind: str) -> dict:
    story = await read_story(session, user, year, scope)
    if story["phase"] == "preview":
        raise HTTPException(status_code=403, detail="Cannot publish before launch")
    player = story["player"]
    pid = int(player["id"])
    card = _card(kind, year, story["scope"]["name"], player, story["asOf"])
    values = {"owner_id": user.id, "year": year, "scope": scope, "kind": kind}
    stmt = insert(RecapShare).values(**values, player_id=pid, token=secrets.token_urlsafe(24), card=card)
    # Double taps keep the original snapshot. A relinked account must never reuse the old player's URL.
    stmt = stmt.on_conflict_do_update(
        index_elements=list(values),
        set_={"player_id": pid, "card": card, "token": stmt.excluded.token},
        where=RecapShare.player_id != pid,
    )
    token = await session.scalar(stmt.returning(RecapShare.token))
    if not token:
        token = await session.scalar(select(RecapShare.token).filter_by(**values))
    return {"token": token}


async def revoke(session: AsyncSession, user: AuthUser, year: int, scope: str, kind: str) -> dict:
    stmt = (
        delete(RecapShare)
        .where(
            RecapShare.owner_id == user.id, RecapShare.year == year, RecapShare.scope == scope, RecapShare.kind == kind
        )
        .returning(RecapShare.year)
    )
    return {"revoked": await session.scalar(stmt) is not None}


async def public_card(session: AsyncSession, token: str) -> dict:
    share = await session.scalar(
        select(RecapShare)
        .join(User, User.id == RecapShare.player_id)
        .join(AuthUser, AuthUser.id == User.auth_user_id)
        .where(RecapShare.token == token, User.auth_user_id == RecapShare.owner_id, AuthUser.is_active)
    )
    if not share:
        raise _missing()
    await _season(session, share.year, share.scope, preview=False)
    return share.card
