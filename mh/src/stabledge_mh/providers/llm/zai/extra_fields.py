"""ZAI 专属请求字段透传与审计。

从 ``llm_request_builder.py`` 拆出，承载 ZAI 专属字段过滤、校验与审计：

  * ``thinking``：把 Anthropic ``thinking`` 字段
    （``{"type":"enabled|disabled","budget_tokens":...}``）映射为 ZAI
    ``thinking={"type":"enabled|disabled", "clear_thinking": bool}``。
    智谱《对话补全》API 文档 ``ChatThinking`` schema 明确 ``clear_thinking``
    是 ``thinking`` 对象的子字段，**不能**作为顶层字段发送。

  * Preserved Thinking：当 Anthropic ``thinking`` 启用时，本仓库默认在 ZAI
    ``thinking`` 内附加 ``clear_thinking=False``，让上游保留历史 turn 的
    ``reasoning_content``（智谱《对话补全》API 文档 ``ChatThinking.clear_thinking``
    行：``false`` 表示 "保留历史 turns 的 reasoning_content 并随上下文一同提供
    给模型"）。这与本仓库 messages_to_completions_converter 已经把 assistant
    历史 ``thinking`` block 映射到 ``reasoning_content`` 的行为配合，让
    Preserved Thinking 默认启用。

  * Tool 边界：智谱《对话补全》API 文档 ``tools`` 字段允许 ``function`` /
    ``retrieval`` / ``web_search`` / ``mcp`` 四种 type；首版只支持
    ``function``，其余 type 工具会被剥离并写审计标签。

  * Tool choice：智谱《对话补全》API 文档 ``tool_choice`` schema 明确
    "默认 auto 且仅支持 auto"。任何非 ``auto`` 的输入会被强制降级为 ``auto``
    并写入审计标签，避免上游 400。

  * 多模态拒绝：首版不支持 ``image_url`` / ``video_url`` / ``file_url`` /
    ``input_audio``，由 ``messages_to_completions_converter`` 本身识别并写审计；
    本模块只处理顶层字段。
"""

from __future__ import annotations

from typing import Any

from .constants import (
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    THINKING_KEY_CLEAR_THINKING,
    THINKING_KEY_TYPE,
    THINKING_TYPE_DISABLED,
    THINKING_TYPE_ENABLED,
    TOOL_CHOICE_AUTO,
    TOOL_KEY_TYPE,
    TOOL_TYPE_FUNCTION,
    TOOL_TYPE_MCP,
    TOOL_TYPE_RETRIEVAL,
    TOOL_TYPE_WEB_SEARCH,
)

# matrix v2 §2.1: ``adaptive`` is the unified-interface third state.
# ZAI does not expose an adaptive wire field — the builder rewrites
# adaptive to ``thinking={"type":"enabled"}`` before reaching the
# vendor (see deepseek/moonshot extras for the equivalent comment).
_THINKING_TYPE_ADAPTIVE = "adaptive"


def normalize_thinking(
    value: Any,
    *,
    preserve_thinking: bool = True,
) -> tuple[dict[str, Any] | None, list[str]]:
    """``LlmRequest.thinking`` → ZAI ``thinking`` 对象 + 审计标签。

    Anthropic 形态：``{"type":"enabled"|"disabled", "budget_tokens":N}``；
    ZAI 形态（智谱《对话补全》API 文档 ``ChatThinking`` schema）::

        thinking: {"type": "enabled"|"disabled", "clear_thinking": bool}

    返回 ``(thinking_obj | None, audit_tags)``：
      * ``thinking is None`` -> ``(None, [])``（不上送，由上游使用模型默认）
      * ``type=="disabled"`` -> ``({"type":"disabled"}, audit if budget_tokens given)``
      * ``type=="enabled"`` -> ``({"type":"enabled","clear_thinking": not preserve_thinking}, ...)``
      * 非 dict / 未知 type -> ``(None, audit)``

    ``preserve_thinking=True``（默认）→ ``clear_thinking=False`` —— 让上游保留
    历史 turn 的 ``reasoning_content``，与本仓库 messages_to_completions_converter
    把 assistant 历史 thinking block 转 ``reasoning_content`` 的行为配合。

    注意：``budget_tokens`` 在 ZAI 当前对话补全 API 中没有原生映射；本函数
    会在收到 ``budget_tokens`` 时记审计标签提示其被忽略，保留诊断价值。
    """
    audit: list[str] = []
    if value is None:
        return None, audit
    if not isinstance(value, dict):
        audit.append(f"thinking (unknown_form: {type(value).__name__})")
        return None, audit

    raw_type = value.get("type")
    type_str = raw_type.lower() if isinstance(raw_type, str) and raw_type else None
    if type_str == "disabled":
        if "budget_tokens" in value:
            audit.append(
                "thinking.budget_tokens (stripped: thinking disabled, budget_tokens has no effect)"
            )
        return {THINKING_KEY_TYPE: THINKING_TYPE_DISABLED}, audit
    if type_str in {"enabled", _THINKING_TYPE_ADAPTIVE}:
        if type_str == _THINKING_TYPE_ADAPTIVE:
            audit.append("thinking (adaptive→enabled: zai has no adaptive wire field)")
        if "budget_tokens" in value:
            audit.append(
                "thinking.budget_tokens "
                "(stripped: ZAI chat completions has no native budget mapping; "
                "thinking depth is decided by model series, see the Zhipu chat completion API docs)"
            )
        thinking_obj: dict[str, Any] = {
            THINKING_KEY_TYPE: THINKING_TYPE_ENABLED,
            # clear_thinking=False 表示保留历史 reasoning_content（preserved
            # thinking）；clear_thinking=True 是 ZAI 默认行为（清除历史推理
            # 内容以降低上下文成本）。
            THINKING_KEY_CLEAR_THINKING: not preserve_thinking,
        }
        return thinking_obj, audit

    audit.append(f"thinking (invalid_type: {raw_type!r})")
    return None, audit


# ZAI ``tools`` 支持的 type 集合（首版只放行 function）。
_ZAI_SUPPORTED_TOOL_TYPES: frozenset[str] = frozenset({TOOL_TYPE_FUNCTION})
_ZAI_KNOWN_NON_FUNCTION_TOOL_TYPES: frozenset[str] = frozenset(
    {TOOL_TYPE_RETRIEVAL, TOOL_TYPE_WEB_SEARCH, TOOL_TYPE_MCP}
)


def filter_unsupported_tools(body: dict[str, Any]) -> list[str]:
    """剥离首版不支持的 tools type，返回审计标签。

    ZAI 在智谱《对话补全》API 文档 ``tools`` 字段允许 ``function`` /
    ``retrieval`` / ``web_search`` / ``mcp`` 四种 type；首版只放行
    ``function`` 走 messages converter 输出的转换链路。其余 type
    的工具被剥离并记审计标签，避免静默通过 → 上游 400 / 误调用。
    """
    audit: list[str] = []
    tools = body.get(REQ_KEY_TOOLS)
    if not isinstance(tools, list) or not tools:
        return audit

    filtered: list[Any] = []
    for tool in tools:
        if not isinstance(tool, dict):
            audit.append(f"tools (stripped: non-dict entry: {type(tool).__name__})")
            continue
        tool_type = str(tool.get(TOOL_KEY_TYPE) or TOOL_TYPE_FUNCTION).lower()
        if tool_type in _ZAI_SUPPORTED_TOOL_TYPES:
            filtered.append(tool)
            continue
        if tool_type in _ZAI_KNOWN_NON_FUNCTION_TOOL_TYPES:
            audit.append(
                f"tools[type={tool_type!r}] "
                "(stripped: not in first-version scope; only function tools are supported)"
            )
        else:
            audit.append(f"tools[type={tool_type!r}] (stripped: unknown tool type)")

    if filtered:
        body[REQ_KEY_TOOLS] = filtered
    else:
        body.pop(REQ_KEY_TOOLS, None)
    return audit


def resolve_zai_tool_choice(body: dict[str, Any]) -> list[str]:
    """ZAI ``tool_choice`` 仅支持 ``auto``：其他取值降级为 ``auto`` 并审计。

    智谱《对话补全》API 文档 ``tool_choice`` schema 明确 "默认 auto 且仅支持 auto"。
    本仓库把任何非 ``auto`` 的 ``tool_choice``（``required``、``none``、
    ``{type:function,...}`` 等）降级为 ``auto`` 让请求成功；同时写入审计
    标签便于排障。
    """
    audit: list[str] = []
    current = body.get(REQ_KEY_TOOL_CHOICE)
    if current is None:
        return audit
    if isinstance(current, str):
        normalized = current.strip().lower()
        if normalized != TOOL_CHOICE_AUTO:
            body[REQ_KEY_TOOL_CHOICE] = TOOL_CHOICE_AUTO
            audit.append(
                "tool_choice "
                f"(downgraded from {current!r} to auto: ZAI chat completions "
                "supports only 'auto' tool_choice, see the Zhipu chat completion API docs)"
            )
        return audit
    if isinstance(current, dict):
        body[REQ_KEY_TOOL_CHOICE] = TOOL_CHOICE_AUTO
        audit.append(
            "tool_choice "
            "(downgraded from forced selection to auto: ZAI chat completions "
            "supports only 'auto' tool_choice)"
        )
        return audit
    body[REQ_KEY_TOOL_CHOICE] = TOOL_CHOICE_AUTO
    audit.append(f"tool_choice (downgraded from unknown_form {type(current).__name__} to auto)")
    return audit
