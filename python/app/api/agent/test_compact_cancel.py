"""提示条上取消后台压缩：流内在途、轮后在跑、做完待认领三种情况（非阻断式上下文压缩设计 §5.4 / P1）。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest

from app.agent.context import background_compact as bc
from app.agent.context.compact_registry import background_compact_registry
from app.api.agent import compact_handoff
from app.api.agent.compact_stream import turn_end_frames
from app.api.agent.test_compact_handoff import NS, OWNER, _result, _settle_tasks, _start
from app.tools import delegate_background as bg


@pytest.fixture(autouse=True)
def _clean(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    bg.reset_for_tests()
    monkeypatch.setattr(bc, "post_compact_attachments", lambda _state, _registry: [])
    yield
    bg.reset_for_tests()


def test_cancel_in_stream_job_discards_it_and_suppresses_restart_until_turn_end() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        job = _start(registry, asyncio.Event(), _result())
        compaction_id = job.snapshot.compaction_id
        assert compact_handoff.cancel_compaction(NS, compaction_id, registry)
        await _settle_tasks()
        assert job.task.cancelled() and registry.get(NS) is None
        # 本条流不再自动重启：同 owner 再启动返回 None。
        assert registry.suppressed_this_turn(NS, OWNER)
        assert registry.restart_blocked(NS, OWNER, message_count=1_000)
        assert registry.start(NS, job.snapshot, _result, owner=OWNER) is None
        # 轮末补发 compact_discarded(cancelled)，并清掉抑制标记。
        frames = turn_end_frames(NS, OWNER, registry)
        assert len(frames) == 1 and "cancelled" in frames[0]
        assert not registry.suppressed_this_turn(NS, OWNER)
        assert bg.snapshot(NS, 0)["running"] == []

    asyncio.run(_scenario())


def test_cancel_handed_off_running_job_withdraws_the_registration() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        job = _start(registry, asyncio.Event(), _result())
        turn_end_frames(NS, OWNER, registry)
        assert [item["kind"] for item in bg.snapshot(NS, 0)["running"]] == [bg.KIND_COMPACTION]
        assert compact_handoff.cancel_compaction(NS, job.snapshot.compaction_id, registry)
        await _settle_tasks()
        assert job.task.cancelled()
        snap = bg.snapshot(NS, 0)
        assert snap["running"] == [] and snap["compactions"] == 0

    asyncio.run(_scenario())


def test_cancel_finished_unclaimed_result_withdraws_it() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        job = _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        assert bg.snapshot(NS, 0)["compactions"] == 1
        assert compact_handoff.cancel_compaction(NS, job.snapshot.compaction_id, registry)
        assert bg.claim_finished(NS, kind=bg.KIND_COMPACTION)[1] == []

    asyncio.run(_scenario())


def test_cancel_leaves_claimed_results_and_other_kinds_alone() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        job = _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        # 前端正在写入（租约内）：不撤回，结算照常生效。
        assert not compact_handoff.cancel_compaction(NS, job.snapshot.compaction_id, registry)
        assert bg.settle_claim(NS, claim_id, delivered=True) == 1
        # 子代理登记不能借取消压缩的路由撤回。
        bg.register(bg.BackgroundJob(parent_thread_id=NS, worker_id="w-1", name="n", title="", stream_id=""))
        bg.finish(NS, "w-1", bg.STATUS_DONE, "answer")
        assert not compact_handoff.cancel_compaction(NS, "w-1", registry)
        assert not compact_handoff.cancel_compaction(NS, "missing", registry)
        assert len(bg.claim_finished(NS)[1]) == 1

    asyncio.run(_scenario())


def test_cancel_route_reports_whether_anything_was_cancelled(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.agent import worker_routes

    monkeypatch.setattr(worker_routes, "require_host_internal", lambda _request: None)

    async def _scenario() -> None:
        job = _start(background_compact_registry, asyncio.Event(), _result())
        req = worker_routes.WorkersCancelCompactionRequest(thread_id=NS, compaction_id=job.snapshot.compaction_id)
        assert (await worker_routes.cancel_compaction_worker(req, None))["data"] == {"cancelled": True}
        assert (await worker_routes.cancel_compaction_worker(req, None))["data"] == {"cancelled": False}
        background_compact_registry.end_turn(NS, OWNER)
        await background_compact_registry.aclose()

    asyncio.run(_scenario())
