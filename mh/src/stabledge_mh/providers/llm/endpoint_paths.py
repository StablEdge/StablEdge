"""Join a configured base URL with a versioned endpoint path (P-012).

Services and local servers document their OpenAI- or Anthropic-compatible base
URL in two shapes: the bare origin (``https://api.example.com``) or with the
version already in it (``http://127.0.0.1:11434/v1``,
``https://gw.example.com/api/v1``, ``https://gw.example.com/api/v3``).
Appending ``/v1/chat/completions`` to the second shape gives ``/v1/v1/...``
or ``/api/v3/v1/...`` and the upstream answers 404.

The rule is about the URL shape only, never about a vendor: when the last path
segment of the base URL is a version segment (``v1``, ``v3``, ``v1beta``), the
endpoint path's own leading version is dropped.

Users also paste the full endpoint URL copied from a console
(``https://gw.example.com/api/v3/responses``) where the service address is
expected. A base URL ending with a known endpoint path (chat completions,
completions, responses, messages) has that tail removed before joining, so the
same address works for every endpoint type.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

_VERSION_SEGMENT = re.compile(r"^v\d+[a-z]*$", re.IGNORECASE)
_LEADING_VERSION = re.compile(r"^/v\d+[a-z]*(?=/)", re.IGNORECASE)
# Endpoint tails recognised on a pasted base URL; longer tails first so
# ``/chat/completions`` is not cut down to ``/chat``.
_ENDPOINT_TAILS: tuple[str, ...] = ("/chat/completions", "/completions", "/responses", "/messages")


def strip_endpoint_suffix(base_url: str) -> str:
    """Service address of ``base_url``: a trailing known endpoint path removed.

    ``https://gw.example.com/api/v3/responses`` -> ``https://gw.example.com/api/v3``.
    URLs with a query or fragment, or without such a tail, come back only trimmed
    of whitespace and trailing slashes.

    :param base_url: configured base URL, possibly a full endpoint URL.
    :return: the base URL without the endpoint tail.
    """
    cleaned = base_url.strip().rstrip("/")
    parts = urlsplit(cleaned)
    if not cleaned or parts.query or parts.fragment:
        return cleaned
    lowered = parts.path.lower()
    for tail in _ENDPOINT_TAILS:
        if lowered.endswith(tail):
            return cleaned[: len(cleaned) - len(tail)].rstrip("/")
    return cleaned


def join_versioned_endpoint(
    base_url: str,
    endpoint_path: str,
    full_paths: tuple[str, ...] = (),
) -> str:
    """Full POST URL for ``endpoint_path`` (e.g. ``/v1/chat/completions``) under ``base_url``.

    * empty ``base_url`` -> ``endpoint_path`` (callers reject it later);
    * ``base_url`` already ends with ``endpoint_path`` or one of ``full_paths``
      -> ``base_url`` unchanged;
    * ``base_url`` ends with another known endpoint path -> that tail is removed
      first (:func:`strip_endpoint_suffix`), then the rules below apply;
    * the last path segment of ``base_url`` is a version segment
      -> ``base_url`` + ``endpoint_path`` without its leading version;
    * otherwise -> ``base_url`` + ``endpoint_path``.
    """
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        return endpoint_path
    path = urlsplit(cleaned).path.rstrip("/")
    lowered = path.lower()
    for full_path in (endpoint_path, *full_paths):
        if lowered.endswith(full_path.lower()):
            return cleaned
    cleaned = strip_endpoint_suffix(cleaned)
    path = urlsplit(cleaned).path.rstrip("/")
    last_segment = path.rsplit("/", 1)[-1]
    if _VERSION_SEGMENT.match(last_segment):
        return f"{cleaned}{_LEADING_VERSION.sub('', endpoint_path, count=1)}"
    return f"{cleaned}{endpoint_path}"
