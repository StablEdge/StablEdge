"""Convert image URLs into model-hub native image blocks.

只产出白名单格式（`MODEL_IMAGE_MEDIA_TYPES`）的 image block；其它格式返回 None，由调用方
降级为文本说明，绝不把 svg / bmp 等改写成 jpeg 冒充图片发给上游。
"""

import os
import re
from typing import Any
from urllib.parse import urlsplit

from .image_media_constants import (
    MEDIA_TYPE_ALIASES,
    MODEL_IMAGE_MEDIA_TYPE_BY_EXT,
    MODEL_IMAGE_MEDIA_TYPES,
    SVG_FILE_EXTENSION,
    SVG_MEDIA_TYPE,
    UNSUPPORTED_IMAGE_NOTE_TEMPLATE,
    UNSUPPORTED_IMAGE_REASON,
    VIEW_IMAGE_SVG_HINT,
)

# 允许 `data:image/png;charset=utf-8;base64,` 这类带参数的写法；参数段在 normalize 时丢弃。
_DATA_URL_MEDIA_RE = re.compile(
    r"^data:(?P<media>[^;,]+)(?P<params>(?:;[^;,]*)*?);base64,(?P<data>.+)$",
    re.DOTALL | re.IGNORECASE,
)
_HTTP_PREFIXES = ("http://", "https://")


def normalize_media_type(raw: str | None) -> str:
    """去参数、去空白、转小写并归一别名：`IMAGE/JPG; charset=x` → `image/jpeg`。"""
    base = str(raw or "").split(";", 1)[0].strip().lower()
    return MEDIA_TYPE_ALIASES.get(base, base)


def is_model_image_media_type(raw: str | None) -> bool:
    return normalize_media_type(raw) in MODEL_IMAGE_MEDIA_TYPES


def is_svg_path(path: str | None) -> bool:
    return os.path.splitext(str(path or ""))[1].lower() == SVG_FILE_EXTENSION


def is_svg_media(path: str | None, media_type: str | None) -> bool:
    return is_svg_path(path) or normalize_media_type(media_type) == SVG_MEDIA_TYPE


def unsupported_image_note(name: str, path: str, media_type: str | None = None) -> str:
    """图片没能进 image block 时放在原位置的文本说明（SVG 附带 text_file 读取提示）。"""
    reason = VIEW_IMAGE_SVG_HINT if is_svg_media(path or name, media_type) else UNSUPPORTED_IMAGE_REASON
    return UNSUPPORTED_IMAGE_NOTE_TEMPLATE.format(name=name or os.path.basename(path), path=path, reason=reason)


def unsupported_image_note_block(name: str, path: str, media_type: str | None = None) -> dict[str, str]:
    return {"type": "text", "text": unsupported_image_note(name, path, media_type)}


def _url_media_type(url: str) -> str:
    return MODEL_IMAGE_MEDIA_TYPE_BY_EXT.get(os.path.splitext(urlsplit(url).path)[1].lower(), "")


def image_block_from_data_url(data_url: str) -> dict[str, Any] | None:
    """Convert a base64 data URL or HTTP URL to a native ImageBlock; non-whitelisted formats return None."""
    if not data_url:
        return None
    match = _DATA_URL_MEDIA_RE.match(data_url)
    if match:
        media_type = normalize_media_type(match.group("media"))
        if media_type not in MODEL_IMAGE_MEDIA_TYPES:
            return None
        return {
            "type": "image",
            "source": {"type": "base64", "media_type": media_type, "data": match.group("data")},
        }
    if data_url.startswith(_HTTP_PREFIXES):
        if not _url_media_type(data_url):
            return None
        return {"type": "image", "source": {"type": "url", "url": data_url}}
    return None
