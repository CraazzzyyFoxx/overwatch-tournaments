from pydantic import BaseModel

from shared.schemas.user import SocialAccountRead, UserRead

__all__ = (
    "UserRead",
    "SocialAccountRead",
    "UserUpdate",
)


class UserUpdate(BaseModel):
    name: str
