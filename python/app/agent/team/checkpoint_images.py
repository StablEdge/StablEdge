"""成员存档提交前，只留最近几张图的原始数据。

宿主 ``/secure/subagent-state`` 的请求体上限是 2 MB。视觉类成员会把每张图的
base64 留在历史里，token 估算很小、体积却很快顶满，保存就会 413，这一轮等于没做完。
更早的图换成一行带路径的文字，需要回看时仍可以按路径再读。
"""

from __future__ import annotations

import re
from typing import Any

from app.primitives.messages import BaseMessage

KEEP_RECENT_RAW_IMAGES = 2
_IMAGE_BLOCK_TYPES = frozenset({"image", "image_url"})
_PATH_LINE = re.compile(r"^\d+\.\s+(?P<path>\S.*?)\s*$", re.MULTILINE)


def trim_member_checkpoint_images(
    messages: list[BaseMessage],
    *,
    keep: int = KEEP_RECENT_RAW_IMAGES,
) -> list[BaseMessage]:
    """返回可提交的消息列表；没有需要省略的图时原样返回。"""
    located = [
        (message_index, block_index)
        for message_index, message in enumerate(messages)
        for block_index, block in enumerate(_content_blocks(message))
        if _is_raw_image(block)
    ]
    drop = set(located[: max(0, len(located) - keep)])
    if not drop:
        return messages
    trimmed = list(messages)
    for message_index in {index for index, _ in drop}:
        message = messages[message_index]
        blocks = _content_blocks(message)
        paths = _indexed_paths(blocks)
        seen = 0
        content: list[Any] = []
        for block_index, block in enumerate(blocks):
            if (message_index, block_index) not in drop:
                if _is_raw_image(block):
                    seen += 1
                content.append(block)
                continue
            path = paths[seen] if seen < len(paths) else ""
            seen += 1
            content.append({"type": "text", "text": f"[图片已省略：{path}]" if path else "[图片已省略]"})
        trimmed[message_index] = message.model_copy(update={"content": content})
    return trimmed


def _content_blocks(message: BaseMessage) -> list[Any]:
    content = message.content
    return list(content) if isinstance(content, list) else []


def _indexed_paths(blocks: list[Any]) -> list[str]:
    texts = [
        str(block.get("text") or "") for block in blocks if isinstance(block, dict) and block.get("type") == "text"
    ]
    return [match.group("path") for match in _PATH_LINE.finditer("\n".join(texts))]


def _is_raw_image(block: object) -> bool:
    if not isinstance(block, dict) or block.get("type") not in _IMAGE_BLOCK_TYPES:
        return False
    source = block.get("source")
    if isinstance(source, dict) and source.get("type") == "base64" and source.get("data"):
        return True
    url = ""
    if isinstance(source, dict):
        url = str(source.get("url") or "")
    image_url = block.get("image_url")
    if isinstance(image_url, dict):
        url = str(image_url.get("url") or url)
    elif isinstance(image_url, str):
        url = image_url
    return url.startswith("data:")
