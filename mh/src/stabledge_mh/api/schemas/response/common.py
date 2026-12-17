from typing import Any

from pydantic import BaseModel


class CommonResponse(BaseModel):
    success: bool
    error_code: str | None = None
    message: str | None = None
    trace_id: str | None = None
    request_id: str | None = None
    upstream_error: dict[str, Any] | None = None
