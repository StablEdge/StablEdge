"""Kling Omni video task request builder.

Translates the hub's internal ``VideoGenerationRequest`` into a Kling
Omni API JSON body.

关键设计点：
  - Kling 使用 URL 直传（无 base64 / GCS 下载步骤）
  - 参数多为字符串类型（duration="5", sound="off", mode="pro"）
  - 单端点策略：所有模式走 POST /v1/videos/omni-video
  - model_name 选择模型（kling-video-o1 / kling-v3-omni）
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.video_generation_request import (
    VideoContentPart,
    VideoGenerationRequest,
)

_KLING_MODE_MAP: dict[str, str] = {
    "720p": "std",
    "1080p": "pro",
    "4k": "4k",
}

_DATA_URL_PREFIX = "data:"
_BASE64_SUFFIX = ";base64"

_RESOLUTION_FROM_MODE: dict[str, str] = {
    "std": "720p",
    "pro": "1080p",
    "4k": "4k",
}


def build_create_task_body(
    *,
    request: VideoGenerationRequest,
    provider_model: str,
) -> dict[str, Any]:
    """Translate hub video request into Kling Omni API JSON body.

    模式自动路由（按 content 判断）：
      text-only                           -> text_to_video
      image_url (first_frame)             -> first_frame
      image_url (first_frame + last_frame) -> first_last_frame
      image_url (reference_image)         -> multimodal_reference
      video_url                           -> reference_video
    """
    body: dict[str, Any] = {
        "model_name": provider_model,
    }

    _inject_prompt(request.content, body)
    _inject_media(request.content, body)
    _inject_parameters(request, body)
    _inject_extra(request.extra, body)

    return body


def has_media(request: VideoGenerationRequest) -> bool:
    """Return True if the request contains any image/video content."""
    return any(part.type in {"image_url", "video_url"} for part in request.content)


def has_reference_video(request: VideoGenerationRequest) -> bool:
    """Return True if the request contains a reference video."""
    return any(part.type == "video_url" for part in request.content)


def _inject_prompt(content: list[VideoContentPart], body: dict[str, Any]) -> None:
    """注入 prompt 文本。

    注意：
      - multi_shot + customize 时 prompt 无效（由 multi_prompt 替代）
      - multi_shot + intelligence 时 prompt 必填
    """
    texts = [part.text for part in content if part.type == "text" and part.text]
    if texts:
        body["prompt"] = texts[0]


def _inject_media(content: list[VideoContentPart], body: dict[str, Any]) -> None:
    """注入图片/视频媒体（URL 直传，无需 base64 编码）。

    Kling 媒体类型：
      - image_list: [{"image_url": "...", "type": "first_frame" | "end_frame" | "reference"}]
      - video_list: [{"video_url": "...", "type": "base" | "feature"}]
    """
    image_list: list[dict[str, str | None]] = []
    video_list: list[dict[str, str | None]] = []

    for part in content:
        if part.type == "image_url" and part.url:
            entry: dict[str, str | None] = {"image_url": _kling_image_value(part.url)}
            if part.role:
                entry["type"] = _map_image_role(part.role)
            image_list.append(entry)
        elif part.type == "video_url" and part.url:
            video_type = _map_video_role(part.role)
            video_list.append({"video_url": part.url, "type": video_type})

    if image_list:
        body["image_list"] = image_list
    if video_list:
        body["video_list"] = video_list


def _kling_image_value(url: str) -> str:
    """Kling takes an image URL or bare base64; a ``data:...;base64,`` URL loses its prefix."""
    if url.startswith(_DATA_URL_PREFIX):
        header, sep, payload = url.partition(",")
        if sep and header.lower().endswith(_BASE64_SUFFIX):
            return payload
    return url


def _map_image_role(role: str | None) -> str | None:
    """Map hub image role to Kling image type."""
    mapping = {
        "first_frame": "first_frame",
        "last_frame": "end_frame",
        "reference_image": "reference",
    }
    return mapping.get(role or "", None)


def _map_video_role(role: str | None) -> str:
    """Map hub video role to Kling video type."""
    if role == "reference_video":
        return "feature"
    return "base"  # 视频编辑 = refer_type="base"


def _inject_parameters(request: VideoGenerationRequest, body: dict[str, Any]) -> None:
    """注入标准参数。

    参数映射：
      hub field         -> Kling API
      -----------------------------------------------
      resolution        -> mode（std/pro/4k）
      ratio             -> aspect_ratio
      duration          -> duration（字符串！）
      generate_audio    -> sound（"on"/"off"）
      generate_audio    -> keep_original_sound（视频编辑时）
      watermark         -> watermark_info.enabled
    """
    # --- mode（分辨率）---
    resolution = request.resolution or "720p"
    body["mode"] = _KLING_MODE_MAP.get(resolution.lower(), "std")

    # --- aspect_ratio ---
    # 使用首帧参考或视频编辑功能时不传 aspect_ratio
    has_first_frame = any(
        part.type == "image_url" and part.role == "first_frame"
        for part in request.content
    )
    has_video = has_reference_video(request)

    if not has_first_frame and not has_video:
        ratio = request.ratio.lower() if request.ratio else "16:9"
        if ratio in ("16:9", "9:16", "1:1"):
            body["aspect_ratio"] = ratio
        else:
            body["aspect_ratio"] = "16:9"

    # --- duration（字符串！）---
    duration = request.duration or 5
    body["duration"] = str(duration)

    # --- sound（字符串 "on" / "off"）---
    if has_video:
        # 有参考视频时 sound 只能为 "off"
        body["sound"] = "off"
        body["keep_original_sound"] = "yes" if request.generate_audio else "no"
    else:
        body["sound"] = "on" if request.generate_audio else "off"

    # --- watermark ---
    if not request.watermark:
        body["watermark_info"] = {"enabled": False}


def _inject_extra(extra: dict[str, Any], body: dict[str, Any]) -> None:
    """注入额外参数（extra 字典中的可选参数）。"""
    # --- negative_prompt ---
    if "negative_prompt" in extra:
        body["negative_prompt"] = extra["negative_prompt"]

    # --- seed ---
    if "seed" in extra:
        body["seed"] = int(extra["seed"])

    # --- cfg_scale ---
    if "cfg_scale" in extra:
        body["cfg_scale"] = float(extra["cfg_scale"])

    # --- callback_url ---
    if "callback_url" in extra:
        body["callback_url"] = extra["callback_url"]

    # --- external_task_id ---
    if "external_task_id" in extra:
        body["external_task_id"] = extra["external_task_id"]

    # --- multi_shot ---
    if "multi_shot" in extra:
        body["multi_shot"] = bool(extra["multi_shot"])

    if "shot_type" in extra and body.get("multi_shot"):
        body["shot_type"] = extra["shot_type"]

    if "multi_prompt" in extra and body.get("multi_shot"):
        body["multi_prompt"] = extra["multi_prompt"]

    # --- camera_control ---
    if "camera_control" in extra:
        body["camera_control"] = extra["camera_control"]

    # --- element_list ---
    if "element_list" in extra:
        body["element_list"] = extra["element_list"]


__all__ = ["build_create_task_body", "has_media", "has_reference_video"]
