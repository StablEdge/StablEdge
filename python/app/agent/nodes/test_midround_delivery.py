"""轮中送达：background_inbox 注入后台结论 / 提问时同时外发 midround_delivery_applied 帧。

覆盖：帧字段与协议契约一致、同一检查点多条与结论 + 提问两帧、同一轮多个检查点不重复、
失败结论、轮次被中止（不取不发、留给唤醒轮）、帧发不出去（仍注入、不重发）、旧管线、
轮中送达未答的提问由唤醒轮逐字重发（已答的不重发）。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.eventbus.testing import failing_bus
from app.agent.generated_midround_delivery import (
    SCHEMA_VERSION,
    MidRoundDelivery,
    MidRoundDeliveryEvent,
    MidRoundDeliveryOrigin,
)
from app.agent.nodes import midround_delivery
from app.agent.nodes.background_inbox import (
    QUESTION_HEADER,
    SUBAGENT_HEADER,
    format_background_results,
    format_subagent_questions,
    make_background_inbox_node,
)
from app.agent.nodes.system_message import FOOT_SUBAGENT_QUESTION, LEGACY_LABELS
from app.agent.prompts.definition import SEEN_STATE_KEY
from app.api.agent import cancel_state
from app.api.agent.sse import SSE, sse_frame
from app.api.agent.stream_event_policy import PASSTHROUGH_CUSTOM_EVENTS
from app.primitives.messages import HumanMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg

THREAD = "thread-midround"
STREAM = "stream-midround"
SSE_DATA_PREFIX = "data: "


@pytest.fixture(autouse=True)
def _live_stream() -> Iterator[None]:
    bg.reset_for_tests()
    cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
    cancel_state._stream_cancel_threads[THREAD] = STREAM
    tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
    yield
    current_stream_id.reset(tokens[1])
    current_thread_id.reset(tokens[0])
    cancel_state._stream_cancel_events.pop(STREAM, None)
    cancel_state._stream_cancel_threads.pop(THREAD, None)
    bg.reset_for_tests()


class _Frames:
    """替身 dispatch：记下外发的事件名与载荷。"""

    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, name: str, payload: dict[str, Any], **_kwargs: Any) -> None:
        self.events.append((name, payload))

    @property
    def payloads(self) -> list[dict[str, Any]]:
        return [payload for _name, payload in self.events]


def _finished(worker_id: str, status: str = bg.STATUS_DONE, answer: str = "结论") -> None:
    bg.register(bg.BackgroundJob(THREAD, worker_id, "researcher", f"调研-{worker_id}", STREAM))
    bg.finish(THREAD, worker_id, status, answer)


def _question(worker_id: str, job_id: str, text: str) -> None:
    bg.register(bg.BackgroundJob(THREAD, worker_id, "researcher", "调研", STREAM, kind=bg.KIND_QUESTION, job_id=job_id))
    bg.finish(THREAD, job_id, bg.STATUS_DONE, text)


async def _run(state: dict[str, Any], frames: _Frames) -> dict[str, Any]:
    with patch.object(midround_delivery, "dispatch", frames):
        return await make_background_inbox_node()(state)


def _frame_of(payload: dict[str, Any]) -> dict[str, Any]:
    """按 stream_routes 的透传方式把载荷翻成 SSE 帧并解析回字典。"""
    frame = sse_frame(PASSTHROUGH_CUSTOM_EVENTS[midround_delivery.CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED], **payload)
    return json.loads(frame.removeprefix(SSE_DATA_PREFIX))


@pytest.mark.asyncio
async def test_single_result_is_injected_and_announced_with_the_contract_shape() -> None:
    _finished("w1", answer="9 元")
    frames = _Frames()
    update = await _run({SEEN_STATE_KEY: {}}, frames)
    [message] = update["messages"]
    assert isinstance(message, HumanMessage)
    [(name, payload)] = frames.events
    assert name == MidRoundDeliveryEvent.MIDROUND_DELIVERY_APPLIED.value
    frame = _frame_of(payload)
    assert set(frame) == set(MidRoundDelivery.__required_keys__)
    assert frame["type"] == SSE.MIDROUND_DELIVERY_APPLIED
    assert frame["schema_version"] == SCHEMA_VERSION
    assert frame["system_origin"] == MidRoundDeliveryOrigin.SUBAGENT_RESULTS.value
    assert frame["delivery_id"]
    assert frame["worker_ids"] == ["w1"]
    assert frame["content"].startswith(SUBAGENT_HEADER) and "9 元" in frame["content"]
    # 段的 modelContent 与模型实际看到的消息逐字一致，下一轮重建历史不走样。
    assert frame["model_content"] == str(message.content)
    assert not bg.has_undelivered(THREAD)


@pytest.mark.asyncio
async def test_several_results_and_a_question_in_one_checkpoint_send_two_ordered_frames() -> None:
    _finished("w1")
    _finished("w2", status=bg.STATUS_ERROR, answer="接口超时")
    _question("w3", "q1", "要不要查港股？")
    frames = _Frames()
    update = await _run({SEEN_STATE_KEY: {}}, frames)
    assert len(update["messages"]) == 2
    results, question = frames.payloads
    assert results["worker_ids"] == ["w1", "w2"]
    assert results["content"].startswith(SUBAGENT_HEADER)
    assert question["worker_ids"] == ["w3"]
    assert question["content"].startswith(QUESTION_HEADER) and "港股" in question["content"]
    assert results["delivery_id"] != question["delivery_id"]
    assert [p["model_content"] for p in frames.payloads] == [str(m.content) for m in update["messages"]]


@pytest.mark.asyncio
async def test_failed_result_is_delivered_with_the_failed_status() -> None:
    _finished("w1", status=bg.STATUS_ERROR, answer="接口超时")
    frames = _Frames()
    await _run({SEEN_STATE_KEY: {}}, frames)
    [payload] = frames.payloads
    assert " · failed · " in payload["content"] and "接口超时" in payload["content"]


@pytest.mark.asyncio
async def test_two_checkpoints_in_one_turn_deliver_each_result_once() -> None:
    frames = _Frames()
    _finished("w1")
    first = await _run({SEEN_STATE_KEY: {}}, frames)
    _finished("w2")
    second = await _run({SEEN_STATE_KEY: {}, **{k: v for k, v in first.items() if k != "messages"}}, frames)
    third = await _run({SEEN_STATE_KEY: {}}, frames)
    assert [p["worker_ids"] for p in frames.payloads] == [["w1"], ["w2"]]
    assert len({p["delivery_id"] for p in frames.payloads}) == 2
    assert len(second["messages"]) == 1
    assert third == {}


@pytest.mark.asyncio
async def test_aborted_turn_neither_takes_nor_announces_and_leaves_results_for_the_wake_round() -> None:
    _finished("w1")
    cancel_state._stream_cancel_events[STREAM].set()
    frames = _Frames()
    update = await _run({SEEN_STATE_KEY: {}}, frames)
    assert update == {}
    assert frames.events == []
    assert bg.has_undelivered(THREAD)
    _claim_id, claimed = bg.claim_finished(THREAD)
    assert [item["worker_id"] for item in claimed] == ["w1"]


@pytest.mark.asyncio
async def test_frame_failure_keeps_the_injection_and_does_not_redeliver() -> None:
    _finished("w1")
    with failing_bus():
        update = await make_background_inbox_node()({SEEN_STATE_KEY: {}})
    assert len(update["messages"]) == 1
    assert not bg.has_undelivered(THREAD)
    frames = _Frames()
    assert await _run({SEEN_STATE_KEY: {}}, frames) == {}
    assert frames.events == []


@pytest.mark.asyncio
async def test_legacy_pipeline_announces_the_plain_text_it_injected() -> None:
    _finished("w1")
    _question("w2", "q1", "要不要查港股？")
    frames = _Frames()
    update = await _run({}, frames)
    results, question = frames.payloads
    assert [p["model_content"] for p in frames.payloads] == [str(m.content) for m in update["messages"]]
    # 不分段管线里结论没有前缀标签，提问带旧标签；展示原文始终是脱壳的送达正文。
    assert results["model_content"] == results["content"]
    assert question["model_content"].startswith(LEGACY_LABELS[FOOT_SUBAGENT_QUESTION])
    assert question["content"].startswith(QUESTION_HEADER)


@pytest.mark.asyncio
async def test_unanswered_midround_question_is_redelivered_verbatim_to_the_wake_round() -> None:
    # 前端按 (name, title, 正文) 认出唤醒轮重发的同一提问、不再画第二条；前提是重发逐字一致，模型照样看得到。
    _question("w3", "w3:q1", "要不要查港股？")
    frames = _Frames()
    await _run({SEEN_STATE_KEY: {}}, frames)
    [question] = frames.payloads
    cancel_state._stream_cancel_events.pop(STREAM)
    _claim_id, claimed = bg.claim_finished(THREAD)
    assert [item["worker_id"] for item in claimed] == ["w3"]
    assert question["content"] == format_subagent_questions(claimed)
    assert question["content"] in format_background_results(claimed)


@pytest.mark.asyncio
async def test_answered_midround_question_is_not_redelivered() -> None:
    _question("w3", "w3:q1", "要不要查港股？")
    await _run({SEEN_STATE_KEY: {}}, _Frames())
    assert bg.withdraw(THREAD, "w3:q1")
    cancel_state._stream_cancel_events.pop(STREAM)
    assert bg.claim_finished(THREAD) == ("", [])


def test_stream_stopping_follows_the_cancel_key() -> None:
    assert not midround_delivery.stream_stopping(THREAD)
    cancel_state._stream_cancel_events[STREAM].set()
    assert midround_delivery.stream_stopping(THREAD)
    # 没登记取消事件（无流上下文的调用）不算中止，照旧送达。
    token = current_stream_id.set("stream-unknown")
    try:
        assert not midround_delivery.stream_stopping(THREAD)
    finally:
        current_stream_id.reset(token)


def test_passthrough_maps_the_custom_event_to_the_sse_frame() -> None:
    event = midround_delivery.CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED
    assert PASSTHROUGH_CUSTOM_EVENTS[event] == SSE.MIDROUND_DELIVERY_APPLIED
    delivery = midround_delivery.build_delivery("展示", "模型", [{"worker_id": "w1"}, {"name": "无 id"}])
    payload = midround_delivery.event_payload(delivery)
    assert "type" not in payload
    assert _frame_of(payload) == dict(delivery)
    assert delivery["worker_ids"] == ["w1"]
