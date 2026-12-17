"""cache_epoch 回退（81 → 79）回归：进程内账本单调不减，轮次入口读 Host 时用它与前端镜像值兜底。

复现链：提交降级时请求照发（DAB 登记了 80 / 81），Host 却还停在 79；新一轮只读 Host，
就从 79 重新开始 → DAB ``cache_prefix_drift`` 409。修复后轮次入口取 max(Host, 前端镜像, 账本)。
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from app.agent.context import cache_epoch_ledger
from app.agent.context.cache_boundary_read import parse_host_cache_boundary, read_host_cache_boundary
from app.agent.context.cache_epoch_ledger import (
    known_epoch,
    note_epoch,
    rebase_target_epoch,
    reset_epoch_ledger,
)

_THREAD = "thread-rollback"
_HOST_STALE = 79
_SENT = 81


class _ReadProxy:
    def __init__(self, state: Any = None, error: BaseException | None = None) -> None:
        self._state = state
        self._error = error

    async def read_cache_boundary(self, _thread_id: str) -> Any:
        if self._error is not None:
            raise self._error
        return self._state


def test_note_epoch_only_moves_forward() -> None:
    note_epoch(_THREAD, _SENT)
    note_epoch(_THREAD, _HOST_STALE)
    assert known_epoch(_THREAD) == _SENT
    note_epoch(_THREAD, _SENT + 1)
    assert known_epoch(_THREAD) == _SENT + 1


def test_unknown_or_empty_namespace_reads_zero() -> None:
    note_epoch("", _SENT)
    assert known_epoch("") == 0
    assert known_epoch("never-seen") == 0


def test_namespaces_do_not_share_counters() -> None:
    # 主对话按 thread_id、子代理按各自 namespace 计数：互不抬高。
    note_epoch(_THREAD, _SENT)
    note_epoch("subagent-ns", 3)
    assert known_epoch(_THREAD) == _SENT
    assert known_epoch("subagent-ns") == 3


def test_ledger_is_bounded_lru(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cache_epoch_ledger, "EPOCH_LEDGER_MAX_NAMESPACES", 2)
    note_epoch("a", 1)
    note_epoch("b", 2)
    note_epoch("a", 3)  # 刷新 a 的位置
    note_epoch("c", 4)
    assert known_epoch("b") == 0
    assert known_epoch("a") == 3 and known_epoch("c") == 4


def test_reset_clears_everything() -> None:
    note_epoch(_THREAD, _SENT)
    reset_epoch_ledger()
    assert known_epoch(_THREAD) == 0


@pytest.mark.parametrize(
    ("local", "next_free", "known", "expected"),
    [
        (79, 82, 0, 82),  # DAB 给的空闲 epoch 更大：直接跳过去
        (79, 80, 81, 80),  # 有 next_free_epoch 时以 DAB 为准，不看本地账本
        (85, 82, 0, 86),  # next_free_epoch 比本地还小：至少本地 + 1
        (79, None, 81, 82),  # 没给字段：max(本地, 已知最大) + 1
        (79, None, 0, 80),
    ],
)
def test_rebase_target_epoch(local: int, next_free: int | None, known: int, expected: int) -> None:
    assert rebase_target_epoch(local, next_free_epoch=next_free, known=known) == expected


def test_parse_takes_the_largest_of_host_fallback_and_floor() -> None:
    assert parse_host_cache_boundary({"cache_epoch": _HOST_STALE}, None).epoch == _HOST_STALE
    assert parse_host_cache_boundary({"cache_epoch": _HOST_STALE}, 80).epoch == 80
    assert parse_host_cache_boundary({"cache_epoch": _HOST_STALE}, 80, _SENT).epoch == _SENT
    assert parse_host_cache_boundary({}, None).epoch == 1
    assert parse_host_cache_boundary({"cache_epoch": "garbage"}, "x", -3).epoch == 1  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_new_turn_does_not_restart_from_a_stale_host_epoch() -> None:
    note_epoch(_THREAD, _SENT)
    boundary = await read_host_cache_boundary(_ReadProxy({"cache_epoch": _HOST_STALE}), _THREAD, _HOST_STALE)
    assert boundary.epoch == _SENT


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "proxy",
    [
        _ReadProxy(error=httpx.ConnectError("refused")),
        _ReadProxy(error=ValueError("not json")),
        _ReadProxy(state=["not", "a", "dict"]),
        _ReadProxy(state={}),  # 状态缺失：Host 没有任何边界记录
    ],
)
async def test_degraded_or_missing_host_state_keeps_the_ledger_floor(proxy: _ReadProxy) -> None:
    note_epoch(_THREAD, _SENT)
    boundary = await read_host_cache_boundary(proxy, _THREAD, None)
    assert boundary.epoch == _SENT
    assert boundary.snapshot == {}


@pytest.mark.asyncio
async def test_host_ahead_of_the_ledger_wins() -> None:
    # 另一个窗口推进过 Host：以 Host 为准，账本只当下限。
    note_epoch(_THREAD, _HOST_STALE)
    boundary = await read_host_cache_boundary(_ReadProxy({"cache_epoch": _SENT + 5}), _THREAD, None)
    assert boundary.epoch == _SENT + 5


@pytest.mark.asyncio
async def test_without_ledger_the_old_behaviour_is_kept() -> None:
    boundary = await read_host_cache_boundary(_ReadProxy({"cache_epoch": _HOST_STALE}), _THREAD, None)
    assert boundary.epoch == _HOST_STALE
