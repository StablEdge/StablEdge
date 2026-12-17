"""把总线 ``custom`` 事件翻译为 SSE 帧（从 `stream_routes.py` 拆出，Q-149 乙，只搬不改行为）。

`stream_routes._react_event_stream` 先处理子树事件的过滤，再按原顺序调用
``custom_event_frame``；``plugin_guard_final`` 要改动门控缓冲，仍留在
`stream_routes` 里，排在这里所有分支之后，与拆分前的 elif 顺序一致。
``drain_agent_outputs`` 不在本模块使用，测试对 `stream_routes.drain_agent_outputs`
的打桩照旧生效。
"""

from __future__ import annotations

from collections.abc import Callable

from app.agent.eventbus.names import (
    CUSTOM_EVENT_ASK_USER_QUESTION,
    CUSTOM_EVENT_CACHE_EPOCH,
    CUSTOM_EVENT_COMPACT_DONE,
    CUSTOM_EVENT_COMPACT_FAILED,
    CUSTOM_EVENT_COMPACT_STARTED,
    CUSTOM_EVENT_EXECUTOR_TODO_UPDATE,
    CUSTOM_EVENT_HARNESS_CHECKPOINT,
    CUSTOM_EVENT_HARNESS_PLAN,
    CUSTOM_EVENT_HARNESS_SUMMARY,
    CUSTOM_EVENT_SKILL_RUNTIME_STATE,
    CUSTOM_EVENT_TASK_GRAPH_OP,
    CUSTOM_EVENT_TODO_STATUS,
    CUSTOM_EVENT_TODO_UPDATE,
    CUSTOM_EVENT_TOOL_PERMISSION_REQUEST,
    CUSTOM_EVENT_TOOL_RESULT_REMINDER,
    CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
    CUSTOM_EVENT_USAGE_UPDATE,
    CUSTOM_EVENT_WORKER_DONE,
    CUSTOM_EVENT_WORKER_SPAWNED,
    CUSTOM_EVENT_WORKER_STATE,
    CUSTOM_EVENT_WORKER_THINKING,
    CUSTOM_EVENT_WORKER_TOKEN,
    CUSTOM_EVENT_WORKER_TOOL_RESULT,
    CUSTOM_EVENT_WORKER_TOOL_START,
)

from .compact_stream import background_compact_frame
from .sse import SSE, sse_frame
from .stream_chunks import _sanitize_tool_output, tool_result_reminder_fields
from .stream_event_policy import PASSTHROUGH_CUSTOM_EVENTS as _PASSTHROUGH_CUSTOM_EVENTS
from .stream_event_policy import (
    PLUGIN_TOOL_EVENT_NAMES as _PLUGIN_TOOL_EVENT_NAMES,
)
from .stream_event_policy import attempt_retract_frame
from .stream_event_policy import hidden_kw as _hidden_kw
from .tool_result_frame import unexecuted_result_fields


def resumed_checkpoint_frame(initial_state: dict) -> str | None:
    """Harness 断点续跑时开流先补发的 checkpoint 帧；不是续跑返回 None。"""
    if not initial_state.get("harness_resumed"):
        return None
    todos = initial_state.get("plan_todos") or []
    index = int(initial_state.get("current_todo_index") or 0)
    current = todos[index] if 0 <= index < len(todos) else {}
    return sse_frame(
        SSE.HARNESS_CHECKPOINT,
        schema_version=1,
        plan_id=initial_state.get("plan_id", ""),
        revision=int(initial_state.get("harness_revision") or 0),
        lifecycle="active",
        resumable=True,
        current_todo_index=index,
        current_todo_id=current.get("id", "") if isinstance(current, dict) else "",
        current_todo_status=current.get("status", "") if isinstance(current, dict) else "",
    )


def custom_event_frame(
    custom_name: str,
    payload: dict,
    *,
    initial_state: dict,
    run_iterations: dict[str, str],
    thread_id: str,
    stream_id: str | None,
    node: str,
    model_iteration_id: str,
    retractable_text: bool,
    next_event_id: Callable[[], str],
) -> str | None:
    """一条自定义事件对应的 SSE 帧；本模块不认识的事件返回 None。

    分支顺序与拆分前 `_react_event_stream` 的 elif 链一致。``next_event_id`` 只在
    确实要发 `tool_result` 帧时调用一次（它会推进流内的事件序号）。
    """
    if custom_name == CUSTOM_EVENT_WORKER_SPAWNED:
        return sse_frame(SSE.WORKER_SPAWNED, **payload)
    if custom_name == CUSTOM_EVENT_WORKER_DONE:
        return sse_frame(SSE.WORKER_DONE, **payload)
    if custom_name == CUSTOM_EVENT_WORKER_STATE:
        return sse_frame(SSE.WORKER_STATE, **payload)
    if custom_name == CUSTOM_EVENT_TOOL_PERMISSION_REQUEST:
        return sse_frame(SSE.TOOL_PERMISSION_REQUEST, **payload)
    if custom_name == CUSTOM_EVENT_TODO_UPDATE:
        return sse_frame(SSE.TODO_UPDATE, **payload)
    if custom_name == CUSTOM_EVENT_ASK_USER_QUESTION:
        return sse_frame(SSE.ASK_USER_QUESTION, **payload)
    if custom_name == CUSTOM_EVENT_TASK_GRAPH_OP:
        return sse_frame(SSE.TASK_GRAPH_OP, **payload)
    if custom_name == CUSTOM_EVENT_USAGE_UPDATE:
        # 分段元数据由请求入口统一补齐，覆盖 agent / harness / compact /
        # vision 等所有 usage 派发源；旧派发源无需各自感知分段。
        return sse_frame(
            SSE.USAGE,
            **{
                **payload,
                "usage_segment_id": initial_state.get("usage_segment_id"),
                "mode_signature": initial_state.get("mode_signature"),
            },
        )
    if custom_name == CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT:
        name = str(payload.get("tool") or "")
        raw_output = str(payload.get("output") or "")
        if name in _PLUGIN_TOOL_EVENT_NAMES:
            raw_output = _sanitize_tool_output(raw_output)
        return sse_frame(
            SSE.TOOL_RESULT,
            tool=name,
            call_id=str(payload.get("call_id") or ""),
            **unexecuted_result_fields(name, raw_output),
            model_iteration_id=model_iteration_id,
            event_id=next_event_id(),
            **_hidden_kw(name),
        )
    if custom_name == CUSTOM_EVENT_TOOL_RESULT_REMINDER:
        reminder_fields = tool_result_reminder_fields(payload, _PLUGIN_TOOL_EVENT_NAMES)
        return sse_frame(SSE.TOOL_RESULT_REMINDER, **reminder_fields)
    if custom_name == CUSTOM_EVENT_CACHE_EPOCH:
        return sse_frame(SSE.CACHE_EPOCH, **payload)
    if custom_name == CUSTOM_EVENT_COMPACT_DONE:
        return sse_frame(SSE.COMPACT, **payload)
    if custom_name == CUSTOM_EVENT_COMPACT_STARTED:
        return sse_frame(SSE.COMPACT_STARTED, **payload)
    if custom_name == CUSTOM_EVENT_COMPACT_FAILED:
        return sse_frame(SSE.COMPACT_FAILED, **payload)
    if bg_frame := background_compact_frame(
        custom_name, payload, run_iterations, namespace=thread_id, stream_id=stream_id
    ):
        return sse_frame(bg_frame[0], **bg_frame[1])
    if custom_name == CUSTOM_EVENT_HARNESS_PLAN:
        return sse_frame(SSE.HARNESS_PLAN, **payload)
    if custom_name == CUSTOM_EVENT_HARNESS_CHECKPOINT:
        return sse_frame(SSE.HARNESS_CHECKPOINT, **payload)
    if custom_name == CUSTOM_EVENT_EXECUTOR_TODO_UPDATE:
        return sse_frame(SSE.EXECUTOR_TODO_UPDATE, **payload)
    if custom_name == CUSTOM_EVENT_TODO_STATUS:
        return sse_frame(SSE.TODO_STATUS, **payload)
    if custom_name == CUSTOM_EVENT_HARNESS_SUMMARY:
        return sse_frame(
            SSE.HARNESS_SUMMARY,
            **{
                **payload,
                "event_id": (
                    payload.get("event_id")
                    or f"{stream_id or thread_id}:harness-summary:{payload.get('plan_id') or 'plan'}"
                ),
            },
        )
    if retract := attempt_retract_frame(custom_name, node, model_iteration_id, retractable_text):
        return retract  # 作废失败那次尝试（UPSTREAM_TOOL_CALL_INVALID）：重试 / 报错前先撤回
    if custom_name in _PASSTHROUGH_CUSTOM_EVENTS:
        return sse_frame(_PASSTHROUGH_CUSTOM_EVENTS[custom_name], **payload)
    if custom_name == CUSTOM_EVENT_SKILL_RUNTIME_STATE:
        return sse_frame(SSE.SKILL_RUNTIME_STATE, **payload)
    if custom_name == CUSTOM_EVENT_WORKER_THINKING:
        return sse_frame(SSE.WORKER_THINKING, **payload)
    if custom_name == CUSTOM_EVENT_WORKER_TOKEN:
        return sse_frame(SSE.WORKER_TOKEN, **payload)
    if custom_name == CUSTOM_EVENT_WORKER_TOOL_START:
        return sse_frame(SSE.WORKER_TOOL_START, **payload)
    if custom_name == CUSTOM_EVENT_WORKER_TOOL_RESULT:
        return sse_frame(SSE.WORKER_TOOL_RESULT, **payload)
    return None
