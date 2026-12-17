"""Veo 3 video task request builder.

Translates the hub's internal ``VideoGenerationRequest`` into a Vertex AI
``instances[]`` / ``parameters`` JSON body, handling all 5 input modes.
"""

from __future__ import annotations

import base64
import binascii
from typing import Any

import httpx

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.video_generation_request import (
    VideoContentPart,
    VideoGenerationRequest,
)

_DATA_URL_PREFIX = "data:"
_MAX_IMAGE_BYTES = 1_048_576


def build_create_task_body(
    *,
    request: VideoGenerationRequest,
    provider_model: str,
) -> dict[str, Any]:
    """Translate hub video request into Vertex AI predictLongRunning JSON.

    模式判断（按 content 自动路由）：
      text-only              → text_to_video
      image (first_frame)    → image_to_video（base64）
      image (first+last)     → image_to_video（gcsUri）
      image (reference)      → reference_images（base64）
      video_url              → video_extension（gcsUri）
    """
    instances: dict[str, Any] = {}
    _inject_prompt(request.content, instances)
    _inject_media(request.content, instances)
    _validate_instances(instances)

    parameters: dict[str, Any] = {}
    _inject_parameters(request, parameters, instances)

    return {"instances": [instances], "parameters": parameters}


def has_media(request: VideoGenerationRequest) -> bool:
    """Return True if the request contains any image/video content."""
    return any(part.type in {"image_url", "video_url"} for part in request.content)


def _inject_prompt(
    content: list[VideoContentPart], instances: dict[str, Any]
) -> None:
    texts = [part.text for part in content if part.type == "text" and part.text]
    if texts:
        instances["prompt"] = texts[0]


def _inject_media(
    content: list[VideoContentPart], instances: dict[str, Any]
) -> None:
    """注入图片/视频媒体。

    ⚠️ 编码方式因模式而异：
      - 首帧（带尾帧） → gcsUri（须先上传到 GCS）
      - 首帧（单张）   → bytesBase64Encoded
      - 参考图       → bytesBase64Encoded
      - 视频输入     → gcsUri（须先上传到 GCS）
    """
    first_frame = None
    last_frame = None
    reference_images: list[str] = []
    input_video = None

    for part in content:
        if part.type == "image_url" and part.url:
            if part.role == "first_frame":
                first_frame = part.url
            elif part.role == "last_frame":
                last_frame = part.url
            elif part.role == "reference_image":
                reference_images.append(part.url)
        elif part.type == "video_url" and part.url:
            input_video = part.url

    # --- 首帧 + 尾帧（gcsUri） ---
    if first_frame and last_frame:
        instances["image"] = _gcs_placeholder(first_frame)
        instances["lastFrame"] = _gcs_placeholder(last_frame)
        return

    # --- 单张首帧（bytesBase64Encoded） ---
    if first_frame:
        instances["image"] = _b64_placeholder(first_frame)

    # --- 参考图（bytesBase64Encoded） ---
    if reference_images:
        instances["referenceImages"] = [
            {
                "referenceType": "asset",
                "image": _b64_placeholder(url),
            }
            for url in reference_images
        ]

    # --- 视频输入（gcsUri） ---
    if input_video:
        instances["video"] = {
            "gcsUri": input_video,  # hub 需要先上传到 GCS
            "mimeType": _guess_video_mime(input_video),
        }


def _validate_instances(instances: dict[str, Any]) -> None:
    """Validate that we have at least a prompt or some media."""
    if not instances:
        raise ValidationException(
            message="Veo 3 request must have at least text prompt or media",
            code=ErrorCodeEnum.VALIDATION_UNSUPPORTED_FIELD,
        )


# ---------------------------------------------------------------------------
# Placeholder helpers
# ---------------------------------------------------------------------------


def _b64_placeholder(image_url: str) -> dict[str, str]:
    """占位结构，adapter 中 download OSS → base64 后替换。

    最终格式：{"bytesBase64Encoded": "/9j/4AAQ...", "mimeType": "image/jpeg"}
    """
    return {
        "_oss_url": image_url,
        "bytesBase64Encoded": "",
        "mimeType": _guess_image_mime(image_url),
    }


def _gcs_placeholder(image_url: str) -> dict[str, str]:
    """占位结构，adapter 中 upload 到 GCS 后替换为 gcsUri。

    最终格式：{"gcsUri": "gs://bucket/path/file.jpg", "mimeType": "image/jpeg"}
    """
    return {
        "_oss_url": image_url,
        "gcsUri": "",
        "mimeType": _guess_image_mime(image_url),
    }


def _data_url_parts(url: str) -> tuple[str, str] | None:
    """``(mime, base64 payload)`` of a ``data:<mime>;base64,...`` URL, else ``None``."""
    if not url.startswith(_DATA_URL_PREFIX):
        return None
    header, sep, payload = url[len(_DATA_URL_PREFIX) :].partition(",")
    mime, _, encoding = header.partition(";")
    if not sep or encoding.lower() != "base64":
        return None
    return mime.lower(), payload


def _guess_image_mime(url: str) -> str:
    inline = _data_url_parts(url)
    if inline is not None and inline[0].startswith("image/"):
        return inline[0]
    lower = url.lower()
    if lower.endswith(".png"):
        return "image/png"
    if lower.endswith(".jpg") or lower.endswith(".jpeg"):
        return "image/jpeg"
    if lower.endswith(".gif"):
        return "image/gif"
    if lower.endswith(".webp"):
        return "image/webp"
    return "image/jpeg"


def _guess_video_mime(url: str) -> str:
    lower = url.lower()
    if lower.endswith(".mov"):
        return "video/quicktime"
    if lower.endswith(".avi"):
        return "video/x-msvideo"
    if lower.endswith(".flv"):
        return "video/x-flv"
    return "video/mp4"


# ---------------------------------------------------------------------------
# Parameters injection
# ---------------------------------------------------------------------------


def _inject_parameters(
    request: VideoGenerationRequest,
    parameters: dict[str, Any],
    instances: dict[str, Any],
) -> None:
    """注入 parameters。

    注意：不同模式支持的参数不同。
    """
    # --- sampleCount（1-4）---
    parameters["sampleCount"] = 1

    # --- aspectRatio ---
    ratio = request.ratio.lower() if request.ratio else "16:9"
    if ratio in ("16:9", "9:16"):
        parameters["aspectRatio"] = ratio
    else:
        parameters["aspectRatio"] = "16:9"

    # --- durationSeconds（离散值 4/6/8）---
    duration = request.duration or 8
    if duration not in (4, 6, 8):
        duration = _clamp_duration(duration)
    parameters["durationSeconds"] = duration

    # --- resolution（仅 Veo 3）---
    resolution = request.resolution or "720p"
    parameters["resolution"] = resolution

    # --- personGeneration ---
    person_gen = request.extra.get("person_generation")
    if person_gen in ("allow_adult", "disallow"):
        parameters["personGeneration"] = person_gen
    else:
        parameters["personGeneration"] = "allow_adult"

    # --- seed ---
    if "seed" in request.extra:
        seed = int(request.extra["seed"])
        if 0 <= seed <= 4294967295:
            parameters["seed"] = seed

    # --- negativePrompt ---
    if "negative_prompt" in request.extra:
        parameters["negativePrompt"] = request.extra["negative_prompt"]

    # --- resizeMode（仅首帧图片模式）---
    if "image" in instances and "lastFrame" not in instances:
        resize = request.extra.get("resize_mode")
        if resize in ("crop", "pad"):
            parameters["resizeMode"] = resize
        else:
            parameters["resizeMode"] = "crop"


def _clamp_duration(d: int) -> int:
    if d <= 4:
        return 4
    if d <= 6:
        return 6
    return 8


# ---------------------------------------------------------------------------
# Media resolution (OSS download → base64 / upload GCS)
# ---------------------------------------------------------------------------


async def resolve_media(
    *,
    body: dict[str, Any],
    client: httpx.AsyncClient,
    gcs_manager: "Veo3GcsMediaManager | None" = None,  # noqa: F821
) -> dict[str, Any]:
    """解析 body 中的媒体占位。

    两种占位处理方式：
      a) _b64_placeholder:  download OSS → base64 → 替换 bytesBase64Encoded
      b) _gcs_placeholder:  download OSS → upload GCS → 替换 gcsUri
    """
    async def _resolve(obj: dict) -> None:
        for key in list(obj.keys()):
            val = obj[key]
            if isinstance(val, dict) and "_oss_url" in val:
                url = val.pop("_oss_url")  # type: str
                raw_bytes = await _download_file(url, client)

                # gcsUri 模式 → 上传到 GCS
                if "gcsUri" in val:
                    val.pop("gcsUri")
                    if gcs_manager is not None:
                        gcs_path = await gcs_manager.upload_image(
                            raw_bytes, _guess_image_mime(url)
                        )
                        val["gcsUri"] = gcs_path
                    else:
                        # 降级为 base64（无 GCS 权限时）
                        val["bytesBase64Encoded"] = base64.b64encode(raw_bytes).decode("ascii")
                else:
                    # bytesBase64Encoded 模式
                    val["bytesBase64Encoded"] = base64.b64encode(raw_bytes).decode("ascii")
            elif isinstance(val, list):
                for item in val:
                    if isinstance(item, dict):
                        await _resolve(item)
            elif isinstance(val, dict):
                await _resolve(val)

    await _resolve(body)
    return body


async def _download_file(url: str, client: httpx.AsyncClient) -> bytes:
    inline = _data_url_parts(url)
    if inline is not None:
        # Inline image (data: URL); same size rule as a downloaded one.
        try:
            data = base64.b64decode(inline[1], validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValidationException(
                message="Image data URL is not valid base64",
                code=ErrorCodeEnum.VALIDATION_ERROR,
            ) from exc
        if len(data) > _MAX_IMAGE_BYTES:
            raise ValidationException(
                message=f"Image exceeds 1MB limit: inline image ({len(data)} bytes)",
                code=ErrorCodeEnum.VALIDATION_ERROR,
            )
        return data
    response = await client.get(url, timeout=60)
    response.raise_for_status()
    data = response.content
    if len(data) > 1_048_576:
        raise ValidationException(
            message=f"Image exceeds 1MB limit: {url} ({len(data)} bytes)",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    return data


__all__ = ["build_create_task_body", "has_media", "resolve_media"]
