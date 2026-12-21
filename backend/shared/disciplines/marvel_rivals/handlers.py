"""Marvel Rivals rank collection RPCs."""

from shared.core.social import SocialProvider
from shared.disciplines.marvel_rivals import collector
from shared.disciplines.rank_handlers import collection_handlers

HANDLERS = collection_handlers(
    collector,
    provider=SocialProvider.MARVEL_RIVALS,
    invalid_error=collector.INVALID_UID_ERROR,
    history_id_tiebreak=True,
    current_id_tiebreak=True,
)
