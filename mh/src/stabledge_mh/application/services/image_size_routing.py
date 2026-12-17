"""Configuration-driven size routing for async image submissions (0.4.5).

:class:`ImageSizeRouter` decides, at submit time and before the pricing
lock is taken, whether a request for a *source* model should be served
by another registered *target* model. Rules come exclusively from the
source model's SQL ``extra_config.size_routes``
(:class:`app.domain.models.image_size_route.ImageSizeRouteRule`); this
module holds no provider names, no model ids and no default rule.

Decision steps (the first failing step means "do not route"):

1. Global switch on, source declares at least one rule.
2. The request size normalises on the source model -- the same
   :func:`validate_image_size` the adapters use, with the source
   ``default_params.size`` injected for ``auto`` / empty -- to a
   ``WIDTHxHEIGHT`` value. Any normalisation failure: no routing.
3. ``width * height`` reaches the first enabled rule's ``min_pixels``.
4. The target resolves in the registry, differs from the source,
   declares the required route capability and has at least one usable
   credential.
5. Every request feature is explicitly declared by the target:

   * mask -> ``constraints.supports_mask is true``;
   * request ``extra`` keys -> listed in
     ``constraints.supported_extra_keys`` (nothing declared means any
     non-empty ``extra`` blocks routing; the mask key is governed by
     ``supports_mask``);
   * the normalised size passes the target ``size_constraints``;
   * ``n`` <= ``max_n``; reference image count <= ``max_reference_images``;
     more than one reference image needs ``supports_multi_image_edit``;
   * non-``auto`` ``background`` / ``output_format`` in the declared
     value lists; ``quality`` in ``quality_levels``;
   * ``mode`` passes :func:`validate_request_mode` on the target.

Skips caused by a mask, a missing / credential-less target or a missing
capability are logged at WARNING (likely misconfiguration or a request
the operator expected to route); every other skip is DEBUG.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from stabledge_mh.application.services.image_generation_mode import validate_request_mode
from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_ASPECT_RATIO,
    DEFAULT_IMAGE_MODE,
    DEFAULT_IMAGE_N,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_IMAGE_SIZE,
    IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY,
    IMAGE_CONSTRAINT_MAX_N_KEY,
    IMAGE_CONSTRAINT_MAX_REFERENCE_IMAGES_KEY,
    IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY,
    IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY,
    IMAGE_CONSTRAINT_SUPPORTED_EXTRA_KEYS_KEY,
    IMAGE_CONSTRAINT_SUPPORTS_MASK_KEY,
    IMAGE_CONSTRAINT_SUPPORTS_MULTI_IMAGE_EDIT_KEY,
    IMAGE_EXTRA_MASK_URL_KEY,
    IMAGE_JOB_LOGGER,
    IMAGE_SIZE_ROUTE_REASON_MIN_PIXELS,
)
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.domain.models.image_size_route import ImageSizeRouteRule
from stabledge_mh.services.image_api_key_selector import ImageApiKeySelector
from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService
from stabledge_mh.services.image_size_canonicalizer import validate_image_size

logger = logging.getLogger(IMAGE_JOB_LOGGER)

EVENT_IMAGE_SIZE_ROUTE_SKIPPED: str = "image_size_route_skipped"

_AUTO = "auto"
_DEFAULT_PARAMS_SIZE_KEY = "size"
_INJECTED_DEFAULT_SIZE_KEY = "default_size"
_EXTRA_ASPECT_RATIO_KEY = "aspect_ratio"
_CANONICAL_SIZE_RE = re.compile(r"^(\d+)x(\d+)$")


class ImageSizeRouteSkipReason(str, Enum):
    """Why a request was not routed (log / test vocabulary)."""

    ROUTING_DISABLED = "routing_disabled"
    NO_RULES = "no_rules"
    SIZE_UNRESOLVED = "size_unresolved"
    BELOW_THRESHOLD = "below_threshold"
    TARGET_IS_SOURCE = "target_is_source"
    TARGET_MISSING = "target_missing"
    TARGET_DISABLED = "target_disabled"
    CAPABILITY_MISSING = "capability_missing"
    MASK_UNSUPPORTED = "mask_unsupported"
    EXTRA_UNSUPPORTED = "extra_unsupported"
    SIZE_UNSUPPORTED = "size_unsupported"
    N_UNSUPPORTED = "n_unsupported"
    REFERENCE_IMAGES_UNSUPPORTED = "reference_images_unsupported"
    BACKGROUND_UNSUPPORTED = "background_unsupported"
    OUTPUT_FORMAT_UNSUPPORTED = "output_format_unsupported"
    QUALITY_UNSUPPORTED = "quality_unsupported"
    MODE_UNSUPPORTED = "mode_unsupported"


_WARNING_SKIP_REASONS: frozenset[ImageSizeRouteSkipReason] = frozenset(
    {
        ImageSizeRouteSkipReason.MASK_UNSUPPORTED,
        ImageSizeRouteSkipReason.TARGET_MISSING,
        ImageSizeRouteSkipReason.TARGET_DISABLED,
        ImageSizeRouteSkipReason.CAPABILITY_MISSING,
    }
)


@dataclass(frozen=True, slots=True)
class ImageSizeRouteRequest:
    """Request features the router compares against the target.

    Built from the submit ``request_snapshot`` (the serialised public
    request body) via :meth:`from_snapshot`.
    """

    capability: RouteCapabilityEnum
    size: str = DEFAULT_IMAGE_SIZE
    aspect_ratio: str = DEFAULT_IMAGE_ASPECT_RATIO
    quality: str = DEFAULT_IMAGE_QUALITY
    background: str = _AUTO
    output_format: str = _AUTO
    mode: str = DEFAULT_IMAGE_MODE
    n: int = DEFAULT_IMAGE_N
    reference_image_count: int = 0
    extra: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_snapshot(
        cls,
        snapshot: Mapping[str, Any],
        *,
        capability: RouteCapabilityEnum,
    ) -> ImageSizeRouteRequest:
        extra_raw = snapshot.get("extra")
        image_urls = snapshot.get("image_urls")
        n_raw = snapshot.get("n")
        return cls(
            capability=capability,
            size=str(snapshot.get("size") or DEFAULT_IMAGE_SIZE),
            aspect_ratio=str(snapshot.get("aspect_ratio") or DEFAULT_IMAGE_ASPECT_RATIO),
            quality=str(snapshot.get("quality") or DEFAULT_IMAGE_QUALITY),
            background=str(snapshot.get("background") or _AUTO),
            output_format=str(snapshot.get("output_format") or _AUTO),
            mode=str(snapshot.get("mode") or DEFAULT_IMAGE_MODE),
            n=n_raw if isinstance(n_raw, int) and not isinstance(n_raw, bool) else DEFAULT_IMAGE_N,
            reference_image_count=len(image_urls) if isinstance(image_urls, list) else 0,
            extra=dict(extra_raw) if isinstance(extra_raw, Mapping) else {},
        )

    @property
    def effective_aspect_ratio(self) -> str:
        """Top-level ratio, falling back to ``extra.aspect_ratio`` for ``auto``."""
        if self.aspect_ratio and self.aspect_ratio != _AUTO:
            return self.aspect_ratio
        value = self.extra.get(_EXTRA_ASPECT_RATIO_KEY)
        return str(value) if isinstance(value, str) and value else self.aspect_ratio

    @property
    def has_mask(self) -> bool:
        """``extra.mask_url`` or a nested ``extra.<namespace>.mask_url``."""
        if _non_empty(self.extra.get(IMAGE_EXTRA_MASK_URL_KEY)):
            return True
        return any(
            isinstance(value, Mapping) and _non_empty(value.get(IMAGE_EXTRA_MASK_URL_KEY))
            for value in self.extra.values()
        )


@dataclass(frozen=True, slots=True)
class ImageSizeRouteDecision:
    """Outcome of :meth:`ImageSizeRouter.plan`.

    :ivar target: target model config when ``routed``; ``None`` otherwise.
    :ivar route_reason: stored in ``job.extra.route_reason`` on a hit.
    :ivar skip_reason: why routing did not happen (``None`` on a hit).
    :ivar canonical_size: normalised ``WIDTHxHEIGHT`` (when resolved).
    :ivar pixels: ``width * height`` of ``canonical_size``.
    :ivar rule: the rule that matched the size threshold, if any.
    """

    source_model_id: str
    target: ImageModelConfig | None = None
    route_reason: str | None = None
    skip_reason: ImageSizeRouteSkipReason | None = None
    canonical_size: str | None = None
    pixels: int | None = None
    rule: ImageSizeRouteRule | None = None

    @property
    def routed(self) -> bool:
        return self.target is not None


def _non_empty(value: Any) -> bool:
    return value is not None and value != "" and value != [] and value != {}


def _declared_list(constraints: Mapping[str, Any], key: str) -> list[str]:
    value = constraints.get(key)
    if not isinstance(value, list):
        return []
    return [str(item) for item in value]


def _declared_int(constraints: Mapping[str, Any], key: str) -> int | None:
    value = constraints.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _size_constraints_with_default(model: ImageModelConfig) -> dict[str, Any] | None:
    """Model ``size_constraints`` with ``default_params.size`` injected.

    Same folding the composition root performs for the adapters, so
    ``size=auto`` normalises to the model default here as well.
    """
    constraints = dict(model.size_constraints) if model.size_constraints else {}
    default_size = (model.default_params or {}).get(_DEFAULT_PARAMS_SIZE_KEY)
    if isinstance(default_size, str) and default_size.strip():
        constraints[_INJECTED_DEFAULT_SIZE_KEY] = default_size
    return constraints or None


class ImageSizeRouter:
    """Plan configuration-driven size routing for one submission.

    :param model_registry: registry used to resolve the target model.
    :param api_key_selector: optional selector; when provided, a target
        without any usable credential is treated as disabled.
    :param enabled: global switch (``IMAGE_SIZE_ROUTING_ENABLED``).
    """

    def __init__(
        self,
        *,
        model_registry: ImageModelRegistryService,
        api_key_selector: ImageApiKeySelector | None = None,
        enabled: bool = True,
    ) -> None:
        self._model_registry = model_registry
        self._api_key_selector = api_key_selector
        self._enabled = enabled

    async def plan(
        self,
        *,
        source: ImageModelConfig,
        request: ImageSizeRouteRequest,
        trace_id: str,
        request_id: str,
    ) -> ImageSizeRouteDecision:
        """Return the routing decision; never raises."""
        decision = await self._plan(source=source, request=request)
        if decision.skip_reason is not None:
            self._log_skip(decision=decision, trace_id=trace_id, request_id=request_id)
        return decision

    async def _plan(
        self,
        *,
        source: ImageModelConfig,
        request: ImageSizeRouteRequest,
    ) -> ImageSizeRouteDecision:
        source_id = source.model_id
        if not self._enabled:
            return ImageSizeRouteDecision(
                source_model_id=source_id,
                skip_reason=ImageSizeRouteSkipReason.ROUTING_DISABLED,
            )
        if not source.size_routes:
            return ImageSizeRouteDecision(
                source_model_id=source_id,
                skip_reason=ImageSizeRouteSkipReason.NO_RULES,
            )

        canonical_size, pixels = self._normalise(source=source, request=request)
        if canonical_size is None or pixels is None:
            return ImageSizeRouteDecision(
                source_model_id=source_id,
                skip_reason=ImageSizeRouteSkipReason.SIZE_UNRESOLVED,
            )

        rule = next((item for item in source.size_routes if item.matches(pixels)), None)
        if rule is None:
            return ImageSizeRouteDecision(
                source_model_id=source_id,
                skip_reason=ImageSizeRouteSkipReason.BELOW_THRESHOLD,
                canonical_size=canonical_size,
                pixels=pixels,
            )

        def _skip(reason: ImageSizeRouteSkipReason) -> ImageSizeRouteDecision:
            return ImageSizeRouteDecision(
                source_model_id=source_id,
                skip_reason=reason,
                canonical_size=canonical_size,
                pixels=pixels,
                rule=rule,
            )

        if rule.target_model_id == source_id:
            return _skip(ImageSizeRouteSkipReason.TARGET_IS_SOURCE)
        try:
            target = await self._model_registry.get_model_config(rule.target_model_id)
        except Exception:  # noqa: BLE001 - any lookup failure means "do not route"
            return _skip(ImageSizeRouteSkipReason.TARGET_MISSING)
        if target.model_id == source_id:
            return _skip(ImageSizeRouteSkipReason.TARGET_IS_SOURCE)
        if request.capability not in target.capabilities:
            return _skip(ImageSizeRouteSkipReason.CAPABILITY_MISSING)

        mismatch = self._first_unsupported_feature(
            target=target,
            request=request,
            canonical_size=canonical_size,
        )
        if mismatch is not None:
            return _skip(mismatch)

        if not await self._has_credentials(target):
            return _skip(ImageSizeRouteSkipReason.TARGET_DISABLED)

        return ImageSizeRouteDecision(
            source_model_id=source_id,
            target=target,
            route_reason=IMAGE_SIZE_ROUTE_REASON_MIN_PIXELS,
            canonical_size=canonical_size,
            pixels=pixels,
            rule=rule,
        )

    @staticmethod
    def _normalise(
        *,
        source: ImageModelConfig,
        request: ImageSizeRouteRequest,
    ) -> tuple[str | None, int | None]:
        try:
            canonical = validate_image_size(
                size=request.size,
                size_constraints=_size_constraints_with_default(source),
                aspect_ratio=request.effective_aspect_ratio,
            )
        except AppBaseException:
            return None, None
        match = _CANONICAL_SIZE_RE.match(canonical or "")
        if match is None:
            return None, None
        width, height = int(match.group(1)), int(match.group(2))
        return f"{width}x{height}", width * height

    @staticmethod
    def _first_unsupported_feature(
        *,
        target: ImageModelConfig,
        request: ImageSizeRouteRequest,
        canonical_size: str,
    ) -> ImageSizeRouteSkipReason | None:
        constraints: Mapping[str, Any] = target.constraints or {}
        supports_mask = constraints.get(IMAGE_CONSTRAINT_SUPPORTS_MASK_KEY) is True

        if request.has_mask and not supports_mask:
            return ImageSizeRouteSkipReason.MASK_UNSUPPORTED

        allowed_extra = set(_declared_list(constraints, IMAGE_CONSTRAINT_SUPPORTED_EXTRA_KEYS_KEY))
        if supports_mask:
            allowed_extra.add(IMAGE_EXTRA_MASK_URL_KEY)
        if any(key not in allowed_extra for key in request.extra):
            return ImageSizeRouteSkipReason.EXTRA_UNSUPPORTED

        try:
            validate_image_size(
                size=canonical_size,
                size_constraints=(
                    dict(target.size_constraints) if target.size_constraints else None
                ),
            )
        except AppBaseException:
            return ImageSizeRouteSkipReason.SIZE_UNSUPPORTED

        max_n = _declared_int(constraints, IMAGE_CONSTRAINT_MAX_N_KEY)
        if request.n > 1 and (max_n is None or request.n > max_n):
            return ImageSizeRouteSkipReason.N_UNSUPPORTED

        if request.reference_image_count > 0:
            max_refs = _declared_int(constraints, IMAGE_CONSTRAINT_MAX_REFERENCE_IMAGES_KEY)
            if max_refs is not None and request.reference_image_count > max_refs:
                return ImageSizeRouteSkipReason.REFERENCE_IMAGES_UNSUPPORTED
            if (
                request.reference_image_count > 1
                and constraints.get(IMAGE_CONSTRAINT_SUPPORTS_MULTI_IMAGE_EDIT_KEY) is not True
            ):
                return ImageSizeRouteSkipReason.REFERENCE_IMAGES_UNSUPPORTED

        if request.background != _AUTO and request.background not in _declared_list(
            constraints, IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY
        ):
            return ImageSizeRouteSkipReason.BACKGROUND_UNSUPPORTED
        if request.output_format != _AUTO and request.output_format not in _declared_list(
            constraints, IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY
        ):
            return ImageSizeRouteSkipReason.OUTPUT_FORMAT_UNSUPPORTED
        if request.quality not in _declared_list(constraints, IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY):
            return ImageSizeRouteSkipReason.QUALITY_UNSUPPORTED

        try:
            validate_request_mode(model=target, mode=request.mode)
        except AppBaseException:
            return ImageSizeRouteSkipReason.MODE_UNSUPPORTED
        return None

    async def _has_credentials(self, target: ImageModelConfig) -> bool:
        if self._api_key_selector is None:
            return True
        try:
            keys = await self._api_key_selector.select_keys(
                target.provider,
                model_id=target.model_id,
                provider_model_name=target.provider_model_name,
            )
        except Exception:  # noqa: BLE001 - selector failure means "do not route"
            return False
        return bool(keys)

    @staticmethod
    def _log_skip(
        *,
        decision: ImageSizeRouteDecision,
        trace_id: str,
        request_id: str,
    ) -> None:
        reason = decision.skip_reason
        if reason is None:
            return
        level = logging.WARNING if reason in _WARNING_SKIP_REASONS else logging.DEBUG
        logger.log(
            level,
            EVENT_IMAGE_SIZE_ROUTE_SKIPPED + " reason=%s source_model_id=%s "
            "target_model_id=%s canonical_size=%s pixels=%s min_pixels=%s "
            "trace_id=%s request_id=%s",
            reason.value,
            decision.source_model_id,
            decision.rule.target_model_id if decision.rule is not None else "-",
            decision.canonical_size or "-",
            decision.pixels if decision.pixels is not None else "-",
            decision.rule.min_pixels if decision.rule is not None else "-",
            trace_id,
            request_id,
        )


__all__ = [
    "EVENT_IMAGE_SIZE_ROUTE_SKIPPED",
    "ImageSizeRouteDecision",
    "ImageSizeRouteRequest",
    "ImageSizeRouteSkipReason",
    "ImageSizeRouter",
]
