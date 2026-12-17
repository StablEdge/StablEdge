"""后台压缩去向统计：换入 / 轮后送达 / 白做（含原因）都记进 llm_usage.db 的 compaction_outcome 表。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.agent.context import background_compact as bc
from app.agent.context import compact_audit as audit
from app.agent.context.db_writer import run_read
from app.api.agent import compact_handoff
from app.api.agent.compact_stream import turn_end_frames
from app.api.agent.test_compact_handoff import NS, OWNER, _result, _settle_tasks, _start
from app.config import config
from app.tools import delegate_background as bg


@pytest.fixture(autouse=True)
def _isolated_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(config, "user_root", str(tmp_path))
    monkeypatch.setattr(bc, "post_compact_attachments", lambda _state, _registry: [])
    bg.reset_for_tests()
    yield
    bg.reset_for_tests()


async def _outcomes(thread_id: str | None = NS) -> dict:
    # 读排在同一写队列之后：前面的后台写入都已落库。
    return await run_read(lambda: audit.query_compaction_outcomes(thread_id))


def test_record_and_query_counts_by_outcome_reason_and_thread() -> None:
    audit.record_outcome(NS, "c1", audit.OUTCOME_APPLIED, tokens_before=900)
    audit.record_outcome(NS, "c2", audit.OUTCOME_WASTED, reason="cancelled")
    audit.record_outcome(NS, "c3", audit.OUTCOME_WASTED, reason="cancelled")
    audit.record_outcome("other", "c4", audit.OUTCOME_DELIVERED)
    assert audit.query_compaction_outcomes(NS) == {
        "applied": 1,
        "delivered": 0,
        "wasted": 2,
        "wasted_by_reason": {"cancelled": 2},
    }
    total = audit.query_compaction_outcomes()
    assert (total["applied"], total["delivered"], total["wasted"]) == (1, 1, 2)


def test_query_without_db_returns_zero_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(config, "user_root", "")
    monkeypatch.setattr(config, "cache_dir", "")
    audit.record_outcome(NS, "c1", audit.OUTCOME_APPLIED)
    assert audit.query_compaction_outcomes(NS) == {"applied": 0, "delivered": 0, "wasted": 0, "wasted_by_reason": {}}


def test_registry_records_applied_on_splice_and_wasted_on_discard() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        job = _start(registry, gate, _result())
        await _settle_tasks()
        assert registry.take_ready(NS) is job
        registry.mark_spliced(job)
        registry.end_turn(NS, OWNER)
        # 第二个任务：轮末锚点未确认 → turn_ended 白做。
        _start(registry, asyncio.Event(), _result(), confirm=False)
        turn_end_frames(NS, OWNER, registry)
        await _settle_tasks()
        counts = await _outcomes()
        assert counts["applied"] == 1
        assert counts["wasted_by_reason"] == {"turn_ended": 1}

    asyncio.run(_scenario())


def test_post_turn_delivery_rejection_failure_and_cancel_are_recorded() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        # 送达：结算 delivered；释放重送（delivered=false）不记。
        _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        assert compact_handoff.settle_compaction_aware(NS, claim_id, delivered=False, discard=False) == 1
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        assert compact_handoff.settle_compaction_aware(NS, claim_id, delivered=True, discard=False) == 1
        # 拒收：前端校验不过。
        _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        compact_handoff.settle_compaction_aware(NS, claim_id, delivered=False, discard=True)
        # 轮后失败。
        failing = asyncio.Event()
        _start(registry, failing, RuntimeError("boom"))
        turn_end_frames(NS, OWNER, registry)
        failing.set()
        await _settle_tasks()
        # 做完待认领时被用户取消。
        job = _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        assert compact_handoff.cancel_compaction(NS, job.snapshot.compaction_id, registry)
        counts = await _outcomes()
        assert counts["delivered"] == 1
        assert counts["wasted_by_reason"] == {"rejected": 1, "failed": 1, "cancelled": 1}

    asyncio.run(_scenario())


def test_compaction_outcomes_route(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.agent import thread_routes

    audit.record_outcome(NS, "c1", audit.OUTCOME_WASTED, reason="prefix_changed")

    async def _scenario() -> None:
        body = await thread_routes.get_compaction_outcomes(NS)
        assert body["success"] and body["data"]["wasted_by_reason"] == {"prefix_changed": 1}

    asyncio.run(_scenario())
