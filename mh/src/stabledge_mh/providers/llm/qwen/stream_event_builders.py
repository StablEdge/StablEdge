"""Anthropic 风格 ``content_block_*`` / ``message_*`` 事件构造 helpers（Qwen）。

从 ``stream_event_converter.py`` 拆出，保持单文件 ≤ 350 行（``LLM工程化规范.md`` §3.2）。
本模块只负责按显式参数构造事件、维护 block 索引；不读取上游 chunk，也不做条件分支
决策（"是否要 emit thinking" 等流程性判断仍由 converter 主流程决定）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    DEFAULT_ROLE_ASSISTANT,
    DELTA_TYPE_INPUT_JSON,
    DELTA_TYPE_TEXT,
    DELTA_TYPE_THINKING,
    FUNCTION_KEY_ARGUMENTS,
    FUNCTION_KEY_NAME,
    MSG_EVENT_CONTENT_BLOCK_DELTA,
    MSG_EVENT_CONTENT_BLOCK_START,
    MSG_EVENT_CONTENT_BLOCK_STOP,
    MSG_EVENT_MESSAGE_DELTA,
    MSG_EVENT_MESSAGE_START,
    RESPONSE_KEY_USAGE,
    TOOL_CALL_KEY_FUNCTION,
    TOOL_CALL_KEY_ID,
    TOOL_CALL_KEY_INDEX,
)
from .field_mapping import (
    ANTHROPIC_CONTENT_TEXT,
    ANTHROPIC_CONTENT_THINKING,
    ANTHROPIC_CONTENT_TOOL_USE,
    ANTHROPIC_STOP_REASON_TOOL_USE,
    map_finish_reason,
)


@dataclass(slots=True)
class QwenStreamingContext:
    """跨 chunk 的转换状态（adapter 持有，每次 stream 调用一份）。

    类名以 ``Qwen`` 前缀避免与 ``client_factory.QwenStreamingContext`` 中的同名
    类型混淆——前者描述流式协议解析中的 conversion state；后者是 httpx
    streaming response 包装器。两者职责完全不同，用 ``QwenStreamingContext``
    可能引入歧义，因此本类对外保留旧名 ``StreamConversionState``。
    """

    started: bool = False
    completed: bool = False
    response_id: str | None = None
    model: str | None = None
    role: str = DEFAULT_ROLE_ASSISTANT
    thinking_index: int = -1
    text_index: int = -1
    next_index: int = 0
    tool_blocks: dict[int, dict[str, Any]] = field(default_factory=dict)
    last_finish_reason: str | None = None
    # ``data: [DONE]`` was received: the stream ended on purpose, not by a drop.
    done_seen: bool = False
    # Qwen 在 finish_reason chunk 后会单独发送一个 ``choices=[]`` 且含 ``usage``
    # 的尾 chunk（``stream_options.include_usage=true``）。本字段在 finish_reason
    # 到达时被置 True，直到 usage chunk 或迭代结束才 emit ``message_delta`` +
    # ``message_stop``，确保 token 计费/审计信息不丢失。
    finish_pending: bool = False
    blocks_closed: bool = False


# 公开旧名（converter 主流程依赖此名）。
StreamConversionState = QwenStreamingContext


def build_message_start_event(state: StreamConversionState) -> LlmStreamEvent:
    """构造 Anthropic ``message_start`` 事件壳。

    Qwen Chat Completions chunk 不携带初始 usage；统一形态下 usage 字段填 0
    占位，最终值由 ``message_delta`` 覆盖。
    """
    message: dict[str, Any] = {
        "id": state.response_id,
        "type": "message",
        "role": state.role,
        "content": [],
        "model": state.model,
        "stop_reason": None,
        "stop_sequence": None,
        "usage": {"input_tokens": 0, "output_tokens": 0},
    }
    return LlmStreamEvent(event_type=MSG_EVENT_MESSAGE_START, data={"message": message})


def emit_thinking_delta(
    reasoning_text: str,
    state: StreamConversionState,
) -> Iterable[LlmStreamEvent]:
    """开 / 续 thinking content block。"""
    if state.thinking_index < 0:
        state.thinking_index = _allocate(state)
        yield LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_START,
            data={
                "index": state.thinking_index,
                "content_block": {"type": ANTHROPIC_CONTENT_THINKING, "thinking": ""},
            },
        )
    yield LlmStreamEvent(
        event_type=MSG_EVENT_CONTENT_BLOCK_DELTA,
        data={
            "index": state.thinking_index,
            "delta": {"type": DELTA_TYPE_THINKING, "thinking": reasoning_text},
        },
    )


def emit_text_delta(
    text: str,
    state: StreamConversionState,
) -> Iterable[LlmStreamEvent]:
    """开 / 续 text content block。"""
    if state.text_index < 0:
        state.text_index = _allocate(state)
        yield LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_START,
            data={
                "index": state.text_index,
                "content_block": {"type": ANTHROPIC_CONTENT_TEXT, "text": ""},
            },
        )
    yield LlmStreamEvent(
        event_type=MSG_EVENT_CONTENT_BLOCK_DELTA,
        data={
            "index": state.text_index,
            "delta": {"type": DELTA_TYPE_TEXT, "text": text},
        },
    )


def emit_tool_call_delta(
    tool_delta: dict[str, Any],
    state: StreamConversionState,
) -> Iterable[LlmStreamEvent]:
    """开 / 续 tool_use content block；参数 partial JSON 透传到 ``input_json_delta``。"""
    raw_index = tool_delta.get(TOOL_CALL_KEY_INDEX)
    source_index = raw_index if isinstance(raw_index, int) else len(state.tool_blocks)

    block = state.tool_blocks.get(source_index)
    fn = (
        tool_delta.get(TOOL_CALL_KEY_FUNCTION)
        if isinstance(tool_delta.get(TOOL_CALL_KEY_FUNCTION), dict)
        else {}
    )
    if block is None:
        block_index = _allocate(state)
        block = {
            "index": block_index,
            "id": str(tool_delta.get(TOOL_CALL_KEY_ID) or ""),
            "name": str(fn.get(FUNCTION_KEY_NAME) or "") if isinstance(fn, dict) else "",
            "stopped": False,
        }
        state.tool_blocks[source_index] = block
        yield LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_START,
            data={
                "index": block_index,
                "content_block": {
                    "type": ANTHROPIC_CONTENT_TOOL_USE,
                    "id": block["id"],
                    "name": block["name"],
                    "input": {},
                },
            },
        )
    else:
        # 后续 chunk 可能补全 id 或 name；及时回填便于消费方追踪。
        new_id = tool_delta.get(TOOL_CALL_KEY_ID)
        if isinstance(new_id, str) and new_id and not block["id"]:
            block["id"] = new_id
        if isinstance(fn, dict):
            new_name = fn.get(FUNCTION_KEY_NAME)
            if isinstance(new_name, str) and new_name and not block["name"]:
                block["name"] = new_name

    args = fn.get(FUNCTION_KEY_ARGUMENTS) if isinstance(fn, dict) else None
    if isinstance(args, str) and args:
        yield LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_DELTA,
            data={
                "index": block["index"],
                "delta": {"type": DELTA_TYPE_INPUT_JSON, "partial_json": args},
            },
        )


def close_thinking_if_open(state: StreamConversionState) -> Iterable[LlmStreamEvent]:
    """关闭仍打开的 thinking block。"""
    if state.thinking_index < 0:
        return ()
    closed_index = state.thinking_index
    state.thinking_index = -1
    return (
        LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_STOP,
            data={"index": closed_index},
        ),
    )


def close_all_blocks(state: StreamConversionState) -> Iterable[LlmStreamEvent]:
    """终止前关闭所有仍打开的 content block（thinking / text / tool_use）。"""
    yield from close_thinking_if_open(state)
    if state.text_index >= 0:
        closed = state.text_index
        state.text_index = -1
        yield LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_STOP,
            data={"index": closed},
        )
    for block in sorted(state.tool_blocks.values(), key=lambda item: item["index"]):
        if not block.get("stopped"):
            yield LlmStreamEvent(
                event_type=MSG_EVENT_CONTENT_BLOCK_STOP,
                data={"index": block["index"]},
            )
            block["stopped"] = True


def build_message_delta_event(
    state: StreamConversionState,
    usage_payload: dict[str, Any] | None,
) -> LlmStreamEvent:
    """构造 ``message_delta`` 事件（含 stop_reason / usage 汇总）。

    ``stop_reason="tool_use"`` 不变式守卫：当 ``finish_reason`` 映射为 ``tool_use``
    时，``state.tool_blocks`` 必须非空，且每个 block 都"可执行"（含非空 ``id`` 与
    ``name``）。否则按畸形响应抛 ``NonRetryableProviderException``，与 blocking
    路径 ``llm_response_parser._has_executable_tool_use_block`` 保持语义对齐。
    """
    stop_reason = map_finish_reason(state.last_finish_reason)
    if stop_reason == ANTHROPIC_STOP_REASON_TOOL_USE:
        _enforce_executable_tool_blocks(state)
    delta: dict[str, Any] = {"stop_reason": stop_reason, "stop_sequence": None}
    data: dict[str, Any] = {"delta": delta}
    if usage_payload is not None:
        data[RESPONSE_KEY_USAGE] = normalize_usage(usage_payload)
    return LlmStreamEvent(event_type=MSG_EVENT_MESSAGE_DELTA, data=data)


def _enforce_executable_tool_blocks(state: StreamConversionState) -> None:
    """``stop_reason=tool_use`` 必须有非空 ``tool_blocks``，且每个块含非空 id/name。"""
    if not state.tool_blocks:
        raise NonRetryableProviderException(
            message=(
                "qwen chat completions stream declares stop_reason='tool_use' "
                f"but no tool_calls delta arrived "
                f"(finish_reason={state.last_finish_reason!r})"
            ),
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )
    for block in state.tool_blocks.values():
        bid = block.get("id")
        bname = block.get("name")
        if not (isinstance(bid, str) and bid and isinstance(bname, str) and bname):
            raise NonRetryableProviderException(
                message=(
                    "qwen chat completions stream tool_use block missing executable "
                    f"id/name (finish_reason={state.last_finish_reason!r}, "
                    f"block_index={block.get('index')!r}, id={bid!r}, name={bname!r})"
                ),
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )


def normalize_usage(payload: dict[str, Any]) -> dict[str, Any]:
    """``prompt_tokens`` / ``completion_tokens`` → Anthropic 风格键，保留 raw 字段。

    Qwen Chat Completions 末 chunk 上的 usage 字段名与 Anthropic 不同；本函数
    在 ``message_delta`` 事件层做一次归一，让下游 ``stream_openai_to_claude``
    / Anthropic SSE 序列化等消费者用相同字段名读取。
    """
    normalized: dict[str, Any] = dict(payload)
    if "prompt_tokens" in payload and "input_tokens" not in normalized:
        normalized["input_tokens"] = payload["prompt_tokens"]
    if "completion_tokens" in payload and "output_tokens" not in normalized:
        normalized["output_tokens"] = payload["completion_tokens"]
    return normalized


def _allocate(state: StreamConversionState) -> int:
    """分配下一个 content block 索引。"""
    idx = state.next_index
    state.next_index += 1
    return idx
