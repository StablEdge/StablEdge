"""Plan 模式事件流的稳健性：受控上下文、解析失败重请求、超时重试与中途取消。"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.constants import HARNESS_PLANNER_MSG_MAX_CHARS
from app.agent.context.planner_context import build_plan_mode_context
from app.agent.orchestrator import PLAN_UNPARSEABLE_CODE, PlanUnparseableError, generate_plan
from app.api.agent import plan_stream
from app.api.agent.sse import SSE
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

_PLAN = {"plan_id": "p-1", "todos": [{"id": "t1", "content": "step"}]}
_MODEL_CONFIG = {"agent": "test-model"}


def _log() -> logging.Logger:
    log = logging.getLogger("test.plan_stream")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    return log


async def _run(cancel_event: asyncio.Event | None = None, messages: list | None = None) -> list[dict[str, Any]]:
    frames = [
        frame
        async for frame in plan_stream.plan_event_stream(
            engine=object(),
            messages=messages or [HumanMessage(content="hi")],
            model_config={},
            original_request="hi",
            cancel_event=cancel_event or asyncio.Event(),
            log=_log(),
        )
    ]
    return [json.loads(frame[len("data: ") :].strip()) for frame in frames]


@pytest.mark.asyncio
async def test_unparseable_output_is_requested_again_then_succeeds() -> None:
    calls: list[dict[str, Any]] = []

    async def fake(_engine: object, **kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        if len(calls) == 1:
            raise PlanUnparseableError("bad json")
        return _PLAN

    with patch.object(plan_stream, "generate_plan", new=fake):
        payloads = await _run()

    assert [p["type"] for p in payloads][-3:] == [SSE.TODO_DELTA, SSE.AWAIT_USER_CONFIRM, SSE.DONE]
    assert len(calls) == 2
    assert all(call["strict"] is True for call in calls)


@pytest.mark.asyncio
async def test_unparseable_output_twice_reports_error_code_instead_of_template_plan() -> None:
    async def fake(_engine: object, **_kwargs: Any) -> dict[str, Any]:
        raise PlanUnparseableError("bad json")

    with patch.object(plan_stream, "generate_plan", new=fake):
        payloads = await _run()

    types = [p["type"] for p in payloads]
    assert SSE.PLAN_DONE not in types
    assert payloads[-1]["type"] == SSE.ERROR
    assert payloads[-1]["code"] == PLAN_UNPARSEABLE_CODE


@pytest.mark.asyncio
async def test_transient_error_is_retried() -> None:
    attempts = 0

    async def fake(_engine: object, **_kwargs: Any) -> dict[str, Any]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise TimeoutError("upstream timed out")
        return _PLAN

    with (
        patch.object(plan_stream, "generate_plan", new=fake),
        patch.object(plan_stream, "PLAN_RETRY_BACKOFF_SECONDS", (0.0,)),
    ):
        payloads = await _run()

    assert attempts == 2
    assert SSE.PLAN_DONE in [p["type"] for p in payloads]


@pytest.mark.asyncio
async def test_transient_retry_emits_plan_llm_retry_frame_before_plan_done() -> None:
    attempts = 0

    async def fake(_engine: object, **_kwargs: Any) -> dict[str, Any]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise TimeoutError("upstream timed out")
        return _PLAN

    with (
        patch.object(plan_stream, "generate_plan", new=fake),
        patch.object(plan_stream, "PLAN_RETRY_BACKOFF_SECONDS", (0.0,)),
    ):
        payloads = await _run()

    types = [p["type"] for p in payloads]
    retry_frames = [p for p in payloads if p["type"] == SSE.LLM_RETRY]
    assert len(retry_frames) == 1
    assert retry_frames[0]["source"] == plan_stream.RETRY_SOURCE_PLAN
    assert retry_frames[0]["attempt"] == 1
    assert types.index(SSE.LLM_RETRY) < types.index(SSE.PLAN_DONE)


@pytest.mark.asyncio
async def test_successful_plan_emits_no_retry_frame() -> None:
    async def fake(_engine: object, **_kwargs: Any) -> dict[str, Any]:
        return _PLAN

    with patch.object(plan_stream, "generate_plan", new=fake):
        payloads = await _run()

    assert SSE.LLM_RETRY not in [p["type"] for p in payloads]


@pytest.mark.asyncio
async def test_cancel_mid_generation_stops_upstream_call() -> None:
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def fake(_engine: object, **_kwargs: Any) -> dict[str, Any]:
        started.set()
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return _PLAN

    cancel_event = asyncio.Event()

    async def cancel_when_started() -> None:
        await started.wait()
        cancel_event.set()

    with patch.object(plan_stream, "generate_plan", new=fake):
        canceller = asyncio.create_task(cancel_when_started())
        payloads = await asyncio.wait_for(_run(cancel_event), timeout=5)
        await canceller

    assert [p["type"] for p in payloads][:2] == [SSE.PLAN_START, SSE.STATUS]
    assert SSE.PLAN_DONE not in [p["type"] for p in payloads]
    assert cancelled.is_set()


@pytest.mark.asyncio
async def test_planner_input_is_bounded_and_keeps_current_request_intact() -> None:
    seen: list[list] = []

    async def fake(_engine: object, **kwargs: Any) -> dict[str, Any]:
        seen.append(kwargs["messages"])
        return _PLAN

    call = AIMessage(content="", tool_calls=[{"id": "tc-1", "name": "read", "args": {}}])
    request = "r" * (HARNESS_PLANNER_MSG_MAX_CHARS * 3)
    history = [
        HumanMessage(content="old"),
        call,
        ToolMessage(content="x" * 100_000, tool_call_id="tc-1"),
        HumanMessage(content=request),
    ]
    with patch.object(plan_stream, "generate_plan", new=fake):
        await _run(messages=history)

    sent = seen[0]
    assert not any(isinstance(msg, ToolMessage) for msg in sent)
    assert sum(len(str(msg.content)) for msg in sent[:-1]) < 10_000
    assert sent[-1].content == request


def test_plan_mode_context_without_trailing_user_message_is_still_bounded() -> None:
    out = build_plan_mode_context([AIMessage(content="y" * (HARNESS_PLANNER_MSG_MAX_CHARS * 3))])
    assert len(out[0].content) < HARNESS_PLANNER_MSG_MAX_CHARS * 2


class _TextModel:
    def __init__(self, text: str) -> None:
        self.text = text

    async def ainvoke(self, _messages: list) -> AIMessage:
        return AIMessage(content=self.text)


class _Engine:
    def __init__(self, text: str) -> None:
        self.model = _TextModel(text)

    async def get_model(self, _model_id: str) -> _TextModel:
        return self.model


@pytest.mark.asyncio
async def test_strict_generate_plan_rejects_output_without_steps() -> None:
    with pytest.raises(PlanUnparseableError):
        await generate_plan(
            _Engine("抱歉，我无法给出方案"),
            messages=[HumanMessage(content="hi")],
            model_config=_MODEL_CONFIG,
            original_request="hi",
            strict=True,
        )


@pytest.mark.asyncio
async def test_lenient_generate_plan_keeps_template_fallback_for_harness() -> None:
    plan = await generate_plan(
        _Engine("not json"),
        messages=[HumanMessage(content="hi")],
        model_config=_MODEL_CONFIG,
        original_request="hi",
    )
    assert len(plan["todos"]) == 3
