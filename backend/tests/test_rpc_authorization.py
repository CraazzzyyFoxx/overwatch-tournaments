"""Every ``rpc.*`` handler says who may call it.

The gateway only authenticates: a route marked ``AuthRequired`` proves somebody is signed in, not that they may do this.
The worker's handler is the only place that decides, and one that forgets looks exactly like one that is meant for
everybody. So each handler must either reach a call from ``_CHECKS`` or be listed below with the reason it has none.

Pure AST: no broker, no database, no import of a worker. The walk follows calls inside the handler's own module (its
helpers, closures and the functions a factory registers) and stops there; a check made deeper, in a service, is a line
in ``_CHECKED_IN_SERVICE``.
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from functools import cache
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / "backend"

#: Calls that decide whether this caller may do this. Reading who the caller is (``actor``, ``_identity``) is not one.
_CHECKS = frozenset(
    """
    has_permission has_workspace_permission can_capability is_workspace_member is_workspace_admin
    require_permission require_superuser
    ensure_workspace_permission ensure_admin_panel_access require_workspace_permission require_tournament_id_permission
    _require_workspace_permission require_member require_admin_panel require_analytics_update require_analytics_owner
    require_ingest_principal mix_round_target require_grid_version_read_access
    ensure_tournament_viewable ensure_workspace_viewable workspace_viewable ensure_match_viewable ensure_room_viewable
    gate_tournament gate_workspace workspace_visible
    captain_seat acting_seat ensure_room_organizer ensure_organizer ensure_team_actor acts_for_any_team
    assert_may_edit_team assert_staff_of_team
    do_create do_get do_update do_delete do_list
    """.split()
)

# Reason -> subjects. A handler registered without a literal subject is named by ``<file>::<function>``.

#: Anyone may call these, signed in or not.
_PUBLIC = {
    "a catalog the site shows to everybody": """
        rpc.analytics.get_algorithm rpc.analytics.list_algorithms rpc.app.catalog.list rpc.app.catalog.get
        rpc.app.disciplines.list rpc.app.disciplines.metadata rpc.balancer.config
        rpc.tournament.pick_ban_rules_catalog
    """,
    "site-wide announcements; the caller only adds what they dismissed": "rpc.app.active_announcements",
    "public profiles and search; hidden workspaces and tournaments are left out of the query": """
        rpc.app.search rpc.app.users.list rpc.app.users.search rpc.app.users.by_name
    """,
    "a community's public card; the list and the slug page leave out the ones the caller may not see": """
        rpc.app.workspaces.list rpc.app.workspaces.get rpc.app.workspaces.by_slug rpc.app.workspaces.staff
        rpc.app.workspaces.by_host
    """,
    "public statistics; hidden workspaces and tournaments are left out of the query": """
        rpc.stats.achievements.get rpc.stats.achievements.users rpc.stats.statistics.players
        rpc.stats.statistics.season rpc.stats.statistics.records rpc.stats.statistics.maps rpc.stats.users.sub_roles
        rpc.tournament.lookup_tournaments rpc.tournament.statistics_history rpc.tournament.statistics_division
        rpc.tournament.statistics_overall rpc.tournament.list_tournaments rpc.tournament.tournaments_facets
        rpc.tournament.predictions_workspace_leaderboard
    """,
    "OBS scene pages, where nobody is signed in; a hidden tournament is never on air": """
        rpc.stream.cast_state rpc.stream.cast_obs rpc.stream.cast_current_style
    """,
    "the secret in the request is the credential (password, token, ticket, client secret, share link)": """
        rpc.identity.register rpc.identity.login rpc.identity.refresh rpc.identity.sso_exchange
        rpc.identity.oauth_providers rpc.identity.oauth_url rpc.identity.oauth_callback rpc.identity.oauth_link
        rpc.identity.validate_token rpc.identity.service_token rpc.identity.validate_service_token
        rpc.identity.invalidate_session rpc.balancer.custom.bot_lobby_callback rpc.stats.recap.card
        rpc.tournament.regteam_invite_preview
    """,
}

#: No gateway route: only another service can send these, after its own check.
_INTERNAL = {
    "discord-service acts for the member who pressed the button": """
        rpc.identity.discord_identity rpc.balancer.custom.self_current rpc.balancer.custom.open_active
        rpc.balancer.custom.hosted_active rpc.balancer.custom.discord_view
    """,
    "discord-service reads the voice channels to create": "rpc.tournament.voice_plan",
    "tournament-service asks for an individual Swiss round's teams": "rpc.balancer.round_teams",
    "tournament-service forwards an import it has authorized": "rpc.stats.ingest.fetch rpc.stats.ingest.fetch_list",
    "app-service asks for the guilds of the account it has authenticated": "rpc.identity.oauth_discord_guilds",
    "app-service reports a profile merge it ran, a membership it changed": """
        rpc.identity.rbac.finalize_profile_merge rpc.identity.workspace_member_changed
    """,
}

#: The caller's identity is the whole scope: no other account's row can be named, or naming one is refused.
_OWN_ACCOUNT = {
    "the caller's own inbox and delivery settings": """
        rpc.app.notifications_list rpc.app.notifications_mark_read rpc.app.notifications_delete
        rpc.app.notification_preferences_get rpc.app.notification_preferences_update
        rpc.app.notification_discord_dm_get rpc.app.notification_discord_dm_check
    """,
    "the caller's own profile, favorites and Discord servers": """
        rpc.app.users.me_social_list rpc.app.users.me_social_set_primary rpc.app.users.me_social_set_visibility
        rpc.app.users.me_set_stream_visibility rpc.app.users.me_set_sessions_visibility rpc.app.users.me_favorites_list
        rpc.app.users.me_favorite_add rpc.app.users.me_favorite_remove rpc.app.workspaces.my_discord_guilds
    """,
    "the caller's own saved preferences, views and recap": """
        rpc.balancer.prefs.get rpc.balancer.prefs.upsert rpc.tournament.saved_views rpc.stats.recap.catalog
        rpc.stats.recap.story rpc.stats.recap.community rpc.stats.recap.publish rpc.stats.recap.revoke
    """,
    "the caller's own account, sessions and sign-in methods": """
        rpc.identity.logout rpc.identity.logout_all rpc.identity.list_sessions rpc.identity.revoke_session
        rpc.identity.get_me rpc.identity.update_me rpc.identity.delete_me rpc.identity.set_password
        rpc.identity.me.avatar_set rpc.identity.me.avatar_delete rpc.identity.link_complete
        rpc.identity.oauth_connections rpc.identity.oauth_unlink
    """,
    "the caller's own player; linking and merging prove ownership of it first": """
        rpc.identity.player.link rpc.identity.player.unlink rpc.identity.player.linked
        rpc.identity.player.request_merge
    """,
    "the calling API key describes itself": "rpc.identity.api_key.self rpc.identity.api_key.self_quota",
    "invites addressed to the caller, or redeemed by their token": """
        rpc.tournament.regteam_my_invites rpc.tournament.regteam_accept rpc.tournament.regteam_decline
    """,
    "the caller leaves the team they are on": "rpc.tournament.regteam_leave",
}

#: The handler passes the caller on, and the named service refuses.
_CHECKED_IN_SERVICE = {
    "the handler compares the caller with the workspace's owner": "rpc.app.workspaces.owner_transfer",
    "the handler refuses without any of the five DashboardPermissions": "rpc.tournament.admin_dashboard",
    "balancer/jobs.py: the access policy's ensure_workspace_access": """
        rpc.balancer.jobs.create rpc.balancer.jobs.create_for_tournament rpc.balancer.jobs.status
        rpc.balancer.jobs.result rpc.balancer.balance
    """,
    "shared chat service: the caller's role in the room decides who reads, writes and moderates": """
        rpc.balancer.draft.chat_history rpc.balancer.draft.chat_post rpc.balancer.draft.chat_delete
        rpc.balancer.draft.chat_settings rpc.balancer.draft.chat_mute_set rpc.balancer.draft.chat_mute_clear
        rpc.tournament.encounter_chat_history rpc.tournament.encounter_chat_post rpc.tournament.encounter_chat_delete
        rpc.tournament.encounter_chat_settings rpc.tournament.encounter_chat_mute_set
        rpc.tournament.encounter_chat_mute_clear
    """,
    "identity api_keys.py: ensure_can_manage on the key's workspace": """
        rpc.identity.list_api_keys rpc.identity.create_api_key rpc.identity.update_api_key
        rpc.identity.revoke_api_key rpc.identity.api_key.quota_set rpc.identity.api_key.quota_usage
    """,
    "identity services/rbac: every method opens with its RBAC policy check": """
        rpc.identity.rbac.list_permissions rpc.identity.rbac.create_permission rpc.identity.rbac.delete_permission
        rpc.identity.rbac.list_roles rpc.identity.rbac.get_role rpc.identity.rbac.create_role
        rpc.identity.rbac.update_role rpc.identity.rbac.delete_role rpc.identity.rbac.list_auth_users
        rpc.identity.rbac.get_auth_user rpc.identity.rbac.assign_linked_player
        rpc.identity.rbac.remove_linked_player rpc.identity.rbac.delete_auth_user rpc.identity.rbac.assign_role
        rpc.identity.rbac.remove_role rpc.identity.rbac.get_user_roles rpc.identity.rbac.list_user_denies
        rpc.identity.rbac.add_user_deny rpc.identity.rbac.remove_user_deny
        rpc.identity.rbac.list_oauth_connections rpc.identity.rbac.list_sessions
        rpc.identity.rbac.delete_oauth_connection
    """,
    "stats ingest: log.read / log.update in the job's workspace, or the uploading API key": """
        rpc.stats.ingest.get rpc.stats.ingest.bind rpc.stats.ingest.suggestion
        rpc.stats.ingest.game_observation
    """,
    "the game's collection handler: rank.* permission, the caller's own player, or a public read": """
        stats-service/src/rpc/rank.py::_handle
    """,
    "cast.py invite: a player of the match; cast_live.py report: a caster or the match's captain": """
        rpc.stream.cast_invite rpc.stream.cast_live
    """,
    "registration teams service: the team's captain or manager": """
        rpc.tournament.regteam_invite rpc.tournament.regteam_invite_revoke rpc.tournament.regteam_kick
        rpc.tournament.regteam_transfer_captain rpc.tournament.regteam_disband rpc.tournament.regteam_rename
        rpc.tournament.regteam_place_member rpc.tournament.regteam_set_manager rpc.tournament.regteam_extend_invite
        rpc.tournament.regteam_lock rpc.tournament.regteam_check_in rpc.tournament.regteam_cover_subscription
    """,
    "scrim/service.py: a member of the workspace, and the room's own people": """
        rpc.tournament.scrim_create rpc.tournament.scrim_get rpc.tournament.scrim_list_mine
        rpc.tournament.scrim_claim rpc.tournament.scrim_close
    """,
}

_FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)
_SCOPE = (*_FUNCTION, ast.Module, ast.ClassDef, ast.Lambda)


def _listed(*groups: dict[str, str]) -> list[str]:
    return [subject for group in groups for subjects in group.values() for subject in subjects.split()]


def _is_subscriber(node: ast.AST) -> bool:
    return isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "subscriber"


class _Module:
    """One worker source file: its rpc registrations and what each handler calls."""

    def __init__(self, path: Path) -> None:
        self.name = path.relative_to(BACKEND).as_posix()
        self.tree = ast.parse(path.read_text(encoding="utf-8"))
        self.parents = {child: node for node in ast.walk(self.tree) for child in ast.iter_child_nodes(node)}
        self.functions: dict[tuple[ast.AST, str], ast.AST] = {}
        for node in ast.walk(self.tree):
            if isinstance(node, _FUNCTION) and not any(map(_is_subscriber, node.decorator_list)):
                self.functions[self._scope(node), node.name] = node
        self.strings = {
            target.id: node.value.value
            for node in self.tree.body
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant)
            for target in node.targets
            if isinstance(target, ast.Name) and isinstance(node.value.value, str)
        }

    def _scope(self, node: ast.AST) -> ast.AST:
        node = self.parents[node]
        while not isinstance(node, _SCOPE):
            node = self.parents[node]
        return node

    def _lookup(self, node: ast.AST, name: str) -> ast.AST | None:
        """The function ``name`` means at ``node``, by Python's scoping; ``None`` when it is not of this module."""
        while node in self.parents:
            node = self._scope(node)
            if (node, name) in self.functions:
                return self.functions[node, name]
        return None

    def _calls(self, *roots: ast.AST) -> set[str]:
        calls: set[str] = set()
        todo, seen = list(roots), set(roots)
        while todo:
            for node in ast.walk(todo.pop()):
                if isinstance(node, ast.Call):
                    calls.add(getattr(node.func, "attr", getattr(node.func, "id", "")))
                elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
                    helper = self._lookup(node, node.id)
                    if helper is not None and helper not in seen:
                        seen.add(helper)
                        todo.append(helper)
        return calls

    def _subject(self, call: ast.Call, handler: str) -> str | None:
        """The subject, or ``None`` for an event or job queue (a ``RabbitQueue``, never an ``rpc.*`` name)."""
        queue = call.args[0]
        if isinstance(queue, ast.Name):
            if queue.id in self.strings:
                return self.strings[queue.id]
            return None if queue.id.isupper() else f"{self.name}::{handler}"
        if isinstance(queue, ast.Constant):
            return str(queue.value)
        return ast.unparse(queue) if isinstance(queue, ast.JoinedStr) else None

    def handlers(self) -> Iterator[tuple[str, set[str]]]:
        for node in ast.walk(self.tree):
            if isinstance(node, _FUNCTION):
                for call in filter(_is_subscriber, node.decorator_list):
                    if subject := self._subject(call, node.name):
                        yield subject, self._calls(node)
            elif isinstance(node, ast.Call) and _is_subscriber(node.func):
                if subject := self._subject(node.func, ast.unparse(node.args[0])):
                    yield subject, self._calls(*node.args)


@cache
def _handlers() -> dict[str, set[str]]:
    """Subject -> the names it calls, for every rpc subscriber of every service."""
    found: dict[str, set[str]] = {}
    for service in sorted(BACKEND.glob("*-service")):
        for path in sorted((*service.glob("*.py"), *(service / "src").rglob("*.py"))):
            if "subscriber(" in path.read_text(encoding="utf-8"):
                found.update(_Module(path).handlers())
    return found


def test_the_walk_sees_every_service() -> None:
    """Guards the guard: a registration style the walk does not read would pass unnoticed."""
    services = {path.name.removesuffix("-service") for path in BACKEND.glob("*-service")}
    assert {subject.split(".")[1] for subject in _handlers() if subject.startswith("rpc.")} == services


def test_every_rpc_handler_checks_its_caller_or_says_why_not() -> None:
    listed = set(_listed(_PUBLIC, _INTERNAL, _OWN_ACCOUNT, _CHECKED_IN_SERVICE))
    unchecked = sorted(s for s, calls in _handlers().items() if not calls & _CHECKS and s not in listed)
    assert not unchecked, (
        f"These rpc handlers never check whether the caller may use them: {unchecked}. Call a permission or visibility "
        "check in the handler (ensure_workspace_permission, require_superuser, ensure_tournament_viewable, ...; see "
        "_CHECKS). If the handler is right without one, add its subject to _PUBLIC, _INTERNAL, _OWN_ACCOUNT or "
        f"_CHECKED_IN_SERVICE in {Path(__file__).name} with the reason."
    )


def test_the_exceptions_are_real_and_needed() -> None:
    """An entry outlives its handler, or the handler got its check: either way the line would hide the next mistake."""
    listed = _listed(_PUBLIC, _INTERNAL, _OWN_ACCOUNT, _CHECKED_IN_SERVICE)
    assert len(listed) == len(set(listed)), "a subject is listed twice"
    handlers = _handlers()
    assert [s for s in listed if s not in handlers] == [], "no such handler: remove the entry"
    assert [s for s in listed if handlers[s] & _CHECKS] == [], "the handler checks its caller itself: remove the entry"


def test_internal_handlers_have_no_gateway_route() -> None:
    sources = "".join(
        path.read_text(encoding="utf-8")
        for path in (REPO / "gateway").rglob("*.go")
        if not path.name.endswith("_test.go")
    )
    assert [s for s in _listed(_INTERNAL) if f'"{s}"' in sources] == []


def test_an_unchecked_handler_is_caught(tmp_path: Path, monkeypatch) -> None:
    """Both registration styles, and a sibling handler's check does not count for this one."""
    monkeypatch.setitem(globals(), "BACKEND", tmp_path)
    path = tmp_path / "rpc.py"
    path.write_text(
        """
def register(broker):
    @broker.subscriber("rpc.x.checked")
    async def _checked(data, msg):
        async def op(session):
            gate(data)
        return await run(op)

    @broker.subscriber("rpc.x.forgot")
    async def _forgot(data, msg):
        async def op(session):
            return actor(data)
        return await run(op)

    broker.subscriber("rpc.x.bound")(wrap(write))

def gate(data):
    ensure_workspace_permission(actor(data))

def write(session, data):
    return save(actor(data))
"""
    )
    checked = {subject: bool(calls & _CHECKS) for subject, calls in _Module(path).handlers()}
    assert checked == {"rpc.x.checked": True, "rpc.x.forgot": False, "rpc.x.bound": False}
