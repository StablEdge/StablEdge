"""Per-model Volcengine image capability profiles."""

from __future__ import annotations

from dataclasses import dataclass

from stabledge_mh.providers.image.volcengine.volcengine_constants import (
    MODE_IMAGE_TO_IMAGE,
    MODE_IMAGES_TO_IMAGE,
    MODE_TEXT_TO_IMAGE,
    VOLCENGINE_ALL_MODES,
)

SEEDREAM_5_0_PRO_MODEL = "doubao-seedream-5-0-pro-260628"


@dataclass(frozen=True)
class VolcengineModelProfile:
    allowed_modes: tuple[str, ...]
    max_n: int
    max_reference_images: int
    supports_sequential: bool


_GROUP_CAPABLE_PROFILE = VolcengineModelProfile(
    allowed_modes=VOLCENGINE_ALL_MODES,
    max_n=15,
    max_reference_images=14,
    supports_sequential=True,
)

_SEEDREAM_5_0_PRO_PROFILE = VolcengineModelProfile(
    allowed_modes=(MODE_TEXT_TO_IMAGE, MODE_IMAGE_TO_IMAGE, MODE_IMAGES_TO_IMAGE),
    max_n=1,
    max_reference_images=10,
    supports_sequential=False,
)


def resolve_volcengine_model_profile(provider_model: str) -> VolcengineModelProfile:
    if provider_model == SEEDREAM_5_0_PRO_MODEL:
        return _SEEDREAM_5_0_PRO_PROFILE
    return _GROUP_CAPABLE_PROFILE
