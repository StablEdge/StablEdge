"""Q-49 exec-gate 询问：连不上 / 判定超时 / 任务库忙三种文案，后两种重试 1 次，总耗时有上限；两端常量一致。"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from app.issues_gate import client, exec_cap, transport
from app.issues_gate.constants import (
    CAP_STORE_BUSY_DETAIL,
    CAP_TIMEOUT_DETAIL,
    CAP_UNREACHABLE_DETAIL,
    EXEC_GATE_TIMEOUT_SECONDS,
    FIELD_ALLOWED,
    FIELD_CODE,
    FIELD_MESSAGE,
    ISSUE_EXEC_CAP_DENIED,
    ISSUE_INDIRECT_EXEC_DENIED,
    STORE_BUSY_DETAIL,
    TIMEOUT_DETAIL,
    UNREACHABLE_DETAIL,
)
from app.issues_gate.transport_constants import (
    EXEC_GATE_MAX_ATTEMPTS,
    EXEC_GATE_RETRY_BACKOFF_SECONDS,
    EXEC_GATE_TOTAL_BUDGET_SECONDS,
    FAILURE_TIMEOUT,
    FAILURE_UNREACHABLE,
    FIELD_REASON,
    ISSUE_GATE_STORE_BUSY,
)

THREAD = "thread-q49"
CATEGORY = "oneshot"
ACTION = "task_graph"
HOST_ISSUES = Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "issues"
ALLOW = {FIELD_ALLOWED: True}
CAP_BUSY = {
    FIELD_ALLOWED: False,
    FIELD_CODE: ISSUE_EXEC_CAP_DENIED,
    FIELD_REASON: ISSUE_GATE_STORE_BUSY,
    FIELD_MESSAGE: f"{ISSUE_EXEC_CAP_DENIED}: [{ISSUE_GATE_STORE_BUSY}] 任务库忙",
}
INDIRECT_BUSY = {FIELD_ALLOWED: False, FIELD_CODE: ISSUE_GATE_STORE_BUSY, FIELD_MESSAGE: "busy"}
CAP_DENY = {FIELD_ALLOWED: False, FIELD_CODE: ISSUE_EXEC_CAP_DENIED, FIELD_MESSAGE: f"{ISSUE_EXEC_CAP_DENIED}: x"}


class _Script:
    """假宿主：按顺序回 ``replies``（异常就抛），用完后重复最后一个。"""

    def __init__(self, *replies: object) -> None:
        self.replies = list(replies)
        self.calls = 0

    async def __call__(self, *_args: object) -> object:
        reply = self.replies[min(self.calls, len(self.replies) - 1)]
        self.calls += 1
        if isinstance(reply, BaseException):
            raise reply
        return reply


@pytest.fixture(autouse=True)
def _no_backoff():
    with patch.object(transport, "EXEC_GATE_RETRY_BACKOFF_SECONDS", 0.0):
        yield


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (httpx.ConnectError("refused"), FAILURE_UNREACHABLE),
        (httpx.ConnectTimeout("connect"), FAILURE_UNREACHABLE),
        (httpx.ReadTimeout("read"), FAILURE_TIMEOUT),
        (httpx.PoolTimeout("pool"), FAILURE_TIMEOUT),
        (TimeoutError("wait_for"), FAILURE_TIMEOUT),
        (RuntimeError("HTTP 500"), FAILURE_UNREACHABLE),
    ],
)
def test_classify(exc: BaseException, expected: str) -> None:
    assert transport.classify(exc) == expected


def test_busy_reply_detection() -> None:
    assert transport.is_busy_reply(CAP_BUSY)
    assert transport.is_busy_reply(INDIRECT_BUSY)
    assert not transport.is_busy_reply(CAP_DENY)
    assert not transport.is_busy_reply({**CAP_BUSY, FIELD_ALLOWED: True})
    assert not transport.is_busy_reply(["junk"])


@pytest.mark.asyncio
async def test_timeout_retries_once_then_uses_reply() -> None:
    post = _Script(httpx.ReadTimeout("read"), ALLOW)
    asked = await transport.ask(post, CATEGORY)
    assert (asked.reply, asked.failure, asked.attempts, post.calls) == (ALLOW, None, 2, 2)


@pytest.mark.asyncio
async def test_busy_retries_once_and_stays_busy() -> None:
    post = _Script(CAP_BUSY)
    asked = await transport.ask(post, CATEGORY)
    assert post.calls == EXEC_GATE_MAX_ATTEMPTS
    assert transport.is_busy_reply(asked.reply)


@pytest.mark.asyncio
async def test_connect_error_is_not_retried() -> None:
    post = _Script(httpx.ConnectError("refused"), ALLOW)
    asked = await transport.ask(post, CATEGORY)
    assert (asked.failure, post.calls) == (FAILURE_UNREACHABLE, 1)


@pytest.mark.asyncio
async def test_total_budget_caps_a_hanging_host() -> None:
    async def hang(*_args: object) -> object:
        await asyncio.sleep(EXEC_GATE_TOTAL_BUDGET_SECONDS)
        return ALLOW

    # 退避不能沿用 autouse 的 0：asyncio 计时器可提前一个时钟粒度（Windows 约 15.6ms）触发，
    # 首次超时后剩余预算仍略大于 0，会被当成「还够退避」再问一次。
    with (
        patch.object(transport, "EXEC_GATE_TOTAL_BUDGET_SECONDS", 0.05),
        patch.object(transport, "EXEC_GATE_RETRY_BACKOFF_SECONDS", 0.05),
    ):
        asked = await asyncio.wait_for(transport.ask(hang, CATEGORY), timeout=1.0)
    assert (asked.failure, asked.attempts) == (FAILURE_TIMEOUT, 1)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("replies", "detail"),
    [
        ((httpx.ConnectError("refused"),), CAP_UNREACHABLE_DETAIL),
        ((httpx.ReadTimeout("read"),), CAP_TIMEOUT_DETAIL),
        ((CAP_BUSY,), CAP_STORE_BUSY_DETAIL),
    ],
    ids=["unreachable", "timeout", "busy"],
)
async def test_exec_cap_three_messages(replies: tuple[object, ...], detail: str) -> None:
    with patch.object(exec_cap, "_post", _Script(*replies)):
        verdict = await exec_cap.check(THREAD, CATEGORY)
    assert verdict is not None and verdict.startswith(f"{ISSUE_EXEC_CAP_DENIED}: ")
    assert detail in verdict and CATEGORY in verdict


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("replies", "prefix", "detail"),
    [
        ((httpx.ConnectError("refused"),), ISSUE_INDIRECT_EXEC_DENIED, UNREACHABLE_DETAIL),
        ((httpx.ReadTimeout("read"),), ISSUE_INDIRECT_EXEC_DENIED, TIMEOUT_DETAIL),
        ((INDIRECT_BUSY,), ISSUE_GATE_STORE_BUSY, STORE_BUSY_DETAIL),
    ],
    ids=["unreachable", "timeout", "busy"],
)
async def test_indirect_three_messages(replies: tuple[object, ...], prefix: str, detail: str) -> None:
    with patch.object(client, "_post", _Script(*replies)):
        verdict = await client.check(THREAD, ACTION)
    assert verdict is not None and verdict.startswith(f"{prefix}: ")
    assert detail in verdict


@pytest.mark.asyncio
async def test_busy_then_allowed_passes() -> None:
    with patch.object(exec_cap, "_post", _Script(CAP_BUSY, ALLOW)):
        assert await exec_cap.check(THREAD, CATEGORY) is None


def _rust_duration(source: str, name: str) -> float:
    found = re.search(rf"const {name}: Duration = Duration::from_(secs|millis)\((\d+)\)", source)
    assert found is not None, name
    value = float(found.group(2))
    return value if found.group(1) == "secs" else value / 1000


def test_constants_match_host() -> None:
    gate_read = (HOST_ISSUES / "gate_read.rs").read_text(encoding="utf-8")
    codes = (HOST_ISSUES / "codes.rs").read_text(encoding="utf-8")
    assert f'pub const ISSUE_GATE_STORE_BUSY: &str = "{ISSUE_GATE_STORE_BUSY}"' in codes
    assert _rust_duration(gate_read, "SIDECAR_EXEC_GATE_TIMEOUT") == EXEC_GATE_TIMEOUT_SECONDS
    attempts = int(re.search(r"const ISSUE_GATE_BUSY_ATTEMPTS: u32 = (\d+);", gate_read).group(1))
    base = _rust_duration(gate_read, "ISSUE_GATE_BUSY_BASE_DELAY")
    host_worst = (
        _rust_duration(gate_read, "ISSUE_GATE_BUSY_TIMEOUT") * attempts
        + sum(base * 2**i for i in range(attempts - 1))
        + _rust_duration(gate_read, "ISSUE_GATE_RECHECK_TIMEOUT")
    )
    assert host_worst < EXEC_GATE_TIMEOUT_SECONDS
    # 第一次读超时后退避，第二次仍有足够预算等宿主最坏判定跑完。
    second_budget = EXEC_GATE_TOTAL_BUDGET_SECONDS - EXEC_GATE_TIMEOUT_SECONDS - EXEC_GATE_RETRY_BACKOFF_SECONDS
    assert second_budget > host_worst
