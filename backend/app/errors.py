"""Error type and helpers for the `{error, message}` wire format."""
from __future__ import annotations

from fastapi import HTTPException

_CODES = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    413: "too_large",
    415: "unsupported_media_type",
    422: "validation_error",
    429: "too_many_requests",
}


class ApiError(HTTPException):
    def __init__(self, status_code: int, message: str, code: str | None = None) -> None:
        super().__init__(status_code=status_code, detail=message)
        self.code = code or code_for(status_code)


def code_for(status_code: int) -> str:
    return _CODES.get(status_code, "error" if status_code < 500 else "server_error")


def not_found(what: str = "resource") -> ApiError:
    return ApiError(404, f"{what} not found")
