"""The invite-audit columns an insert may leave out, and the one that must never be null.

``revoked_by``/``revoked_at`` exist because a captain and an ORGANIZER can both withdraw an offer, and after the fact
the two are otherwise indistinguishable. ``revoked_by_organizer`` is written by the entry point that knows, as comparing
the revoker against "the captain" is a lie once captaincy has transferred. ``invite_cap_reset_at``/``_by`` are a
watermark, so the cumulative cap can be forgiven without deleting the rows that explain why it was hit.
"""

from __future__ import annotations

from shared import models

INVITE_COLUMNS = ("revoked_by", "revoked_at", "revoked_by_organizer")
TEAM_COLUMNS = ("invite_cap_reset_at", "invite_cap_reset_by")


def test_every_column_is_optional_or_defaulted() -> None:
    invite = models.RegistrationTeamInvite.__table__.columns
    team = models.RegistrationTeam.__table__.columns

    for column in (*(invite[name] for name in INVITE_COLUMNS), *(team[name] for name in TEAM_COLUMNS)):
        assert column.nullable or column.server_default is not None, column.name


def test_the_provenance_flag_defaults_to_false_rather_than_null() -> None:
    """Three-valued provenance would be a trap: NULL would mean both "not revoked" and "revoked, source unknown"."""
    column = models.RegistrationTeamInvite.__table__.columns["revoked_by_organizer"]

    assert not column.nullable
    assert column.server_default is not None
