"""`POST /stream`：SSE 流式推送 plan / agent 模式事件。

Wire 字段由 `docs/events.md` 与 `app.api.agent.sse.SSE` 锁定。注册流时会取消同
thread 的旧 stream；`_with_cancel_cleanup` 负责正常结束和断连清理。
conversation/thread/plugin ContextVar 在请求入口设置并在流结束后复位。
模块级事件生成器保持可用 dummy graph 独立测试。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter

from app.agent import user_steer
from app.agent.constants import tool_error_text
from app.agent.eventbus.constants import (
    DATA_CHUNK,
    DATA_ERROR_MESSAGE,
    DATA_INPUT,
    DATA_OUTPUT,
    KIND_CUSTOM,
    KIND_MODEL_DELTA,
    KIND_MODEL_START,
    KIND_TOOL_END,
    KIND_TOOL_ERROR,
    KIND_TOOL_START,
    META_TOOL_CALL_ID,
)
from app.agent.eventbus.graph_run import open_graph_run
from app.agent.eventbus.names import CUSTOM_EVENT_PLUGIN_GUARD_FINAL
from app.agent.nodes.plugin_guard import PLUGIN_WORKSPACE_TOOL_NAME
from app.agent.orchestrator import generate_plan
from app.agent.runtime.events import KIND_NODE_END, KIND_NODE_START
from app.agent.services.skill_runtime import skill_runtime_payload
from app.agent.skill_identity import is_skill_load
from app.llm.proxy.errors import log_id_digest
from app.tools.deferred_tool_constants import DEFERRED_CALL_METADATA_KEY
from app.tools.file_ops import drain_agent_outputs

from .cancel_state import _ABORTED_DONE_FRAME
from .compact_stream import end_background_turn, turn_end_frames
from .sse import SSE, sse_frame
from .stream_cancel_iter import iterate_until_cancel
from .stream_chunks import (
    _frame_from_event_dict,
    _normalize_chunk,
    _sanitize_tool_output,
    _serialize_tool_input,
    wire_call_fields,
)
from .stream_custom_frames import custom_event_frame, resumed_checkpoint_frame
from .stream_event_policy import HIDDEN_LLM_NODES as _HIDDEN_LLM_NODES
from .stream_event_policy import NODE_STATUS_LABELS as _NODE_STATUS_LABELS
from .stream_event_policy import PLUGIN_TOOL_EVENT_NAMES as _PLUGIN_TOOL_EVENT_NAMES
from .stream_event_policy import VISIBLE_CHAIN_NODES as _VISIBLE_CHAIN_NODES
from .stream_event_policy import WORKER_PASSTHROUGH_CUSTOM_EVENTS as _WORKER_PASSTHROUGH_CUSTOM_EVENTS
from .stream_event_policy import drop_hidden_tool_delta, in_worker_subtree, is_continuation_start, is_hidden_llm_run
from .stream_event_policy import hidden_kw as _hidden_kw
from .stream_event_policy import subagent_custom_event as _subagent_custom_event
from .stream_event_policy import subtree_custom_frame as _subtree_custom_frame
from .stream_terminal_payload import done_extras as _done_extras
from .stream_terminal_payload import error_payload as _error_payload
from .tool_result_frame import tool_result_frame_fields

router = APIRouter()
_METADATA_KINDS = frozenset({KIND_TOOL_START, KIND_TOOL_END, KIND_TOOL_ERROR, KIND_CUSTOM})


async def _react_event_stream(
    *,
    graph: Any,
    initial_state: dict,
    config_dict: dict,
    cancel_event: asyncio.Event,
    thread_id: str,
    mention_users: list[str] | None = None,  # 已废弃：@ 通知链路下线，保留入参仅兼容旧调用
    user_message_preview: str = "",  # 同上，不再消费
    log: logging.Logger,
    stream_id: str | None = None,
) -> AsyncIterator[str]:
    """跑一次图（``open_graph_run``），把总线事件 ``BusEvent`` 翻译为 SSE 帧。

    在每个 yield 边界检查 `cancel_event.is_set()`，命中时立刻 yield
    `_ABORTED_DONE_FRAME` 并 return——图仍可能继续跑下游节点，但
    宿主 / 前端只看到一帧 aborted done。
    """
    active_tc_ids: dict[int, str] = {}
    model_iteration_seq = 0
    model_iteration_id = ""
    run_iterations: dict[str, str] = {}  # model_start run_id → model_iteration_id（压缩切点锚点）
    event_sequence = 0
    hidden_tc_ids: set[str] = set()
    hidden_tc_indices: set[int] = set()
    plugin_tc_indices: set[int] = set()
    # 子代理隔离：子代理 / 成员子树（run 栈里有 worker scope）的模型流、工具、节点事件一律不外发；
    # custom 豁免（worker_* 帧正是从子树派发，是子代理过程外发到隐藏子线程的唯一通道）。
    # 本轮实际使用到的技能名：#chip 显式技能作为种子，skill(load) 加载再累加。
    # 收尾时发 SSE.SKILLS_USED，前端据此累加 use_count。
    used_skill_names: set[str] = {s for s in (initial_state.get("explicit_skills") or []) if isinstance(s, str) and s}
    # 插件绑定下模型正文不能边生成边外发：plugin_guard 可能驳回这份答案让模型
    # 重跑（缓冲区在下次 model_start 被清掉），也可能整段替换成"未完成"
    # 文案。但"待门控的最终答案"只有一种形态——**没发起任何工具调用**的那次
    # 迭代。工具循环里的过程叙述一旦被同样缓冲再清掉，用户看不到、更不落库，
    # 下一轮重建历史时那条 AI 消息就成了空 content，前缀与运行态对不上。
    # 所以本次迭代一开始发工具帧，就先把缓冲里的正文放行（`_take_buffered`）。
    #
    # 门是惰性的（`plugin_requirement`）：本轮没发起过 plugin_workspace 写动作时
    # 必然放行，此前的正文不必缓冲。写过之后，能处理撤回的消费方照常流式，驳回
    # 时发 TOKEN_RETRACT 删掉那次迭代；其余消费方仍缓冲到裁决之后。
    plugin_bound = bool(initial_state.get("plugin_bindings"))
    retractable_text = bool(initial_state.get("retractable_text"))
    plugin_written = False
    buffered_plugin_frames: list[str] = []
    # 已外发、还没被工具帧确认的那次迭代；被驳回时据此撤回。
    tentative_iteration_id = ""

    def _take_buffered() -> list[str]:
        nonlocal tentative_iteration_id
        tentative_iteration_id = ""
        frames = list(buffered_plugin_frames)
        buffered_plugin_frames.clear()
        return frames

    def _take_retract() -> list[str]:
        nonlocal tentative_iteration_id
        retracted, tentative_iteration_id = tentative_iteration_id, ""
        return [sse_frame(SSE.TOKEN_RETRACT, model_iteration_id=retracted)] if retracted else []

    def _next_event_id() -> str:
        nonlocal event_sequence
        event_sequence += 1
        return f"{stream_id or thread_id}:event:{event_sequence}"

    restored_runtime = skill_runtime_payload(initial_state.get("invoked_skills"))
    if restored_runtime:
        yield sse_frame(SSE.SKILL_RUNTIME_STATE, items=restored_runtime)
    resumed_frame = resumed_checkpoint_frame(initial_state)
    if resumed_frame is not None:
        yield resumed_frame
    try:
        graph_run = open_graph_run(graph, initial_state, config=config_dict)
        async for event in iterate_until_cancel(graph_run, cancel_event, thread_id=thread_id, log=log):
            kind = event.kind
            name = event.name
            node = event.node
            run_id = event.run_id

            if is_hidden_llm_run(event) or is_continuation_start(event):  # 连 start 也跳：不开新迭代、不清插件缓冲
                continue
            if kind != KIND_CUSTOM and in_worker_subtree(event):
                continue
            # 只有工具 / custom 分支读；模型分片是热路径，不合并。
            metadata = event.merged_metadata() if kind in _METADATA_KINDS else {}

            if kind == KIND_MODEL_START:
                plugin_tc_indices.clear()
                if node == "agent":
                    model_iteration_seq += 1
                    model_iteration_id = f"{stream_id or thread_id}:model-iteration:{model_iteration_seq}"
                    run_iterations[run_id] = model_iteration_id
                if node == "agent" and plugin_bound:
                    # 走到这里还留在缓冲里的，只能是"没发起工具调用"的那次迭代
                    # 的正文——即被 plugin_guard 驳回的最终答案。它不该露给用户，
                    # 清掉；已经外发的则撤回。过程叙述早在各自的工具帧之前放行了。
                    buffered_plugin_frames.clear()
                    for retract in _take_retract():
                        yield retract
            elif kind == KIND_MODEL_DELTA:
                if node in _HIDDEN_LLM_NODES:
                    continue
                chunk = event.data.get(DATA_CHUNK)
                if chunk:
                    for evt in _normalize_chunk(chunk):
                        if evt["type"] == SSE.TOOL_DELTA:
                            event_sequence += 1
                            idx = evt.get("index", 0)
                            eid = evt.get("id") or evt.get("call_id") or ""
                            tool_name = evt.get("name") or ""
                            if drop_hidden_tool_delta(evt, hidden_tc_indices, hidden_tc_ids):
                                continue
                            if tool_name in _PLUGIN_TOOL_EVENT_NAMES:
                                plugin_tc_indices.add(idx)
                            # 插件参数可能携带 token/secret。delta 是不完整 JSON，无法
                            # 可靠按字段脱敏；仍发送名称/id 让卡片立即进入运行态，完整
                            # 脱敏参数由随后 tool_start 帧补齐。
                            if idx in plugin_tc_indices:
                                evt["args"] = ""
                            if eid:
                                active_tc_ids[idx] = eid
                            elif idx in active_tc_ids:
                                evt["id"] = active_tc_ids[idx]
                                evt["call_id"] = active_tc_ids[idx]
                            evt["model_iteration_id"] = model_iteration_id
                            evt["event_id"] = f"{stream_id or thread_id}:event:{event_sequence}"
                        if evt["type"] == SSE.TOKEN:
                            evt["node"] = node
                        if evt["type"] != SSE.TOOL_DELTA:
                            evt["model_iteration_id"] = model_iteration_id
                        frame = _frame_from_event_dict(evt)
                        gated_text = plugin_bound and node == "agent" and evt["type"] != SSE.TOOL_DELTA
                        if evt["type"] == SSE.THINKING_BLOCKS:
                            # 协议载体而非用户可见正文：不进门控缓冲，也不能把缓冲
                            # 里那份待门控的最终答案顶出去——它随同一次 done 到达，
                            # 那时 plugin_guard 还没裁决那份答案。
                            yield frame
                        elif gated_text and plugin_written and not retractable_text:
                            buffered_plugin_frames.append(frame)
                        elif gated_text:
                            if retractable_text:
                                tentative_iteration_id = model_iteration_id
                            yield frame
                        else:
                            # 工具帧先于它之前的正文发出会让前端把正文段排到工具
                            # 段之后，重建历史时顺序就反了。
                            for buffered in _take_buffered():
                                yield buffered
                            yield frame
            elif kind == KIND_NODE_START and name in _VISIBLE_CHAIN_NODES:
                yield sse_frame(SSE.NODE_START, node=name)
                label = _NODE_STATUS_LABELS.get(name)
                if label:
                    yield sse_frame(SSE.STATUS, text=label)
            elif kind == KIND_NODE_END and name in _VISIBLE_CHAIN_NODES:
                yield sse_frame(SSE.NODE_END, node=name)
            elif kind == KIND_TOOL_START:
                # 隐藏工具（ask_user / artifact_report）不发 tool_delta，正文得在
                # 这里放行，否则同样会被下一次 model_start 清掉。
                for buffered in _take_buffered():
                    yield buffered
                tool_input = event.data.get(DATA_INPUT, {})
                if (
                    name == PLUGIN_WORKSPACE_TOOL_NAME
                    and isinstance(tool_input, dict)
                    and tool_input.get("action") == "invoke_action"
                ):
                    plugin_written = True
                # 记录 skill(load)：本轮真正加载了某技能才算"使用一次"。
                loaded = tool_input.get("skill_name") if is_skill_load(name, tool_input) else None
                if isinstance(loaded, str) and loaded:
                    used_skill_names.add(loaded)
                tool_call_id = metadata.get(META_TOOL_CALL_ID) or run_id
                event_sequence += 1
                redact = name in _PLUGIN_TOOL_EVENT_NAMES
                serialized_input = _serialize_tool_input(tool_input, redact=redact)
                yield sse_frame(
                    SSE.TOOL_START,
                    tool=name,
                    call_id=tool_call_id,
                    model_iteration_id=model_iteration_id,
                    event_id=f"{stream_id or thread_id}:event:{event_sequence}",
                    input=serialized_input,
                    **_hidden_kw(name),
                    **({"deferred": True} if metadata.get(DEFERRED_CALL_METADATA_KEY) else {}),
                    **wire_call_fields(metadata, name, serialized_input, redact=redact),
                )
            elif kind == KIND_TOOL_END:
                raw_output = str(event.data.get(DATA_OUTPUT, ""))
                if name in _PLUGIN_TOOL_EVENT_NAMES:
                    raw_output = _sanitize_tool_output(raw_output)
                tool_args = event.data.get(DATA_INPUT)
                output_fields = tool_result_frame_fields(name, raw_output, metadata, tool_args, notices=True)
                tool_call_id = metadata.get(META_TOOL_CALL_ID) or run_id
                event_sequence += 1
                yield sse_frame(
                    SSE.TOOL_RESULT,
                    tool=name,
                    call_id=tool_call_id,
                    **output_fields,
                    model_iteration_id=model_iteration_id,
                    event_id=f"{stream_id or thread_id}:event:{event_sequence}",
                    **_hidden_kw(name),
                )
                for ao in drain_agent_outputs(stream_id):
                    yield sse_frame(SSE.FILE_OUTPUT, **ao)
            elif kind == KIND_TOOL_ERROR:
                # 工具抛异常时只发这一个事件，不发 tool_end。少了本
                # 分支，失败回执就不会落库：模型下一轮看到的是 `[无结果]`，恰好把
                # 最该保留的失败原因丢掉，同时历史前缀与运行态不一致触发缓存漂移。
                # `tool_node` 把同一段文本写进 ToolMessage，两边共用一个产出口。
                raw_output = tool_error_text(name, str(event.data.get(DATA_ERROR_MESSAGE, "")))
                if name in _PLUGIN_TOOL_EVENT_NAMES:
                    raw_output = _sanitize_tool_output(raw_output)
                output_fields = tool_result_frame_fields(name, raw_output)
                tool_call_id = metadata.get(META_TOOL_CALL_ID) or run_id
                event_sequence += 1
                yield sse_frame(
                    SSE.TOOL_RESULT,
                    tool=name,
                    call_id=tool_call_id,
                    **output_fields,
                    model_iteration_id=model_iteration_id,
                    event_id=f"{stream_id or thread_id}:event:{event_sequence}",
                    **_hidden_kw(name),
                )
                for ao in drain_agent_outputs(stream_id):
                    yield sse_frame(SSE.FILE_OUTPUT, **ao)
            elif kind == KIND_CUSTOM:
                custom_name = name
                payload = event.data if isinstance(event.data, dict) else dict(event.data)
                is_subagent_event, worker_fields = _subagent_custom_event(event, metadata)
                if is_subagent_event:
                    # 审批 / 提问卡带 worker 身份留在父流，worker 级事件改成 worker_* 帧。
                    subtree_frame = _subtree_custom_frame(custom_name, payload, worker_fields, metadata)
                    if subtree_frame is not None:
                        yield subtree_frame
                        continue
                    if custom_name not in _WORKER_PASSTHROUGH_CUSTOM_EVENTS:
                        # 子树自定义事件默认拒绝，避免普通 compact/cache/usage 等
                        # 意外写入父线程；仅显式 worker_*、审批与提问卡可以穿透。
                        continue
                # 自定义事件的翻译在 stream_custom_frames（Q-149 乙拆出）；plugin_guard_final 要改门控缓冲，留在下面。
                custom_frame = custom_event_frame(
                    custom_name,
                    payload,
                    initial_state=initial_state,
                    run_iterations=run_iterations,
                    thread_id=thread_id,
                    stream_id=stream_id,
                    node=node,
                    model_iteration_id=model_iteration_id,
                    retractable_text=retractable_text,
                    next_event_id=_next_event_id,
                )
                if custom_frame is not None:
                    yield custom_frame
                    continue
                if custom_name == CUSTOM_EVENT_PLUGIN_GUARD_FINAL:
                    final_frame = sse_frame(
                        SSE.TOKEN,
                        content=str(payload.get("content") or ""),
                        node="agent",
                        model_iteration_id=model_iteration_id,
                    )
                    if retractable_text:
                        for retract in _take_retract():
                            yield retract
                        yield final_frame
                    else:
                        buffered_plugin_frames[:] = [final_frame]

        await asyncio.sleep(0)
        if cancel_event.is_set():
            log.info("React stream cancelled before finalization: thread_id=%s", thread_id)
            for frame in turn_end_frames(thread_id, stream_id):  # P0 只在本轮内送达：轮末作废后台压缩
                yield frame
            yield _ABORTED_DONE_FRAME
            return
        for frame in buffered_plugin_frames:
            yield frame
        for ao in drain_agent_outputs(stream_id):
            yield sse_frame(SSE.FILE_OUTPUT, **ao)
        if used_skill_names:
            yield sse_frame(SSE.SKILLS_USED, names=sorted(used_skill_names))
        for frame in turn_end_frames(thread_id, stream_id):
            yield frame
        yield sse_frame(SSE.DONE, **_done_extras(thread_id, stream_id))
    except Exception as e:
        error_payload = _error_payload(e, stream_id, thread_id)
        log.error(
            "React stream error: status=%s category=%s exc=%s request_id=%s attempt_id=%s",
            error_payload.get("status"),
            error_payload.get("category"),
            type(e).__name__,
            log_id_digest(error_payload.get("request_id")),
            log_id_digest(error_payload.get("attempt_id")),
        )
        for frame in turn_end_frames(thread_id, stream_id):
            yield frame
        yield sse_frame(SSE.ERROR, **error_payload)
    finally:
        end_background_turn(thread_id, stream_id)  # 流已关闭发不出帧时也要清理登记表
        user_steer.close(thread_id, stream_id)  # 中止 / 出错 / 断连也要清空收件箱，前端自行还原挂起项


from . import plan_stream as _plan_stream  # noqa: E402
from . import stream_endpoint as _endpoint  # noqa: E402


async def _plan_event_stream(**kwargs) -> AsyncIterator[str]:
    """Compatibility wrapper retaining the historical patch surface (`stream_routes.generate_plan`)."""
    async for frame in _plan_stream.plan_event_stream(plan_generator=generate_plan, **kwargs):
        yield frame


_agent_event_stream = _endpoint._agent_event_stream
_with_cancel_cleanup = _endpoint._with_cancel_cleanup
_with_request_context = _endpoint._with_request_context
stream_message = _endpoint.stream_message
