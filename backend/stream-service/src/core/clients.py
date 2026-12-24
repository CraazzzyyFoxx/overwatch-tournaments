"""Process-global Redis and S3 clients.

Redis lazy-connects on first command.

Redis holds this service's own state: live status in ``stream:live:{tournament_id}``
(see ``src.services.state``), the Helix app token in ``stream:token``, and the poll
cursor in ``stream:poll:last_run``. It is also the realtime fan-in bus the poller
publishes ``stream.updated`` onto.

S3 holds the files of broadcast styles under ``cast/{workspace_id}/``. ``s3_client``
is ``None`` on a deployment without the ``S3_*`` settings: styles that use no files
work there, uploads are refused. ``serve.py`` starts and closes it.
"""

from __future__ import annotations

from redis.asyncio import Redis

from shared.clients.s3 import S3Client
from src.core import config

realtime_redis = Redis.from_url(str(config.settings.redis_url), decode_responses=True)

s3_client: S3Client | None = (
    S3Client.from_settings(config.settings)
    if config.settings.s3_access_key
    and config.settings.s3_secret_key
    and config.settings.s3_endpoint_url
    and config.settings.s3_public_url
    else None
)
