"""Endpoint URLs under a fixed version segment of a provider ``base_url``.

Generic string rule shared by an adapter package and the diagnostic URL
helpers of the application services, so the services need not import the
adapter package: strip a trailing ``/chat/completions`` or ``/responses``,
make sure the base ends with the version segment, then append the endpoint.
"""

from __future__ import annotations

#: Version segment of endpoints that live under ``<host>/api/v3``.
API_V3_SEGMENT = "/api/v3"

_ENDPOINT_TAILS = ("/chat/completions", "/responses")


def url_under_version(base_url: str, version_segment: str, endpoint: str) -> str:
    """``<base>/<version_segment><endpoint>``, tolerating either already present."""
    clean = base_url.rstrip("/")
    for tail in _ENDPOINT_TAILS:
        if clean.endswith(tail):
            clean = clean[: -len(tail)]
            break
    if not clean.endswith(version_segment):
        clean = f"{clean}{version_segment}"
    return f"{clean}{endpoint}"


__all__ = ["API_V3_SEGMENT", "url_under_version"]
