"""Early size guard for ASR submissions.

Starlette receives the whole multipart body (spooling it into a temp file)
before the route function runs, so the 200MB check in
:class:`AsrAudioStorage` only fires after an oversized upload has already
been received in full. :class:`AsrUploadLimitRoute` rejects a declared
``Content-Length`` above the limit before the body is read. Chunked uploads
without a length still rely on the storage-side check.
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import Request, Response
from fastapi.routing import APIRoute

from stabledge_mh.config.asr_constants import (
    ASR_AUDIO_TOO_LARGE_MESSAGE,
    ASR_MAX_AUDIO_SIZE_BYTES,
    ASR_UPLOAD_FORM_OVERHEAD_BYTES,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

_HTTP_PAYLOAD_TOO_LARGE = 413
_MAX_DECLARED_BODY_BYTES = ASR_MAX_AUDIO_SIZE_BYTES + ASR_UPLOAD_FORM_OVERHEAD_BYTES


def reject_oversized_body(content_length: str | None) -> None:
    """Raise HTTP 413 when the declared body cannot fit the audio limit.

    A missing or unparsable header is left to the storage-side check.
    """
    if not content_length:
        return
    try:
        declared = int(content_length)
    except ValueError:
        return
    if declared > _MAX_DECLARED_BODY_BYTES:
        raise ValidationException(
            message=ASR_AUDIO_TOO_LARGE_MESSAGE,
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=_HTTP_PAYLOAD_TOO_LARGE,
        )


class AsrUploadLimitRoute(APIRoute):
    """``APIRoute`` that checks ``Content-Length`` before the form is parsed."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def guarded_handler(request: Request) -> Response:
            reject_oversized_body(request.headers.get("content-length"))
            return await handler(request)

        return guarded_handler


__all__ = ["AsrUploadLimitRoute", "reject_oversized_body"]
