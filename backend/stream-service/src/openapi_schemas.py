"""OpenAPI request/response model map for stream-service RPC subjects.

Schemas-only module consumed by the export script — see ``shared.rpc.openapi``.
Kept import-light (no broker/DB) so ``backend/scripts/export_openapi_schemas.sh``
can import it with dummy connection env.

Only ``repoll`` and ``cast_current_style`` take query params, and only the broadcast (``cast_*``) writes
take a request body. The file upload is multipart, which the gateway describes.
"""

from __future__ import annotations

from shared.rpc.openapi import Op, QueryParam
from src.schemas import cast as cast_schemas
from src.schemas import cast_style as cast_style_schemas
from src.schemas import stream as stream_schemas

OPERATIONS: dict[str, Op] = {
    # ── public reads ───────────────────────────────────────────────────────
    "rpc.stream.tournament_streams": Op(response=stream_schemas.TournamentStreamsRead),
    "rpc.stream.tournament_vods": Op(response=stream_schemas.StreamVodsRead),
    "rpc.stream.encounter_vods": Op(response=stream_schemas.StreamVodsRead),
    "rpc.stream.encounter_live": Op(response=cast_schemas.LiveMatchRead),
    # ── admin: force the next poll ─────────────────────────────────────────
    "rpc.stream.repoll": Op(
        response=stream_schemas.StreamRepollRead,
        query_params=(
            QueryParam(
                name="workspace_id",
                type="integer",
                required=True,
                description="Workspace the stream.update permission is checked against; must own the tournament.",
            ),
        ),
    ),
    # ── admin: poller health ───────────────────────────────────────────────
    "rpc.stream.health": Op(response=stream_schemas.StreamPollHealthRead),
    "rpc.stream.ticks": Op(response=stream_schemas.StreamPollTickRead, response_array=True),
    # ── the community's broadcast ──────────────────────────────────────────
    "rpc.stream.cast_state": Op(response=cast_schemas.CastStateRead),
    "rpc.stream.cast_obs": Op(request=cast_schemas.CastObsReport),
    "rpc.stream.cast_control": Op(response=cast_schemas.CastControlRead),
    "rpc.stream.cast_update": Op(request=cast_schemas.CastUpdate, response=cast_schemas.CastStateRead),
    "rpc.stream.cast_invite": Op(response=cast_schemas.CastInviteRead),
    "rpc.stream.cast_live": Op(request=cast_schemas.CastLiveReport),
    # ── broadcast styles ───────────────────────────────────────────────────
    "rpc.stream.cast_current_style": Op(
        response=cast_style_schemas.CastStyleRead,
        query_params=(
            QueryParam(
                name="tournament_id",
                type="integer",
                description="Read the style this tournament renders instead of the one on air.",
            ),
        ),
    ),
    "rpc.stream.cast_styles": Op(response=cast_style_schemas.CastStyleSummaryRead, response_array=True),
    "rpc.stream.cast_style_create": Op(
        request=cast_style_schemas.CastStyleCreate, response=cast_style_schemas.CastStyleRead
    ),
    "rpc.stream.cast_style": Op(response=cast_style_schemas.CastStyleRead),
    "rpc.stream.cast_style_update": Op(
        request=cast_style_schemas.CastStyleUpdate, response=cast_style_schemas.CastStyleRead
    ),
    "rpc.stream.cast_style_delete": Op(),
    "rpc.stream.cast_assets": Op(response=cast_style_schemas.CastAssetRead, response_array=True),
    "rpc.stream.cast_asset_upload": Op(response=cast_style_schemas.CastAssetRead),
    "rpc.stream.cast_asset_delete": Op(),
    "rpc.stream.cast_tournament_style": Op(response=cast_style_schemas.CastTournamentStyleRead),
    "rpc.stream.cast_tournament_style_set": Op(
        request=cast_style_schemas.CastTournamentStyleWrite, response=cast_style_schemas.CastTournamentStyleRead
    ),
}
