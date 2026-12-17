"""``POST /steer`` 与流收尾：仅宿主内部可调、投递 / 查询、done 帧带回没被看到的插话、finally 清理、回放顺序。"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException

from app.agent import user_steer
from app.agent.eventbus.testing import LcReplayMixin
from app.api.agent import cancel_state, steer_routes, stream_routes
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _assemble_messages
from app.api.agent.sse import SSE
from app.api.transport import pipe_scope
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

THREAD = "thread-route"
STREAM = "stream-route"


@pytest.fixture(autouse=True)
def _live(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    user_steer.reset_for_tests()
    cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
    cancel_state._stream_cancel_threads[THREAD] = STREAM
    yield
    cancel_state._stream_cancel_events.pop(STREAM, None)
    cancel_state._stream_cancel_threads.pop(THREAD, None)
    user_steer.reset_for_tests()


def _request(internal: bool = True) -> Any:
    return SimpleNamespace(scope=pipe_scope(internal=internal))


def _req(**fields: Any) -> steer_routes.UserSteerRequest:
    return steer_routes.UserSteerRequest(thread_id=THREAD, steer_id="s1", **fields)


@pytest.mark.asyncio
async def test_route_is_host_internal_only() -> None:
    with pytest.raises(HTTPException):
        await steer_routes.steer_thread(_req(text="x"), _request(internal=False))
    with pytest.raises(HTTPException):
        await steer_routes.steer_thread(_req(text="x"), SimpleNamespace(scope={}))


@pytest.mark.asyncio
async def test_route_accepts_while_streaming_and_refuses_after() -> None:
    accepted = await steer_routes.steer_thread(_req(text="补充"), _request())
    assert accepted == {"success": True, "data": {"accepted": True, "outcome": user_steer.OUTCOME_ACCEPTED}}
    user_steer.close(THREAD, STREAM)
    refused = await steer_routes.steer_thread(_req(text="补充"), _request())
    assert refused["data"]["accepted"] is False
    assert refused["data"]["outcome"] == user_steer.OUTCOME_NOT_RUNNING


@pytest.mark.asyncio
async def test_probe_returns_the_applied_content_without_queueing() -> None:
    unknown = await steer_routes.steer_thread(_req(probe=True), _request())
    assert unknown["data"] == {"accepted": False, "outcome": user_steer.OUTCOME_UNKNOWN}
    user_steer.record_applied(THREAD, user_steer.AppliedSteer("s1", "原话", "<m>原话", {"v": 1, "keys": {}}))
    applied = (await steer_routes.steer_thread(_req(probe=True), _request()))["data"]
    assert applied["already_applied"] is True and applied["content"] == "原话"
    assert applied["model_content"] == "<m>原话"
    reposted = (await steer_routes.steer_thread(_req(text="原话"), _request()))["data"]
    assert reposted["outcome"] == user_steer.OUTCOME_ALREADY_APPLIED and reposted["accepted"] is False
    assert user_steer.drain(THREAD, STREAM) == []


@pytest.mark.asyncio
async def test_peer_kind_is_queued_as_peer_and_is_not_a_user_message(monkeypatch: pytest.MonkeyPatch) -> None:
    noted: list[str] = []
    monkeypatch.setattr(steer_routes, "note_user_message", noted.append)
    view = {"id": "pm_1", "body": "停一下"}
    req = _req(text="<peer-message>停一下</peer-message>", kind="peer", peer_messages=[view])
    accepted = (await steer_routes.steer_thread(req, _request()))["data"]
    assert accepted["accepted"] is True
    assert noted == []  # 来信不算用户发言，不打断用户发言触发的等待
    assert user_steer.drain(THREAD, STREAM) == []
    [peer] = user_steer.drain(THREAD, STREAM, user_steer.KIND_PEER)
    assert peer.steer_id == "s1" and peer.peer_messages == (view,)
    empty = (await steer_routes.steer_thread(_req(text="x", kind="peer"), _request()))["data"]
    assert empty["accepted"] is False
    await steer_routes.steer_thread(_req(text="用户补充"), _request())
    assert noted == [THREAD]


class _EmptyGraph(LcReplayMixin):
    def astream_events(self, _state: dict, *, config: dict, version: str) -> AsyncIterator[dict]:
        async def _iter() -> AsyncIterator[dict]:
            if False:  # pragma: no cover - 空序列
                yield {}

        return _iter()


def _frames(chunks: list[str]) -> list[dict]:
    return [json.loads(chunk[len("data: ") :].strip()) for chunk in chunks]


async def _run_stream(cancel: asyncio.Event) -> list[dict]:
    generator = stream_routes._react_event_stream(
        graph=_EmptyGraph(),
        initial_state={},
        config_dict={},
        cancel_event=cancel,
        thread_id=THREAD,
        mention_users=None,
        user_message_preview="",
        log=logging.getLogger("test.steer.done"),
        stream_id=STREAM,
    )
    return _frames([chunk async for chunk in generator])


@pytest.mark.asyncio
async def test_done_frame_carries_unconsumed_steer_ids() -> None:
    user_steer.post(THREAD, "s1", "没来得及")
    done = (await _run_stream(asyncio.Event()))[-1]
    assert done["type"] == SSE.DONE
    assert done[user_steer.DONE_UNCONSUMED_KEY] == ["s1"]


@pytest.mark.asyncio
async def test_aborted_stream_still_clears_the_inbox_in_finally() -> None:
    user_steer.post(THREAD, "s1", "没来得及")
    cancel = asyncio.Event()
    cancel.set()
    frames = await _run_stream(cancel)
    assert user_steer.DONE_UNCONSUMED_KEY not in frames[-1]
    assert user_steer.drain(THREAD, STREAM) == []
    assert user_steer.post(THREAD, "s2", "迟到").outcome == user_steer.OUTCOME_NOT_RUNNING


def test_replay_keeps_the_steer_between_tool_result_and_answer() -> None:
    """落库顺序 ai(tool_calls) → tool → human(插话) → ai，回放后原样保留，配对修复不挪动它。"""
    history = [
        HistoryItem(type="human", role="user", content="改一下"),
        HistoryItem(
            type="ai",
            role="assistant",
            content="",
            tool_calls=[{"id": "c1", "name": "read", "args": {}}],
        ),
        HistoryItem(type="tool", role="tool", content="ok", tool_call_id="c1"),
        HistoryItem(type="human", role="user", content="<插话全文>"),
        HistoryItem(type="ai", role="assistant", content="好的"),
    ]
    messages = _assemble_messages(history, "下一条", append_current=True)
    kinds = [type(message) for message in messages]
    assert kinds == [HumanMessage, AIMessage, ToolMessage, HumanMessage, AIMessage, HumanMessage]
    assert messages[3].content == "<插话全文>"
