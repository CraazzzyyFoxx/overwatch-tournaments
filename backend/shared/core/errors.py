from typing import Self

from pydantic import BaseModel

__all__ = (
    "ApiExc",
    "BaseAPIException",
    "ApiHTTPException",
    "Refusal",
)


class Refusal(str):
    """A refusal's English text that also names itself, so a client can say it in the reader's language.

    ``HTTPException(409, Refusal("grid_in_use", f"Cannot delete grid: {n} tournament(s) use its versions", count=n))``

    It stays the plain ``str`` every reader of ``exc.detail`` expects (logs, ``job.error``, the bot);
    ``shared.rpc.common.http_error`` lifts ``code``, ``field`` and ``values`` into ``details["fields"]``. ``values``
    are the numbers and names the translated sentence needs.
    """

    code: str
    field: str | None
    values: dict[str, str | int | float | bool | None]

    def __new__(
        cls, code: str, text: str, *, field: str | None = None, **values: str | int | float | bool | None
    ) -> Self:
        self = super().__new__(cls, text)
        self.code = code
        self.field = field
        self.values = values
        return self


class ApiExc(BaseModel):
    msg: str
    code: str
    #: The answer key (or schema path) the error is about, when there is one.
    field: str | None = None


class BaseAPIException(Exception):
    """Framework-neutral HTTP-ish error raised across the RPC + service layers.

    Mirrors the ``fastapi.HTTPException`` constructor (``status_code`` / ``detail``
    / ``headers``) so the RPC envelope helpers can map ``status_code`` to an error
    code (``status_to_code``) and flatten ``detail`` to a message — without the
    codebase importing FastAPI. RPC-path modules import this as ``HTTPException``
    (``from shared.core.errors import BaseAPIException as HTTPException``) so the
    existing ``raise HTTPException(...)`` / ``except HTTPException`` sites are
    drop-in unchanged.
    """

    def __init__(
        self,
        status_code: int,
        detail: object = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.status_code = status_code
        self.detail = detail
        self.headers = headers
        super().__init__(detail)


class ApiHTTPException(BaseAPIException):
    def __init__(
        self,
        status_code: int,
        detail: list[ApiExc],
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(
            status_code=status_code,
            detail=[e.model_dump(mode="json") for e in detail],
            headers=headers,
        )
