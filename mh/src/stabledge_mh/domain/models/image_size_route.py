"""Configuration-only size routing rules for image models (0.4.5).

A *source* image model may declare, in SQL
``multimedia_models.extra_config.size_routes``, that requests whose
normalised output size reaches a pixel threshold are served by another
registered *target* model instead::

    "size_routes": [
        {"when": {"min_pixels": 8294400}, "target_model_id": "<target>", "enabled": true}
    ]

The rule carries no provider knowledge: the target is just another
``model_id`` in the registry, and whether it can serve the request is
decided from the target's own declarations (capabilities, constraints,
size constraints, credentials) at submit time. No rule means no routing;
there are no code or YAML defaults.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

_KEY_WHEN = "when"
_KEY_MIN_PIXELS = "min_pixels"
_KEY_TARGET_MODEL_ID = "target_model_id"
_KEY_ENABLED = "enabled"


@dataclass(frozen=True, slots=True)
class ImageSizeRouteRule:
    """One ``size_routes`` entry of a source model.

    :ivar target_model_id: registry ``model_id`` that serves matching
        requests.
    :ivar min_pixels: inclusive threshold on ``width * height`` of the
        normalised request size.
    :ivar enabled: per-rule switch (default ``True``).
    """

    target_model_id: str
    min_pixels: int
    enabled: bool = True

    def matches(self, pixels: int) -> bool:
        return self.enabled and pixels >= self.min_pixels


def _parse_rule(raw: Any) -> ImageSizeRouteRule | None:
    if not isinstance(raw, Mapping):
        return None
    target = raw.get(_KEY_TARGET_MODEL_ID)
    if not isinstance(target, str) or not target.strip():
        return None
    when = raw.get(_KEY_WHEN)
    if not isinstance(when, Mapping):
        return None
    min_pixels = when.get(_KEY_MIN_PIXELS)
    if isinstance(min_pixels, bool) or not isinstance(min_pixels, int) or min_pixels <= 0:
        return None
    enabled = raw.get(_KEY_ENABLED, True)
    if not isinstance(enabled, bool):
        return None
    return ImageSizeRouteRule(
        target_model_id=target.strip(),
        min_pixels=min_pixels,
        enabled=enabled,
    )


def parse_image_size_routes(raw: Any) -> tuple[ImageSizeRouteRule, ...]:
    """Parse ``extra_config.size_routes``; invalid entries are dropped.

    ``None`` / ``[]`` / a non-list value yield an empty tuple (no
    routing). Malformed entries are skipped individually so one typo
    never disables the rest -- and never routes anything by accident.
    """
    if isinstance(raw, (str, bytes)) or not isinstance(raw, Sequence):
        return ()
    rules: list[ImageSizeRouteRule] = []
    for item in raw:
        rule = _parse_rule(item)
        if rule is not None:
            rules.append(rule)
    return tuple(rules)


__all__ = ["ImageSizeRouteRule", "parse_image_size_routes"]
