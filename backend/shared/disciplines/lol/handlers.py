"""LoL rank collection RPCs."""

from shared.core.social import SocialProvider
from shared.disciplines.lol import collector
from shared.disciplines.rank_handlers import collection_handlers

HANDLERS = collection_handlers(
    collector,
    provider=SocialProvider.RIOT,
    invalid_error=collector.INVALID_RIOT_ID_ERROR,
    per_queue=True,
)
