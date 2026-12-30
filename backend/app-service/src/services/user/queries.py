"""Player identity lookups: by id, the paginated directory, the autocomplete and the profile-slug resolution."""

import typing

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.strategy_options import _AbstractLoad

from shared import models
from shared.core import pagination, utils
from shared.core.social import GAME_PROVIDERS, SocialProvider, normalize_social_handle
from shared.services.search import matching_players
from shared.services.tournament.visibility import community_scope

__all__ = ("MIN_SEARCH_LENGTH", "UserIdentityQueries", "queries", "user_entities")

#: One letter finds too many players to mean any of them.
MIN_SEARCH_LENGTH: typing.Final = 2


def user_entities(in_entities: list[str], child: typing.Any | None = None) -> list[_AbstractLoad]:
    """SQLAlchemy load options for the related entities named in ``in_entities``.

    ``child`` is an existing relationship/join entity to chain the options onto
    instead of loading straight off ``User``.
    """
    entities = []
    # Unified identity source consumed by ``UserService.to_read``, loaded when ``social_accounts`` is requested.
    if "social_accounts" in in_entities:
        # Eager-load each account's visibility rows alongside it so ``to_read`` can
        # compute ``visible_global`` and (on public reads) drop hidden accounts
        # without a lazy load outside the async greenlet.
        social_load = utils.join_entity(child, models.User.social_accounts)
        entities.append(social_load.selectinload(models.SocialAccount.visibilities))
    return entities


class UserIdentityQueries:
    async def get_all(
        self, session: AsyncSession, params: pagination.PaginationSortSearchParams
    ) -> tuple[typing.Sequence[models.User], int]:
        """Paginated users matching ``params``, plus the total match count."""
        query = sa.select(models.User).options(*user_entities(params.entities))
        total_query = sa.select(sa.func.count(sa.distinct(models.User.id)))

        if params.query:
            query = params.apply_search(query, models.User)
            total_query = params.apply_search(total_query, models.User)

        query = params.apply_pagination_sort(query, models.User)

        result = await session.execute(query)
        result_total = await session.execute(total_query)
        return result.unique().scalars().all(), result_total.scalar_one()

    async def search(
        self,
        session: AsyncSession,
        query: str,
        *,
        workspace_id: int | None = None,
        limit: int,
    ) -> typing.Sequence[sa.Row[typing.Any]]:
        """The ``limit`` closest players ``query`` finds (:func:`matching_players`), with ``total``, how many it finds.

        Of equally close players the one with more tournaments goes first. ``tournaments_count`` is the number the
        directory shows: finished tournaments the player was no substitute in. A hidden one, or one of a hidden
        workspace unless ``workspace_id`` names it, counts for nobody, or the number, and the order alone, would give
        it away.
        """
        if len(query.strip()) < MIN_SEARCH_LENGTH:
            return []
        match = matching_players(query, workspace_id=workspace_id)
        played = (
            sa.select(sa.func.count(sa.distinct(models.Player.tournament_id)))
            .join(models.WorkspaceMember, models.WorkspaceMember.id == models.Player.workspace_member_id)
            .join(models.Tournament, models.Tournament.id == models.Player.tournament_id)
            .where(
                models.WorkspaceMember.player_id == models.User.id,
                models.Player.is_substitution.is_(False),
                models.Tournament.is_finished.is_(True),
                models.Tournament.is_hidden.is_(False),
                community_scope(models.Tournament.workspace_id, workspace_id),
            )
        )
        tournaments_count = played.correlate(models.User).scalar_subquery().label("tournaments_count")
        stmt = (
            sa.select(
                models.User.id,
                models.User.name,
                models.User.avatar_url,
                match.c.rank,
                match.c.provider,
                match.c.handle,
                match.c.key,
                tournaments_count,
                sa.func.count().over().label("total"),
            )
            .join(match, match.c.user_id == models.User.id)
            .order_by(match.c.rank, match.c.provider.is_not(None), tournaments_count.desc(), models.User.name)
            .limit(limit)
        )
        return (await session.execute(stmt)).all()

    async def find_by_battle_tag(
        self, session: AsyncSession, battle_tag: str, entities: list[str]
    ) -> models.User | None:
        """A user by battle tag, with ``entities`` eager-loaded.

        Matches the canonical player name first, then the normalized handle of any game provider, or (Battle.net
        only) the in-game name part before ``#``, case-insensitively.
        """
        normalized_battle_tag = battle_tag.strip()
        if not normalized_battle_tag:
            return None

        battle_tag_lower = normalized_battle_tag.lower()
        exact_user_name_match = sa.func.lower(models.User.name) == battle_tag_lower
        # Game identity lives in players.social_account for every game provider; each handle is compared in
        # its own provider's normal form. The bare in-game name is a BattleTag-only convenience.
        bnet_name_part = sa.func.lower(sa.func.split_part(models.SocialAccount.username, "#", 1))

        query = (
            sa.select(models.User)
            .options(*user_entities(entities))
            .outerjoin(
                models.SocialAccount,
                sa.and_(
                    models.User.id == models.SocialAccount.user_id,
                    models.SocialAccount.provider.in_(GAME_PROVIDERS),
                ),
            )
            .where(
                sa.or_(
                    exact_user_name_match,
                    sa.or_(
                        *(
                            sa.and_(
                                models.SocialAccount.provider == provider,
                                models.SocialAccount.username_normalized
                                == normalize_social_handle(provider, normalized_battle_tag),
                            )
                            for provider in GAME_PROVIDERS
                        )
                    ),
                    sa.and_(
                        models.SocialAccount.provider == SocialProvider.BATTLENET, bnet_name_part == battle_tag_lower
                    ),
                )
            )
            .order_by(
                sa.case((exact_user_name_match, 0), else_=1),
                models.User.id.asc(),
            )
            .limit(1)
        )
        result = await session.execute(query)
        return result.unique().scalar_one_or_none()

    async def find_by_exact_name(self, session: AsyncSession, name: str, entities: list[str]) -> models.User | None:
        """A user by canonical (unique) ``players.user.name``: the exact spelling first, else case-insensitively."""
        query = (
            sa.select(models.User)
            .options(*user_entities(entities))
            .where(sa.func.lower(models.User.name) == name.strip().lower())
            .order_by(sa.case((models.User.name == name.strip(), 0), else_=1), models.User.id.asc())
            .limit(1)
        )
        result = await session.execute(query)
        return result.unique().scalar_one_or_none()

    async def get_by_discord(self, session: AsyncSession, discord: str, entities: list[str]) -> models.User | None:
        """A user by Discord handle, with ``entities`` eager-loaded."""
        query = (
            sa.select(models.User)
            .options(*user_entities(entities))
            .join(models.SocialAccount, models.User.id == models.SocialAccount.user_id)
            .where(
                models.SocialAccount.provider == SocialProvider.DISCORD,
                models.SocialAccount.username_normalized == normalize_social_handle(SocialProvider.DISCORD, discord),
            )
        )
        result = await session.scalars(query)
        return result.unique().first()


queries = UserIdentityQueries()
