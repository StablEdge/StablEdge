"""cache epoch CAS 409 的 11-19 现场复现：Host 堵到提交与读都超时（expected 802、stored 800）。

现场（internal，thread-1794392347082）：Host 停在 800。801、802 两次提交都 ReadTimeout 降级，请求照发；
同轮下一次提交按 802 撞 Host 严格 CAS（409），补救去读 Host 又 504，旧实现读不到就原样抛 409，整轮中断。
现在读不到时凭降级记录直接带 ``catch_up`` 重提；重提也超时就降级继续；Host 其实超前时不改 Host、降级继续。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from app.agent.context import cache_boundary_persist
from app.agent.context.cache_boundary import CacheDecision, build_cache_snapshot, cache_boundary_coordinator
from app.agent.context.cache_boundary_persist import (
    UnpersistedLineage,
    forget_unpersisted,
    persist_main_cache_decision,
    unpersisted_lineage,
)
from app.agent.context.cache_epoch_ledger import note_epoch, reset_epoch_ledger
from app.primitives.messages import HumanMessage

_THREAD = "thread-read-down"
_ROUTE = "http://host/secure/cache-boundary/commit"
_HOST = 800
_E1 = _HOST + 1
_E2 = _HOST + 2
#: 现场之外另一个写者把 Host 推到的位置（Host 超前）。
_HOST_AHEAD = _HOST + 5
_READ = ("read",)


def _commit(expected: int, final: int, catch_up: bool = False) -> tuple[str, int, int, bool]:
    return ("commit", expected, final, catch_up)


def _conflict() -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    return httpx.HTTPStatusError("409", request=request, response=httpx.Response(409, request=request))


def _timeout() -> httpx.ReadTimeout:
    return httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))


def _gateway_timeout() -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://host/secure/cache-boundary/read")
    return httpx.HTTPStatusError("504", request=request, response=httpx.Response(504, request=request))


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


class _CongestedHost:
    """按 Rust ``cas_outcome`` 建模；``read_down`` 时读路由一律 504（Host 读超时），``commit_errors`` 依次替代提交结果。"""

    def __init__(self, epoch: int) -> None:
        self.epoch = epoch
        self.read_down = True
        self.calls: list[tuple[Any, ...]] = []
        self.commit_errors: list[BaseException] = []
        self.history: list[int] = [epoch]

    def __call__(self, _base_url: str) -> _CongestedHost:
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
                raise _conflict()  # cache epoch catch-up would move backwards
        else:
            assert final_epoch - expected_epoch in (0, 1)
            if self.epoch != expected_epoch:
                raise _conflict()  # cache epoch CAS failed: expected {expected}, stored {stored}
        self.epoch = final_epoch
        self.history.append(final_epoch)
        return {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        self.calls.append(_READ)
        if self.read_down:
            raise _gateway_timeout()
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
def host(monkeypatch: pytest.MonkeyPatch) -> _CongestedHost:
    fake = _CongestedHost(epoch=_HOST)
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


async def _two_degraded_commits(host: _CongestedHost) -> None:
    """现场前两步：800→801、801→802 都提交超时降级；请求照发，账本记下（同 ``agent_node_invoke._note_sent``）。"""
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(_HOST, _E1), thread_id=_THREAD) is False
    note_epoch(_THREAD, _E1)
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(_E1, _E2), thread_id=_THREAD) is False
    note_epoch(_THREAD, _E2)
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_HOST, final_epoch=_E2)
    assert host.epoch == _HOST
    host.calls.clear()


@pytest.mark.asyncio
async def test_conflict_with_host_read_down_catches_up_instead_of_failing_the_turn(host: _CongestedHost) -> None:
    await _two_degraded_commits(host)
    assert await persist_main_cache_decision(_decision(_E2, _E2), thread_id=_THREAD) is True
    # 先读 Host（504）→ 按 802 严格提交撞 409 → 再读（504）→ 不等确认，从 800 带 catch_up 提交 802。
    assert host.calls == [_READ, _commit(_E2, _E2), _READ, _commit(_HOST, _E2, True)]
    assert host.epoch == _E2 and unpersisted_lineage(_THREAD) is None
    assert host.history == sorted(host.history)


@pytest.mark.asyncio
async def test_catch_up_that_also_times_out_degrades_and_recovers_next_time(host: _CongestedHost) -> None:
    await _two_degraded_commits(host)
    host.commit_errors = [_conflict(), _timeout()]
    assert await persist_main_cache_decision(_decision(_E2, _E2), thread_id=_THREAD) is False
    assert host.calls == [_READ, _commit(_E2, _E2), _READ, _commit(_HOST, _E2, True)]
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_HOST, final_epoch=_E2)
    assert host.epoch == _HOST
    # Host 缓过来以后，同轮下一次提交从 800 一次追到 803，epoch 只增不减。
    host.read_down = False
    host.calls.clear()
    assert await persist_main_cache_decision(_decision(_E2, _E2 + 1), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_HOST, _E2 + 1, True)]
    assert host.epoch == _E2 + 1 and host.history == sorted(host.history)


@pytest.mark.asyncio
async def test_host_ahead_with_read_down_degrades_without_moving_host_back(host: _CongestedHost) -> None:
    await _two_degraded_commits(host)
    host.epoch = _HOST_AHEAD  # 另一个写者已把 Host 推过本轮
    assert await persist_main_cache_decision(_decision(_E2, _E2), thread_id=_THREAD) is False
    # 读不到 Host 时仍试一次 catch_up，Host 按「不回退」规则拒绝；本轮降级继续，不留降级记录。
    assert host.calls == [_READ, _commit(_E2, _E2), _READ, _commit(_HOST, _E2, True)]
    assert host.epoch == _HOST_AHEAD
    assert unpersisted_lineage(_THREAD) is None
