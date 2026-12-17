"""Pure mode / output-option resolution for creative_image against DAB model capabilities."""

from __future__ import annotations

from typing import Any

MODE_NONE = "none"
MODE_TEXT_TO_IMAGE = "text_to_image"
MODE_TEXT_TO_IMAGES = "text_to_images"
MODE_IMAGE_TO_IMAGE = "image_to_image"
MODE_IMAGES_TO_IMAGE = "images_to_image"
MODE_IMAGES_TO_IMAGES = "images_to_images"
TEXT_ONLY_MODES = frozenset({MODE_TEXT_TO_IMAGE, MODE_TEXT_TO_IMAGES})
IMAGE_REF_MODES = frozenset({MODE_IMAGE_TO_IMAGE, MODE_IMAGES_TO_IMAGE, MODE_IMAGES_TO_IMAGES})
SINGLE_OUTPUT_MODES = frozenset({MODE_TEXT_TO_IMAGE, MODE_IMAGE_TO_IMAGE, MODE_IMAGES_TO_IMAGE})
GROUP_OUTPUT_MODES = frozenset({MODE_TEXT_TO_IMAGES, MODE_IMAGES_TO_IMAGES})
VALID_MODES = TEXT_ONLY_MODES | IMAGE_REF_MODES | {MODE_NONE}
VALID_BACKGROUNDS = frozenset({"auto", "transparent", "opaque"})
VALID_OUTPUT_FORMATS = frozenset({"auto", "png", "webp", "jpeg"})


class CreativeImageError(RuntimeError):
    pass


class CreativeImageRetryableError(CreativeImageError):
    """服务端声明可重试的暂时不可用（DAB 503 + ``retryable: true``，或本机组件未就绪 / 队列满）：轮询中退避重试。"""


def _model_entries(body: dict[str, Any]) -> list[dict[str, Any]]:
    raw = body.get("models")
    return [item for item in raw if isinstance(item, dict)] if isinstance(raw, list) else []


def _mode_values(value: object) -> list[str] | None:
    if not isinstance(value, dict):
        return None
    summary = value.get("capability_summary")
    raw = summary.get("mode_values") if isinstance(summary, dict) else None
    if not isinstance(raw, list):
        constraints = value.get("constraints")
        raw = constraints.get("mode_values") if isinstance(constraints, dict) else None
    if not isinstance(raw, list):
        return None
    modes: list[str] = []
    for item in raw:
        if isinstance(item, str):
            modes.append(item)
        elif isinstance(item, dict):
            modes.extend(str(key) for key in item)
    return modes


def _pick_default_mode(
    allowed: list[str] | None,
    *,
    image_ref_count: int,
    requested_n: int,
) -> str:
    if image_ref_count <= 0:
        candidates = (MODE_TEXT_TO_IMAGES, MODE_TEXT_TO_IMAGE) if requested_n >= 2 else (MODE_TEXT_TO_IMAGE,)
    elif image_ref_count == 1:
        candidates = (MODE_IMAGE_TO_IMAGE,)
    elif requested_n >= 2:
        candidates = (
            MODE_IMAGES_TO_IMAGES,
            MODE_IMAGES_TO_IMAGE,
            MODE_IMAGE_TO_IMAGE,
        )
    else:
        candidates = (MODE_IMAGES_TO_IMAGE, MODE_IMAGE_TO_IMAGE)

    supported = list(allowed) if allowed is not None else []
    if supported == [MODE_NONE]:
        return MODE_NONE
    for candidate in candidates:
        if allowed is None or candidate in supported:
            return candidate
    return MODE_NONE if MODE_NONE in supported else candidates[0]


def _normalize_mode(
    requested_mode: str,
    *,
    allowed: list[str] | None,
    image_ref_count: int,
    requested_n: int,
) -> str:
    default = _pick_default_mode(
        allowed,
        image_ref_count=image_ref_count,
        requested_n=requested_n,
    )
    mode = requested_mode.strip().lower()
    if not mode or mode == "auto" or mode not in VALID_MODES:
        return default
    if allowed is not None and mode not in allowed:
        return default
    if image_ref_count and mode in TEXT_ONLY_MODES:
        return default
    if not image_ref_count and mode in IMAGE_REF_MODES:
        return default
    if image_ref_count < 2 and mode in {MODE_IMAGES_TO_IMAGE, MODE_IMAGES_TO_IMAGES}:
        return default
    return mode


def _align_n_with_mode(mode: str, requested_n: int) -> int:
    if mode in GROUP_OUTPUT_MODES:
        return max(2, requested_n)
    if mode in SINGLE_OUTPUT_MODES:
        return 1
    return max(1, requested_n)


def _group_prompt(prompt: str, mode: str, count: int) -> str:
    clean = prompt.strip()
    if mode not in GROUP_OUTPUT_MODES:
        return clean
    return f"{clean}\n\n输出要求：请生成一组共 {count} 张相互独立且风格连贯的图片，逐张输出，不要合并成单张拼图。"


def _capability_values(capability: dict[str, Any], key: str) -> list[str]:
    summary = capability.get("capability_summary")
    raw = summary.get(key) if isinstance(summary, dict) else None
    if not isinstance(raw, list):
        constraints = capability.get("constraints")
        raw = constraints.get(key) if isinstance(constraints, dict) else None
    return [str(value).lower() for value in raw] if isinstance(raw, list) else []


def _resolve_output_options(
    capability: dict[str, Any],
    *,
    background: str,
    output_format: str,
) -> tuple[str, str]:
    resolved_background = background.strip().lower()
    resolved_format = output_format.strip().lower()
    if resolved_background not in VALID_BACKGROUNDS:
        raise CreativeImageError("background 必须是 auto、transparent 或 opaque")
    if resolved_format not in VALID_OUTPUT_FORMATS:
        raise CreativeImageError("output_format 必须是 auto、png、webp 或 jpeg")

    allowed_backgrounds = _capability_values(capability, "background_values")
    allowed_formats = _capability_values(capability, "output_format_values")
    if resolved_background != "auto" and resolved_background not in allowed_backgrounds:
        raise CreativeImageError("所选图片模型不支持指定的 background")
    if resolved_background == "transparent" and resolved_format == "auto":
        resolved_format = "png"
    if resolved_background == "transparent" and resolved_format not in {"png", "webp"}:
        raise CreativeImageError("透明背景必须使用 png 或 webp 输出格式")
    if resolved_format != "auto" and resolved_format not in allowed_formats:
        raise CreativeImageError("所选图片模型不支持指定的 output_format")
    return resolved_background, resolved_format


def _public_capability(item: dict[str, Any], *, include_detail: bool) -> dict[str, Any]:
    allowed = (
        "model_id",
        "display_name",
        "description",
        "capabilities",
        "capability_summary",
        "pricing",
    )
    if include_detail:
        allowed += (
            "default_params",
            "size_constraints",
            "constraints",
            "notes",
        )
    return {key: item[key] for key in allowed if key in item}
