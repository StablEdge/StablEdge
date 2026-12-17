"""主对话运行中插话的收件箱：投递 / 取出 / 幂等 / 上限 / 流不存活 / 收尾 / 已注入记录。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest

from app.agent import user_steer
from app.api.agent import cancel_state

THREAD = "thread-steer"
STREAM = "stream-steer"


@pytest.fixture(autouse=True)
def _clean() -> Iterator[None]:
    user_steer.reset_for_tests()
    yield
    user_steer.reset_for_tests()
    cancel_state._stream_cancel_events.pop(STREAM, None)
    cancel_state._stream_cancel_threads.pop(THREAD, None)


def _live(stream_id: str = STREAM) -> asyncio.Event:
    event = asyncio.Event()
    cancel_state._stream_cancel_events[stream_id] = event
    cancel_state._stream_cancel_threads[THREAD] = stream_id
    return event


def _applied(steer_id: str, text: str = "补充") -> user_steer.AppliedSteer:
    return user_steer.AppliedSteer(steer_id, text, f"<model>{text}", {"v": 1, "keys": {}})


def test_post_then_drain_in_order() -> None:
    _live()
    assert user_steer.post(THREAD, "s1", "第一条").accepted
    assert user_steer.post(THREAD, "s2", "第二条").accepted
    drained = user_steer.drain(THREAD, STREAM)
    assert [item.steer_id for item in drained] == ["s1", "s2"]
    assert user_steer.drain(THREAD, STREAM) == []


def test_post_is_idempotent_by_steer_id() -> None:
    _live()
    assert user_steer.post(THREAD, "s1", "一").accepted
    assert user_steer.post(THREAD, "s1", "一").accepted
    assert len(user_steer.drain(THREAD, STREAM)) == 1


def test_post_rejects_invalid_input() -> None:
    _live()
    assert user_steer.post(THREAD, "s1", "   ").outcome == user_steer.ERR_EMPTY
    too_long = "x" * (user_steer.USER_STEER_MAX_CHARS + 1)
    assert user_steer.post(THREAD, "s1", too_long).outcome == user_steer.ERR_TOO_LONG
    assert user_steer.post(THREAD, "", "ok").outcome == user_steer.ERR_INVALID_ID
    long_id = "i" * (user_steer.USER_STEER_ID_MAX_CHARS + 1)
    assert user_steer.post(THREAD, long_id, "ok").outcome == user_steer.ERR_INVALID_ID


def test_post_rejects_when_pending_is_full() -> None:
    _live()
    for index in range(user_steer.USER_STEER_MAX_PENDING):
        assert user_steer.post(THREAD, f"s{index}", "x").accepted
    assert user_steer.post(THREAD, "overflow", "x").outcome == user_steer.ERR_FULL


def test_post_without_a_live_stream_is_not_running() -> None:
    assert user_steer.post(THREAD, "s1", "x").outcome == user_steer.OUTCOME_NOT_RUNNING
    event = _live()
    event.set()  # 已请求中止
    assert user_steer.post(THREAD, "s1", "x").outcome == user_steer.OUTCOME_NOT_RUNNING


def test_close_returns_leftovers_and_rejects_late_posts() -> None:
    _live()
    user_steer.post(THREAD, "s1", "x")
    assert user_steer.close(THREAD, STREAM) == ["s1"]
    assert user_steer.close(THREAD, STREAM) == []
    # 流登记还没撤（finally 之前）的迟到投递也不能落进没人取的桶。
    assert user_steer.post(THREAD, "s2", "x").outcome == user_steer.OUTCOME_NOT_RUNNING


def test_done_fields_carries_only_non_empty_leftovers() -> None:
    _live()
    assert user_steer.done_fields(THREAD, STREAM) == {}
    user_steer.reset_for_tests()
    _live()
    user_steer.post(THREAD, "s1", "x")
    assert user_steer.done_fields(THREAD, STREAM) == {user_steer.DONE_UNCONSUMED_KEY: ["s1"]}
    assert user_steer.done_fields("", None) == {}


def test_applied_record_wins_over_a_repost_after_disconnect() -> None:
    """已注入、前端没收到 applied 就断流：重发同一 id 拿回当时的内容，不再入队。"""
    _live()
    user_steer.record_applied(THREAD, _applied("s1", "原话"))
    result = user_steer.post(THREAD, "s1", "原话")
    assert result.outcome == user_steer.OUTCOME_ALREADY_APPLIED
    assert result.applied is not None and result.applied.content == "原话"
    assert user_steer.drain(THREAD, STREAM) == []
    assert user_steer.probe(THREAD, "s1").outcome == user_steer.OUTCOME_ALREADY_APPLIED
    assert user_steer.probe(THREAD, "missing").outcome == user_steer.OUTCOME_UNKNOWN


def test_applied_records_expire_and_are_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    for index in range(user_steer.USER_STEER_APPLIED_MAX_PER_THREAD + 1):
        user_steer.record_applied(THREAD, _applied(f"s{index}"))
    assert user_steer.lookup_applied(THREAD, "s0") is None
    assert user_steer.lookup_applied(THREAD, "s1") is not None
    now = user_steer.time.monotonic() + user_steer.USER_STEER_APPLIED_TTL_SECONDS + 1
    monkeypatch.setattr(user_steer.time, "monotonic", lambda: now)
    assert user_steer.lookup_applied(THREAD, "s1") is None


def test_payload_shape() -> None:
    payload = _applied("s1", "原话").payload()
    assert payload == {
        "steer_id": "s1",
        "content": "原话",
        "model_content": "<model>原话",
        "definition_state": {"v": 1, "keys": {}},
    }
