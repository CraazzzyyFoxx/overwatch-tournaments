from pydantic import BaseModel

__all__ = ("FavoritePlayerItem", "UserSearch")


class UserSearch(BaseModel):
    id: int
    name: str


class FavoritePlayerItem(BaseModel):
    id: int
    name: str
    avatar_url: str | None = None
