"""降级后同一轮里的追赶提交（P1：cache epoch CAS 409 让整轮中断）。

现场：Host 提交超过 15s，sidecar 降级，Host 停在 N（lineage host=N、final=N+1）。同一轮的下一次节点调用
碰上结构边界，决策为 previous=N+1、final=N+2，落差 2。旧实现只容许一格落差，不读 Host 就抛 409。
现在先读 Host，确认还停在 N 就直接从 N 提交：落差 ≤ 严格 CAS 步长时走严格 CAS（提交体与旧版一致），
超过时带 ``catch_up``，由 Host 按 max 前移。读不到 Host 时凭降级记录直接带 ``catch_up`` 重提；
Host 超前或被别的写者改过时不追赶、不改 Host，本轮降级继续。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from app.agent.context import cache_boundary_persist
from app.agent.context.cache_boundary import CacheDecision, build_cache_snapshot, cache_boundary_coordinator
from app.agent.context.cache_boundary_constants import HOST_STRICT_CAS_MAX_STEP
from app.agent.context.cache_boundary_persist import (
    UnpersistedLineage,
    forget_unpersisted,
    persist_main_cache_decision,
    unpersisted_lineage,
)
from app.agent.context.cache_epoch_ledger import note_epoch, reset_epoch_ledger
from app.primitives.messages import HumanMessage

_THREAD = "thread-degrade-catch-up"
_ROUTE = "http://host/secure/cache-boundary/commit"
_HOST = 27
_FINAL1 = _HOST + 1
_READ = ("read",)


def _commit(expected: int, final: int, catch_up: bool = False) -> tuple[str, int, int, bool]:
    return ("commit", expected, final, catch_up)


def _conflict() -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    return httpx.HTTPStatusError("409", request=request, response=httpx.Response(409, request=request))


def _timeout() -> httpx.ReadTimeout:
    return httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))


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


class _RustHost:
    """按 Rust ``cas_outcome`` 模拟：严格提交做 CAS 且只许 +1，``catch_up`` 按 max 前移；记下全部调用序列。"""

    def __init__(self, epoch: int) -> None:
        self.epoch = epoch
        self.calls: list[tuple[Any, ...]] = []
        self.commit_errors: list[BaseException] = []
        self.read_errors: list[BaseException] = []
        self.history: list[int] = [epoch]

    def __call__(self, _base_url: str) -> _RustHost:
        return self

    async def commit_cache_boundary(
        self, *, thread_id: str, expected_epoch: int, final_epoch: int, snapshot: dict[str, Any], catch_up: bool = False
    ) -> dict[str, Any]:
        assert thread_id == _THREAD and isinstance(snapshot, dict)
        self.calls.append(_commit(expected_epoch, final_epoch, catch_up))
        if self.commit_errors:
            raise self.commit_errors.pop(0)
        if catch_up:
            assert final_epoch >= expected_epoch
            if self.epoch > final_epoch:
                raise _conflict()
        else:
            assert final_epoch - expected_epoch in range(HOST_STRICT_CAS_MAX_STEP + 1)
            if self.epoch != expected_epoch:
                raise _conflict()
        self.epoch = final_epoch
        self.history.append(final_epoch)
        return {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        self.calls.append(_READ)
        if self.read_errors:
            raise self.read_errors.pop(0)
        return {"cache_epoch": self.epoch}


class _CapabilityOn:
    @staticmethod
    def get() -> bool:
        return True


@pytest.fixture(autouse=True)
def _capability(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(cache_boundary_persist, "current_cache_metadata_capability", _CapabilityOn())
    forget_unpersisted(_THREAD)
    reset_epoch_ledger()
    yield
    forget_unpersisted(_THREAD)
    reset_epoch_ledger()


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch) -> _RustHost:
    fake = _RustHost(epoch=_HOST)
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


async def _degrade_first(host: _RustHost, *, ledger: bool = True) -> None:
    """第一次提交 ReadTimeout 降级：Host 停在 _HOST，请求照发（账本记下 _FINAL1，同 ``_note_sent``）。"""
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(_HOST, _FINAL1), thread_id=_THREAD) is False
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_HOST, final_epoch=_FINAL1)
    if ledger:
        note_epoch(_THREAD, _FINAL1)
    host.calls.clear()


def _assert_monotonic(host: _RustHost) -> None:
    assert host.history == sorted(host.history)


@pytest.mark.asyncio
@pytest.mark.parametrize("ledger", [True, False])
async def test_boundary_after_degrade_catches_up_gap_two(host: _RustHost, ledger: bool) -> None:
    # 本次 bug：previous=final1、final=final1+1，相对 Host 落差 2。不依赖账本也要追上。
    await _degrade_first(host, ledger=ledger)
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1 + 1), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_HOST, _FINAL1 + 1, True)]
    assert host.epoch == _FINAL1 + 1
    assert unpersisted_lineage(_THREAD) is None
    _assert_monotonic(host)


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [_FINAL1 + 2, _FINAL1 + 5])
async def test_gap_of_three_or_more_also_catches_up(host: _RustHost, final: int) -> None:
    await _degrade_first(host)
    assert await persist_main_cache_decision(_decision(_FINAL1, final), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_HOST, final, True)]
    assert host.epoch == final
    _assert_monotonic(host)


@pytest.mark.asyncio
async def test_two_commits_after_degrade_go_straight_from_the_host_epoch(host: _RustHost) -> None:
    # 降级后连续两次提交：第二次（再次降级的那次之后）先读 Host，直接从 stored 提交，序列里没有 409。
    await _degrade_first(host)
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1), thread_id=_THREAD) is False
    assert host.calls == [_READ, _commit(_HOST, _FINAL1)]
    host.calls.clear()
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1 + 1), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_HOST, _FINAL1 + 1, True)]
    assert host.epoch == _FINAL1 + 1
    _assert_monotonic(host)


@pytest.mark.asyncio
async def test_gap_one_after_degrade_commits_strictly_without_conflict(host: _RustHost) -> None:
    await _degrade_first(host)
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1), thread_id=_THREAD) is True
    # 落差 1 维持现状：从 Host 那一格严格 CAS 提交，提交体不带 catch_up；也不先撞 409。
    assert host.calls == [_READ, _commit(_HOST, _FINAL1, False)]
    assert host.epoch == _FINAL1


@pytest.mark.asyncio
async def test_gap_one_commit_body_has_no_catch_up_flag(monkeypatch: pytest.MonkeyPatch, host: _RustHost) -> None:
    await _degrade_first(host)
    seen: list[dict[str, Any]] = []
    commit = host.commit_cache_boundary

    async def _record(**kwargs: Any) -> dict[str, Any]:
        seen.append(kwargs)
        return await commit(**kwargs)

    monkeypatch.setattr(host, "commit_cache_boundary", _record)
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1), thread_id=_THREAD) is True
    assert len(seen) == 1 and "catch_up" not in seen[0]


@pytest.mark.asyncio
@pytest.mark.parametrize("ledger", [True, False])
async def test_read_failure_catches_up_without_confirmation(host: _RustHost, ledger: bool) -> None:
    # 两次读 Host 都超时：普通提交撞 409 后不再等确认，凭降级记录从 _HOST 带 catch_up 重提。
    await _degrade_first(host, ledger=ledger)
    host.read_errors = [_timeout(), _timeout()]
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1 + 1), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_FINAL1, _FINAL1 + 1), _READ, _commit(_HOST, _FINAL1 + 1, True)]
    assert host.epoch == _FINAL1 + 1 and unpersisted_lineage(_THREAD) is None
    _assert_monotonic(host)


@pytest.mark.asyncio
@pytest.mark.parametrize("ledger", [True, False])
async def test_host_ahead_or_rewritten_degrades_without_catch_up(host: _RustHost, ledger: bool) -> None:
    await _degrade_first(host, ledger=ledger)
    host.epoch = _FINAL1 + 3  # 另一个窗口推进过：stored ≠ lineage.host_epoch
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1 + 1), thread_id=_THREAD) is False
    assert unpersisted_lineage(_THREAD) is None
    assert _commit(_HOST, _FINAL1 + 1, True) not in host.calls
    assert host.epoch == _FINAL1 + 3


@pytest.mark.asyncio
async def test_catch_up_commit_that_times_out_degrades_and_keeps_host_epoch(host: _RustHost) -> None:
    await _degrade_first(host)
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1 + 1), thread_id=_THREAD) is False
    assert host.calls == [_READ, _commit(_HOST, _FINAL1 + 1, True)]
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_HOST, final_epoch=_FINAL1 + 1)
    # 再下一次仍从原来的 Host epoch 追赶，epoch 只增不减。
    host.calls.clear()
    assert await persist_main_cache_decision(_decision(_FINAL1 + 1, _FINAL1 + 2), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_HOST, _FINAL1 + 2, True)]
    _assert_monotonic(host)


@pytest.mark.asyncio
async def test_retry_after_conflict_that_times_out_keeps_host_epoch(host: _RustHost) -> None:
    # 提交前那次读失败 → 按 previous 提交撞 409 → 再读确认 Host 仍在原处 → 追赶重提超时：降级，host_epoch 不变。
    await _degrade_first(host)
    host.read_errors = [_timeout()]
    host.commit_errors = [_conflict(), _timeout()]
    assert await persist_main_cache_decision(_decision(_FINAL1, _FINAL1 + 1), thread_id=_THREAD) is False
    assert host.calls == [_READ, _commit(_FINAL1, _FINAL1 + 1), _READ, _commit(_HOST, _FINAL1 + 1, True)]
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_HOST, final_epoch=_FINAL1 + 1)
    assert host.epoch == _HOST
