"""Deadlock rank collection RPCs."""

from shared.core.social import SocialProvider
from shared.disciplines.deadlock import collector
from shared.disciplines.rank_handlers import collection_handlers

HANDLERS = collection_handlers(
    collector,
    provider=SocialProvider.STEAM,
    invalid_error=collector.INVALID_ACCOUNT_ID_ERROR,
    current_id_tiebreak=True,
    include_record=False,
)
