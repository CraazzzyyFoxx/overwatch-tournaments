"""Single source of truth for what invalidates stats-service's read caches: ``/users/*``, maps, records.

The contract between the reader and the writers: stats-service keys every ``@versioned`` read of its
``services.user.service`` / ``services.map.service`` / ``services.achievement_reads`` by these generations
(``shared.services.cache_generations``), app-service bumps the user generations after a profile/identity edit, and every
tournament writer bumps the tournament-resource generations through ``emit``:

* :data:`TOURNAMENT_DATA` — any tournament write that can move a user aggregate. The event does not name the users a
  tournament touched and the aggregates (tournaments, heroes, encounters, maps, teammates, ...) fan across
  tournaments, so every user's reads miss; staleness is bounded by ``users_cache_ttl`` regardless. A score report or a
  registration moves none of them, so their resources are not listed.
* the subject user's generation (:func:`user_generations`) — a profile/identity edit of that user (name, avatar,
  socials, merge); cross-user cosmetic staleness (this user's name or avatar embedded in *other* users' cached
  teammate/opponent lists) is left to the TTL;
* or, for the compare caches (:data:`COMPARE_GENERATIONS`), which depend on *other* users too (target-user / cohort
  baselines), any user's edit;
* the all-time records (:data:`RECORDS_GENERATIONS`) depend on all of the above plus ``tournament.encounters``: an
  edited match emits that one alone, and nothing but their day-long TTL would bring the new result in;
* achievement rarity (:data:`RARITY_GENERATIONS`) divides earners by the players of a workspace's rosters: roster
  writes (a balancer export emits ``tournament.teams``, an admin's team or player edit and a tournament's deletion
  ``tournament.structure``), any user's edit (a merge pools two players), and :data:`ACHIEVEMENTS`, bumped by whoever
  changes awards, overrides or rules. New standings alone move none of them.
* the sub-roles players play (:data:`SUB_ROLE_GENERATIONS`): the same roster writes, any user's edit, and
  ``tournament.detail``, all that hiding a workspace bumps. A parsed log does not miss them, or an upload during a
  tournament would recompute whole draft pools; new play shows on their TTL.

A read about ONE tournament (:func:`tournament_generations`) depends on that tournament's generations instead of ``*``:
a write elsewhere cannot move it. It also lists ``tournament.encounters``, which :data:`TOURNAMENT_DATA` leaves out: a
parsed log emits it with ``standings``, but a score report or an admin edit of a match emits it alone.
"""

from __future__ import annotations

from loguru import logger

from shared.services.cache_generations import bump
from shared.services.realtime import Resource, resource_generation

__all__ = (
    "ACHIEVEMENTS",
    "COMPARE_GENERATIONS",
    "RARITY_GENERATIONS",
    "RECORDS_GENERATIONS",
    "SUB_ROLE_GENERATIONS",
    "TOURNAMENT_DATA",
    "invalidate_after_commit",
    "invalidate_user_caches",
    "tournament_generations",
    "user_generations",
    "user_tournament_generations",
)

_TOURNAMENT_RESOURCES = (
    Resource.TOURNAMENT_STANDINGS,
    Resource.TOURNAMENT_TEAMS,
    Resource.TOURNAMENT_STRUCTURE,
    Resource.TOURNAMENT_DETAIL,
    Resource.TOURNAMENT_STAGES,
)
TOURNAMENT_DATA: tuple[str, ...] = tuple(resource_generation(resource) for resource in _TOURNAMENT_RESOURCES)
_ANY_USER = "app.user:*"
COMPARE_GENERATIONS: tuple[str, ...] = (*TOURNAMENT_DATA, _ANY_USER)
RECORDS_GENERATIONS: tuple[str, ...] = (*COMPARE_GENERATIONS, resource_generation(Resource.TOURNAMENT_ENCOUNTERS))
ACHIEVEMENTS = "stats.achievements"
RARITY_GENERATIONS: tuple[str, ...] = (
    resource_generation(Resource.TOURNAMENT_TEAMS),
    resource_generation(Resource.TOURNAMENT_STRUCTURE),
    _ANY_USER,
    ACHIEVEMENTS,
)
SUB_ROLE_GENERATIONS: tuple[str, ...] = (
    resource_generation(Resource.TOURNAMENT_TEAMS),
    resource_generation(Resource.TOURNAMENT_STRUCTURE),
    resource_generation(Resource.TOURNAMENT_DETAIL),
    _ANY_USER,
)


def _user(user_id: int | str) -> str:
    return f"app.user:{user_id}"


def user_generations(user_id: str) -> tuple[str, ...]:
    """A read about one user; ``user_id`` is a template over the cached call (``"{id}"``)."""
    return (*TOURNAMENT_DATA, _user(user_id))


def tournament_generations(tournament_id: str) -> tuple[str, ...]:
    """A read about one tournament; ``tournament_id`` is a template over the cached call (``"{tournament_id}"``).

    Any user's edit misses it too: a merge moves a workspace member to another player, and these reads key by player.
    """
    return (
        *(
            resource_generation(resource, tournament_id)
            for resource in (*_TOURNAMENT_RESOURCES, Resource.TOURNAMENT_ENCOUNTERS)
        ),
        _ANY_USER,
    )


def user_tournament_generations(user_id: str, tournament_id: str) -> tuple[str, ...]:
    """A read about one user in one tournament: :func:`tournament_generations` and the user's own edits."""
    return (*tournament_generations(tournament_id), _user(user_id))


async def invalidate_after_commit(*generations: str) -> None:
    """Move ``generations`` for a write that has no ``emit`` to do it.

    Runs after the write committed, so a failure is logged rather than raised: the caller's write stands either way.
    """
    try:
        await bump(*generations)
    except Exception:
        logger.exception("Read cache invalidation failed", generations=generations)


async def invalidate_user_caches(*user_ids: int) -> None:
    """Miss every read cache scoped to ``user_ids``, and every compare cache, after a profile/identity edit."""
    await invalidate_after_commit(*(_user(user_id) for user_id in user_ids), _ANY_USER)
