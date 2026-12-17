"""Image-domain ``mode`` resolver facade.

Single provider-neutral entry point for resolving the *effective*
``mode`` of an image request before it reaches the application
service's validator. The application service depends on this module
rather than importing per-provider request builders so that:

1. **Layering stays clean**: ``app.application.services.*`` does not
   reach into provider implementation details
   (``app.providers.image.<provider>.image_request_builder``). Adding a
   new provider compat entry means editing this facade only, not the
   shared service.
2. **All providers are normalised the same way**: regardless of which
   provider serves the model, the top-level ``mode`` is stripped to a
   canonical form before validation, so callers do not see
   inconsistent behaviour for incidental whitespace.
3. **Provider compat shims live in one place**: only Volcengine
   currently honours ``extra.<provider>.mode``; the dispatch and the
   precedence rule (top-level wins over shim) are described and
   tested here, separately from REST body construction.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.config.constants import DEFAULT_IMAGE_MODE
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.providers.image.volcengine.image_request_builder import (
    resolve_volcengine_effective_mode,
)


def resolve_effective_command_mode(
    *,
    provider: ProviderEnum,
    top_level_mode: str | None,
    extra: dict[str, Any] | None,
) -> str:
    """Return the effective ``mode`` for an image request.

    The unified contract treats the top-level ``mode`` as the single
    source of truth. Providers may additionally honour a compatibility
    entry inside their ``extra.<provider>`` namespace; the precedence
    is **always** "top-level non-``none`` wins; shim only consulted
    when top-level is the default sentinel ``"none"`` or empty".

    Independent of provider, the returned value is stripped of leading
    / trailing whitespace so the downstream validator's ``mode_values``
    comparison is not foiled by incidental padding (e.g. ``" none "``).
    When neither side provides a usable value, the function returns
    :data:`DEFAULT_IMAGE_MODE` so the validator can still raise the
    canonical "explicit mode required" error for ``mode_required``
    models.

    Currently only Volcengine declares a compat entry
    (``extra.volcengine.mode``); other providers ignore the extra
    namespace and only use the (stripped) top-level value.

    :param provider: provider routing target resolved from the model
        registry; controls which compat namespace (if any) is read.
    :param top_level_mode: the unified ``mode`` value carried on the
        request command (API schema default is ``"none"``).
    :param extra: the request's ``extra`` mapping; provider compat
        shims read from ``extra["<provider>"]["mode"]`` when present.
    """
    if provider == ProviderEnum.VOLCENGINE:
        return resolve_volcengine_effective_mode(
            top_level_mode=top_level_mode,
            extra=extra,
        )
    normalised = (top_level_mode or "").strip()
    return normalised or DEFAULT_IMAGE_MODE
