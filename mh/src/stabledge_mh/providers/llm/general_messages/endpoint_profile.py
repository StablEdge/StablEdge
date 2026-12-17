"""Runtime endpoint profiles for vendors that reuse the general-messages stack.

Some vendors expose an Anthropic-Messages-compatible endpoint next to their
OpenAI-compatible one, under a different path prefix of the same host (e.g.
MiMo: ``https://api.xiaomimimo.com/v1`` for OpenAI wire,
``https://api.xiaomimimo.com/anthropic`` for Anthropic wire). The API key row
only stores one ``base_url``, so the general-messages adapter needs an explicit,
testable rule to derive the Anthropic base URL from it.

A :class:`MessagesEndpointProfile` captures every per-runtime difference the
adapter honours:

* ``base_url_rewrite`` — explicit suffix rewrite of the credential base URL
  (see :func:`derive_messages_base_url`).
* ``auth_style_override`` — auth header style forced by the runtime catalog
  (``"bearer"`` / ``"x_api_key"``) instead of ``credential.anthropic_api_auth``.
* ``thinking_type_only`` — vendor accepts only ``thinking.type`` in
  ``{"enabled","disabled"}``; ``adaptive`` is mapped to ``enabled`` and
  ``budget_tokens`` / ``display`` are stripped.

Profiles are plain frozen dataclasses; the default adapter (``profile=None``)
keeps the historical general-messages behaviour byte-for-byte, so
GENERAL_MESSAGES / SIMPLETEST_MESSAGES and the relay channels are unaffected.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger

from .client_factory import resolve_messages_post_url
from .constants import (
    BODY_KEY_THINKING,
    MESSAGES_API_PATH,
    THINKING_TYPE_ADAPTIVE,
    THINKING_TYPE_DISABLED,
    THINKING_TYPE_ENABLED,
)

logger = get_logger("model_hub.general_messages")

_THINKING_KEY_TYPE = "type"
_THINKING_ACTIVE_TYPES: frozenset[str] = frozenset({THINKING_TYPE_ENABLED, THINKING_TYPE_ADAPTIVE})


@dataclass(frozen=True, slots=True)
class BaseUrlSuffixRewrite:
    """Rewrite a credential base URL path suffix ``from_suffix`` → ``to_suffix``.

    :ivar from_suffix: path suffix of the OpenAI-wire base URL (e.g. ``"/v1"``).
    :ivar to_suffix: path suffix of the Anthropic-wire base URL (e.g. ``"/anthropic"``).
    """

    from_suffix: str
    to_suffix: str


@dataclass(frozen=True, slots=True)
class MessagesEndpointProfile:
    """Per-runtime endpoint profile consumed by ``GeneralMessagesAdapter``.

    :ivar label: short identifier used in logs (``[THINKING-TRACE]`` / upstream url).
    :ivar base_url_rewrite: optional explicit base URL derivation rule.
    :ivar auth_style_override: optional forced auth style (``"bearer"`` / ``"x_api_key"``).
    :ivar thinking_type_only: collapse ``thinking`` to ``{"type": enabled|disabled}``.
    """

    label: str
    base_url_rewrite: BaseUrlSuffixRewrite | None = None
    auth_style_override: str | None = None
    thinking_type_only: bool = False


def derive_messages_base_url(base_url: str, rewrite: BaseUrlSuffixRewrite | None) -> str:
    """Derive the Anthropic-wire base URL from a credential ``base_url``.

    Rules (path comparison is case-insensitive, trailing ``/`` ignored):

    1. ``rewrite`` is ``None`` → return ``base_url`` unchanged.
    2. path already ends with ``to_suffix`` or already contains
       ``to_suffix + "/v1/messages"`` → unchanged (operator configured the
       Anthropic URL explicitly).
    3. path ends with ``from_suffix`` → replace that suffix with ``to_suffix``.
    4. path is empty (bare host) → append ``to_suffix``.
    5. anything else → unchanged (unknown layout; never guess).

    Query string and fragment are preserved.
    """
    if rewrite is None:
        return base_url
    stripped = base_url.strip()
    if not stripped:
        return base_url
    parts = urlsplit(stripped)
    path = parts.path.rstrip("/")
    lowered = path.lower()
    to_suffix = rewrite.to_suffix.rstrip("/")
    from_suffix = rewrite.from_suffix.rstrip("/")
    to_lower = to_suffix.lower()
    if lowered.endswith(to_lower) or f"{to_lower}{MESSAGES_API_PATH}" in lowered:
        return stripped
    if from_suffix and lowered.endswith(from_suffix.lower()):
        new_path = f"{path[: len(path) - len(from_suffix)]}{to_suffix}"
    elif not path:
        new_path = to_suffix
    else:
        return stripped
    return urlunsplit((parts.scheme, parts.netloc, new_path, parts.query, parts.fragment))


def resolve_profile_post_url(
    credential_base_url: str,
    profile: MessagesEndpointProfile | None,
) -> str:
    """Full ``POST .../v1/messages`` URL for ``credential_base_url`` under ``profile``."""
    rewrite = profile.base_url_rewrite if profile is not None else None
    return resolve_messages_post_url(derive_messages_base_url(credential_base_url, rewrite))


def resolve_profile_auth_style(profile: MessagesEndpointProfile | None) -> str | None:
    """Auth style forced by ``profile``; ``None`` defers to the credential."""
    return profile.auth_style_override if profile is not None else None


def normalize_thinking_for_profile(
    body: dict[str, Any],
    profile: MessagesEndpointProfile | None,
) -> list[str]:
    """Collapse the top-level ``thinking`` field for type-only vendors, in place.

    Only the request-level ``thinking`` switch is touched; historical
    ``thinking`` content blocks inside ``messages`` are forwarded verbatim.

    :return: audit tags describing the rewrite (empty when unchanged).
    """
    if profile is None or not profile.thinking_type_only:
        return []
    thinking = body.get(BODY_KEY_THINKING)
    if not isinstance(thinking, dict):
        return []
    raw_type = str(thinking.get(_THINKING_KEY_TYPE) or "").lower()
    if raw_type in _THINKING_ACTIVE_TYPES:
        normalized: dict[str, Any] = {_THINKING_KEY_TYPE: THINKING_TYPE_ENABLED}
    elif raw_type == THINKING_TYPE_DISABLED:
        normalized = {_THINKING_KEY_TYPE: THINKING_TYPE_DISABLED}
    else:
        return []
    if normalized == thinking:
        return []
    body[BODY_KEY_THINKING] = normalized
    return [
        f"thinking (normalized to type-only for {profile.label}: {thinking!r} -> {normalized!r})"
    ]


def log_profile_upstream(
    profile: MessagesEndpointProfile,
    body: dict[str, Any],
    relay_context: RelayContext,
    *,
    url: str,
    auth_style: str | None,
    stream: bool,
    audit: list[str],
) -> None:
    """Emit the upstream endpoint + final thinking payload for a profiled runtime.

    Two lines so existing log greps keep working:

    * ``provider call upstream endpoint=anthropic_messages ... url=...`` — the
      real wire protocol and POST URL (the service-level start log only knows
      the unified bridge, not the derived URL).
    * ``[THINKING-TRACE] upstream messages(anthropic-compat) ...`` — final
      top-level ``thinking`` switch after gating / profile normalisation.
    """
    logger.info(
        "provider call upstream endpoint=anthropic_messages profile=%s provider=%s "
        "model=%s stream=%s auth=%s url=%s trace_id=%s request_id=%s",
        profile.label,
        relay_context.provider.value,
        relay_context.provider_model,
        stream,
        auth_style or "credential",
        url,
        relay_context.trace_id,
        relay_context.request_id,
    )
    logger.info(
        "[THINKING-TRACE] upstream messages(anthropic-compat) profile=%s provider=%s "
        "model=%s stream=%s thinking=%s rewrites=%s url=%s trace_id=%s request_id=%s",
        profile.label,
        relay_context.provider.value,
        relay_context.provider_model,
        stream,
        body.get(BODY_KEY_THINKING),
        audit,
        url,
        relay_context.trace_id,
        relay_context.request_id,
    )


__all__ = [
    "BaseUrlSuffixRewrite",
    "log_profile_upstream",
    "MessagesEndpointProfile",
    "derive_messages_base_url",
    "normalize_thinking_for_profile",
    "resolve_profile_auth_style",
    "resolve_profile_post_url",
]
