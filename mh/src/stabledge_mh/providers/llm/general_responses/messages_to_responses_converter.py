"""``LlmRequest`` (Anthropic Messages 形态) → Responses ``input`` / ``tools`` 字段转换。

只做结构转换，不做 HTTP / payload 外壳组装。``llm_request_builder.py`` 负责调用
本模块的纯函数并装配最终 payload。

模块拆分（PR2 后）：
  * 本文件保留顶层编排函数：``normalize_role`` / ``system_to_instructions`` /
    ``tools_to_responses`` / ``messages_to_input``
  * Content block 路由 → :mod:`input_blocks`
  * 媒体附件（image / document） → :mod:`input_media`
  * 工具调用 / reasoning 顶层 item → :mod:`input_tool`

转换原则：
  * 不抛错（边界 fail-safe）：未识别 block 类型在 ``UNSUPPORTED_BLOCK_FAILSAFE`` 下
    会被拒绝（``ValidationException``），与生产 converter 一致。
  * 不依赖 application 层 converter；与 ``app/application/converters/anthropic_to_openai_request.py``
    保持语义对齐但不 import。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.providers.llm.responses_tool_strict import (
    RESPONSES_TOOL_KEY_STRICT,
    responses_function_tool_strict,
)

from .constants import (
    ROLE_ASSISTANT,
    ROLE_DEVELOPER,
    ROLE_SYSTEM,
    ROLE_USER,
    TOOL_TYPE_FUNCTION,
)
from .input_blocks import message_to_items

_ANTHROPIC_ROLE_TO_RESPONSES: dict[str, str] = {
    "user": ROLE_USER,
    "assistant": ROLE_ASSISTANT,
    "system": ROLE_SYSTEM,
    "developer": ROLE_DEVELOPER,
}


def normalize_role(role: str | None) -> str:
    """Anthropic 角色到 Responses 角色的标准化（未知 -> user）。"""
    if not role:
        return ROLE_USER
    return _ANTHROPIC_ROLE_TO_RESPONSES.get(role, ROLE_USER)


def system_to_instructions(system: str | list[dict[str, Any]] | None) -> str | None:
    """将 Anthropic ``system`` 扁平化为 Responses ``instructions`` 字符串。

    * ``None`` → ``None``
    * ``str`` → 原样返回
    * ``list`` → 抽取 ``type=="text"`` 的 ``text`` 字段后 ``\\n`` 拼接
    """
    if system is None:
        return None
    if isinstance(system, str):
        return system or None
    parts: list[str] = []
    for block in system:
        if not isinstance(block, dict):
            continue
        if str(block.get("type") or "") == "text":
            text = block.get("text")
            if isinstance(text, str) and text:
                parts.append(text)
    return "\n".join(parts) if parts else None


def tools_to_responses(tools: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
    """Anthropic ``tools`` 数组 → Responses ``tools`` 数组。

    Anthropic 字段：``{name, description, input_schema}``
    Responses 字段：``{type:"function", name, description, parameters, strict}``

    ``strict`` 一律显式写出（见 :mod:`app.providers.llm.responses_tool_strict`）：
    Anthropic 工具默认非严格，Responses 缺省按严格处理，不写会让上游把普通
    schema 当 strict schema 编译并整单 400。``parameters`` 原样透传，不改写。

    输入为空或全部不可识别时返回 ``None``。
    """
    if not tools:
        return None
    out: list[dict[str, Any]] = []
    for tool in tools:
        if not isinstance(tool, dict):
            continue
        out.append(
            {
                "type": TOOL_TYPE_FUNCTION,
                "name": str(tool.get("name") or ""),
                "description": str(tool.get("description") or ""),
                "parameters": tool.get("input_schema") or {"type": "object", "properties": {}},
                RESPONSES_TOOL_KEY_STRICT: responses_function_tool_strict(tool),
            }
        )
    return out or None


def messages_to_input(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """将 Anthropic ``messages`` 数组转换为 Responses ``input`` 数组。

    生成两类条目：
      * ``{role, content:[...]}`` —— 普通 user / assistant 消息
      * ``{type:"function_call"|"function_call_output", ...}`` —— 工具调用上下文
        （Responses 把这些当作顶层 input item，而不是嵌在 message 内）
    """
    if not isinstance(messages, list):
        return []

    items: list[dict[str, Any]] = []
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        role = normalize_role(str(msg.get("role") or ""))
        content = msg.get("content")
        items.extend(message_to_items(role=role, content=content))
    return items
