"""Who the draft room lets in — ``DraftChatAccess`` only.

The resolver answers a domain question and nothing else; every room POLICY rule
on top of it (spectator read toggle, mutes, throttle, delete rights) is
``ChatService``'s and is pinned once in ``backend/tests/test_chat_service.py``.
So the two collaborators that are not the resolver -- the repositories and the
shared hidden-tournament gate -- are substituted here, and what is left is the
decision this module actually owns.
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"
for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from shared.core.errors import BaseAPIException as HTTPException  # noqa: E402
from shared.services.chat import SPECTATOR_ROLE, ChatRoom  # noqa: E402
from src.services.draft import chat_access  # noqa: E402

SESSION_ID = 42
OTHER_SESSION_ID = 43
WORKSPACE_ID = 5

# ``has_admin_panel_access`` is the staff gate, NOT ``is_workspace_member``: a
# workspace_member row exists for every tournament registrant, so ROSTER is a
# player who must stay a spectator here.
CAPTAIN = SimpleNamespace(id=7, username="cap_account", has_admin_panel_access=lambda _ws: False)
STAFF = SimpleNamespace(id=1, username="organizer", has_admin_panel_access=lambda ws: ws == WORKSPACE_ID)
VIEWER = SimpleNamespace(id=99, username="viewer", has_admin_panel_access=lambda _ws: False)
ROSTER = SimpleNamespace(
    id=100,
    username="player",
    # Read-only workspace ``player`` role: on the roster, no
    # non-read grant anywhere.
    has_admin_panel_access=lambda _ws: False,
    is_workspace_member=lambda ws: ws == WORKSPACE_ID,
)


class _Sessions:
    async def get(self, _session: Any, id: int) -> Any:
        if id not in (SESSION_ID, OTHER_SESSION_ID):
            return None
        return SimpleNamespace(id=id, tournament_id=11, custom_game_id=None, workspace_id=WORKSPACE_ID)


class _Teams:
    """``CAPTAIN`` captains a team of ``captained_session`` and nothing else."""

    def __init__(self, captained_session: int) -> None:
        self.captained_session = captained_session

    async def list_by_session(self, _session: Any, session_id: int) -> list[Any]:
        captain_id = CAPTAIN.id if session_id == self.captained_session else None
        return [SimpleNamespace(captain_auth_user_id=captain_id)]


async def _tournament_names(_session: Any, *, auth_user: Any, tournament_id: int) -> str:
    """The captain registered for THIS draft's tournament (11) as a BattleTag."""
    if auth_user.id == CAPTAIN.id and tournament_id == 11:
        return "Pharah#2112"
    return auth_user.username


def _access(*, captained_session: int = SESSION_ID) -> chat_access.DraftChatAccess:
    return chat_access.DraftChatAccess(
        sessions_repo=_Sessions(),
        teams_repo=_Teams(captained_session),
    )


async def _viewable(*_args: Any, **_kwargs: Any) -> Any:
    return SimpleNamespace(id=11)


class DraftChatAccessTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        # The hidden-tournament gate is shared and tested where it lives; here
        # it is the "this room is viewable at all" precondition.
        for patcher in (
            patch.object(chat_access, "ensure_tournament_viewable", _viewable),
            patch.object(chat_access, "tournament_display_name", _tournament_names),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.room = ChatRoom.draft(SESSION_ID)

    async def test_captain_of_this_session_writes_as_captain(self) -> None:
        membership = await _access().resolve(object(), CAPTAIN, self.room)

        self.assertEqual(membership.role, "captain")
        self.assertTrue(membership.can_write)
        self.assertFalse(membership.can_moderate)
        # The tag registered for the draft's tournament, not the account's site name.
        self.assertEqual(membership.display_name, "Pharah#2112")

    async def test_captain_of_another_session_is_only_a_spectator_here(self) -> None:
        """R3: the room is the session. Captaining a re-seeded draft, or the
        next tournament's, buys nothing in this conversation."""
        membership = await _access(captained_session=OTHER_SESSION_ID).resolve(object(), CAPTAIN, self.room)

        self.assertEqual(membership.role, SPECTATOR_ROLE)
        self.assertFalse(membership.can_write)

    async def test_workspace_organizer_moderates(self) -> None:
        membership = await _access().resolve(object(), STAFF, self.room)

        self.assertEqual(membership.role, "staff")
        self.assertTrue(membership.can_write)
        self.assertTrue(membership.can_moderate)
        # Staff need not be a player: the auth account's name is the floor.
        self.assertEqual(membership.display_name, "organizer")

    async def test_plain_workspace_member_is_only_a_spectator(self) -> None:
        """Registering for a tournament creates a workspace_member row and the
        baseline ``member`` role, which must not confer moderation."""
        membership = await _access().resolve(object(), ROSTER, self.room)

        self.assertEqual(membership.role, SPECTATOR_ROLE)
        self.assertFalse(membership.can_write)
        self.assertFalse(membership.can_moderate)

    async def test_anonymous_visitor_is_a_spectator(self) -> None:
        membership = await _access().resolve(object(), None, self.room)

        self.assertEqual(membership.role, SPECTATOR_ROLE)
        self.assertFalse(membership.can_write)
        self.assertFalse(membership.can_moderate)

    async def test_signed_in_outsider_is_a_spectator(self) -> None:
        membership = await _access().resolve(object(), VIEWER, self.room)

        self.assertEqual(membership.role, SPECTATOR_ROLE)
        self.assertFalse(membership.can_write)

    async def test_unknown_session_is_not_found_like_a_hidden_one(self) -> None:
        with self.assertRaises(HTTPException) as caught:
            await _access().resolve(object(), STAFF, ChatRoom.draft(404404))

        self.assertEqual(caught.exception.status_code, 404)


class _MixSessions:
    async def get(self, _session: Any, id: int) -> Any:
        return SimpleNamespace(id=id, tournament_id=None, custom_game_id=77, workspace_id=WORKSPACE_ID)


class MixDraftChatAccessTests(IsolatedAsyncioTestCase):
    """A mix draft room (spec §4.4): watched by anyone, its hosts moderate, its captains write. A hidden community's is
    ``test_hidden_community_mixes_db``'s."""

    def _session(self) -> Any:
        return SimpleNamespace(scalar=AsyncMock(return_value=False))  # the community is not hidden

    def _access(self) -> chat_access.DraftChatAccess:
        return chat_access.DraftChatAccess(sessions_repo=_MixSessions(), teams_repo=_Teams(SESSION_ID))

    async def test_a_mix_host_moderates_and_a_captain_writes_under_their_account_name(self) -> None:
        async def hosts(_session: Any, auth_user: Any, custom_game_id: int) -> bool:
            return auth_user is STAFF and custom_game_id == 77

        with patch.object(chat_access, "is_mix_host", hosts):
            staff = await self._access().resolve(self._session(), STAFF, ChatRoom.draft(SESSION_ID))
            captain = await self._access().resolve(self._session(), CAPTAIN, ChatRoom.draft(SESSION_ID))

        self.assertEqual(("staff", True, "organizer"), (staff.role, staff.can_moderate, staff.display_name))
        self.assertEqual(("captain", True, "cap_account"), (captain.role, captain.can_write, captain.display_name))

    async def test_anybody_else_watches_a_visible_communitys_mix_draft(self) -> None:
        async def no_hosts(*_args: Any) -> bool:
            return False

        with patch.object(chat_access, "is_mix_host", no_hosts):
            anonymous = await self._access().resolve(self._session(), None, ChatRoom.draft(SESSION_ID))
            viewer = await self._access().resolve(self._session(), VIEWER, ChatRoom.draft(SESSION_ID))

        self.assertEqual((SPECTATOR_ROLE, SPECTATOR_ROLE), (anonymous.role, viewer.role))
