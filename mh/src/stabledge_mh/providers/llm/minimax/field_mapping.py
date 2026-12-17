"""MiniMax 内部字段映射表与纯函数。

只放稳定的映射表 + 不依赖业务上下文的小函数。
MiniMax 在 OpenAI Chat Completions 协议上完全兼容，finish_reason 沿用
OpenAI 集合（``stop`` / ``length`` / ``tool_calls`` / ``content_filter``）。
"""
from __future__ import annotations

import json
import re
from typing import Any

from .constants import (
    BASE_RESP_KEY_STATUS_CODE,
    BASE_RESP_KEY_STATUS_MSG,
    MULTIMODAL_MARKER,
    RESP_KEY_BASE_RESP,
    RESP_KEY_INPUT_SENSITIVE,
    RESP_KEY_INPUT_SENSITIVE_TYPE,
    RESP_KEY_OUTPUT_SENSITIVE,
    RESP_KEY_OUTPUT_SENSITIVE_INT,
    RESP_KEY_OUTPUT_SENSITIVE_TYPE,
)

# ---------------------------------------------------------------------------
# Chat Completions ``finish_reason``
# ---------------------------------------------------------------------------
FINISH_REASON_STOP = "stop"
FINISH_REASON_LENGTH = "length"
FINISH_REASON_TOOL_CALLS = "tool_calls"
FINISH_REASON_CONTENT_FILTER = "content_filter"

# ---------------------------------------------------------------------------
# <think> 标签处理
# ---------------------------------------------------------------------------
_THINK_TAG_PATTERN = re.compile(r"<think>.*?</think>\s*", re.DOTALL)


def strip_think_tags(text: str) -> str:
    """Strip ``<think>...</think>`` tags from model output text.

    When ``reasoning_split`` is false (default), MiniMax embeds thinking
    content inside ``<think>`` tags within the ``content`` field.

    :param text: raw output text potentially containing ``<think>`` tags.
    :return: cleaned text with tags removed.
    """
    return _THINK_TAG_PATTERN.sub("", text).strip()


# ---------------------------------------------------------------------------
# base_resp 业务错误检查
# ---------------------------------------------------------------------------


def check_base_resp_error(raw: dict[str, Any]) -> str | None:
    """检查 MiniMax ``base_resp`` 业务状态码。

    MiniMax 在 HTTP 200 内仍可能通过 ``base_resp.status_code != 0``
    表示业务错误（如内容审核未通过、参数校验等）。适配器应在 JSON 解析后
    调用此函数。

    :param raw: MiniMax 完整 JSON 响应。
    :return: 非零时返回格式化错误字符串；零或缺失时返回 ``None``。
    """
    base_resp = raw.get(RESP_KEY_BASE_RESP)
    if not isinstance(base_resp, dict):
        return None
    status_code = base_resp.get(BASE_RESP_KEY_STATUS_CODE, 0)
    if status_code == 0:
        return None
    status_msg = base_resp.get(BASE_RESP_KEY_STATUS_MSG, "")
    return f"minimax base_resp error: status_code={status_code}, status_msg={status_msg}"


# ---------------------------------------------------------------------------
# 敏感检测元数据提取
# ---------------------------------------------------------------------------


def extract_sensitive_metadata(raw: dict[str, Any]) -> dict[str, Any]:
    """提取 MiniMax 响应中的敏感检测结果。

    MiniMax 会在每次请求的响应中附加 ``input_sensitive`` /
    ``output_sensitive`` 等字段，标识输入输出是否命中敏感词规则。

    :param raw: MiniMax 完整 JSON 响应。
    :return: 包含敏感检测字段的 dict（``input_sensitive`` 等均为 bool/int）。
    """
    return {
        RESP_KEY_INPUT_SENSITIVE: raw.get(RESP_KEY_INPUT_SENSITIVE, False),
        RESP_KEY_OUTPUT_SENSITIVE: raw.get(RESP_KEY_OUTPUT_SENSITIVE, False),
        RESP_KEY_INPUT_SENSITIVE_TYPE: raw.get(RESP_KEY_INPUT_SENSITIVE_TYPE, 0),
        RESP_KEY_OUTPUT_SENSITIVE_TYPE: raw.get(RESP_KEY_OUTPUT_SENSITIVE_TYPE, 0),
        RESP_KEY_OUTPUT_SENSITIVE_INT: raw.get(RESP_KEY_OUTPUT_SENSITIVE_INT, 0),
    }


# ---------------------------------------------------------------------------
# MiniMax 多模态 content 编码/解码
# ---------------------------------------------------------------------------
# MiniMax M3 的 content 支持 str | list[dict] 格式。为不改动全局
# Message.content: str 类型，将 list 编码为 JSON 字符串 + 标记前缀，
# 仅 MiniMax 适配器解析。其他 provider 看到的是普通字符串。
# ---------------------------------------------------------------------------


def encode_multimodal_content(parts: list[dict]) -> str:
    """将多模态 content list 编码为带标记的字符串。

    :param parts: 多模态内容数组，如 ``[{"type":"text","text":"..."}, ...]``。
    :return: ``"__MM__<json-encoded-array>"`` 格式字符串。
    """
    return f"{MULTIMODAL_MARKER}{json.dumps(parts, ensure_ascii=False)}"


def decode_multimodal_content(content: str) -> str | list[dict]:
    """解码 MiniMax 多模态 content 字符串。

    如果 content 以 ``__MM__`` 开头，尝试将后续部分解析为 JSON 数组；
    否则原样返回。

    :param content: 原始 content 字符串。
    :return: 原始字符串或多模态内容数组。
    """
    if not content.startswith(MULTIMODAL_MARKER):
        return content
    try:
        decoded = json.loads(content[len(MULTIMODAL_MARKER):])
        if isinstance(decoded, list):
            return decoded
    except json.JSONDecodeError:
        pass
    return content


# ---------------------------------------------------------------------------
# 透明多模态：自动检测 content 中的 base64 图片
# ---------------------------------------------------------------------------
_IMAGE_DATA_RE = re.compile(r'data:image/[a-z]+;base64,[a-zA-Z0-9+/=]+', re.IGNORECASE)


def auto_multimodal_content(content: str) -> str | list[dict]:
    """检测 content 中的 base64 图片数据，构建多模态数组。

    MiniMax API 接受 ``content`` 为 ``str | list[dict]``。
    当检测到 data URL 时，返回 ``[{"type":"text"}, {"type":"image_url"}]``
    数组格式。多图时包含多个 ``image_url`` 块。

    :param content: 原始 content 字符串。
    :return: 纯文本字符串或多模态 content 数组。
    """
    if not isinstance(content, str):
        return content
    matches = list(_IMAGE_DATA_RE.finditer(content))
    if not matches:
        return content

    blocks: list[dict] = []
    last_end = 0

    for m in matches:
        text_chunk = content[last_end:m.start()]
        if text_chunk.strip():
            blocks.append({"type": "text", "text": text_chunk.strip()})
        blocks.append({"type": "image_url", "image_url": {"url": m.group(0)}})
        last_end = m.end()

    remaining = content[last_end:].strip()
    if remaining:
        if blocks[-1]["type"] == "text":
            blocks[-1]["text"] = f"{blocks[-1]['text']} {remaining}"
        else:
            blocks.append({"type": "text", "text": remaining})

    if not any(b["type"] == "text" for b in blocks):
        blocks.insert(0, {"type": "text", "text": "请描述这张图片"})

    return blocks


def count_images(content: str) -> int:
    """统计文本中 data:image/... URL 的数量。

    :param content: 原始 content 字符串。
    :return: data URL 数量。
    """
    if not isinstance(content, str):
        return 0
    return len(_IMAGE_DATA_RE.findall(content))


def strip_image_urls(content: str) -> str:
    """去除文本中所有 data:image/... URL。

    :param content: 原始 content 字符串。
    :return: 去除图片 URL 后的文本。
    """
    if not isinstance(content, str):
        return str(content)
    return _IMAGE_DATA_RE.sub("", content).strip()


def split_image_messages(content: str) -> list[str]:
    """将含多个 data URL 的文本拆分为多条消息文本，每条一个 data URL。

    MiniMax/Ark Chat Completions API 对单条消息只处理第一个 data URL，
    多图场景需拆分后逐条发送。

    :param content: 含多个 data URL 的文本。
    :return: 拆分后的文本列表，每条含至多一个 data URL。
    """
    if not isinstance(content, str):
        return [content]
    matches = list(_IMAGE_DATA_RE.finditer(content))
    if len(matches) <= 1:
        return [content]

    result: list[str] = []
    last_end = 0
    first = True
    for m in matches:
        text_before = content[last_end:m.start()]
        image_url = m.group(0)
        if first:
            parts = []
            if text_before.strip():
                parts.append(text_before.strip())
            parts.append(image_url)
            result.append(" ".join(parts))
            first = False
        else:
            result.append(image_url)
        last_end = m.end()
    remaining = content[last_end:].strip()
    if remaining and result:
        result[-1] = f"{result[-1]} {remaining}"
    return result
