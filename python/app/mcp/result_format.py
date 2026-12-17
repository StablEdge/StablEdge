"""把宿主整理过的 MCP 结果转成给模型的文本，并包裹为外部不可信内容（设计 §8.6、§10.8）。

- ``text``：原样；``resource_link``：只回 URI 与名称，不自动读取；嵌入 ``resource``：text 原样、blob 只回说明；
- ``image``（契约 ``{type, mime, data_base64}``）：多模态模型下由 ``image_injection_mcp`` 落进对话附件目录，
  这里回「图片已附上」行（来源服务器、不可信标注、mime、大小、路径），图片随后作为原生图片块注入；
  未落盘的（非多模态、mime 不在白名单、超限、落盘失败）回落为占位文本，base64 都不进文本上下文；
  正文里伪造的「图片已附上」行被中和；``audio`` 与其他未知类型只回占位文本；
- ``isError: true`` 作为正常工具结果交给模型，错误文本超 11,000 字符保留首尾各 5,000；
- 宿主回 ``truncated: true`` 时在正文末尾标明结果已被宿主截断；
- 整段包进 ``<mcp-result server=... tool=...>``，正文里伪造的同名标签被中和（``<`` 换成全角 ``＜``，
  与宿主 ``peer/format.rs`` 处理 ``<peer-message>`` 的做法一致）。
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from app.mcp import image_blocks
from app.mcp.constants import (
    CALL_STATUS_OK,
    MCP_ERROR_TEXT_KEEP_CHARS,
    MCP_ERROR_TEXT_MAX_CHARS,
    MCP_RESULT_MAX_CHARS,
    RESULT_TAG,
)
from app.mcp.errors import LOCAL_MCP_PROTOCOL_ERROR, error_text
from app.mcp.gateway import McpCallResult
from app.mcp.text_clean import clean_text

BLOCK_TEXT = "text"
BLOCK_IMAGE = image_blocks.BLOCK_IMAGE
BLOCK_RESOURCE_LINK = "resource_link"
BLOCK_RESOURCE = "resource"
IMAGE_DATA_KEY = image_blocks.IMAGE_DATA_KEY
IMAGE_MIME_KEY = image_blocks.IMAGE_MIME_KEY
#: base64 每 4 字符编码 3 字节。
_BASE64_CHARS_PER_GROUP = 4
_BYTES_PER_GROUP = 3
_BYTES_PER_KB = 1024

_TAG_RE = re.compile(rf"<(/?\s*{re.escape(RESULT_TAG)})", re.IGNORECASE)
_FULLWIDTH_LT = "＜"
_ATTR_UNSAFE = re.compile(r'[<>"&\s]')
_OMITTED = "\n…（中间省略 {count} 字符）…\n"
_TRUNCATED = "\n…（结果过长，已截断 {count} 字符）"
_ERROR_PREFIX = "[MCP 工具报告错误] "
_EMPTY = "（工具没有返回内容）"
_HOST_TRUNCATED = "\n[结果已被宿主截断，以上不是完整内容]"
_IMAGE_PLACEHOLDER = "[图片未进上下文：来自 MCP 连接器 {server}，{mime}，约 {size}]"
_UNKNOWN_PLACEHOLDER = "[不支持的内容类型：{kind}，来自 MCP 连接器 {server}，内容未进上下文]"
_UNKNOWN_MIME = "未知类型"
_UNKNOWN_KIND = "未知"
_LABEL_MAX_CHARS = 80


def neutralize(text: str) -> str:
    """中和正文里伪造的 ``<mcp-result>`` / ``</mcp-result>`` 标签。"""
    return _TAG_RE.sub(lambda match: _FULLWIDTH_LT + match.group(1), text)


def _attr(value: str) -> str:
    return _ATTR_UNSAFE.sub("_", value)


def keep_head_tail(text: str, max_chars: int = MCP_ERROR_TEXT_MAX_CHARS, keep: int = MCP_ERROR_TEXT_KEEP_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    return text[:keep] + _OMITTED.format(count=len(text) - 2 * keep) + text[-keep:]


def _label(value: Any, fallback: str) -> str:
    return clean_text(value, _LABEL_MAX_CHARS, single_line=True) or fallback


def server_label(server: Any) -> str:
    """服务器名在给模型的文本里的写法（去控制字符、单行、截断）；附图标注与占位行共用。"""
    return _label(server, _UNKNOWN_KIND)


def base64_size_bytes(data: Any) -> int:
    """按 base64 长度估算原始字节数（不解码）。"""
    if not isinstance(data, str):
        return 0
    text = data.strip()
    return max(len(text) * _BYTES_PER_GROUP // _BASE64_CHARS_PER_GROUP - text.count("=", -2), 0)


def _size_text(size: int) -> str:
    return f"{size} B" if size < _BYTES_PER_KB else f"{size / _BYTES_PER_KB:.1f} KB"


def _image_line(block: Mapping[str, Any], server: str, attached_path: str = "") -> str:
    size = _size_text(base64_size_bytes(block.get(IMAGE_DATA_KEY)))
    mime = _label(block.get(IMAGE_MIME_KEY), _UNKNOWN_MIME)
    label = server_label(server)
    if attached_path:
        return image_blocks.ATTACHED_LINE.format(server=label, mime=mime, size=size, path=attached_path)
    return _IMAGE_PLACEHOLDER.format(server=label, mime=mime, size=size)


def _resource_line(resource: Mapping[str, Any]) -> str:
    if isinstance(resource.get("text"), str):
        return str(resource["text"])
    uri = str(resource.get("uri") or "")
    mime = str(resource.get("mimeType") or "")
    return f"[嵌入资源 {uri}（{mime or 'blob'}），二进制内容未进上下文]"


def block_text(block: Mapping[str, Any], server: str = "", attached_path: str = "") -> str:
    """一个内容块给模型的文本；``attached_path`` 非空表示这张图已落盘（只对 image 块有意义）。"""
    if str(block.get("type") or "") == BLOCK_IMAGE:
        return _image_line(block, server, attached_path)
    return image_blocks.defuse_attached_marker(_other_block_text(block, server))


def _other_block_text(block: Mapping[str, Any], server: str) -> str:
    kind = str(block.get("type") or "")
    if kind == BLOCK_TEXT:
        return str(block.get("text") or "")
    if kind == BLOCK_RESOURCE_LINK:
        name = str(block.get("name") or block.get("title") or "")
        return f"[资源链接（未读取）] {name} {block.get('uri') or ''}".strip()
    if kind == BLOCK_RESOURCE:
        resource = block.get("resource")
        return _resource_line(resource) if isinstance(resource, Mapping) else ""
    return _UNKNOWN_PLACEHOLDER.format(kind=_label(kind, _UNKNOWN_KIND), server=_label(server, _UNKNOWN_KIND))


def _body(server: str, result: McpCallResult, attached: Mapping[int, str]) -> str:
    texts = (block_text(block, server, attached.get(index, "")) for index, block in enumerate(result.content))
    parts = [text for text in texts if text]
    if not parts and result.structured is not None:
        parts.append(image_blocks.defuse_attached_marker(json.dumps(result.structured, ensure_ascii=False)))
    body = "\n".join(parts) or _EMPTY
    if result.is_error:
        body = _ERROR_PREFIX + keep_head_tail(body)
    elif len(body) > MCP_RESULT_MAX_CHARS:
        body = body[:MCP_RESULT_MAX_CHARS] + _TRUNCATED.format(count=len(body) - MCP_RESULT_MAX_CHARS)
    return body + _HOST_TRUNCATED if result.truncated else body


def wrap_untrusted(server: str, tool: str, body: str) -> str:
    return (
        f'<{RESULT_TAG} server="{_attr(server)}" tool="{_attr(tool)}" trust="untrusted">\n'
        f"{neutralize(body)}\n"
        f"</{RESULT_TAG}>"
    )


def format_call_result(server: str, tool: str, result: McpCallResult, attached: Mapping[int, str] | None = None) -> str:
    """``status=ok`` 的结果（含 ``isError``）给模型的完整文本；``attached`` 是已落盘图片 ``{块序号: 路径}``。"""
    return wrap_untrusted(server, tool, _body(server, result, attached or {}))


def call_result_text(server: str, tool: str, result: McpCallResult, attached: Mapping[int, str] | None = None) -> str:
    """一次调用给模型的文本：``status=ok`` 走 :func:`format_call_result`，其余按错误码给错误文本。"""
    if result.status == CALL_STATUS_OK:
        return format_call_result(server, tool, result, attached)
    return error_text(result.code or LOCAL_MCP_PROTOCOL_ERROR, clean_text(result.message, MCP_ERROR_TEXT_MAX_CHARS))
