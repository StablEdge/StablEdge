"""把单个图片附件解析成 human 消息里的 content block（图片通道白名单的收口点）。

- SVG 是矢量文本，直接原位降级为文本说明，不去读取 / 压缩 payload；
- payload 可恢复但不在白名单内（如转码失败的 bmp）时同样降级为文本说明；
- payload 无法恢复时 `block` 为 None，由调用方抛结构化 422。

文本说明块不计入图片预算（`b64_size` 为 0）；图片块按 data URL 长度计入。
"""

from __future__ import annotations

from typing import Any, NamedTuple

from .contracts import ImageAttachment
from .image_payload_blocks import image_block_from_data_url, is_svg_media, unsupported_image_note_block
from .image_payload_store import resolve_image_data_url


class ResolvedAttachmentBlock(NamedTuple):
    block: dict[str, Any] | None
    b64_size: int


def resolve_attachment_block(
    att: ImageAttachment,
    *,
    thread_id: str,
    stream_id: str,
    model_key: str,
) -> ResolvedAttachmentBlock:
    """返回附件对应的 content block 及其计入图片预算的大小；无法恢复时 block 为 None。"""
    if is_svg_media(att.path or att.name, att.mime_type):
        return ResolvedAttachmentBlock(unsupported_image_note_block(att.name, att.path, att.mime_type), 0)
    data_url = resolve_image_data_url(
        att,
        thread_id=thread_id,
        stream_id=stream_id,
        model_key=model_key,
    )
    if data_url is None:
        return ResolvedAttachmentBlock(None, 0)
    block = image_block_from_data_url(data_url)
    if block is None:
        return ResolvedAttachmentBlock(unsupported_image_note_block(att.name, att.path, att.mime_type), 0)
    return ResolvedAttachmentBlock(block, len(data_url))
