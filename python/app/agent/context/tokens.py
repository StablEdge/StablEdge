"""Token estimation for context window management.

Two strategies:
1. Rough estimation: character-count heuristic (fast, no dependencies)
2. Canonical estimation: last API usage + rough estimate for new messages
"""

from __future__ import annotations

import json
from typing import Any

from app.agent.context.config import TOKEN_ESTIMATE_DEFAULT_RATIO
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_USAGE_UPDATE
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage

PER_MESSAGE_OVERHEAD = 4
CHARS_PER_TOKEN = 3  # conservative for mixed CJK + English


def _message_content_length(msg: BaseMessage) -> int:
    content = msg.content
    if isinstance(content, str):
        return len(content)
    if isinstance(content, list):
        total = 0
        for block in content:
            if isinstance(block, str):
                total += len(block)
            elif isinstance(block, dict):
                text = block.get("text", "")
                if text:
                    total += len(text)
        return total
    return len(str(content))


def _tool_calls_length(msg: BaseMessage) -> int:
    tool_calls = getattr(msg, "tool_calls", None) or []
    total = 0
    for tc in tool_calls:
        if isinstance(tc, dict):
            total += len(tc.get("name", ""))
            args = tc.get("args", {})
            if isinstance(args, dict):
                total += len(json.dumps(args, ensure_ascii=False))
            elif isinstance(args, str):
                total += len(args)
    return total


def estimate_messages_tokens(messages: list[BaseMessage]) -> int:
    """Estimate total tokens for a list of LangChain messages."""
    total = 0
    for msg in messages:
        chars = _message_content_length(msg) + _tool_calls_length(msg)
        total += max(1, chars // CHARS_PER_TOKEN) + PER_MESSAGE_OVERHEAD
    return total


def scaled_estimate_tokens(messages: list[BaseMessage], ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO) -> int:
    """按会话校准比例（``token_calibration``）换算的消息估算；默认比例下与 ``estimate_messages_tokens`` 相同。"""
    return round(estimate_messages_tokens(messages) * ratio)


# 规范 usage（``last_api_usage``）上的口径标记。它们与五个计数字段一起由
# `normalize_wire_usage` 从 DAB wire 生成，供 `context_tokens_from_usage` 决定
# 哪些细分字段已经包含在主字段里、不能再加一遍。
USAGE_FLAG_INPUT_INCLUDES_CACHE = "input_tokens_include_cache"
USAGE_FLAG_OUTPUT_INCLUDES_REASONING = "output_tokens_include_reasoning"
# ``total_tokens`` 是否来自 DAB（权威总量），而不是 Sidecar 本地 ``input + output`` 拼出来的。
USAGE_FLAG_TOTAL_AUTHORITATIVE = "total_tokens_authoritative"

_USAGE_COUNT_KEYS = (
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_creation_tokens",
    "reasoning_tokens",
)


def _as_int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _as_flag(value: Any) -> bool | None:
    """三态标记：DAB 明示 true/false 时原样返回；缺失 / 非布尔视为未知。"""
    if isinstance(value, bool):
        return value
    # JSON 有时把布尔编成 1/0；bool 是 int 子类，必须先排除上面的 True/False。
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"true", "1", "yes"}:
            return True
        if lowered in {"false", "0", "no"}:
            return False
    return None


def _cache_already_in_input(input_tokens: int, cache_read: int, cache_creation: int) -> bool:
    """OpenAI / DeepSeek 口径：``cache_*`` 是 ``input`` 的子集，再加一遍会把占用翻倍。

    Anthropic 口径下 ``input`` 只是未命中缓存的增量，cache 往往远大于 input，
    本判定为假，调用方继续把 cache 补进占用。
    """
    cached = cache_read + cache_creation
    return cached > 0 and cached <= input_tokens


def _reasoning_already_in_output(output_tokens: int, reasoning: int) -> bool:
    """推理 token 已含在 ``output`` 里（DeepSeek / OpenAI thinking）。"""
    return reasoning > 0 and reasoning <= output_tokens


def _five_axis_sum(
    input_tokens: int,
    output_tokens: int,
    cache_read: int,
    cache_creation: int,
    reasoning: int,
) -> int:
    return input_tokens + output_tokens + cache_read + cache_creation + reasoning


def _composed_context_tokens(
    input_tokens: int,
    output_tokens: int,
    cache_read: int,
    cache_creation: int,
    reasoning: int,
    *,
    include_cache: bool | None,
    include_reasoning: bool | None,
) -> int:
    """按包含关系（明示标记，否则看分量是否已是子集）拼占用。"""
    cache_in_input = include_cache is True or (
        include_cache is not False and _cache_already_in_input(input_tokens, cache_read, cache_creation)
    )
    if include_reasoning is None:
        include_reasoning = True if cache_in_input else None
    reasoning_in_output = include_reasoning is True or (
        include_reasoning is not False and _reasoning_already_in_output(output_tokens, reasoning)
    )
    total = input_tokens + output_tokens
    if not cache_in_input:
        total += cache_read + cache_creation
    if not reasoning_in_output:
        total += reasoning
    return total


def normalize_wire_usage(
    usage: Any,
    *,
    charge: Any = None,
    flags_source: Any = None,
) -> dict[str, Any] | None:
    """把 DAB wire 上的 ``usage``（可选 ``charge``）归一成规范 ``last_api_usage``。

    DAB 的 wire 用 OpenAI 口径 ``prompt_tokens`` / ``completion_tokens``（兼容直接给
    ``input_tokens`` / ``output_tokens``），附带 ``cache_read_tokens`` /
    ``cache_creation_tokens`` / ``reasoning_tokens`` 细分（非零才下发），以及口径
    标记 ``input_tokens_include_cache`` / ``output_tokens_include_reasoning``。

    产出的规范形状（stream / non-stream / vision 三条路径共用，避免各拼一套）：
      * 五个计数字段 + ``total_tokens``；
      * 口径标记：只有 DAB 明示时才写入（缺失就不写，让归一走保守口径）；
      * ``total_tokens_authoritative``：``total_tokens`` 来自 DAB（``charge.total_tokens``
        优先，其次 wire ``usage.total_tokens``）时为 True；否则 ``total_tokens`` 是本地
        ``input + output`` 的兜底值，**不能**当权威总量用。

    全 0（且无主 token）视为无 usage 返回 None。
    """
    if not isinstance(usage, dict):
        return None
    input_tokens = _as_int(usage.get("prompt_tokens") or usage.get("input_tokens"))
    output_tokens = _as_int(usage.get("completion_tokens") or usage.get("output_tokens"))
    cache_read = _as_int(usage.get("cache_read_tokens"))
    cache_creation = _as_int(usage.get("cache_creation_tokens"))
    reasoning = _as_int(usage.get("reasoning_tokens"))
    if not any((input_tokens, output_tokens, cache_read, cache_creation, reasoning)):
        return None

    normalized: dict[str, Any] = {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cache_read_tokens": cache_read,
        "cache_creation_tokens": cache_creation,
        "reasoning_tokens": reasoning,
    }

    authoritative_total = 0
    if isinstance(charge, dict):
        authoritative_total = _as_int(charge.get("total_tokens"))
    if authoritative_total <= 0:
        authoritative_total = _as_int(usage.get("total_tokens"))
    composed = input_tokens + output_tokens
    five_axis = _five_axis_sum(input_tokens, output_tokens, cache_read, cache_creation, reasoning)
    # DAB 有时把五轴之和写成 total_tokens（cache 已含在 input 里），后台账单仍按
    # input+output。这种 total 不能当权威占用，否则前端会显示成后台的约 2 倍。
    inflated_total = (
        authoritative_total > 0
        and _cache_already_in_input(input_tokens, cache_read, cache_creation)
        and authoritative_total >= five_axis
        and five_axis > composed
    )
    if authoritative_total > 0 and not inflated_total:
        normalized["total_tokens"] = authoritative_total
        normalized[USAGE_FLAG_TOTAL_AUTHORITATIVE] = True
    else:
        normalized["total_tokens"] = composed

    for flag in (USAGE_FLAG_INPUT_INCLUDES_CACHE, USAGE_FLAG_OUTPUT_INCLUDES_REASONING):
        value = _as_flag(usage.get(flag))
        if value is None and isinstance(flags_source, dict):
            value = _as_flag(flags_source.get(flag))
        if value is not None:
            normalized[flag] = value
    return normalized


def context_tokens_from_usage(usage: dict[str, Any] | None) -> int:
    """把 provider 真实 usage 归一成"上下文占用"（context tokens）。

    占用 / 累计 / 自动压缩阈值只认**一个总 token**；拆开的 input / cache / output /
    reasoning 只用于展示与后台按单价计费，这里不再把它们无条件相加。

    优先顺序：
      1. DAB 返回的权威总量（``total_tokens_authoritative`` 为 True 的 ``total_tokens``：
         来自 ``charge.total_tokens`` 或 wire ``usage.total_tokens``）。若该总量等于
         五轴之和、而 cache 又已经是 ``input`` 的子集，视为 DAB 把缓存又加了一遍，
         **改用** ``input + output``（生产：后台 83.1K、前端曾显示 165K）。
      2. 否则按口径标记推导：
           * ``input_tokens_include_cache=True``（OpenAI / DeepSeek 一类）：缓存已含在
             ``input`` 里，**不再**加 ``cache_read`` / ``cache_creation``；
           * 标记缺失时：若 ``cache_* <= input`` 同样视为已包含（flags 在聚合路径
             丢失时的兜底）；``cache_* > input`` 才按 Anthropic 把 cache 补进占用；
           * ``output_tokens_include_reasoning=True``：推理已含在 ``output`` 里，不再加
             ``reasoning``；该标记缺失时跟随 cache 包含关系，或 ``reasoning <= output``；
           * 明示 ``input_tokens_include_cache=False``：缓存仍占窗口，全部补进占用。
      3. 都算不出来时回退 ``total_tokens``，再不行返回 0（交给调用方走字符估算）。
    """
    if not isinstance(usage, dict) or not usage:
        return 0
    input_tokens = _as_int(usage.get("input_tokens"))
    output_tokens = _as_int(usage.get("output_tokens"))
    cache_read = _as_int(usage.get("cache_read_tokens"))
    cache_creation = _as_int(usage.get("cache_creation_tokens"))
    reasoning = _as_int(usage.get("reasoning_tokens"))
    total_tokens = _as_int(usage.get("total_tokens"))
    include_cache = _as_flag(usage.get(USAGE_FLAG_INPUT_INCLUDES_CACHE))
    include_reasoning = _as_flag(usage.get(USAGE_FLAG_OUTPUT_INCLUDES_REASONING))
    composed = _composed_context_tokens(
        input_tokens,
        output_tokens,
        cache_read,
        cache_creation,
        reasoning,
        include_cache=include_cache,
        include_reasoning=include_reasoning,
    )
    five_axis = _five_axis_sum(input_tokens, output_tokens, cache_read, cache_creation, reasoning)
    cache_in_input = include_cache is True or (
        include_cache is not False and _cache_already_in_input(input_tokens, cache_read, cache_creation)
    )
    if usage.get(USAGE_FLAG_TOTAL_AUTHORITATIVE) and total_tokens > 0:
        if cache_in_input and five_axis > composed and total_tokens >= five_axis:
            return composed
        return total_tokens
    if composed > 0:
        return composed
    return total_tokens


def token_count_with_estimation(
    messages: list[BaseMessage],
    last_api_usage: dict[str, Any] | None = None,
    last_usage_message_index: int = -1,
    estimate_ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> int:
    """Canonical token count: API usage anchor + rough estimation for new messages.

    If *last_api_usage* is available (from a previous LLM response), use its
    normalized context tokens as an anchor and only estimate tokens for
    messages added after that response.  Otherwise fall back to full rough
    estimation.  *estimate_ratio* scales the rough part (see ``token_calibration``).
    """
    if last_api_usage and last_usage_message_index >= 0:
        anchor = context_tokens_from_usage(last_api_usage)
        if anchor and anchor > 0:
            new_messages = messages[last_usage_message_index + 1 :]
            return anchor + scaled_estimate_tokens(new_messages, estimate_ratio)

    return scaled_estimate_tokens(messages, estimate_ratio)


async def emit_usage_update(
    *,
    context_tokens: int,
    context_window: int,
    model_key: str,
    compacted: bool = False,
    call_tokens: int = 0,
    role: str = "",
    event_fields: dict[str, Any] | None = None,
    config: RunnableConfig | None = None,
) -> None:
    """Dispatch context-token telemetry without affecting the agent call."""
    if context_tokens <= 0:
        return
    payload = {
        "context_tokens": int(context_tokens),
        "context_window": int(context_window),
        "model_key": model_key,
        "compacted": bool(compacted),
        "call_tokens": max(0, int(call_tokens)),
        "role": role,
        **(event_fields or {}),
    }
    await dispatch(CUSTOM_EVENT_USAGE_UPDATE, payload)
