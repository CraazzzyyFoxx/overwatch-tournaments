"""Every foreign key to a player or a workspace member has a decision in the merge.

The merge deletes the source player, so the database empties whatever still points at it: silently, by ``CASCADE`` or
``SET NULL``. A new table that names a person has to be listed in ``src.services.admin.user_merge``.
"""

from unittest import TestCase

from shared import models
from shared.core.db import Base
from shared.models.identity.rbac import user_roles
from shared.repository.auth_merge import CREDENTIAL_TABLES, RESOURCES
from src.services.admin import user_merge


class UserMergeCoverageTests(TestCase):
    def test_every_reference_to_a_player_or_a_member_is_moved_or_dropped_on_purpose(self) -> None:
        moved = {
            user_merge.reference_key(column)
            for column, _ in (*user_merge.PLAYER_REFERENCES, *user_merge.MEMBER_REFERENCES)
        }
        decided = moved | user_merge.MOVED_BY_A_STEP | user_merge.DROPPED_ON_PURPOSE.keys()
        references = {
            f"{table.fullname}.{key.parent.name}"
            for table in Base.metadata.tables.values()
            for key in table.foreign_keys
            if key.target_fullname in ("players.user.id", "workspace_member.id")
        }
        self.assertEqual(set(), references - decided, "a player merge would silently lose these")

    def test_every_table_that_goes_with_a_sign_in_account_has_a_rule(self) -> None:
        """One without a rule is not lost: it blocks the merge of everybody who owns a row there."""
        decided = {*RESOURCES, *CREDENTIAL_TABLES, models.OAuthConnection.__table__, user_roles}
        owned = {
            table
            for table in Base.metadata.tables.values()
            for key in table.foreign_keys
            if key.target_fullname == "auth.user.id" and key.ondelete == "CASCADE"
        }
        self.assertEqual([], sorted(table.fullname for table in owned - decided))
