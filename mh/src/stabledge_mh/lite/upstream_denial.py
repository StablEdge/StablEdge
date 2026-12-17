"""Recognise a request the host refused to send (component mode).

In component mode (:mod:`app.lite.component`) the sidecar transport refuses a
request by raising an exception with ``.denied = True``, a ``.code`` (for
example ``ORIGIN_NOT_TRUSTED``) and an optional ``.origin``. It reaches Lite
code wrapped in whatever the caller's HTTP stack made of it (an
``httpx.HTTPError``, an SDK connection error ...). Lite never imports the
component; it only looks for that duck-typed marker on the cause / context
chain, so a refusal is reported as such instead of as "could not connect".
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

DENIAL_FALLBACK_CODE: Final[str] = "UPSTREAM_DENIED"
_MAX_CHAIN: Final[int] = 16


@dataclass(frozen=True, slots=True)
class UpstreamDenial:
    code: str
    message: str
    origin: str | None


def denial_of(exc: BaseException | None) -> UpstreamDenial | None:
    """The host (or placement) denial on ``exc``'s cause / context chain, if any."""
    seen: set[int] = set()
    pending = [exc]
    while pending and len(seen) < _MAX_CHAIN:
        current = pending.pop(0)
        if current is None or id(current) in seen:
            continue
        seen.add(id(current))
        if getattr(current, "denied", False) is True:
            code = getattr(current, "code", None)
            origin = getattr(current, "origin", None)
            return UpstreamDenial(
                code=code if isinstance(code, str) and code else DENIAL_FALLBACK_CODE,
                message=str(current) or str(code),
                origin=origin if isinstance(origin, str) and origin else None,
            )
        pending.extend((current.__cause__, current.__context__))
    return None


__all__ = ["DENIAL_FALLBACK_CODE", "UpstreamDenial", "denial_of"]
