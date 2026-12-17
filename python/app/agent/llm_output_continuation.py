"""写到输出上限时的自动续写（P-040c）：包在截断纠偏外面，按回复的结束原因分三种情况处理。

只在请求带 ``max_tokens_stop=done``、后端照常收尾并回 ``stop_reason=max_tokens`` 时生效；老后端仍发
``max_tokens_truncated`` 错误，走 ``llm_truncation_repair``，这里不碰。

- ① 正文写到一半（有正文、没有工具调用）：已写的正文连同思考块作为 assistant 消息，追加中性续写提示后再发，
  新输出接在后面合成**同一条**回复。续写那次调用在 ``continuation_call`` 里发（事件带 ``data.continuation``），界面上不新开迭代。
  最多续写 ``MAX_OUTPUT_CONTINUATIONS`` 次；用满不判失败，照常收尾并发 ``output_limit_reached``。
- ② 工具参数写到一半：传输层已改抛 ``max_tokens_truncated``，由内层分块纠偏处理（与以前相同）。
- ③ 还在思考就撞上限（没有正文也没有工具调用）：撤回作废的思考，降一档思考强度重发这一步，最多
  ``MAX_THINKING_DOWNGRADES`` 次；没有更低档或模型没声明档位时抛 ``max_tokens_truncated``，照旧报错。

续写 / 降档前那一段的真实用量照样记进用量日志，并发只带 ``call_tokens`` 的 ``usage_update``（累计消耗，不动占用）；
最后一段的用量留在合成后的回复上，由节点照常结算。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.agent.constants import (
    CONTINUE_OUTPUT_PROMPT,
    MAX_OUTPUT_CONTINUATIONS,
    MAX_THINKING_DOWNGRADES,
    OUTPUT_LIMIT_CONTINUING_STATUS_KEY,
    OUTPUT_LIMIT_DOWNGRADE_STATUS_KEY,
)
from app.agent.context.tokens import context_tokens_from_usage
from app.agent.context.usage_log import CALL_KIND_AGENT, record_call_usage
from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.eventbus.names import CUSTOM_EVENT_OUTPUT_LIMIT_REACHED, CUSTOM_EVENT_OUTPUT_LIMIT_STATUS
from app.agent.eventbus.scope import continuation_call
from app.agent.llm_retry_codes import CUSTOM_EVENT_LLM_ATTEMPT_RETRACT
from app.agent.services.tool_call_utils import extract_usage
from app.agent.slot_effort import THINKING_EFFORT_ORDER, effort_params, lower_effort
from app.api.agent.sse import STATUS_I18N_ARG_SEPARATOR, STATUS_I18N_PREFIX
from app.llm.core.constants import CODE_MAX_TOKENS_TRUNCATED
from app.llm.model_catalog import enabled_models
from app.llm.proxy.constants import (
    BLOCK_FIELD_TEXT,
    BLOCK_FIELD_TYPE,
    CONTENT_BLOCK_TEXT,
    MAX_TOKENS_STOP_DONE,
    PARAM_REASONING_EFFORT,
    PARAM_THINKING,
    STOP_REASON_MAX_TOKENS,
    THINKING_DISABLED,
)
from app.llm.proxy.errors import error_from_event
from app.llm.proxy.output_limit import MAX_TOKENS_TRUNCATED_EVENT, max_tokens_stop, stop_reason_of
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage
from app.runtime.context import current_agent_iteration

logger = logging.getLogger(__name__)

#: ``additional_kwargs`` 里逐段拼接的键：思考正文（字符串）与签名思考块（列表）。
THINKING_TEXT_KWARG = "thinking"
THINKING_BLOCKS_KWARG = "thinking_blocks"
#: 用量补发走的自定义事件（stream_routes 翻成 `usage` / `worker_usage` 帧）。
USAGE_UPDATE_EVENT = "usage_update"

#: 一次发送：以 ``(模型的 ainvoke, 消息)`` 调用，内含重试与截断纠偏（与 ``ainvoke_with_truncation_repair`` 同形）。
InvokeFn = Callable[[Callable[[list[BaseMessage]], Awaitable[Any]], list[BaseMessage]], Awaitable[Any]]

#: ③ 没档可降时抛的错：码与工具参数截断同一个（前端按码出文案），诊断信息写明是卡在思考里。
THINKING_CUT_EVENT: dict[str, Any] = {
    **MAX_TOKENS_TRUNCATED_EVENT,
    "message": (
        "max_tokens_truncated: model output hit the provider max_tokens limit "
        "(stop_reason=max_tokens) while still thinking, and no lower thinking effort is available"
    ),
}


@dataclass(frozen=True)
class ContinuationScope:
    """一次主请求续写期间不变的环境：事件 config、模型与用量归属。"""

    config: Any
    model_key: str
    usage_thread_id: str = ""
    call_kind: str = CALL_KIND_AGENT
    usage_role: str = CALL_KIND_AGENT
    event_fields: Mapping[str, Any] = field(default_factory=dict)


async def ainvoke_with_output_continuation(
    invoke: InvokeFn,
    llm: Any,
    messages: list[BaseMessage],
    scope: ContinuationScope,
) -> Any:
    """发一次主请求，按结束原因处理 ① 续写、③ 降档；*invoke* 以 ``(模型.ainvoke, 消息)`` 调用（内含重试与截断纠偏）。

    包装内发出的每个请求都带 ``max_tokens_stop=done``（含重试与截断纠偏），后端撞上限时照常收尾。
    """
    with max_tokens_stop(MAX_TOKENS_STOP_DONE):
        return await _continue_until_done(invoke, llm, messages, scope)


async def _continue_until_done(
    invoke: InvokeFn, llm: Any, messages: list[BaseMessage], scope: ContinuationScope
) -> Any:
    response, llm = await _invoke_downgrading(invoke, llm, messages, scope)
    segments = [response]
    while _cut_by_limit(response) and not _has_tool_calls(response):
        continued = len(segments) - 1
        if continued >= MAX_OUTPUT_CONTINUATIONS or (continued and not text_of(response)):
            # 用满，或续写这一段又只想不写：不再续，已写的照常收尾，界面提示用户回复「继续」。
            await emit_custom_event(CUSTOM_EVENT_OUTPUT_LIMIT_REACHED, dict(scope.event_fields), scope.config)
            break
        logger.info(
            "LLM output hit max_tokens (model=%s); continuing %d/%d",
            scope.model_key,
            continued + 1,
            MAX_OUTPUT_CONTINUATIONS,
        )
        await _report_segment_usage(response, scope)
        await _emit_status(scope, OUTPUT_LIMIT_CONTINUING_STATUS_KEY)
        request = [*messages, partial_reply(segments), HumanMessage(content=CONTINUE_OUTPUT_PROMPT)]
        with continuation_call():
            response = await invoke(llm.ainvoke, request)
        segments.append(response)
    return merge_segments(segments)


async def _invoke_downgrading(
    invoke: InvokeFn, llm: Any, messages: list[BaseMessage], scope: ContinuationScope
) -> tuple[Any, Any]:
    """首发；③ 时撤回作废的思考、降一档重发。返回回复与最后用的模型（续写沿用降过的档）。"""
    downgrades = 0
    while True:
        response = await invoke(llm.ainvoke, messages)
        if not _thinking_only_cut(response):
            return response, llm
        lower = await _lower_effort(llm, scope.model_key) if downgrades < MAX_THINKING_DOWNGRADES else None
        if lower is None:
            raise error_from_event(THINKING_CUT_EVENT)
        downgrades += 1
        logger.warning(
            "LLM hit max_tokens while still thinking (model=%s); retrying at effort %s (%d/%d)",
            scope.model_key,
            lower,
            downgrades,
            MAX_THINKING_DOWNGRADES,
        )
        await _report_segment_usage(response, scope)
        await emit_custom_event(
            CUSTOM_EVENT_LLM_ATTEMPT_RETRACT, {"code": CODE_MAX_TOKENS_TRUNCATED}, scope.config, warn=True
        )
        await _emit_status(scope, OUTPUT_LIMIT_DOWNGRADE_STATUS_KEY, downgrades, MAX_THINKING_DOWNGRADES)
        llm = llm.bind(**effort_params(lower))


async def _lower_effort(llm: Any, model_key: str) -> str | None:
    """比这次发出的档低一档；思考已关、目录里查不到模型或档位不可比时为 None。

    这次的档取绑定参数里的 ``reasoning_effort``；没绑或绑的是不可比的档（如「默认」）时取目录声明的默认档。
    """
    bound = getattr(llm, "kwargs", None)
    bound = bound if isinstance(bound, Mapping) else {}
    if bound.get(PARAM_THINKING) == THINKING_DISABLED:
        return None
    model = next((item for item in await enabled_models() if item.key == model_key), None)
    if model is None:
        return None
    current = str(bound.get(PARAM_REASONING_EFFORT) or "")
    if current not in THINKING_EFFORT_ORDER:
        current = model.default_effort
    return lower_effort([effort_id for effort_id, _ in model.efforts], current)


async def _emit_status(scope: ContinuationScope, key: str, *args: int) -> None:
    text = STATUS_I18N_ARG_SEPARATOR.join([f"{STATUS_I18N_PREFIX}{key}", *(str(arg) for arg in args)])
    await emit_custom_event(CUSTOM_EVENT_OUTPUT_LIMIT_STATUS, {"text": text}, scope.config)


async def _report_segment_usage(response: Any, scope: ContinuationScope) -> None:
    """被续写 / 作废的那一段：记用量日志，并补发只带 ``call_tokens`` 的 ``usage_update``（不动占用读数）。"""
    usage = extract_usage(response)
    if not usage:
        return
    record_call_usage(
        thread_id=scope.usage_thread_id,
        turn=current_agent_iteration.get(),
        model_key=scope.model_key,
        usage=usage,
        call_kind=scope.call_kind,
    )
    call_tokens = context_tokens_from_usage(usage)
    if call_tokens <= 0:
        return
    payload = {"call_tokens": int(call_tokens), "model_key": scope.model_key, "role": scope.usage_role}
    await emit_custom_event(USAGE_UPDATE_EVENT, {**payload, **scope.event_fields}, scope.config)


def text_of(message: Any) -> str:
    """回复正文（字符串内容，或内容块里的 text 块拼起来）。"""
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "".join(
        str(block.get(BLOCK_FIELD_TEXT) or "")
        for block in content
        if isinstance(block, dict) and block.get(BLOCK_FIELD_TYPE) == CONTENT_BLOCK_TEXT
    )


def _has_tool_calls(message: Any) -> bool:
    return bool(getattr(message, "tool_calls", None) or getattr(message, "invalid_tool_calls", None))


def _cut_by_limit(message: Any) -> bool:
    return stop_reason_of(message) == STOP_REASON_MAX_TOKENS


def _thinking_only_cut(message: Any) -> bool:
    return _cut_by_limit(message) and not text_of(message) and not _has_tool_calls(message)


def _thinking_blocks(segments: list[Any]) -> list[Any]:
    blocks: list[Any] = []
    for segment in segments:
        value = (getattr(segment, "additional_kwargs", None) or {}).get(THINKING_BLOCKS_KWARG)
        if isinstance(value, list):
            blocks.extend(value)
    return blocks


def partial_reply(segments: list[Any]) -> AIMessage:
    """续写请求里的 assistant 消息：到目前为止的正文，带上各段完整的签名思考块（下一次原样回传）。"""
    blocks = _thinking_blocks(segments)
    extra = {THINKING_BLOCKS_KWARG: blocks} if blocks else {}
    return AIMessage(content="".join(text_of(segment) for segment in segments), additional_kwargs=extra)


def merge_segments(segments: list[Any]) -> Any:
    """多段合成一条回复：正文、思考正文与思考块按段拼接；工具调用、用量与结束原因取最后一段；id 取第一段。"""
    if len(segments) == 1:
        return segments[0]
    first, last = segments[0], segments[-1]
    extra: dict[str, Any] = {}
    for segment in segments:
        extra.update(getattr(segment, "additional_kwargs", None) or {})
    thinking = "".join(
        str((getattr(segment, "additional_kwargs", None) or {}).get(THINKING_TEXT_KWARG) or "") for segment in segments
    )
    extra.pop(THINKING_TEXT_KWARG, None)
    extra.pop(THINKING_BLOCKS_KWARG, None)
    if thinking:
        extra[THINKING_TEXT_KWARG] = thinking
    blocks = _thinking_blocks(segments)
    if blocks:
        extra[THINKING_BLOCKS_KWARG] = blocks
    return last.model_copy(
        update={
            "id": first.id or last.id,
            "content": "".join(text_of(segment) for segment in segments),
            "additional_kwargs": extra,
        }
    )
