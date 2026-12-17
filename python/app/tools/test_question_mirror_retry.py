"""ask_user 镜像的兜底：卡上作答回写失败时后台补写（不拖住 ask_user 与队列），本轮中止时作废已写记录。"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.runtime.context import current_thread_id, current_turn_id
from app.tools import ask_user_tool, card_mirror_queue
from app.tools.question_constants import (
    QUESTION_CARD_ANSWERED_RETRY_MAX,
    QUESTION_ELIGIBLE_KEY,
    QUESTION_VOID_REASON_CARD_INTERRUPTED,
)

ELIGIBLE = {"metadata": {QUESTION_ELIGIBLE_KEY: True}}
RECORDED = {"ok": True, "recorded": True, "id": "tq_1", "no": 2, "master_thread_id": "thread-m"}
QUESTION = {"question": "发版吗？", "options": [{"label": "发"}, {"label": "不发"}]}


@pytest.fixture(autouse=True)
def main_turn(monkeypatch):
    monkeypatch.setattr(card_mirror_queue, "QUESTION_CARD_ANSWERED_RETRY_DELAY_SECONDS", 0)
    thread = current_thread_id.set("thread-a")
    turn = current_turn_id.set("turn-assistant-7")
    yield
    current_turn_id.reset(turn)
    current_thread_id.reset(thread)


@pytest.fixture
def events(monkeypatch) -> list[dict[str, Any]]:
    captured: list[dict[str, Any]] = []

    async def capture(_name: str, payload: dict[str, Any], **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture)
    return captured


def _patched(**methods: Any):
    proxy = MagicMock(spec=[*methods])
    for name, value in methods.items():
        setattr(proxy, name, value)
    return patch("app.tools.question_gateway._proxy", return_value=proxy)


async def _start(events: list[dict[str, Any]]) -> asyncio.Task[str]:
    task = asyncio.create_task(ask_user_tool.ask_user.coroutine(**QUESTION, config=ELIGIBLE))
    for _ in range(20):
        if events:
            break
        await asyncio.sleep(0)
    assert events, "卡片应已弹出"
    return task


def _answer(events: list[dict[str, Any]]) -> None:
    card = events[0]
    answer = {"answers": [{"question_id": card["questions"][0]["id"], "selected": ["发"], "free_text": ""}]}
    assert ask_user_tool.submit_answer(card["question_id"], json.dumps(answer))


async def _drain_background() -> None:
    await card_mirror_queue.drain()


@pytest.mark.asyncio
async def test_interrupted_card_voids_its_record_and_keeps_cancelling(events) -> None:
    resolve = AsyncMock(return_value={"ok": True, "id": "tq_1", "no": 2, "status": "void"})
    answered = AsyncMock()
    with _patched(
        question_ask=AsyncMock(return_value=RECORDED), question_resolve=resolve, question_card_answered=answered
    ):
        task = await _start(events)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await _drain_background()
    resolve.assert_awaited_once_with(
        {"id": "tq_1", "reason": QUESTION_VOID_REASON_CARD_INTERRUPTED, "from_thread_id": "thread-a"}
    )
    answered.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "asked",
    [
        {"ok": True, "recorded": False, "code": "QUESTION_TURN_LIMIT", "message": "x"},
        {"ok": False, "error": {"code": "QUESTION_NOT_ELIGIBLE", "message": "x"}},
    ],
)
async def test_interrupted_card_without_record_resolves_nothing(events, asked: dict[str, Any]) -> None:
    resolve = AsyncMock()
    with _patched(question_ask=AsyncMock(return_value=asked), question_resolve=resolve):
        task = await _start(events)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await _drain_background()
    resolve.assert_not_awaited()


@pytest.mark.asyncio
async def test_interrupt_before_record_lands_still_voids_it(events) -> None:
    """O3：记表还没回来就中止，作废排在记表之后，仍作废到那条记录。"""
    gate = asyncio.Event()

    async def ask(_payload: dict[str, Any]) -> dict[str, Any]:
        await gate.wait()
        return RECORDED

    resolve = AsyncMock(return_value={"ok": True, "id": "tq_1", "no": 2, "status": "void"})
    with _patched(question_ask=ask, question_resolve=resolve):
        task = await _start(events)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        resolve.assert_not_awaited()
        gate.set()
        await _drain_background()
    resolve.assert_awaited_once()
    assert resolve.await_args.args[0]["id"] == "tq_1"


@pytest.mark.asyncio
async def test_failed_write_back_retries_in_background_without_blocking(events) -> None:
    gate = asyncio.Event()
    calls: list[dict[str, Any]] = []

    async def answered(payload: dict[str, Any]) -> dict[str, Any]:
        calls.append(payload)
        if len(calls) == 1:
            raise RuntimeError("gateway down")
        await gate.wait()
        return {"ok": True, "ids": ["tq_1"]}

    with _patched(question_ask=AsyncMock(return_value=RECORDED), question_card_answered=answered):
        task = await _start(events)
        _answer(events)
        result = await task
        assert "发" in result, "ask_user 照常返回，不等后台补写"
        assert not gate.is_set()
        gate.set()
        await _drain_background()
    assert len(calls) == 2 and calls[0] == calls[1]
    assert calls[1]["answer_option"] == "发"


@pytest.mark.asyncio
async def test_write_back_gives_up_after_max_retries(events, caplog) -> None:
    answered = AsyncMock(side_effect=RuntimeError("still down"))
    with _patched(question_ask=AsyncMock(return_value=RECORDED), question_card_answered=answered):
        task = await _start(events)
        _answer(events)
        await task
        with caplog.at_level(logging.WARNING, logger=card_mirror_queue.logger.name):
            await _drain_background()
    assert answered.await_count == 1 + QUESTION_CARD_ANSWERED_RETRY_MAX
    assert "gave up" in caplog.text


@pytest.mark.asyncio
async def test_business_rejection_is_not_retried(events) -> None:
    answered = AsyncMock(return_value={"ok": False, "error": {"code": "QUESTION_NOT_FOUND", "message": "x"}})
    with _patched(question_ask=AsyncMock(return_value=RECORDED), question_card_answered=answered):
        task = await _start(events)
        _answer(events)
        await task
        await _drain_background()
    answered.assert_awaited_once()
