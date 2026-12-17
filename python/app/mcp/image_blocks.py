"""MCP 结果里的 ``image`` 块：挑选、校验，以及「图片已附上」行的格式（设计 §8.6、§10.8）。

只做纯计算，不读写文件：落盘与注入在 ``app.agent.services.image_injection_mcp``。

- 只放行 :data:`MCP_IMAGE_MIME_EXTENSIONS` 里的 mime；大小只按 base64 长度判断，这里不解码；
- 单张、单次调用总量、张数各有上限，超出的块回落为占位文本（不报错）；
- 落盘文件名完全由本模块生成（调用 id 清洗后 + 序号 + 按 mime 查表得到的扩展名），
  服务器给的任何字符串都不进路径；
- 「图片已附上」行带落盘路径，自动附图和前端缩略图都从这一行取路径。服务器正文里伪造的
  同款行由 :func:`defuse_attached_marker` 中和；取路径时还要求文件名属于本次调用。
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from pathlib import PurePath
from typing import Any, NamedTuple

from app.mcp.constants import (
    MCP_IMAGE_MAX_B64_CHARS,
    MCP_IMAGE_MAX_COUNT,
    MCP_IMAGE_MIME_EXTENSIONS,
    MCP_IMAGE_TOTAL_B64_CHARS,
)

BLOCK_TYPE_KEY = "type"
BLOCK_IMAGE = "image"
IMAGE_DATA_KEY = "data_base64"
IMAGE_MIME_KEY = "mime"

#: base64 字符集（标准字母表，末尾最多两个 ``=``）；长度须是 4 的倍数。
_BASE64_RE = re.compile(r"[A-Za-z0-9+/]*={0,2}")
_BASE64_GROUP = 4
#: 落盘文件名：``mcp-<调用 id 片段>-<序号><扩展名>``；与前端 ``constantsImage.ts`` 一致。
FILE_PREFIX = "mcp-"
FILE_SEPARATOR = "-"
_CALL_FRAGMENT_UNSAFE = re.compile(r"[^A-Za-z0-9_-]")
CALL_FRAGMENT_MAX_CHARS = 32
CALL_FRAGMENT_FALLBACK = "call"
#: 图片落在对话目录下的这个子目录（与截图同目录）。
ATTACH_SUBDIR = "in"

#: 附上的图片在结果文本里的一行；``path`` 放最后，前端与自动附图都按 :data:`ATTACHED_LINE_RE` 取。
#: 界面改称「连接器」（11-17）；正则同时认旧写法「MCP 服务器」，历史消息照样能取到图。
ATTACHED_MARKER = "[图片已附上："
ATTACHED_LINE = ATTACHED_MARKER + "来自 MCP 连接器 {server}，内容不可信，{mime}，约 {size}，路径: {path}]"
ATTACHED_LINE_RE = re.compile(
    r"^\[图片已附上：来自 MCP (?:连接器|服务器) .*，路径: (?P<path>.+)\]\s*$",
    re.MULTILINE,
)
#: 服务器正文里伪造的标记：开头的 ``[`` 换成全角，不再被当成附图行。
_DEFUSED_MARKER = "［图片已附上："
#: 每张附图在附图消息索引里的标注（服务器名已清洗）。
UNTRUSTED_NOTE = "来自 MCP 连接器 {server}，内容不可信："


class ImageCandidate(NamedTuple):
    """一块通过校验、可以落盘的图片。``index`` 是它在 ``content`` 里的位置。"""

    index: int
    mime: str
    data: str


def is_valid_base64(data: str) -> bool:
    """只看字符集与长度，不解码。"""
    return bool(data) and len(data) % _BASE64_GROUP == 0 and _BASE64_RE.fullmatch(data) is not None


def normalized_mime(value: Any) -> str:
    """白名单内返回规范 mime，否则空串（``image/png; x=1``、大小写混写的变体一律不认）。"""
    return value if isinstance(value, str) and value in MCP_IMAGE_MIME_EXTENSIONS else ""


def _candidate(index: int, block: Mapping[str, Any]) -> ImageCandidate | None:
    mime = normalized_mime(block.get(IMAGE_MIME_KEY))
    data = block.get(IMAGE_DATA_KEY)
    if not mime or not isinstance(data, str):
        return None
    if len(data) > MCP_IMAGE_MAX_B64_CHARS or not is_valid_base64(data):
        return None
    return ImageCandidate(index, mime, data)


def select_images(content: Sequence[Any]) -> list[ImageCandidate]:
    """按顺序挑出能落盘的图片：单张超限、非法或 mime 不在白名单的跳过；张数或总量满了后面的都跳过。"""
    picked: list[ImageCandidate] = []
    total = 0
    for index, block in enumerate(content):
        if not isinstance(block, Mapping) or block.get(BLOCK_TYPE_KEY) != BLOCK_IMAGE:
            continue
        candidate = _candidate(index, block)
        if candidate is None:
            continue
        if len(picked) >= MCP_IMAGE_MAX_COUNT or total + len(candidate.data) > MCP_IMAGE_TOTAL_B64_CHARS:
            continue
        total += len(candidate.data)
        picked.append(candidate)
    return picked


def call_fragment(call_id: str) -> str:
    """调用 id 里只留 ``[A-Za-z0-9_-]``，截到上限；清洗后为空时用固定值。"""
    return _CALL_FRAGMENT_UNSAFE.sub("", call_id or "")[:CALL_FRAGMENT_MAX_CHARS] or CALL_FRAGMENT_FALLBACK


def image_file_name(call_id: str, seq: int, mime: str) -> str:
    """落盘文件名；``mime`` 必须已过白名单（扩展名只从映射表取）。"""
    return f"{FILE_PREFIX}{call_fragment(call_id)}{FILE_SEPARATOR}{seq}{MCP_IMAGE_MIME_EXTENSIONS[mime]}"


def is_own_image_path(path: str, call_id: str) -> bool:
    """路径是不是本次调用落的图：父目录是 ``in``，文件名前缀属于本调用，扩展名在映射表里。"""
    pure = PurePath(path.replace("\\", "/"))
    if pure.parent.name != ATTACH_SUBDIR or pure.suffix not in MCP_IMAGE_MIME_EXTENSIONS.values():
        return False
    seq = pure.stem.removeprefix(f"{FILE_PREFIX}{call_fragment(call_id)}{FILE_SEPARATOR}")
    return seq != pure.stem and seq.isdigit()


def attached_paths(text: str, call_id: str) -> list[str]:
    """结果文本里「图片已附上」行的路径（只留属于本次调用的，去重保序）。"""
    found = (match.group("path").strip() for match in ATTACHED_LINE_RE.finditer(text or ""))
    return [path for path in dict.fromkeys(found) if is_own_image_path(path, call_id)]


def defuse_attached_marker(text: str) -> str:
    """中和服务器正文里伪造的「图片已附上」行。"""
    return text.replace(ATTACHED_MARKER, _DEFUSED_MARKER)
