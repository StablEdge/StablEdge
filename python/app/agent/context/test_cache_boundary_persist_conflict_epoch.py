"""Host 提交 409 时在错误体里带回已存 epoch（``stored_epoch``）：sidecar 直接用它决定追不追赶，不再排队读 Host。

现场（11-19，expected 802、stored 800）里读路由也堵到超时；有了 ``stored_epoch``，409 之后不用再读一次。
旧 Host 不带这个字段时仍回到读 Host（见 ``test_cache_boundary_persist_read_down``）。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from app.agent.context import cache_boundary_host_epoch, cache_boundary_persist
from app.agent.context.cache_boundary import CacheDecision, build_cache_snapshot, cache_boundary_coordinator
from app.agent.context.cache_boundary_constants import HOST_CONFLICT_STORED_EPOCH_FIELD, HOST_ERROR_FIELD
from app.agent.context.cache_boundary_persist import (
    UnpersistedLineage,
    forget_unpersisted,
    persist_main_cache_decision,
    unpersisted_lineage,
)
from app.agent.context.cache_epoch_ledger import note_epoch, reset_epoch_ledger
from app.primitives.messages import HumanMessage

_THREAD = "thread-conflict-epoch"
_ROUTE = "http://host/secure/cache-boundary/commit"
_HOST = 800
_E1 = _HOST + 1
_E2 = _HOST + 2
#: 另一个写者把 Host 推到的位置（Host 超前）。
_HOST_AHEAD = _HOST + 5
_READ = ("read",)


def _commit(expected: int, final: int, catch_up: bool = False) -> tuple[str, int, int, bool]:
    return ("commit", expected, final, catch_up)


def _conflict(error: Any) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    response = httpx.Response(409, json={"success": False, HOST_ERROR_FIELD: error}, request=request)
    return httpx.HTTPStatusError("409", request=request, response=response)


def _cas_conflict(stored: int) -> httpx.HTTPStatusError:
    message = f"Conflict: cache epoch CAS failed: stored {stored}"
    return _conflict({"type": "Conflict", "message": message, HOST_CONFLICT_STORED_EPOCH_FIELD: stored})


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


class _ReportingHost:
    """按 Rust ``cas_outcome`` 建模，409 带 ``stored_epoch``；读路由一律超时，读了就说明没用上 409 里的值。"""

    def __init__(self, epoch: int) -> None:
        self.epoch = epoch
        self.calls: list[tuple[Any, ...]] = []
        self.commit_errors: list[BaseException] = []

    def __call__(self, _base_url: str) -> _ReportingHost:
        return self

    async def commit_cache_boundary(
        self, *, thread_id: str, expected_epoch: int, final_epoch: int, snapshot: dict[str, Any], catch_up: bool = False
    ) -> dict[str, Any]:
        assert thread_id == _THREAD and isinstance(snapshot, dict)
        self.calls.append(_commit(expected_epoch, final_epoch, catch_up))
        if self.commit_errors:
            raise self.commit_errors.pop(0)
        stale = self.epoch > final_epoch if catch_up else self.epoch != expected_epoch
        if stale:
            raise _cas_conflict(self.epoch)
        self.epoch = final_epoch
        return {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        self.calls.append(_READ)
        raise httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))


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
def host(monkeypatch: pytest.MonkeyPatch) -> _ReportingHost:
    fake = _ReportingHost(epoch=_HOST)
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


async def _two_degraded_commits(host: _ReportingHost) -> None:
    """800→801、801→802 都提交超时降级；请求照发，账本记下。"""
    for previous, final in ((_HOST, _E1), (_E1, _E2)):
        host.commit_errors = [httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))]
        assert await persist_main_cache_decision(_decision(previous, final), thread_id=_THREAD) is False
        note_epoch(_THREAD, final)
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_HOST, final_epoch=_E2)
    host.calls.clear()


@pytest.mark.asyncio
async def test_conflict_stored_epoch_drives_catch_up_without_reading_host(host: _ReportingHost) -> None:
    await _two_degraded_commits(host)
    assert await persist_main_cache_decision(_decision(_E2, _E2), thread_id=_THREAD) is True
    # 提交前那次读（_resume_epoch）超时 → 按 802 撞 409（带 800）→ 不再读，直接从 800 追到 802。
    assert host.calls == [_READ, _commit(_E2, _E2), _commit(_HOST, _E2, True)]
    assert host.epoch == _E2 and unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_ledger_catch_up_uses_conflict_epoch(host: _ReportingHost) -> None:
    note_epoch(_THREAD, _E1)  # 801 已发给 DAB，Host 没记上
    assert await persist_main_cache_decision(_decision(_E1, _E2), thread_id=_THREAD) is True
    assert host.calls == [_commit(_E1, _E2), _commit(_E1, _E2, True)]
    assert host.epoch == _E2


@pytest.mark.asyncio
async def test_host_ahead_in_conflict_body_gives_up_without_touching_host(host: _ReportingHost) -> None:
    await _two_degraded_commits(host)
    host.epoch = _HOST_AHEAD
    assert await persist_main_cache_decision(_decision(_E2, _E2), thread_id=_THREAD) is False
    # 409 已说明 Host 超前：不读、不试 catch_up，本轮降级继续，不留降级记录。
    assert host.calls == [_READ, _commit(_E2, _E2)]
    assert host.epoch == _HOST_AHEAD and unpersisted_lineage(_THREAD) is None


@pytest.mark.parametrize(
    "error",
    [
        {"type": "Conflict", "message": "old host"},
        {"type": "Conflict", HOST_CONFLICT_STORED_EPOCH_FIELD: True},
        {"type": "Conflict", HOST_CONFLICT_STORED_EPOCH_FIELD: "800"},
        {"type": "Conflict", HOST_CONFLICT_STORED_EPOCH_FIELD: 0},
        "Conflict",
    ],
)
def test_unusable_conflict_bodies_fall_back_to_reading_host(error: Any) -> None:
    assert cache_boundary_host_epoch.conflict_stored_epoch(_conflict(error)) is None


def test_non_json_conflict_body_falls_back_to_reading_host() -> None:
    request = httpx.Request("POST", _ROUTE)
    conflict = httpx.HTTPStatusError("409", request=request, response=httpx.Response(409, request=request))
    assert cache_boundary_host_epoch.conflict_stored_epoch(conflict) is None
