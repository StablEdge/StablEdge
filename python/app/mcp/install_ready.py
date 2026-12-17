"""mcp_install commit 获批写入后，有界等待刚写入的服务器变为可用（纯 Python，不 import langchain / langgraph）。

为什么要等：宿主写入时一律停用、未信任；用户在对话卡片上点「信任并启用」由前端执行，发生在 commit
返回之后。工具在这里多等一会儿，等到了就回「已可用」，模型本轮下一步即可调用。

- 「可用」= 名字出现在 ``/secure/mcp/index`` 里：宿主目录只收已启用、已信任的服务器
  （``src-tauri/src/mcp/catalog.rs`` ``server_usable``），索引只列至少有一个可用工具的服务器
  （同文件 ``Catalog::index``）。只看本次写入的名字，不对任何具体服务器做特殊处理。
- 每次轮询走 :meth:`McpGateway.refresh_index`（单次超时放长、取到即写回网关缓存），所以等到之后
  每批工具结果后的 MCP 索引 reminder 直接读到新索引。
- 提前结束：索引响应的 ``unavailable[]`` 带「在目录里却没进索引」的服务器运行态。已标故障、启动前被拒
  （配置无效 / 未信任 / 策略拦截等，见 ``install_constants`` 的终态常量）算终态；启动中、退避继续等。
  所写服务器都已可用或进入终态就不再等，回执带上状态、错误码与简短原因。
- 取消：外层任务被取消（用户停止，``stream_cancel_iter`` 取消整条生产者）时 ``CancelledError`` 原样上抛；
  另外与本轮的取消事件竞速，事件一 set 立即返回 :attr:`ReadyState.CANCELLED`，不再发请求。
- 不占锁、不阻塞：全程只有可取消的 await（请求、间隔都是任务，和取消事件一起 ``asyncio.wait``）。
"""

from __future__ import annotations

import asyncio
import enum
import time
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import Any, TypeVar

from app.mcp.gateway import McpGateway
from app.mcp.install_constants import (
    INSTALL_HOW_TO_USE_TEMPLATE,
    INSTALL_NOTE_CANCELLED,
    INSTALL_NOTE_FAILED,
    INSTALL_NOTE_NOT_READY,
    INSTALL_NOTE_READY,
    INSTALL_REASON_TEMPLATE,
    INSTALL_REASONS_SEPARATOR,
    INSTALL_RECEIPT_AVAILABLE_KEY,
    INSTALL_RECEIPT_ENABLED_KEY,
    INSTALL_RECEIPT_FAILED_KEY,
    INSTALL_RECEIPT_HOW_TO_USE_KEY,
    INSTALL_RECEIPT_NAMES_SEPARATOR,
    INSTALL_RECEIPT_NOTE_KEY,
    INSTALL_RECEIPT_PENDING_KEY,
    INSTALL_RECEIPT_WRITTEN_KEY,
    MCP_INSTALL_READY_INDEX_TIMEOUT_SECONDS,
    MCP_INSTALL_READY_MAX_WAIT_SECONDS,
    MCP_INSTALL_READY_POLL_BACKOFF,
    MCP_INSTALL_READY_POLL_INITIAL_SECONDS,
    MCP_INSTALL_READY_POLL_MAX_SECONDS,
    MCP_INSTALL_READY_REASON_MAX_CHARS,
    MCP_INSTALL_READY_TERMINAL_CODES,
    MCP_INSTALL_READY_TERMINAL_STATES,
    MCP_INSTALL_READY_WAITING_STATES,
)

T = TypeVar("T")
Sleeper = Callable[[float], Awaitable[None]]
Clock = Callable[[], float]

_NAME_KEY = "name"
_STATE_KEY = "state"
_ERROR_CODE_KEY = "error_code"
_MESSAGE_KEY = "message"
_REASON_KEY = "reason"
_ELLIPSIS = "…"


class ReadyState(enum.Enum):
    READY = "ready"
    #: 等满总时长仍有服务器没出现，或宿主不可用（没法等）。
    NOT_READY = "not_ready"
    CANCELLED = "cancelled"
    #: 没有还在等的服务器，且至少一个进入终态（已标故障 / 配置无效 / 未信任等）：提前结束。
    FAILED = "failed"


@dataclass(frozen=True, slots=True)
class ServerFailure:
    """进入终态的服务器：宿主运行态、最近的错误码与已脱敏说明（已截断）。"""

    name: str
    state: str
    error_code: str
    message: str

    def reason(self) -> str:
        return INSTALL_REASON_TEMPLATE.format(
            name=self.name, state=self.state, error_code=self.error_code, message=self.message
        )

    def receipt(self) -> dict[str, str]:
        return {
            _NAME_KEY: self.name,
            _STATE_KEY: self.state,
            _ERROR_CODE_KEY: self.error_code,
            _REASON_KEY: self.message,
        }


@dataclass(frozen=True, slots=True)
class ReadyOutcome:
    state: ReadyState
    #: 已出现在索引里的服务器（按写入顺序）。
    ready: tuple[str, ...]
    #: 还没出现、也没进入终态的服务器（按写入顺序）。
    pending: tuple[str, ...]
    #: 进入终态的服务器（按写入顺序）。
    failed: tuple[ServerFailure, ...] = ()


@dataclass(frozen=True, slots=True)
class ReadyPolicy:
    """等待参数；默认取常量，单测可换成小值。"""

    max_wait: float = MCP_INSTALL_READY_MAX_WAIT_SECONDS
    index_timeout: float = MCP_INSTALL_READY_INDEX_TIMEOUT_SECONDS
    initial_interval: float = MCP_INSTALL_READY_POLL_INITIAL_SECONDS
    max_interval: float = MCP_INSTALL_READY_POLL_MAX_SECONDS
    backoff: float = MCP_INSTALL_READY_POLL_BACKOFF


class _Cancelled:
    """取消事件先到的哨兵。"""


_CANCELLED = _Cancelled()


async def _race(work: Awaitable[T], cancel_event: asyncio.Event | None, timeout: float | None) -> T | _Cancelled | None:
    """等 *work*：先完成返回其结果；取消事件先到返回 ``_CANCELLED``；超时返回 None。

    外层被取消时 ``asyncio.wait`` 抛 ``CancelledError``，finally 把子任务一并取消后原样上抛。
    """
    task = asyncio.ensure_future(work)
    stop = asyncio.ensure_future(cancel_event.wait()) if cancel_event is not None else None
    waiters = {task} if stop is None else {task, stop}
    try:
        done, _ = await asyncio.wait(waiters, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
    finally:
        pending = [waiter for waiter in waiters if not waiter.done()]
        for waiter in pending:
            waiter.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
    if task in done:
        return task.result()
    return _CANCELLED if stop is not None and stop in done else None


def _names(servers: Iterable[dict[str, Any]]) -> set[str]:
    return {str(server.get(_NAME_KEY) or "") for server in servers}


def _clip(text: str) -> str:
    text = " ".join(text.split())
    if len(text) <= MCP_INSTALL_READY_REASON_MAX_CHARS:
        return text
    return text[: MCP_INSTALL_READY_REASON_MAX_CHARS - len(_ELLIPSIS)] + _ELLIPSIS


def _failure(entry: Mapping[str, Any]) -> ServerFailure | None:
    """``unavailable[]`` 的一条是否进入终态：中间态继续等；已标故障，或最近错误码是启动前的拒绝。"""
    state = str(entry.get(_STATE_KEY) or "")
    code = str(entry.get(_ERROR_CODE_KEY) or "")
    if state in MCP_INSTALL_READY_WAITING_STATES:
        return None
    if state not in MCP_INSTALL_READY_TERMINAL_STATES and code not in MCP_INSTALL_READY_TERMINAL_CODES:
        return None
    message = _clip(str(entry.get(_MESSAGE_KEY) or ""))
    return ServerFailure(name=str(entry.get(_NAME_KEY) or ""), state=state, error_code=code, message=message)


def _failures(unavailable: Iterable[Mapping[str, Any]], written: tuple[str, ...]) -> dict[str, ServerFailure]:
    found = {failure.name: failure for failure in map(_failure, unavailable) if failure is not None}
    return {name: found[name] for name in written if name in found}


def _outcome(
    state: ReadyState, written: tuple[str, ...], present: set[str], failed: Mapping[str, ServerFailure] | None = None
) -> ReadyOutcome:
    failed = {} if failed is None else failed
    ready = tuple(name for name in written if name in present)
    pending = tuple(name for name in written if name not in present and name not in failed)
    lost = tuple(failed[name] for name in written if name not in present and name in failed)
    return ReadyOutcome(state=state, ready=ready, pending=pending, failed=lost)


async def wait_until_ready(
    gateway: McpGateway,
    thread_id: str,
    written: Iterable[str],
    *,
    cancel_event: asyncio.Event | None = None,
    policy: ReadyPolicy | None = None,
    clock: Clock = time.monotonic,
    sleep: Sleeper = asyncio.sleep,
) -> ReadyOutcome:
    """轮询服务器索引，直到 *written* 全部出现（READY）、剩下的都进入终态（FAILED）、
    等满总时长（NOT_READY）或本轮被停止（CANCELLED）。"""
    names = tuple(dict.fromkeys(name for name in written if name))
    present: set[str] = set()
    failed: dict[str, ServerFailure] = {}
    if not names or not gateway.available:
        return _outcome(ReadyState.NOT_READY, names, present)
    rules = policy or ReadyPolicy()
    deadline = clock() + rules.max_wait
    interval = rules.initial_interval
    while True:
        if cancel_event is not None and cancel_event.is_set():
            return _outcome(ReadyState.CANCELLED, names, present, failed)
        remaining = deadline - clock()
        if remaining <= 0:
            return _outcome(ReadyState.NOT_READY, names, present, failed)
        fetched = await _race(
            gateway.refresh_index_status(thread_id, min(rules.index_timeout, remaining)), cancel_event, remaining
        )
        if isinstance(fetched, _Cancelled):
            return _outcome(ReadyState.CANCELLED, names, present, failed)
        if fetched is not None:
            present, failed = _names(fetched[0]), _failures(fetched[1], names)
        if all(name in present for name in names):
            return _outcome(ReadyState.READY, names, present)
        if all(name in present or name in failed for name in names):
            return _outcome(ReadyState.FAILED, names, present, failed)
        remaining = deadline - clock()
        if remaining <= 0:
            return _outcome(ReadyState.NOT_READY, names, present, failed)
        if isinstance(await _race(sleep(min(interval, remaining)), cancel_event, None), _Cancelled):
            return _outcome(ReadyState.CANCELLED, names, present, failed)
        interval = min(interval * rules.backoff, rules.max_interval)


def written_names(data: Mapping[str, Any]) -> list[str]:
    """宿主 commit 回执里本次写入的服务器名（``written``）；缺失或不合法时为空。"""
    written = data.get(INSTALL_RECEIPT_WRITTEN_KEY)
    if not isinstance(written, list):
        return []
    return [name for name in written if isinstance(name, str) and name]


_NOTES = {
    ReadyState.READY: INSTALL_NOTE_READY,
    ReadyState.NOT_READY: INSTALL_NOTE_NOT_READY,
    ReadyState.CANCELLED: INSTALL_NOTE_CANCELLED,
    ReadyState.FAILED: INSTALL_NOTE_FAILED,
}


def ready_receipt(data: Mapping[str, Any], outcome: ReadyOutcome) -> dict[str, Any]:
    """commit 成功的回执：宿主字段 + 是否已可用 + 每个服务器的调用方式 + 给模型的说明。"""
    ready = outcome.state is ReadyState.READY
    names = outcome.ready + outcome.pending
    failed_names = tuple(failure.name for failure in outcome.failed)
    listed = names if ready else failed_names if outcome.state is ReadyState.FAILED else outcome.pending
    note = _NOTES[outcome.state].format(
        servers=INSTALL_RECEIPT_NAMES_SEPARATOR.join(listed),
        reasons=INSTALL_REASONS_SEPARATOR.join(failure.reason() for failure in outcome.failed),
    )
    receipt = {
        **data,
        INSTALL_RECEIPT_ENABLED_KEY: ready,
        INSTALL_RECEIPT_AVAILABLE_KEY: list(outcome.ready),
        INSTALL_RECEIPT_PENDING_KEY: list(outcome.pending),
        INSTALL_RECEIPT_HOW_TO_USE_KEY: [INSTALL_HOW_TO_USE_TEMPLATE.format(name=name) for name in names],
        INSTALL_RECEIPT_NOTE_KEY: note,
    }
    if outcome.failed:
        receipt[INSTALL_RECEIPT_FAILED_KEY] = [failure.receipt() for failure in outcome.failed]
    return receipt
