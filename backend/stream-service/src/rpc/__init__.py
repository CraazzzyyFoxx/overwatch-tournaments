"""Typed RPC handlers served by the gateway (``rpc.stream.*``).

Each module exposes ``register(broker, logger)``, wired from ``serve.py``.

| subject | auth | HTTP route |
|---|---|---|
| ``rpc.stream.tournament_streams`` | none | ``GET /api/v1/streams/tournament/{tournament_id}`` |
| ``rpc.stream.tournament_vods`` | none | ``GET /api/v1/streams/tournament/{tournament_id}/vods`` |
| ``rpc.stream.encounter_vods`` | none | ``GET /api/v1/streams/encounter/{encounter_id}/vods`` |
| ``rpc.stream.encounter_live`` | none | ``GET /api/v1/streams/encounter/{encounter_id}/live`` |
| ``rpc.stream.repoll`` | ``stream.update`` | ``POST /api/v1/streams/tournament/{tournament_id}/repoll`` |
| ``rpc.stream.cast_state`` | none | ``GET /api/v1/streams/cast/{workspace_id}`` |
| ``rpc.stream.cast_obs`` | none | ``POST /api/v1/streams/cast/{workspace_id}/obs`` |
| ``rpc.stream.cast_control`` | ``cast.control`` | ``GET /api/v1/streams/cast/{workspace_id}/control`` |
| ``rpc.stream.cast_update`` | ``cast.control`` | ``PATCH /api/v1/streams/cast/{workspace_id}/control`` |
| ``rpc.stream.cast_invite`` | a player of the match | ``GET /api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/invite`` |
| ``rpc.stream.cast_live`` | a captain of the match, ``log.create`` or ``cast.control`` | ``POST /api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/live`` |
| ``rpc.stream.cast_current_style`` | none | ``GET /api/v1/streams/cast/{workspace_id}/style`` |
| ``rpc.stream.cast_style*``, ``cast_styles`` | ``cast.style`` | ``/api/v1/streams/cast/{workspace_id}/styles[/{style_id}]`` |
| ``rpc.stream.cast_asset*`` | ``cast.style`` | ``/api/v1/streams/cast/{workspace_id}/assets[/{asset_id}]`` |
| ``rpc.stream.cast_tournament_style*`` | ``cast.style`` | ``/api/v1/streams/cast/{workspace_id}/tournaments/{tournament_id}/style`` |

Queue ownership rule: every ``rpc.stream.*`` queue has exactly one owning
process (``stream-svc``).
"""
