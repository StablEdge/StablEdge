from __future__ import annotations

import httpx


class BrowserToolError(RuntimeError):
    """Raised when a Security Gateway browser_tool route returns a structured error."""


def _extract_gateway_error(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except Exception:
        body = None
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, dict):
            message = error.get("message")
            if message:
                return str(message)
    return f"HTTP {resp.status_code}"


_ERROR_BODY_MAX_CHARS = 600


def _raise_with_body(resp: httpx.Response) -> None:
    """Raise HTTPStatusError while preserving the gateway's structured body."""
    if resp.is_success:
        return
    body = resp.text.strip()
    if len(body) > _ERROR_BODY_MAX_CHARS:
        body = body[:_ERROR_BODY_MAX_CHARS] + "…"
    message = f"{resp.status_code} {resp.reason_phrase} for url '{resp.url}': {body}"
    raise httpx.HTTPStatusError(message, request=resp.request, response=resp)
