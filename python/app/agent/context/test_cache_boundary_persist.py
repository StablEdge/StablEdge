from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from app.agent.context import cache_boundary_lineage, cache_boundary_persist
from app.agent.context.cache_boundary import (
    CacheDecision,
    build_cache_snapshot,
    cache_boundary_coordinator,
)
from app.agent.context.cache_boundary_persist import (
    CacheBoundaryPersistError,
    forget_unpersisted,
    persist_main_cache_decision,
    unpersisted_lineage,
)
from app.primitives.messages import HumanMessage

_THREAD = "thread-persist"
_ROUTE = "http://host/secure/cache-boundary/commit"
_SECRET_TOKEN = "gateway-token-should-not-leak"


def _status_error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    response = httpx.Response(status, request=request, text=f'{{"error":"{_SECRET_TOKEN}"}}')
    return httpx.HTTPStatusError(f"{status}: {_SECRET_TOKEN}", request=request, response=response)


def _decision(previous_epoch: int, final_epoch: int) -> CacheDecision:
    snapshot = build_cache_snapshot(
        system_content="system",
        tools=[],
        messages=[HumanMessage(content="hi")],
        model_key="model",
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


class _Host:
    """按 CAS 语义模拟 Host；`commit_errors` 依次替代提交的结果，`apply_on_error` 表示出错的那次仍然落库。

    ``catch_up`` 提交按 Rust 的规则取 max 前移、不回退；带了它的提交记在 ``monotonic_commits``。
    """

    def __init__(self, epoch: int) -> None:
        self.epoch = epoch
        self.commit_errors: list[BaseException] = []
        self.apply_on_error = False
        self.read_error: BaseException | None = None
        self.commits: list[tuple[int, int]] = []
        self.monotonic_commits: list[tuple[int, int]] = []
        self.reads = 0

    def __call__(self, _base_url: str) -> _Host:
        return self

    async def commit_cache_boundary(
        self, *, thread_id: str, expected_epoch: int, final_epoch: int, snapshot, catch_up: bool = False
    ):
        assert thread_id == _THREAD and isinstance(snapshot, dict)
        self.commits.append((expected_epoch, final_epoch))
        if catch_up:
            self.monotonic_commits.append((expected_epoch, final_epoch))
        if self.commit_errors:
            error = self.commit_errors.pop(0)
            if self.apply_on_error:
                self.epoch = final_epoch
            raise error
        if catch_up:
            if self.epoch > final_epoch:
                raise _status_error(409)
        elif expected_epoch != self.epoch and not (final_epoch == self.epoch != expected_epoch):
            raise _status_error(409)
        self.epoch = final_epoch
        return {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        self.reads += 1
        if self.read_error is not None:
            raise self.read_error
        return {"cache_epoch": self.epoch}


class _CapabilityOn:
    @staticmethod
    def get() -> bool:
        return True


@pytest.fixture(autouse=True)
def _capability(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    # 用替身而不是 ContextVar.set：同步 fixture 与异步用例不一定共用同一个上下文。
    monkeypatch.setattr(cache_boundary_persist, "current_cache_metadata_capability", _CapabilityOn())
    forget_unpersisted(_THREAD)
    yield
    forget_unpersisted(_THREAD)


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch) -> _Host:
    fake = _Host(epoch=3)
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


def _timeout() -> httpx.ReadTimeout:
    return httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))


@pytest.mark.asyncio
async def test_success_persists_and_clears_lineage(host: _Host) -> None:
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is True
    assert host.epoch == 4
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [_timeout(), httpx.ConnectError("refused"), _status_error(500)])
async def test_unavailable_host_degrades_without_failing_the_turn(
    host: _Host, error: BaseException, caplog: pytest.LogCaptureFixture
) -> None:
    host.commit_errors = [error]
    with caplog.at_level(logging.WARNING):
        persisted = await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD)
    assert persisted is False
    assert unpersisted_lineage(_THREAD) == cache_boundary_persist.UnpersistedLineage(host_epoch=3, final_epoch=4)
    [record] = [r for r in caplog.records if r.levelno == logging.WARNING]
    message = record.getMessage()
    assert _THREAD in message and type(error).__name__ in message
    assert _SECRET_TOKEN not in caplog.text and "sha256:" not in caplog.text
    assert record.exc_info is None


@pytest.mark.asyncio
async def test_plain_conflict_without_lineage_degrades_without_touching_host(host: _Host) -> None:
    # 没有证据证明 Host 落后：不读 Host、不追赶，本轮按未持久化继续（不再让整轮失败）。
    assert await persist_main_cache_decision(_decision(2, 5), thread_id=_THREAD) is False
    assert host.reads == 0 and host.epoch == 3
    assert host.monotonic_commits == []
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_validation_error_is_not_degraded(host: _Host) -> None:
    host.commit_errors = [_status_error(400)]
    with pytest.raises(CacheBoundaryPersistError) as raised:
        await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD)
    assert raised.value.status_code == 400 and isinstance(raised.value.__cause__, httpx.HTTPStatusError)
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_timeout_then_catch_up_commits_from_the_host_epoch(host: _Host) -> None:
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is False
    assert await persist_main_cache_decision(_decision(4, 4), thread_id=_THREAD) is True
    # 降级后同轮下一次先读 Host，确认还在 3 就直接从 3 严格 CAS 提交，不再先按 4 撞 409。
    assert host.commits == [(3, 4), (3, 4)]
    assert host.monotonic_commits == []
    assert host.epoch == 4 and host.reads == 1
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_host_that_actually_persisted_needs_no_catch_up(host: _Host) -> None:
    host.commit_errors = [_timeout()]
    host.apply_on_error = True
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is False
    assert host.epoch == 4
    assert await persist_main_cache_decision(_decision(4, 4), thread_id=_THREAD) is True
    # 降级后先读一次 Host：已不在 3（那次其实落了库），按 previous 普通提交。
    assert host.commits == [(3, 4), (4, 4)]
    assert host.reads == 1
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_catch_up_refuses_when_host_moved_elsewhere(host: _Host) -> None:
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is False
    host.epoch = 6  # 另一个窗口推进过
    assert await persist_main_cache_decision(_decision(4, 4), thread_id=_THREAD) is False
    assert host.commits == [(3, 4), (4, 4)]
    assert host.epoch == 6
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_catch_up_without_confirmation_when_read_fails(host: _Host) -> None:
    # 11-19 现场：降级后 Host 堵到读也超时。旧实现读不到就抛 409，现在凭降级记录直接带 catch_up 从 3 重提。
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is False
    host.read_error = _timeout()
    assert await persist_main_cache_decision(_decision(4, 4), thread_id=_THREAD) is True
    assert host.commits == [(3, 4), (4, 4), (3, 4)] and host.monotonic_commits == [(3, 4)]
    assert host.epoch == 4
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_second_conflict_during_catch_up_degrades(host: _Host) -> None:
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is False
    host.commit_errors = [_status_error(409), _status_error(409)]
    # 读到 Host 仍在 3、直接从 3 提交却被 409（读后被别的写者抢先）：不再重试，本轮降级继续。
    assert await persist_main_cache_decision(_decision(4, 4), thread_id=_THREAD) is False
    assert host.commits == [(3, 4), (3, 4)]
    assert unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
async def test_catch_up_gap_larger_than_one_epoch_is_caught_up(host: _Host) -> None:
    # 旧实现只允许一格落差，3 → 5 不读 Host 直接 409；现在读到 Host 仍在 3 就带 catch_up 前移。
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(3, 4), thread_id=_THREAD) is False
    assert await persist_main_cache_decision(_decision(4, 5), thread_id=_THREAD) is True
    assert host.commits == [(3, 4), (3, 5)] and host.monotonic_commits == [(3, 5)]
    assert host.epoch == 5 and host.reads == 1


@pytest.mark.asyncio
async def test_lineage_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cache_boundary_lineage, "UNPERSISTED_LINEAGE_MAX_THREADS", 2)
    for index in range(3):
        cache_boundary_lineage.remember_unpersisted(f"t{index}", _decision(1, 2), None)
    assert unpersisted_lineage("t0") is None
    assert unpersisted_lineage("t2") is not None
    for index in range(3):
        forget_unpersisted(f"t{index}")
