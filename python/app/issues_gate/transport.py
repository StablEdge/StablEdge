"""exec-gate 询问的重试与失败分类（Q-49）：连不上、宿主判定超时、任务库忙三种情况分开。

- 连不上（``ConnectError`` / ``ConnectTimeout``、非 2xx 及其他异常）：「宿主不可达」，不重试；
- 读超时（``ReadTimeout``、其他 httpx 超时、``TimeoutError``）：宿主可能在等任务库，重试 1 次；
- 回包说任务库忙（``reason`` 或 ``code`` 为 ``ISSUE_GATE_STORE_BUSY``）：重试 1 次。

退避与总预算见 :mod:`app.issues_gate.transport_constants`。重试后仍不行就把最后一次的结果交回调用方，
由调用方按拒绝处理（fail-closed），这里从不替宿主放行。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from app.issues_gate.constants import FIELD_ALLOWED, FIELD_CODE
from app.issues_gate.transport_constants import (
    EXEC_GATE_MAX_ATTEMPTS,
    EXEC_GATE_RETRY_BACKOFF_SECONDS,
    EXEC_GATE_TOTAL_BUDGET_SECONDS,
    FAILURE_TIMEOUT,
    FAILURE_UNREACHABLE,
    FIELD_REASON,
    ISSUE_GATE_STORE_BUSY,
)

logger = logging.getLogger(__name__)

_MS_PER_SECOND = 1000


@dataclass(frozen=True)
class Asked:
    """一次询问（含重试）的结果：拿到回包时 ``failure`` 为 ``None``。"""

    reply: Any = None
    failure: str | None = None
    #: 失败时的异常类型名（只记类型：异常文本可能带请求体里的完整 thread_id）。
    error: str = ""
    attempts: int = 0


def is_busy_reply(reply: Any) -> bool:
    """宿主回包是不是「任务库忙」的拒绝。"""
    if not isinstance(reply, dict) or reply.get(FIELD_ALLOWED) is not False:
        return False
    return ISSUE_GATE_STORE_BUSY in (reply.get(FIELD_REASON), reply.get(FIELD_CODE))


def classify(exc: BaseException) -> str:
    """异常 → 失败类别。连不上优先于超时判：``ConnectTimeout`` 也是 httpx 的超时。"""
    if isinstance(exc, httpx.ConnectError | httpx.ConnectTimeout):
        return FAILURE_UNREACHABLE
    if isinstance(exc, httpx.TimeoutException | TimeoutError):
        return FAILURE_TIMEOUT
    return FAILURE_UNREACHABLE


def _retryable(asked: Asked, busy: Callable[[Any], bool]) -> bool:
    return asked.failure == FAILURE_TIMEOUT or (asked.failure is None and busy(asked.reply))


async def _once(post: Callable[[], Awaitable[Any]], budget: float, attempt: int) -> Asked:
    try:
        reply = await asyncio.wait_for(post(), timeout=budget)
    except Exception as exc:
        return Asked(failure=classify(exc), error=type(exc).__name__, attempts=attempt)
    return Asked(reply=reply, attempts=attempt)


async def ask(
    post: Callable[[], Awaitable[Any]],
    what: str,
    busy: Callable[[Any], bool] = is_busy_reply,
) -> Asked:
    """问宿主；读超时或任务库忙时退避后再问 1 次，整次受总预算约束。``what`` 只用于日志。

    ``busy`` 判断回包是不是「任务库忙」：逐条询问用 :func:`is_busy_reply`，批量询问看任一项。
    """
    loop = asyncio.get_running_loop()
    started = loop.time()
    deadline = started + EXEC_GATE_TOTAL_BUDGET_SECONDS
    asked = Asked(failure=FAILURE_TIMEOUT)
    for attempt in range(1, EXEC_GATE_MAX_ATTEMPTS + 1):
        asked = await _once(post, deadline - loop.time(), attempt)
        last = attempt == EXEC_GATE_MAX_ATTEMPTS
        if last or not _retryable(asked, busy) or deadline - loop.time() <= EXEC_GATE_RETRY_BACKOFF_SECONDS:
            break
        await asyncio.sleep(EXEC_GATE_RETRY_BACKOFF_SECONDS)
    if asked.attempts > 1 or asked.failure is not None:
        logger.warning(
            "issues exec-gate asked what=%s attempts=%d failure=%s busy=%s error=%s elapsed_ms=%d",
            what,
            asked.attempts,
            asked.failure,
            asked.failure is None and busy(asked.reply),
            asked.error,
            int((loop.time() - started) * _MS_PER_SECOND),
        )
    return asked
