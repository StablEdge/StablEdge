"""Per-pool prompt-cache duration declaration.

A pool may let callers pick a longer cache duration than the default by
declaring it in ``api_pool.extra_config``::

    {"prompt_cache": {"ttls": ["5m", "1h"], "default": "5m"}}

* ``ttls`` is a non-empty subset of :data:`PROMPT_CACHE_TTLS` (the
  ``cache_control.ttl`` literals of the Messages protocol), without
  duplicates; ``default`` is one of them.
* Only pools whose provider uses breakpoint caching may declare it.

The declaration drives two things:

* the catalog: it replaces the capability data's ``prompt_cache_ttls`` /
  ``prompt_cache_ttl_default`` for models in the pool
  (:func:`apply_prompt_cache_declaration`);
* the request: a ``cache_control.ttl`` the pool does not allow is removed,
  so the marker falls back to the default duration instead of failing the
  call (:func:`downgrade_cache_ttls`). Models outside any pool allow only
  the default duration.

Nothing here names a provider or a model.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Final

from stabledge_mh.services.cache_capability import CacheCapabilitySpec

logger = logging.getLogger("model_hub.prompt_cache_policy")

PROMPT_CACHE_CONFIG_KEY: Final[str] = "prompt_cache"
PROMPT_CACHE_TTLS_KEY: Final[str] = "ttls"
PROMPT_CACHE_DEFAULT_KEY: Final[str] = "default"
# ``cache_control.ttl`` literals of the Messages protocol, shortest first.
# A marker without ``ttl`` gets the first one from the upstream.
DEFAULT_PROMPT_CACHE_TTL: Final[str] = "5m"
PROMPT_CACHE_TTL_1H: Final[str] = "1h"
PROMPT_CACHE_TTLS: Final[tuple[str, ...]] = (DEFAULT_PROMPT_CACHE_TTL, PROMPT_CACHE_TTL_1H)
# Cache mode whose markers carry ``ttl``; only it may declare durations.
BREAKPOINT_CACHE_MODE: Final[str] = "anthropic_breakpoint"

_CACHE_CONTROL_KEY: Final[str] = "cache_control"
_TTL_KEY: Final[str] = "ttl"


class PromptCacheDeclarationError(ValueError):
    """``extra_config.prompt_cache`` is malformed."""


@dataclass(frozen=True, slots=True)
class PromptCacheDeclaration:
    """Validated pool declaration: allowed durations and the default one."""

    ttls: tuple[str, ...]
    default: str

    def allowed_ttls(self) -> frozenset[str]:
        """Durations a request may keep; the protocol default is always allowed."""

        return frozenset((DEFAULT_PROMPT_CACHE_TTL, *self.ttls))


def parse_prompt_cache_declaration(
    extra_config: Mapping[str, Any] | None,
) -> PromptCacheDeclaration | None:
    """Strict parse for admin writes; ``None`` when the pool declares nothing.

    A missing key and an explicit ``null`` both mean "not declared".

    :raises PromptCacheDeclarationError: on any shape problem.
    """

    if not extra_config:
        return None
    raw = extra_config.get(PROMPT_CACHE_CONFIG_KEY)
    if raw is None:
        return None
    if not isinstance(raw, Mapping):
        raise PromptCacheDeclarationError(f"{PROMPT_CACHE_CONFIG_KEY} must be an object")
    unknown = sorted(set(raw) - {PROMPT_CACHE_TTLS_KEY, PROMPT_CACHE_DEFAULT_KEY})
    if unknown:
        raise PromptCacheDeclarationError(
            f"{PROMPT_CACHE_CONFIG_KEY} has unknown keys: {', '.join(unknown)}"
        )
    ttls = raw.get(PROMPT_CACHE_TTLS_KEY)
    if (
        not isinstance(ttls, Sequence)
        or isinstance(ttls, (str, bytes))
        or not ttls
        or any(not isinstance(item, str) for item in ttls)
    ):
        raise PromptCacheDeclarationError(
            f"{PROMPT_CACHE_CONFIG_KEY}.{PROMPT_CACHE_TTLS_KEY} must be a non-empty list of strings"
        )
    bad = sorted(set(ttls) - set(PROMPT_CACHE_TTLS))
    if bad:
        raise PromptCacheDeclarationError(
            f"{PROMPT_CACHE_CONFIG_KEY}.{PROMPT_CACHE_TTLS_KEY} has unsupported values: "
            f"{', '.join(bad)} (allowed: {', '.join(PROMPT_CACHE_TTLS)})"
        )
    if len(set(ttls)) != len(ttls):
        raise PromptCacheDeclarationError(
            f"{PROMPT_CACHE_CONFIG_KEY}.{PROMPT_CACHE_TTLS_KEY} has duplicates"
        )
    default = raw.get(PROMPT_CACHE_DEFAULT_KEY)
    if not isinstance(default, str) or default not in ttls:
        raise PromptCacheDeclarationError(
            f"{PROMPT_CACHE_CONFIG_KEY}.{PROMPT_CACHE_DEFAULT_KEY} must be one of "
            f"{PROMPT_CACHE_CONFIG_KEY}.{PROMPT_CACHE_TTLS_KEY}"
        )
    ordered = tuple(ttl for ttl in PROMPT_CACHE_TTLS if ttl in ttls)
    return PromptCacheDeclaration(ttls=ordered, default=default)


def prompt_cache_declaration_or_none(
    extra_config: Mapping[str, Any] | None,
    *,
    pool_code: str | None = None,
) -> PromptCacheDeclaration | None:
    """Lenient read for the call path: a malformed declaration counts as none (warned)."""

    try:
        return parse_prompt_cache_declaration(extra_config)
    except PromptCacheDeclarationError as exc:
        logger.warning("prompt_cache declaration ignored pool_code=%s reason=%s", pool_code, exc)
        return None


def validate_prompt_cache_declaration_for_mode(
    declaration: PromptCacheDeclaration | None,
    cache_mode: str,
) -> None:
    """Reject a declaration on a pool whose provider does not use breakpoint caching."""

    if declaration is not None and cache_mode != BREAKPOINT_CACHE_MODE:
        raise PromptCacheDeclarationError(
            f"{PROMPT_CACHE_CONFIG_KEY} is only allowed for pools whose cache mode is "
            f"{BREAKPOINT_CACHE_MODE} (this pool: {cache_mode})"
        )


def apply_prompt_cache_declaration(
    spec: CacheCapabilitySpec,
    declaration: PromptCacheDeclaration | None,
) -> CacheCapabilitySpec:
    """Catalog view: the pool declaration replaces the capability data's durations."""

    if declaration is None or spec.cache_mode != BREAKPOINT_CACHE_MODE:
        return spec
    return replace(
        spec,
        prompt_cache_ttls=declaration.ttls,
        prompt_cache_ttl_default=declaration.default,
    )


def allowed_prompt_cache_ttls(declaration: PromptCacheDeclaration | None) -> frozenset[str]:
    """Durations a request may keep: the pool's, or only the default outside a pool."""

    if declaration is None:
        return frozenset({DEFAULT_PROMPT_CACHE_TTL})
    return declaration.allowed_ttls()


def downgrade_cache_ttls(value: Any, *, allowed: frozenset[str]) -> tuple[Any, int]:
    """Remove ``cache_control.ttl`` values outside ``allowed``.

    Walks nested system / messages / top-level ``cache_control`` payloads
    (same shape walk as :func:`app.services.cache_markers.count_cache_control_markers`).
    Returns the payload, copied only along changed paths, and how many
    markers were changed. A marker without ``ttl`` uses the default duration.
    """

    if isinstance(value, Mapping):
        changed = 0
        out: dict[str, Any] = {}
        for key, item in value.items():
            if key == _CACHE_CONTROL_KEY and isinstance(item, Mapping):
                new_item, count = _downgrade_marker(item, allowed)
            else:
                new_item, count = downgrade_cache_ttls(item, allowed=allowed)
            out[key] = new_item
            changed += count
        return (out, changed) if changed else (value, 0)
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        changed = 0
        items: list[Any] = []
        for item in value:
            new_item, count = downgrade_cache_ttls(item, allowed=allowed)
            items.append(new_item)
            changed += count
        return (items, changed) if changed else (value, 0)
    return value, 0


def downgrade_marker(
    marker: Mapping[str, Any] | None,
    *,
    allowed: frozenset[str],
) -> tuple[Mapping[str, Any] | None, int]:
    """Top-level ``cache_control`` object (the marker itself, not a container)."""

    if not isinstance(marker, Mapping):
        return marker, 0
    return _downgrade_marker(marker, allowed)


def _downgrade_marker(
    marker: Mapping[str, Any],
    allowed: frozenset[str],
) -> tuple[Mapping[str, Any], int]:
    ttl = marker.get(_TTL_KEY)
    if ttl is None or ttl in allowed:
        return marker, 0
    return {key: item for key, item in marker.items() if key != _TTL_KEY}, 1


__all__ = [
    "BREAKPOINT_CACHE_MODE",
    "DEFAULT_PROMPT_CACHE_TTL",
    "PROMPT_CACHE_CONFIG_KEY",
    "PROMPT_CACHE_TTLS",
    "PROMPT_CACHE_TTL_1H",
    "PromptCacheDeclaration",
    "PromptCacheDeclarationError",
    "allowed_prompt_cache_ttls",
    "apply_prompt_cache_declaration",
    "downgrade_cache_ttls",
    "downgrade_marker",
    "parse_prompt_cache_declaration",
    "prompt_cache_declaration_or_none",
    "validate_prompt_cache_declaration_for_mode",
]
