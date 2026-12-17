"""轮中送达补写：``POST /midround-deliveries`` 的 仅宿主内部可调与返回体，done / error 收尾帧带清单。"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.agent import midround_ledger
from app.agent.eventbus.testing import LcReplayMixin
from app.agent.nodes import midround_delivery
from app.api.agent import cancel_state, midround_routes, stream_routes
from app.api.agent.sse import SSE
from app.api.agent.stream_terminal_payload import done_extras, error_payload
from app.api.transport import pipe_scope

THREAD = "thread-midround-route"
STREAM = "stream-midround-route"


@pytest.fixture(autouse=True)
def _live(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    midround_ledger.reset_for_tests()
    cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
    cancel_state._stream_cancel_threads[THREAD] = STREAM
    yield
    cancel_state._stream_cancel_events.pop(STREAM, None)
    cancel_state._stream_cancel_threads.pop(THREAD, None)
    midround_ledger.reset_for_tests()


def _request(internal: bool = True) -> Any:
    return SimpleNamespace(scope=pipe_scope(internal=internal))


def _recorded(content: str = "结论") -> dict[str, Any]:
    delivery = midround_delivery.build_delivery(content, f"<m>{content}", [{"worker_id": "w1"}])
    midround_ledger.record(THREAD, STREAM, delivery)
    return dict(delivery)


def _req(stream_id: str = STREAM) -> midround_routes.MidRoundLedgerRequest:
    return midround_routes.MidRoundLedgerRequest(thread_id=THREAD, stream_id=stream_id)


@pytest.mark.asyncio
async def test_route_is_host_internal_only() -> None:
    with pytest.raises(HTTPException):
        await midround_routes.midround_deliveries(_req(), _request(internal=False))
    with pytest.raises(HTTPException):
        await midround_routes.midround_deliveries(_req(), SimpleNamespace(scope={}))


def test_route_rejects_empty_thread_id() -> None:
    with pytest.raises(ValidationError):
        midround_routes.MidRoundLedgerRequest(thread_id="", stream_id=STREAM)


@pytest.mark.asyncio
async def test_route_returns_the_ledger_and_is_read_only() -> None:
    empty = await midround_routes.midround_deliveries(_req(), _request())
    assert empty == {"success": True, "data": {"midround_deliveries": []}}
    delivery = _recorded()
    for _ in range(2):  # 重复查询无副作用
        hit = await midround_routes.midround_deliveries(_req(), _request())
        assert hit == {"success": True, "data": {"midround_deliveries": [delivery]}}
    other = await midround_routes.midround_deliveries(_req("another-stream"), _request())
    assert other["data"]["midround_deliveries"] == []


def test_router_mounts_the_ledger_route() -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.agent.router import router

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/agent")
    response = TestClient(app).post(
        "/api/v1/agent/midround-deliveries",
        json={"thread_id": THREAD, "stream_id": STREAM},
    )
    # TestClient 的请求不是经管道来的，鉴权会拒；这里只校验路由已挂上（未挂时是 404）。
    assert response.status_code != 404


def test_done_and_error_payloads_carry_the_ledger_only_when_non_empty() -> None:
    assert midround_ledger.LEDGER_FIELD not in done_extras(THREAD, STREAM)
    assert midround_ledger.LEDGER_FIELD not in error_payload(RuntimeError("x"), STREAM, THREAD)
    delivery = _recorded()
    assert done_extras(THREAD, STREAM)[midround_ledger.LEDGER_FIELD] == [delivery]
    assert error_payload(RuntimeError("x"), STREAM, THREAD)[midround_ledger.LEDGER_FIELD] == [delivery]


class _EmptyGraph(LcReplayMixin):
    def astream_events(self, _state: dict, *, config: dict, version: str) -> AsyncIterator[dict]:
        async def _iter() -> AsyncIterator[dict]:
            if False:  # pragma: no cover - 空序列
                yield {}

        return _iter()


class _FailingGraph(LcReplayMixin):
    def astream_events(self, _state: dict, *, config: dict, version: str) -> AsyncIterator[dict]:
        async def _iter() -> AsyncIterator[dict]:
            raise RuntimeError("boom")
            yield {}  # pragma: no cover

        return _iter()


async def _run_stream(graph: Any) -> list[dict]:
    generator = stream_routes._react_event_stream(
        graph=graph,
        initial_state={},
        config_dict={},
        cancel_event=asyncio.Event(),
        thread_id=THREAD,
        mention_users=None,
        user_message_preview="",
        log=logging.getLogger("test.midround.terminal"),
        stream_id=STREAM,
    )
    return [json.loads(chunk[len("data: ") :].strip()) async for chunk in generator]


@pytest.mark.asyncio
async def test_stream_done_frame_carries_the_ledger() -> None:
    delivery = _recorded()
    done = (await _run_stream(_EmptyGraph()))[-1]
    assert done["type"] == SSE.DONE
    assert done[midround_ledger.LEDGER_FIELD] == [delivery]
    # 收尾后账本仍在：宿主断流 / 停止时还要查询它（TTL 兜底清理）。
    assert midround_ledger.deliveries(THREAD, STREAM) == [delivery]


@pytest.mark.asyncio
async def test_stream_error_frame_carries_the_ledger() -> None:
    delivery = _recorded()
    error = (await _run_stream(_FailingGraph()))[-1]
    assert error["type"] == SSE.ERROR
    assert error[midround_ledger.LEDGER_FIELD] == [delivery]
