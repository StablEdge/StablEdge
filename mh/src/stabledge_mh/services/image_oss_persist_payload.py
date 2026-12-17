"""图片字节流相关的纯函数 helper。

把"按 base64 / URL 解析图片字节、识别 MIME、生成缩略图、序列化 usage"
等无状态逻辑集中在此文件，让 :class:`ImageOssPersistService` 只承担
"上传 + 写库" 的编排主线，避免主文件超过 350 行 / 多种职责堆积。

唯一对外暴露的运行时类型是 :class:`_ImagePayload`（被外部测试 import，
**禁止改名**）。其余 helper 用于在 service 层调用。
"""

from __future__ import annotations

import base64
import io
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx
from PIL import Image, UnidentifiedImageError

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# ── MIME / extension 映射 ─────────────────────────────────────────────────
#
# 故意保持窄集合：Azure / Vertex 默认 PNG；JPEG / WEBP 是 opt-in；未知 MIME
# 退化为 ``.bin`` 保证 object key 仍然 well-formed。

MIME_TO_EXTENSION: dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
}
DEFAULT_EXTENSION: str = ".bin"
DEFAULT_CONTENT_TYPE: str = "image/png"
THUMBNAIL_CONTENT_TYPE: str = "image/png"
THUMBNAIL_EXTENSION: str = ".png"
DEFAULT_THUMBNAIL_MAX_SIDE: int = 512
URL_FETCH_TIMEOUT_SECONDS: float = 30.0


# 用户可见的 "上游 payload malformed" 错误文案——这条路径不映射到新增的
# OSS persist sub_code，沿用旧文案以保持前端兼容。
PAYLOAD_MALFORMED_PUBLIC_MESSAGE: str = (
    "image_generation upstream payload was malformed; please retry."
)


@dataclass(slots=True, frozen=True)
class _ImagePayload:
    """图片字节流 + MIME 描述。

    名称带 underscore 是历史选择，已被 :mod:`tests` 直接 import；
    暂保留名称，移动到本文件后再由 :mod:`image_oss_persist_service` 重导出。
    """

    content: bytes
    content_type: str


UrlFetcher = Callable[[str], Awaitable[_ImagePayload]]


def decode_b64_payload(
    raw_b64: str,
    *,
    record_id: str,
    trace_id: str,
    index: int,
) -> _ImagePayload:
    """把 ``b64_json`` 字段解码为 :class:`_ImagePayload`。

    failure 路径**不**走 :func:`make_oss_persist_failed`：这是 "上游 payload
    malformed"，使用独立公共文案以兼容历史前端；调用方应捕获
    :class:`Exception` 并由 service 决定如何映射。
    """
    try:
        payload = base64.b64decode(raw_b64, validate=True)
    except (ValueError, TypeError) as exc:
        logger.error(
            "image_oss_persist b64_decode_failed record_id=%s trace_id=%s index=%d error=%s",
            record_id,
            trace_id,
            index,
            exc,
        )
        raise PayloadMalformedError(PAYLOAD_MALFORMED_PUBLIC_MESSAGE) from exc
    return _ImagePayload(
        content=payload,
        content_type=detect_image_content_type(payload),
    )


class PayloadMalformedError(Exception):
    """``b64`` 解码 / 缩略图生成失败时的内部错误。

    Service 层把这个翻译成 ``IMAGE_OSS_PERSIST_FAILED`` ProviderException
    （保留旧公共文案）。独立异常类型避免把 ``ValueError`` 等通用异常误判
    成网络瞬时错误而触发重试。
    """


async def fetch_url_payload(url: str) -> _ImagePayload:
    """默认的 httpx URL 下载实现；测试场景下注入替代品。"""
    async with httpx.AsyncClient(
        timeout=URL_FETCH_TIMEOUT_SECONDS,
        follow_redirects=True,
    ) as client:
        response = await client.get(url)
        response.raise_for_status()
    content = response.content
    content_type = normalise_content_type(response.headers.get("content-type"))
    if not content_type:
        content_type = detect_image_content_type(content)
    return _ImagePayload(content=content, content_type=content_type)


def build_thumbnail(
    payload: bytes,
    *,
    max_side: int,
    record_id: str,
    trace_id: str,
    index: int,
) -> bytes:
    """生成长边 ``max_side`` 的 PNG 缩略图字节。"""
    try:
        with Image.open(io.BytesIO(payload)) as image:
            image.thumbnail((max_side, max_side))
            if image.mode not in {"RGB", "RGBA"}:
                image = image.convert("RGBA")
            out = io.BytesIO()
            image.save(out, format="PNG", optimize=True)
            return out.getvalue()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        logger.error(
            "image_oss_persist thumbnail_failed record_id=%s trace_id=%s index=%d error=%s",
            record_id,
            trace_id,
            index,
            exc,
        )
        raise PayloadMalformedError(PAYLOAD_MALFORMED_PUBLIC_MESSAGE) from exc


def normalise_content_type(raw: str | None) -> str:
    """把 ``Content-Type`` header 规范化为小写、纯 MIME；非 ``image/*`` 返空。"""
    if not raw:
        return ""
    content_type = raw.split(";", 1)[0].strip().lower()
    return content_type if content_type.startswith("image/") else ""


def detect_image_content_type(payload: bytes) -> str:
    """通过 Pillow 嗅探字节判断 MIME；无法识别时退化为默认 PNG。"""
    try:
        with Image.open(io.BytesIO(payload)) as image:
            image_format = (image.format or "").upper()
    except (UnidentifiedImageError, OSError, ValueError):
        return DEFAULT_CONTENT_TYPE
    return {
        "PNG": "image/png",
        "JPEG": "image/jpeg",
        "JPG": "image/jpeg",
        "WEBP": "image/webp",
    }.get(image_format, DEFAULT_CONTENT_TYPE)


_USAGE_JSON_KEYS: tuple[str, ...] = (
    "n_images",
    "aspect_ratio",
    "size",
    "quality",
    "input_tokens",
    "output_tokens",
)


def usage_to_json(usage: object) -> dict:
    """``ImageGenerationUsage`` → ``dict``；``None`` 退化为空 dict。

    类型签名故意保持 ``object`` 而不是具体 dataclass：
    1. 避免在本 helper 模块反向 import ``ImageGenerationUsage``，让本模块保持
       零 domain 依赖。
    2. 部分 adapter 在历史路径里塞 ``Mock`` / ``dict`` / ``namedtuple``——用
       ``getattr`` 兜底比 ``usage.n_images`` 直接 ``AttributeError`` 更耐错。
    """
    if usage is None:
        return {}
    return {key: getattr(usage, key, None) for key in _USAGE_JSON_KEYS}


async def fetch_url_payload_with_retry(
    url: str,
    *,
    fetcher: UrlFetcher,
    max_attempts: int,
    initial_backoff_seconds: float,
    backoff_factor: float,
    async_sleep: Callable[[float], Awaitable[None]],
    record_id: str,
    trace_id: str,
    index: int,
) -> _ImagePayload:
    """指数退避包装上游 URL 拉取，返回 :class:`_ImagePayload`。

    成功时返回首个成功 attempt 的 payload；所有 attempts 失败时抛出最后一次
    异常（保留 traceback，供调用方 ``raise ... from exc`` 映射到
    ``IMAGE_OSS_PERSIST_FAILED``）。

    重试覆盖任意 ``Exception``——注入的 fetcher 不一定是 httpx，强假设异常
    类型会破坏未来扩展。
    """
    last_exc: BaseException | None = None
    total = max(1, int(max_attempts))
    for attempt in range(1, total + 1):
        try:
            return await fetcher(url)
        except Exception as exc:
            last_exc = exc
            is_final = attempt >= total
            logger.warning(
                "image_oss_persist url_fetch_attempt_failed record_id=%s "
                "trace_id=%s index=%d attempt=%d/%d error_type=%s error=%s "
                "final=%s",
                record_id,
                trace_id,
                index,
                attempt,
                total,
                type(exc).__name__,
                exc,
                is_final,
            )
            if is_final:
                break
            await async_sleep(
                _exponential_backoff(
                    attempt,
                    initial_backoff_seconds=initial_backoff_seconds,
                    backoff_factor=backoff_factor,
                )
            )
    logger.error(
        "image_oss_persist url_fetch_failed record_id=%s trace_id=%s index=%d attempts=%d error=%s",
        record_id,
        trace_id,
        index,
        total,
        last_exc,
    )
    # 显式 raise 而不是 ``assert``：``python -O`` 模式下 assert 会被剥离，
    # 退化为 ``raise None`` 反而遮盖原始 bug。
    if last_exc is None:
        raise RuntimeError(
            "fetch_url_payload_with_retry exhausted attempts but captured "
            "no exception; programming error in retry loop control"
        )
    raise last_exc


def _exponential_backoff(
    attempt: int,
    *,
    initial_backoff_seconds: float,
    backoff_factor: float,
) -> float:
    if initial_backoff_seconds <= 0.0:
        return 0.0
    factor = max(1.0, float(backoff_factor))
    return initial_backoff_seconds * (factor ** max(0, attempt - 1))


__all__ = [
    "DEFAULT_CONTENT_TYPE",
    "DEFAULT_EXTENSION",
    "DEFAULT_THUMBNAIL_MAX_SIDE",
    "MIME_TO_EXTENSION",
    "PAYLOAD_MALFORMED_PUBLIC_MESSAGE",
    "PayloadMalformedError",
    "THUMBNAIL_CONTENT_TYPE",
    "THUMBNAIL_EXTENSION",
    "URL_FETCH_TIMEOUT_SECONDS",
    "UrlFetcher",
    "_ImagePayload",
    "build_thumbnail",
    "decode_b64_payload",
    "detect_image_content_type",
    "fetch_url_payload",
    "fetch_url_payload_with_retry",
    "normalise_content_type",
    "usage_to_json",
]
