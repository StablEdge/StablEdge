"""Plan/agent stream wrappers and the POST /stream endpoint."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator

from fastapi.responses import StreamingResponse

from app.agent.prompts.scope_hint import current_scope_snapshot
from app.agent.services.mode_policy import MODE_PLAN
from app.agent.services.unattended_policy import current_unattended
from app.agent.team_hooks import TurnTrigger, reset_turn_trigger, resolve_turn_trigger, set_turn_trigger
from app.config import config as app_config
from app.llm.proxy.context import reset_llm_request_context, set_llm_request_context
from app.llm.proxy.errors import log_id_digest, structured_error_payload
from app.runtime.context import (
    PluginBinding,
    reset_agent_request_context,
    set_agent_request_context,
)
from app.skills.shared_async import ensure_shared_registry
from app.tools.sleep_background import note_message_request

from .cancel_state import (
    _ABORTED_DONE_FRAME,
    _register_stream_cancel,
    _unregister_stream_cancel,
)
from .contracts import CacheAffinity, MessageRequest
from .deps import _get_engine, _get_or_compile_graph_synced
from .invocation import prepare_invocation
from .plan_stream import plan_event_stream as _plan_event_stream
from .sse import SSE, sse_frame
from .stream_heartbeat import with_heartbeat
from .stream_routes import _react_event_stream, router
from .stream_routes_fake import FAKE_E2E_MODE, fake_react_event_stream


async def _with_leading_frames(frames: list[str], body: AsyncIterator[str]) -> AsyncIterator[str]:
    for frame in frames:
        yield frame
    async for chunk in body:
        yield chunk


async def _agent_event_stream(
    *,
    react_stream: AsyncIterator[str],
    confirmed_plan: dict | None,
    cancel_event: asyncio.Event,
    log: logging.Logger,
) -> AsyncIterator[str]:
    """agent 模式：可选先发 plan_execute_started，再透传 react stream。"""
    try:
        if cancel_event.is_set():
            yield _ABORTED_DONE_FRAME
            return
        if confirmed_plan:
            yield sse_frame(
                SSE.PLAN_EXECUTE_STARTED,
                plan_id=confirmed_plan.get("plan_id"),
                plan=confirmed_plan,
            )
        async for chunk in react_stream:
            yield chunk
    except Exception as e:
        error_payload = structured_error_payload(e)
        log.error(
            "Agent stream error: status=%s category=%s request_id=%s attempt_id=%s",
            error_payload.get("status"),
            error_payload.get("category"),
            log_id_digest(error_payload.get("request_id")),
            log_id_digest(error_payload.get("attempt_id")),
        )
        yield sse_frame(SSE.ERROR, **error_payload)


async def _with_cancel_cleanup(
    *,
    generator: AsyncIterator[str],
    cancel_event: asyncio.Event,
    thread_id: str,
    stream_id: str | None,
    log: logging.Logger,
) -> AsyncIterator[str]:
    """包一层 cancel 清理：

    - 客户端 disconnect 触发 `asyncio.CancelledError` → `cancel_event.set()`
      让上游生成器在下一个 yield 边界自然退出，再 `raise` 把取消传给
      Starlette 的 StreamingResponse；
    - 正常结束 / 异常都进 `finally`，调用 `_unregister_stream_cancel`，并把
      stream_id 加入 completed LRU。
    """
    try:
        async for chunk in generator:
            yield chunk
    except asyncio.CancelledError:
        cancel_event.set()
        log.info("Client disconnected from agent stream: thread_id=%s", thread_id)
        raise
    finally:
        await _unregister_stream_cancel(thread_id, cancel_event, stream_id)


def _dumped_bindings(req: MessageRequest) -> list[PluginBinding] | None:
    """把契约层绑定列表转成 ContextVar 消费的普通 dict 列表；空列表归一为 None。"""
    dumped = [b.model_dump(mode="python") for b in (req.plugin_bindings or [])]
    return dumped or None


async def _with_request_context(
    *,
    generator: AsyncIterator[str],
    thread_id: str,
    turn_id: str | None,
    stream_id: str | None,
    plugin_bindings: list[PluginBinding] | None = None,
    quota_request_id: str | None = None,
    usage_segment_id: str | None = None,
    mode_signature: str | None = None,
    cache_epoch: int = 1,
    cache_affinity: CacheAffinity | None = None,
    scope_snapshot: dict | None = None,
    project_instructions: dict[str, object] | None = None,
    unattended: bool = False,
    trigger: TurnTrigger | None = None,
) -> AsyncIterator[str]:
    """Keep request ContextVars active for the full lazy SSE iteration."""
    tokens = set_agent_request_context(
        thread_id=thread_id,
        turn_id=turn_id,
        stream_id=stream_id,
        plugin_bindings=plugin_bindings,
        project_instructions=project_instructions,
    )
    scope_token = current_scope_snapshot.set(scope_snapshot) if scope_snapshot is not None else None
    unattended_token = current_unattended.set(bool(unattended))
    trigger_tokens = set_turn_trigger(trigger)
    llm_tokens = set_llm_request_context(
        conversation_id=thread_id,
        quota_request_id=quota_request_id,
        usage_segment_id=usage_segment_id,
        mode_signature=mode_signature,
        cache_epoch=cache_epoch,
        capability=app_config.llm_cache_metadata_enabled,
        cache_affinity=(cache_affinity.conversation_id, cache_affinity.cache_epoch) if cache_affinity else None,
    )
    try:
        async for chunk in generator:
            yield chunk
    finally:
        reset_llm_request_context(llm_tokens)
        if scope_token is not None:
            current_scope_snapshot.reset(scope_token)
        reset_turn_trigger(trigger_tokens)
        current_unattended.reset(unattended_token)
        reset_agent_request_context(tokens)


@router.post("/stream")
async def stream_message(req: MessageRequest):
    """SSE streaming: stream plan mode or agent mode events.

    `stream_message` 自身只做"装配"——`prepare_invocation` 推导参数，
    路由包装器管理 ContextVar、cancel event 注册、generator 选型、`StreamingResponse`
    包装；真正的事件循环在 `_react_event_stream` / `_plan_event_stream` 里。

    **P10-5b 测试通道分叉**：[`stream_routes_fake.FAKE_E2E_MODE`] 开启时，
    仅注册 cancel event 并跑 [`stream_routes_fake.fake_react_event_stream`]，
    **不**调 `prepare_invocation` / `_get_engine` / `_get_or_compile_graph`
    ——避免 graph 编译期 import / scope guard 抛异常拖累 E2E smoke。cancel
    注册仍走真路径，让 host `agent_abort_stream` → sidecar `/cancel` →
    cancel_event.set 链路全程可观测。
    """
    log = logging.getLogger(__name__)
    note_message_request(req)

    if FAKE_E2E_MODE:
        cancel_event = await _register_stream_cancel(req.thread_id, req.stream_id)
        body = fake_react_event_stream(
            cancel_event=cancel_event,
            log=log,
            thread_id=req.thread_id,
        )
        return StreamingResponse(
            _with_cancel_cleanup(
                generator=_with_request_context(
                    generator=body,
                    thread_id=req.thread_id,
                    turn_id=req.assistant_turn_id,
                    stream_id=req.stream_id,
                    plugin_bindings=_dumped_bindings(req),
                    quota_request_id=req.quota_request_id,
                    usage_segment_id=req.usage_segment_id,
                    mode_signature=req.mode_signature,
                    cache_epoch=req.cache_epoch,
                    unattended=req.unattended,
                    trigger=resolve_turn_trigger(req.trigger_ref, req.colleague_request),
                ),
                cancel_event=cancel_event,
                thread_id=req.thread_id,
                stream_id=req.stream_id,
                log=log,
            ),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    setup_tokens = set_agent_request_context(
        thread_id=req.thread_id,
        turn_id=req.assistant_turn_id,
        stream_id=req.stream_id,
        plugin_bindings=_dumped_bindings(req),
    )
    try:
        await ensure_shared_registry()  # 首次扫描技能在线程里做，编译图时同步读的是建好的单例
        engine = _get_engine()
        graph = _get_or_compile_graph_synced()
        invocation = await prepare_invocation(req)
    finally:
        reset_agent_request_context(setup_tokens)
    cancel_event = await _register_stream_cancel(req.thread_id, req.stream_id)

    if invocation.chat_mode == MODE_PLAN:
        body = _plan_event_stream(
            engine=engine,
            messages=invocation.messages,
            model_config=invocation.model_config,
            original_request=req.content,
            project_agent_instructions=invocation.initial_state.get("project_agent_instructions", ""),
            project_agent_instructions_fingerprint=invocation.initial_state.get(
                "project_agent_instructions_fingerprint", ""
            ),
            long_term_memory=invocation.initial_state.get("long_term_memory_deep", ""),
            cancel_event=cancel_event,
            log=log,
            conversation_id=invocation.plan_conversation_id,
            plan_context=req.plan_context,
        )
    else:
        react_stream = _react_event_stream(
            graph=graph,
            initial_state=invocation.initial_state,
            config_dict=invocation.config_dict,
            cancel_event=cancel_event,
            thread_id=req.thread_id,
            log=log,
            stream_id=req.stream_id,
        )
        body = _agent_event_stream(
            react_stream=react_stream,
            confirmed_plan=invocation.confirmed_plan,
            cancel_event=cancel_event,
            log=log,
        )
    leading_frames = [
        sse_frame(SSE.PROJECT_INSTRUCTIONS_SKIPPED, **issue) for issue in invocation.project_instruction_issues
    ]
    if invocation.definition_state is not None:
        leading_frames.append(
            sse_frame(
                SSE.USER_MESSAGE_DEFINITION,
                model_content=invocation.effective_content,
                definition_state=invocation.definition_state,
            )
        )
    if leading_frames:
        body = _with_leading_frames(leading_frames, body)

    return StreamingResponse(
        _with_cancel_cleanup(
            # 注入前端保活心跳：图静默期（模型长思考 / 工具长执行）也持续向宿主
            # 发 ping 帧，喂活下游空闲计时并维持前端 loading（长任务贯通 P0-B）。
            generator=_with_request_context(
                generator=with_heartbeat(body),
                thread_id=req.thread_id,
                turn_id=req.assistant_turn_id,
                stream_id=req.stream_id,
                plugin_bindings=_dumped_bindings(req),
                quota_request_id=req.quota_request_id,
                usage_segment_id=req.usage_segment_id,
                mode_signature=invocation.initial_state["mode_signature"],
                cache_epoch=invocation.initial_state["cache_epoch"],
                cache_affinity=req.cache_affinity,
                scope_snapshot=invocation.initial_state["scope_snapshot"],
                project_instructions=invocation.initial_state.get("project_instructions_snapshot"),
                unattended=req.unattended,
                trigger=resolve_turn_trigger(req.trigger_ref, req.colleague_request),
            ),
            cancel_event=cancel_event,
            thread_id=req.thread_id,
            stream_id=req.stream_id,
            log=log,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
