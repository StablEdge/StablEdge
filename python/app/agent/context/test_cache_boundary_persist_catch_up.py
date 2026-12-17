"""Host 落后于已发给 DAB 的 epoch 时的追赶提交（``catch_up``）。

回退现场：提交降级让 Host 停在 79，DAB 已经登记了 80 / 81；新一轮 epoch 由账本兜到 81，
按 expected=81 提交被 Host 409。此时必须让 Host 按 max(已存, 新值) 前移到 81（或本轮的 82），
否则下一轮只读 Host 又从 79 开始。Host 已经超过本轮（别的窗口推进过）时不追赶、不改 Host，本轮降级继续。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from app.agent.context import cache_boundary_persist
from app.agent.context.cache_boundary import CacheDecision, build_cache_snapshot, cache_boundary_coordinator
from app.agent.context.cache_boundary_persist import forget_unpersisted, persist_main_cache_decision
from app.agent.context.cache_epoch_ledger import note_epoch
from app.primitives.messages import HumanMessage

_THREAD = "thread-catch-up"
_ROUTE = "http://host/secure/cache-boundary/commit"
_HOST_STALE = 79
_SENT = 81


def _conflict() -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    return httpx.HTTPStatusError("409", request=request, response=httpx.Response(409, request=request))


def _decision(previous_epoch: int, final_epoch: int) -> CacheDecision:
    snapshot = build_cache_snapshot(
        system_content="system", tools=[], messages=[HumanMessage(content="hi")], model_key="model"
    )
    base = cache_boundary_coordinator.decide(
        namespace=_THREAD, current_epoch=previous_epoch, previous_snapshot=None, current_snapshot=snapshot
    )
    return CacheDecision(
        namespace=base.namespace,
        previous_epoch=previous_epoch,
        final_epoch=final_epoch,
        boundary_changed=final_epoch != previous_epoch,
        epoch_incremented=final_epoch != previous_epoch,
        boundary_reasons=(),
        cache_snapshot=snapshot,
        context_meta=base.context_meta,
    )


class _MonotonicHost:
    """按 Rust Host 的规则模拟：普通提交做严格 CAS，``catch_up`` 提交按 max(已存, 新值) 前移、不回退。"""

    def __init__(self, epoch: int) -> None:
        self.epoch = epoch
        self.commits: list[tuple[int, int, bool]] = []
        self.commit_errors: list[BaseException] = []
        self.reads = 0

    def __call__(self, _base_url: str) -> _MonotonicHost:
        return self

    async def commit_cache_boundary(
        self, *, thread_id: str, expected_epoch: int, final_epoch: int, snapshot: dict[str, Any], catch_up: bool = False
    ) -> dict[str, Any]:
        assert thread_id == _THREAD and isinstance(snapshot, dict)
        self.commits.append((expected_epoch, final_epoch, catch_up))
        if self.commit_errors:
            raise self.commit_errors.pop(0)
        if catch_up:
            if self.epoch > final_epoch:
                raise _conflict()
        elif self.epoch != expected_epoch:
            raise _conflict()
        self.epoch = final_epoch
        return {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        self.reads += 1
        return {"cache_epoch": self.epoch}


class _CapabilityOn:
    @staticmethod
    def get() -> bool:
        return True


@pytest.fixture(autouse=True)
def _capability(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(cache_boundary_persist, "current_cache_metadata_capability", _CapabilityOn())
    forget_unpersisted(_THREAD)
    yield
    forget_unpersisted(_THREAD)


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch) -> _MonotonicHost:
    fake = _MonotonicHost(epoch=_HOST_STALE)
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


@pytest.mark.asyncio
async def test_lagging_host_catches_up_to_the_epoch_already_sent(host: _MonotonicHost) -> None:
    note_epoch(_THREAD, _SENT)
    assert await persist_main_cache_decision(_decision(_SENT, _SENT), thread_id=_THREAD) is True
    assert host.commits == [(_SENT, _SENT, False), (_SENT, _SENT, True)]
    assert host.epoch == _SENT and host.reads == 1


@pytest.mark.asyncio
async def test_lagging_host_catches_up_across_a_boundary_change(host: _MonotonicHost) -> None:
    # 旧实现只允许一格落差（已删的 MAX_CATCH_UP_EPOCH_GAP），这里 79 → 82 整轮失败、Host 停在旧值。
    note_epoch(_THREAD, _SENT)
    assert await persist_main_cache_decision(_decision(_SENT, _SENT + 1), thread_id=_THREAD) is True
    assert host.commits[-1] == (_SENT, _SENT + 1, True)
    assert host.epoch == _SENT + 1


@pytest.mark.asyncio
async def test_host_ahead_of_this_turn_degrades_without_catch_up(host: _MonotonicHost) -> None:
    host.epoch = _SENT + 3  # 另一个窗口推进过
    note_epoch(_THREAD, _SENT)
    assert await persist_main_cache_decision(_decision(_SENT, _SENT), thread_id=_THREAD) is False
    assert host.epoch == _SENT + 3
    assert [catch_up for *_rest, catch_up in host.commits] == [False]


@pytest.mark.asyncio
async def test_epoch_never_sent_before_is_not_caught_up(host: _MonotonicHost) -> None:
    # 账本没有证据证明 expected 已发给过 DAB：不读 Host、不追赶，本轮降级继续。
    assert await persist_main_cache_decision(_decision(_SENT, _SENT), thread_id=_THREAD) is False
    assert host.reads == 0 and host.epoch == _HOST_STALE
    assert [catch_up for *_rest, catch_up in host.commits] == [False]


@pytest.mark.asyncio
async def test_catch_up_commit_that_times_out_degrades(host: _MonotonicHost) -> None:
    note_epoch(_THREAD, _SENT)
    host.commit_errors = [_conflict(), httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))]
    assert await persist_main_cache_decision(_decision(_SENT, _SENT), thread_id=_THREAD) is False
    lineage = cache_boundary_persist.unpersisted_lineage(_THREAD)
    assert lineage is not None and lineage.final_epoch == _SENT


@pytest.mark.asyncio
async def test_rebase_commit_jumps_straight_to_next_free_epoch(host: _MonotonicHost) -> None:
    # 409 rebase：本地 79、DAB 给 next_free_epoch=82，一次前进三格，catch_up 直接带上。
    assert await persist_main_cache_decision(_decision(_HOST_STALE, 82), thread_id=_THREAD, catch_up=True) is True
    assert host.commits == [(_HOST_STALE, 82, True)]
    assert host.epoch == 82


@pytest.mark.asyncio
async def test_normal_commit_body_has_no_catch_up_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[dict[str, Any]] = []

    class _Recorder:
        def __init__(self, _base_url: str) -> None:
            pass

        async def commit_cache_boundary(self, **kwargs: Any) -> dict[str, Any]:
            seen.append(kwargs)
            return {"persisted": True, "cache_epoch": kwargs["final_epoch"]}

    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", _Recorder)
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is True
    assert "catch_up" not in seen[0]
