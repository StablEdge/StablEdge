"""cache epoch CAS 409 真实样本（expected 173、stored 172）与后台压缩交错的回归用例。

样本出自 internal 版（当时没有账本追赶，Host 的 ``thread_update`` 也不是单调写）。internal 的 sidecar 日志里，
这次 409（13:34:48）之前是 13:34:02 同一 thread 的 ``Cache boundary commit degraded expected_epoch=172
final_epoch=173 error=ReadTimeout``：Host 停在 172，本轮下一次提交按 173 撞 CAS。这里按 domode 的实现断言：

- 压缩本身（splice / 轮后 complete）不调 cache boundary commit，只经普通决策 ``history_rewritten`` 前进一格，
  再由同一条 ``persist_main_cache_decision`` 提交；Host 的另一条写入是前端收到压缩帧后的 ``thread_update``
  回写（``streamCompact.ts`` ``handleCompact``），它只改 epoch、不改快照。
- 假 Host 按 Rust ``cas_outcome`` 建模（含同 epoch 幂等 / 快照不同即冲突），``writeback`` 模拟前端回写：
  domode 取 max(已存, 新值)（``thread_db/write.rs`` ``monotonic_cache_epoch``），internal 旧版直接覆盖。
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
from app.agent.context.cache_boundary_read import parse_host_cache_boundary
from app.agent.context.cache_epoch_ledger import known_epoch, note_epoch
from app.primitives.messages import AIMessage, HumanMessage

_THREAD = "thread-compaction-sample"
_ROUTE = "http://host/secure/cache-boundary/commit"
#: 真实样本：Host 已存 172，本轮 expected 173。
_STORED = 172
_EXPECTED = 173
_READ = ("read",)
_BEFORE_COMPACT = "history before compaction"
_AFTER_COMPACT = "summary after compaction"


def _commit(expected: int, final: int, catch_up: bool = False) -> tuple[str, int, int, bool]:
    return ("commit", expected, final, catch_up)


def _conflict() -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE)
    return httpx.HTTPStatusError("409", request=request, response=httpx.Response(409, request=request))


def _timeout() -> httpx.ReadTimeout:
    return httpx.ReadTimeout("timed out", request=httpx.Request("POST", _ROUTE))


def _decision(previous_epoch: int, final_epoch: int, history: str = _AFTER_COMPACT) -> CacheDecision:
    """压缩改写历史：前后快照的历史前缀指纹不同，结构指纹相同（system / 工具不变）。"""
    snapshot = build_cache_snapshot(
        system_content="system",
        tools=[],
        messages=[HumanMessage(content=history), AIMessage(content="ok")],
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


class _RustHost:
    """按 Rust ``cas_outcome`` 模拟 commit；``writeback`` 模拟前端压缩帧后的 ``thread_update``（只改 epoch）。"""

    def __init__(self, epoch: int, snapshot: dict[str, Any]) -> None:
        self.epoch = epoch
        self.snapshot = snapshot
        self.calls: list[tuple[Any, ...]] = []
        self.commit_errors: list[BaseException] = []
        #: 下一次 commit 进 Host 之前落地的前端回写（模拟回写与提交交错）。
        self.writeback_before_commit: int | None = None

    def __call__(self, _base_url: str) -> _RustHost:
        return self

    def writeback(self, epoch: int, *, monotonic: bool = True) -> None:
        self.epoch = max(self.epoch, epoch) if monotonic else epoch

    def _same_epoch(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        if snapshot != self.snapshot:
            raise _conflict()  # cache epoch already committed with a different snapshot
        return {"persisted": True, "cache_epoch": self.epoch}

    async def commit_cache_boundary(
        self, *, thread_id: str, expected_epoch: int, final_epoch: int, snapshot: dict[str, Any], catch_up: bool = False
    ) -> dict[str, Any]:
        assert thread_id == _THREAD
        self.calls.append(_commit(expected_epoch, final_epoch, catch_up))
        if self.writeback_before_commit is not None:
            self.writeback(self.writeback_before_commit)
            self.writeback_before_commit = None
        if self.commit_errors:
            raise self.commit_errors.pop(0)
        same_structure = snapshot["structure_fingerprint"] == self.snapshot["structure_fingerprint"]
        if catch_up:
            assert final_epoch >= expected_epoch
            if self.epoch > final_epoch:
                raise _conflict()
            if self.epoch == final_epoch:
                return self._same_epoch(snapshot)
        else:
            assert final_epoch - expected_epoch in (0, 1)
            if final_epoch != expected_epoch and self.epoch == final_epoch and same_structure:
                return self._same_epoch(snapshot)
            if self.epoch != expected_epoch:
                raise _conflict()  # cache epoch CAS failed: expected {expected}, stored {stored}
        self.epoch, self.snapshot = final_epoch, snapshot
        return {"persisted": True, "cache_epoch": final_epoch}

    async def read_cache_boundary(self, _thread_id: str) -> dict[str, Any]:
        self.calls.append(_READ)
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
def host(monkeypatch: pytest.MonkeyPatch) -> _RustHost:
    fake = _RustHost(_STORED, _decision(_STORED, _STORED, _BEFORE_COMPACT).cache_snapshot.to_dict())
    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", fake)
    return fake


async def _degraded_splice_commit(host: _RustHost) -> None:
    """压缩改写历史的那次节点（换入 / 轮后摘要落盘后的前缀漂移）让 172 → 173，提交超时降级；请求照发（``_note_sent`` 记下 173）。"""
    host.commit_errors = [_timeout()]
    assert await persist_main_cache_decision(_decision(_STORED, _EXPECTED), thread_id=_THREAD) is False
    assert unpersisted_lineage(_THREAD) == UnpersistedLineage(host_epoch=_STORED, final_epoch=_EXPECTED)
    note_epoch(_THREAD, _EXPECTED)
    host.calls.clear()


# ---- (a) 真实样本：previous=173、stored=172 -------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [_EXPECTED, _EXPECTED + 1])
async def test_sample_with_ledger_catches_up_from_expected(host: _RustHost, final: int) -> None:
    # 账本里有 173（sent_before >= 173）：撞一次 409 → 读 Host 确认落后 → 带 catch_up 从 173 提交，Host 按 max 前移。
    note_epoch(_THREAD, _EXPECTED)
    assert await persist_main_cache_decision(_decision(_EXPECTED, final), thread_id=_THREAD) is True
    assert host.calls == [_commit(_EXPECTED, final), _READ, _commit(_EXPECTED, final, True)]
    assert host.epoch == final


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [_EXPECTED, _EXPECTED + 1])
@pytest.mark.parametrize("sent", [0, _STORED])
async def test_sample_without_ledger_or_lineage_is_not_caught_up(host: _RustHost, final: int, sent: int) -> None:
    """账本里没有 173、也没有降级记录：不读 Host、不追赶（与 ``test_epoch_never_sent_before_is_not_caught_up`` 同一条规则），
    本轮降级继续。

    理由：没有证据证明 173 发给过 DAB，严格 CAS 是 Host 识别过期调用方的唯一手段。domode 上要走到这里，
    Host 不会因前端回写倒退（单调写），只能是前端镜像领先 Host 且账本丢失：例如压缩那次提交降级、前端
    ``thread_update`` 回写也失败，随后 sidecar 重启（*sent* = 0）或重启后只发过 172（*sent* = 172）。
    此时轮次入口取 max(Host, 镜像, 账本) 得到 173。旧实现每轮都抛同一个 409；现在本轮降级、请求照发，
    账本记下发出的 epoch 后，下一次提交凭账本追赶。
    """
    if sent:
        note_epoch(_THREAD, sent)
    entry = parse_host_cache_boundary({"cache_epoch": _STORED}, _EXPECTED, known_epoch(_THREAD))
    assert entry.epoch == _EXPECTED  # 镜像 173 > Host 172：previous 就是样本里的 173
    assert await persist_main_cache_decision(_decision(entry.epoch, final), thread_id=_THREAD) is False
    assert host.calls == [_commit(_EXPECTED, final)]
    assert host.epoch == _STORED


# ---- (c) 落差 1：previous=173、stored=172，final 为 173 / 174 ----------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [_EXPECTED, _EXPECTED + 1])
async def test_gap_one_after_degraded_splice_commits_from_host(host: _RustHost, final: int) -> None:
    # 就是样本的时序：压缩把 previous 前移到 173、Host 没落库（降级），前端回写也还没到。
    # domode 上同一轮下一次提交先读 Host，从 172 提交。
    # final=173 落差 1 走严格 CAS（不带 catch_up），final=174 落差 2 带 catch_up；都不先撞 409。
    await _degraded_splice_commit(host)
    assert await persist_main_cache_decision(_decision(_EXPECTED, final), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_STORED, final, final - _STORED > 1)]
    assert host.epoch == final and unpersisted_lineage(_THREAD) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [_EXPECTED, _EXPECTED + 1])
async def test_gap_one_in_the_next_turn_uses_the_ledger(host: _RustHost, final: int) -> None:
    # 降级发生在上一轮末尾：新一轮入口清掉降级记录，previous=173 来自账本 / 镜像，靠账本追赶。
    await _degraded_splice_commit(host)
    forget_unpersisted(_THREAD)
    entry = parse_host_cache_boundary({"cache_epoch": _STORED}, _STORED, known_epoch(_THREAD))
    assert entry.epoch == _EXPECTED
    assert await persist_main_cache_decision(_decision(entry.epoch, final), thread_id=_THREAD) is True
    assert host.calls == [_commit(_EXPECTED, final), _READ, _commit(_EXPECTED, final, True)]
    assert host.epoch == final


# ---- (b) 压缩与普通提交交错 -------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [_EXPECTED, _EXPECTED + 1])
async def test_writeback_moved_host_before_the_next_commit(host: _RustHost, final: int) -> None:
    # 压缩先前移：换入那次提交降级，但前端 compact_applied 回写把 Host 写到 173（快照仍是旧的）。
    # 下一次提交读到 Host 已不在降级前那一格，走普通 CAS（expected=173 与 Host 一致），成功。
    await _degraded_splice_commit(host)
    host.writeback(_EXPECTED)
    assert await persist_main_cache_decision(_decision(_EXPECTED, final), thread_id=_THREAD) is True
    assert host.calls == [_READ, _commit(_EXPECTED, final)]
    assert host.epoch == final


@pytest.mark.asyncio
async def test_stale_post_turn_writeback_cannot_regress_host_on_domode(host: _RustHost) -> None:
    # 反过来：普通提交先把 Host 推到 173，随后轮后压缩送达，载荷 epoch 取自最后一次节点入口的 state（172），
    # 前端回写 172。domode 的 thread_update 取 max，Host 停在 173；下一次提交严格 CAS 直接成功。
    assert await persist_main_cache_decision(_decision(_STORED, _EXPECTED), thread_id=_THREAD) is True
    note_epoch(_THREAD, _EXPECTED)
    host.writeback(_STORED)
    host.calls.clear()
    assert await persist_main_cache_decision(_decision(_EXPECTED, _EXPECTED + 1), thread_id=_THREAD) is True
    assert host.calls == [_commit(_EXPECTED, _EXPECTED + 1)]


@pytest.mark.asyncio
@pytest.mark.parametrize("ledger", [True, False])
async def test_overwriting_writeback_reproduces_the_sample(host: _RustHost, ledger: bool) -> None:
    """internal 旧版 thread_update 直接覆盖：过期回写把 Host 从 173 拉回 172，下一次提交就是样本里的
    ``expected 173, stored 172``。domode 的 sidecar 凭账本追上；账本丢了（sidecar 重启）不追赶、本轮降级。"""
    assert await persist_main_cache_decision(_decision(_STORED, _EXPECTED), thread_id=_THREAD) is True
    if ledger:
        note_epoch(_THREAD, _EXPECTED)
    host.writeback(_STORED, monotonic=False)
    host.calls.clear()
    decision = _decision(_EXPECTED, _EXPECTED + 1)
    if ledger:
        assert await persist_main_cache_decision(decision, thread_id=_THREAD) is True
        assert host.calls == [_commit(_EXPECTED, _EXPECTED + 1), _READ, _commit(_EXPECTED, _EXPECTED + 1, True)]
        assert host.epoch == _EXPECTED + 1
    else:
        assert await persist_main_cache_decision(decision, thread_id=_THREAD) is False
        assert host.calls == [_commit(_EXPECTED, _EXPECTED + 1)]
        assert host.epoch == _STORED


@pytest.mark.asyncio
async def test_writeback_landing_between_resume_read_and_commit_degrades(host: _RustHost) -> None:
    """窄竞态：降级后下一次提交读到 Host=172，从 172 严格提交 173 之前前端回写恰好落地（Host=173、
    快照仍是旧的）。Host 判「同 epoch 不同快照」409，``_catch_up`` 读到 173 不小于 expected，不追赶；旧实现抛出，
    现在本轮降级继续。落差 2（final=174）带 catch_up，不受影响。"""
    await _degraded_splice_commit(host)
    host.writeback_before_commit = _EXPECTED
    assert await persist_main_cache_decision(_decision(_EXPECTED, _EXPECTED), thread_id=_THREAD) is False
    assert host.calls == [_READ, _commit(_STORED, _EXPECTED), _READ]
    assert host.epoch == _EXPECTED
