"""``/workers/poll`` 的 ``live``：本进程的主流与子图登记，前端据此收尾重启后残留的子代理卡片。"""

from __future__ import annotations

import asyncio

import pytest

from app.api.agent import cancel_state, worker_routes
from app.tools import delegate_cancel

THREAD = "thread-live"


async def _poll() -> dict:
    req = worker_routes.WorkersPollRequest(thread_id=THREAD)
    return (await worker_routes.poll_workers(req, None))["data"][worker_routes.POLL_LIVE_KEY]


@pytest.fixture(autouse=True)
def _no_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(worker_routes, "require_host_internal", lambda _request: None)


def test_fresh_process_reports_nothing_alive() -> None:
    # sidecar 重启后：没有主流、没有子图——库里还停在 running 的卡片都是孤儿。
    live = asyncio.run(_poll())
    assert live == {worker_routes.POLL_LIVE_STREAM_KEY: False, worker_routes.POLL_LIVE_WORKERS_KEY: []}


def test_running_subgraph_and_stream_are_reported() -> None:
    async def scenario() -> tuple[dict, dict]:
        event = await cancel_state._register_stream_cancel(THREAD, "stream-1")
        blocker = asyncio.Event()
        task = asyncio.create_task(blocker.wait())
        delegate_cancel.register_subagent_task(THREAD, "w1", task)
        delegate_cancel.register_subagent_task("other-thread", "w2", task)
        try:
            during = await _poll()
        finally:
            blocker.set()
            await task
            delegate_cancel.unregister_subagent_task(THREAD, "w1", task)
            delegate_cancel.unregister_subagent_task("other-thread", "w2", task)
            await cancel_state._unregister_stream_cancel(THREAD, event, "stream-1")
        return during, await _poll()

    during, after = asyncio.run(scenario())
    assert during == {worker_routes.POLL_LIVE_STREAM_KEY: True, worker_routes.POLL_LIVE_WORKERS_KEY: ["w1"]}
    assert after == {worker_routes.POLL_LIVE_STREAM_KEY: False, worker_routes.POLL_LIVE_WORKERS_KEY: []}


def test_finished_task_is_not_alive() -> None:
    async def scenario() -> list[str]:
        task = asyncio.create_task(asyncio.sleep(0))
        await task
        delegate_cancel.register_subagent_task(THREAD, "w-done", task)
        try:
            return delegate_cancel.running_workers(THREAD)
        finally:
            delegate_cancel.unregister_subagent_task(THREAD, "w-done", task)

    assert asyncio.run(scenario()) == []
