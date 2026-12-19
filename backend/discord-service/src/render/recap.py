"""The yearly recap announcement -> its Discord card. No session.

stats-service files the row (``stats-service/src/services/recap_announcement.py``) with the text and link already
written; this only dresses them. Like every card, each interpolated value is escaped and clipped, and the link must
point at this deployment's own site -- a payload can never turn the platform's post into a link elsewhere.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from src.render.card import DiscordCard, DiscordLinkButton
from src.render.notifications import _escape
from src.ui import TEAL, emoji

__all__ = ("KIND", "render_recap")

KIND = "recap.announcement"


class _Payload(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=1000)
    url: str = Field(max_length=512, pattern=r"^https?://")
    label: str = Field(min_length=1, max_length=80)


def render_recap(payload: Any, *, site_url: str) -> DiscordCard | None:
    """The card for one announcement; ``None`` when the payload is unusable or its link leaves ``site_url``."""
    if not isinstance(payload, Mapping):
        return None
    try:
        body = _Payload.model_validate(dict(payload))
    except ValidationError:
        return None
    if not body.url.startswith(f"{site_url.rstrip('/')}/"):
        return None
    return DiscordCard(
        accent_color=TEAL,
        text=f"### {emoji('info')} {_escape(body.title)}\n{_escape(body.text)}",
        rows=[[DiscordLinkButton(label=body.label, url=body.url, emoji="link")]],
    )
