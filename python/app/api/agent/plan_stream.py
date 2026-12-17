"""Plan 模式事件流：生成方案并推给前端等待确认。

帧顺序：plan_start → status → llm_retry* → plan_done → todo_delta* → await_user_confirm → done；
取消时只补一帧 aborted done，失败时发 error 帧。

稳健性约束（与 harness start 节点同源的教训）：

- 规划输入走 `build_plan_mode_context`：历史折平工具回合并截断封顶，避免长会话把
  非流式 planner 的 payload 撑爆（502）或切出孤儿 tool_result（400）；
- 每次调用带超时，瞬时错误按主回答的退避重试；
- 规划调用与 cancel_event 竞速：用户点停止立即中断上游请求，不等规划跑完；
- 解析不出步骤时重请求一次，仍失败就报 `PLAN_UNPARSEABLE`，不用模板步骤冒充方案。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from app.agent.context.planner_context import build_plan_mode_context
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.model_slots import SLOT_PLANNER, slot_model_or_agent
from app.agent.orchestrator import PlanUnparseableError, generate_plan
from app.llm.proxy.errors import log_id_digest, structured_error_payload
from app.runtime.context import current_thread_id

from .cancel_state import _ABORTED_DONE_FRAME
from .plan_revise import PLAN_SUPERSEDES_KEY, inherit_revision, revision_base, with_revision_context
from .plan_stream_constants import (
    PLAN_LLM_TIMEOUT_SECONDS,
    PLAN_PARSE_MAX_ATTEMPTS,
    PLAN_RETRY_BACKOFF_SECONDS,
    PLAN_STATUS_GENERATING,
    RETRY_SOURCE_PLAN,
)
from .sse import SSE, sse_frame


async def _generate_plan_guarded(
    *,
    engine: Any,
    messages: list,
    model_config: dict,
    log: logging.Logger,
    plan_generator: Callable[..., Awaitable[dict[str, Any]]] | None,
    on_retry: Callable[[dict[str, Any]], None] | None = None,
    **plan_kwargs: Any,
) -> dict[str, Any]:
    """超时 + 瞬时错误重试 + 解析失败重请求，返回规范化后的方案。

    *on_retry* 收到每次瞬时错误重试的 ``llm_retry`` payload：规划不在 LangGraph 里，
    custom event 送不到前端，由事件流自己转成 SSE 帧。
    """
    model_key = _audit_model_key(model_config)
    thread_id = str(current_thread_id.get() or "")
    generate = plan_generator or generate_plan

    async def _attempt() -> dict[str, Any]:
        async with asyncio.timeout(PLAN_LLM_TIMEOUT_SECONDS):
            return await generate(
                engine,
                messages=messages,
                model_config=model_config,
                strict=True,
                **plan_kwargs,
            )

    for attempt in range(1, PLAN_PARSE_MAX_ATTEMPTS + 1):
        try:
            return await ainvoke_with_retry(
                _attempt,
                source=RETRY_SOURCE_PLAN,
                thread_id=thread_id,
                model_key=model_key,
                backoff=PLAN_RETRY_BACKOFF_SECONDS,
                on_retry=on_retry,
            )
        except PlanUnparseableError:
            if attempt >= PLAN_PARSE_MAX_ATTEMPTS:
                raise
            log.warning("Planner output unparseable; re-requesting (attempt %d)", attempt)
    raise AssertionError("unreachable: PLAN_PARSE_MAX_ATTEMPTS must be >= 1")


def _audit_model_key(model_config: dict) -> str:
    """只用于重试审计的模型 key；配置不合法时留空，由 `generate_plan` 抛出真正的错误。"""
    try:
        return slot_model_or_agent(model_config, SLOT_PLANNER)
    except ValueError:
        return ""


async def _race_cancel(
    work: asyncio.Task[Any],
    cancel_event: asyncio.Event,
    retries: asyncio.Queue[dict[str, Any]] | None = None,
) -> bool | dict[str, Any]:
    """等 *work* 完成、cancel 先到或 *retries* 来一条重试 payload。

    完成返回 True；cancel 先到时硬取消 *work* 并返回 False；重试先到时原样返回 payload，
    调用方发帧后再次调用继续等待。
    """
    if retries is not None and not retries.empty():
        return retries.get_nowait()
    waiter = asyncio.ensure_future(cancel_event.wait())
    getter = asyncio.ensure_future(retries.get()) if retries is not None else None
    waitables: set[asyncio.Future[Any]] = {work, waiter} if getter is None else {work, waiter, getter}
    try:
        done, _pending = await asyncio.wait(waitables, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for aux in (waiter, getter):
            if aux is not None and not aux.done():
                aux.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await aux
    # 重试 payload 已出队，先交给调用方发帧，不能因 work 同时完成而丢掉。
    if getter is not None and getter.done() and not getter.cancelled() and not cancel_event.is_set():
        return getter.result()
    if work in done:
        return True
    work.cancel()
    with contextlib.suppress(asyncio.CancelledError, Exception):
        await work
    return False


async def plan_event_stream(
    *,
    engine: Any,
    messages: list,
    model_config: dict,
    original_request: str,
    project_agent_instructions: str = "",
    project_agent_instructions_fingerprint: str = "",
    long_term_memory: str = "",
    cancel_event: asyncio.Event,
    log: logging.Logger,
    conversation_id: str | None = None,
    plan_generator: Callable[..., Awaitable[dict[str, Any]]] | None = None,
    plan_context: dict[str, Any] | None = None,
) -> AsyncIterator[str]:
    """plan 模式：生成方案并按 plan_start → … → done 顺序推送。

    *plan_generator* 缺省用 `generate_plan`；只供兼容层把旧的 patch 入口传进来。
    *plan_context* 显式标注修改意图时（`plan_revise.revise_of`），旧方案进规划输入，
    新方案继承已答问题，`plan_done` 帧带 `supersedes`；其余情况行为不变。
    """
    work: asyncio.Task[dict[str, Any]] | None = None
    try:
        if cancel_event.is_set():
            yield _ABORTED_DONE_FRAME
            return
        yield sse_frame(SSE.PLAN_START)
        yield sse_frame(SSE.STATUS, text=PLAN_STATUS_GENERATING)
        retries: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        base = revision_base(plan_context, original_request=original_request)
        planner_messages = build_plan_mode_context(messages)
        if base is not None:
            planner_messages = with_revision_context(planner_messages, base)
        work = asyncio.ensure_future(
            _generate_plan_guarded(
                engine=engine,
                messages=planner_messages,
                model_config=model_config,
                log=log,
                plan_generator=plan_generator,
                on_retry=retries.put_nowait,
                original_request=original_request,
                project_agent_instructions=project_agent_instructions,
                project_agent_instructions_fingerprint=project_agent_instructions_fingerprint,
                long_term_memory=long_term_memory,
                conversation_id=conversation_id,
            )
        )
        outcome = await _race_cancel(work, cancel_event, retries)
        while isinstance(outcome, dict):
            yield sse_frame(SSE.LLM_RETRY, **outcome)
            outcome = await _race_cancel(work, cancel_event, retries)
        if not outcome:
            log.info("Plan stream cancelled mid-generation")
            yield _ABORTED_DONE_FRAME
            return
        plan = work.result()
        if base is None:
            yield sse_frame(SSE.PLAN_DONE, plan=plan)
        else:
            plan = inherit_revision(plan, base)
            yield sse_frame(SSE.PLAN_DONE, plan=plan, **{PLAN_SUPERSEDES_KEY: base["plan_id"]})
        for todo in plan.get("todos", []):
            yield sse_frame(SSE.TODO_DELTA, plan_id=plan.get("plan_id"), todo=todo)
        yield sse_frame(SSE.AWAIT_USER_CONFIRM, plan_id=plan.get("plan_id"))
        yield sse_frame(SSE.DONE)
    except Exception as e:
        error_payload = structured_error_payload(e)
        log.error(
            "Plan stream error: status=%s category=%s code=%s request_id=%s attempt_id=%s",
            error_payload.get("status"),
            error_payload.get("category"),
            error_payload.get("code"),
            log_id_digest(error_payload.get("request_id")),
            log_id_digest(error_payload.get("attempt_id")),
        )
        yield sse_frame(SSE.ERROR, **error_payload)
    finally:
        # 客户端断开时生成器被关闭，后台规划任务不能继续占着上游连接。
        if work is not None and not work.done():
            work.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await work


__all__ = ["plan_event_stream"]
